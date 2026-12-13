// Shared TSL shader nodes and NodeMaterial helpers for terrain, roads,
// scatter props, and slot-tinted instanced PBR materials.
import * as THREE from 'three';
import {
  cameraPosition,
  clamp,
  diffuseColor,
  dot,
  float,
  length,
  materialColor,
  materialOpacity,
  normalView,
  normalWorld,
  output,
  positionWorld,
  referenceAttribute,
  roughness,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import {
  MeshStandardNodeMaterial,
  type MeshStandardNodeMaterialParameters,
  type Node,
  type NodeBuilder,
  type NodeMaterial,
  type TextureNode,
  type UniformNode,
} from 'three/webgpu';
import {
  buildFowApplyFn,
  createInstancedFogCollapsePositionNode,
  evalTerrainFlattenFactor,
  evalTerrainFlattenTargetY,
  sampleFogExpBlended,
  sampleFogMap,
} from './fow-shader';
import { getAovMode } from './lookdev/aov-debug';
import { ftdHash, ftdValueNoise } from './noise-nodes';

export {
  createInstancedFogCollapsePositionNode,
  evalTerrainFlattenFactor,
  evalTerrainFlattenTargetY,
  ftdHash,
  ftdValueNoise,
  sampleFogExpBlended,
  sampleFogMap,
};

/**
 * Extracts per-instance world XZ scale `(sx, sz)` from `instanceMatrix` when
 * compiling for an `InstancedMesh`, falling back to `(1, 1)` on regular meshes.
 */
export function evalInstancedScaleXZ(builder: NodeBuilder): Node<'vec2'> {
  if (builder.object instanceof THREE.InstancedMesh) {
    const instMat = referenceAttribute('instanceMatrix', 'mat4') as unknown as Node<'mat4'>;
    return vec2(
      length(instMat.mul(vec4(1, 0, 0, 0)).xyz),
      length(instMat.mul(vec4(0, 0, 1, 0)).xyz),
    );
  }
  return vec2(1, 1);
}

/**
 * Mutable DataTexture wrapper backed by a non-null 1x1 placeholder so TSL
 * TextureNode hashing and WebGPU bind-group creation never dereference `null`
 * before a live layer texture is uploaded or after unmount cleanup.
 */
export interface DataTextureSlot {
  value: THREE.DataTexture | null;
  readonly node: TextureNode;
}

export function createDataTextureSlot(placeholder: THREE.DataTexture): DataTextureSlot {
  let current: THREE.DataTexture | null = null;
  const node = texture(placeholder);
  // World-space DataTextures are sampled with explicit UVs and identity transforms;
  // disabling automatic UV matrix updates skips redundant mat3x3 multiplies per tap.
  node.updateMatrix = false;
  return {
    get value(): THREE.DataTexture | null {
      return current;
    },
    set value(next: THREE.DataTexture | null) {
      current = next;
      node.value = next ?? placeholder;
    },
    node,
  };
}

// ── Fog of war & Rayleigh atmosphere ───────────────────────────────
// Dual-mode vision lives in the DataTexture RGBA channels (R = 4-pass and
// G = 2-pass binomial-smoothed explored/visible for organic 3D transitions,
// B/A = crisp binary explored/visible for single-cell ADR 0069 2D tactical).

const EMPTY_FOG_TEX = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
})();

/**
 * Shared mutable fog uniforms: one object is bound into every fogged
 * material's node graph, so a single per-frame write (vision/render's
 * FogOfWar component) updates all consumers.
 */
export interface FogUniforms {
  uFtdFogMap: DataTextureSlot;
  uFtdFogTexel: UniformNode<'vec2'>;
  uFtdFogMapSize: UniformNode<'vec2'>;
  uFtdFogPad: UniformNode<'float'>;
  uFtdFogHazeAmt: UniformNode<'float'>;
  uFtdFogExtraDist: UniformNode<'float'>;
  uFtdFogFocusDist: UniformNode<'float'>;
  uFtdFogBlend: UniformNode<'float'>;
  uFtdFogHeightBase: UniformNode<'float'>;
  uFtdSunDir: UniformNode<'vec3'>;
  uFtdTime: UniformNode<'float'>;
}

export function createFogUniforms(): FogUniforms {
  return {
    uFtdFogMap: createDataTextureSlot(EMPTY_FOG_TEX),
    uFtdFogTexel: uniform(new THREE.Vector2(1, 1)),
    uFtdFogMapSize: uniform(new THREE.Vector2(1, 1)),
    uFtdFogPad: uniform(0),
    uFtdFogHazeAmt: uniform(1),
    uFtdFogExtraDist: uniform(0),
    uFtdFogFocusDist: uniform(26),
    uFtdFogBlend: uniform(0),
    uFtdFogHeightBase: uniform(0),
    uFtdSunDir: uniform(new THREE.Vector3(-0.58, 0.54, -0.44).normalize()),
    uFtdTime: uniform(60),
  };
}

type FogApplyFn = ReturnType<typeof buildFowApplyFn>;
const fogApplyPlainCache = new WeakMap<FogUniforms, FogApplyFn>();
const fogApplySurfaceCache = new WeakMap<FogUniforms, FogApplyFn>();
const fogApplyPerimeterCache = new WeakMap<FogUniforms, FogApplyFn>();

/**
 * Branchless fog-of-war + Rayleigh atmosphere blend in Linear working space,
 * returning `(rgb, expMask)` so opaque ScenePass consumers can mask post AO/crease.
 * Safe in any control flow and designed to run after `scene.fog` (`outputNode`).
 */
function ftdFogApply(
  color: Node<'vec3'>,
  worldPos: Node<'vec3'>,
  vDist: Node<'float'>,
  fog: FogUniforms,
  surfaceGraphics: boolean,
  perimeterFrame: boolean,
): Node<'vec4'> {
  const cache = surfaceGraphics
    ? fogApplySurfaceCache
    : perimeterFrame
      ? fogApplyPerimeterCache
      : fogApplyPlainCache;
  let fn = cache.get(fog);
  if (fn === undefined) {
    fn = buildFowApplyFn(fog, { surfaceGraphics, perimeterFrame });
    cache.set(fog, fn);
  }
  return fn(color, worldPos, vDist);
}

export interface ApplyFtdFogOptions {
  /**
   * When true (ground, roads), draws sector-level tactical cartography in 2D and
   * the dimmed battlefield perimeter frame along [0..W] x [0..H]. Objects
   * leave this false so terrain lines never paint across 3D meshes.
   */
  readonly surfaceGraphics?: boolean;
  /**
   * When true without `surfaceGraphics` (e.g. transparent water), draws only the
   * sector perimeter frame where explored water crosses map borders.
   */
  readonly perimeterFrame?: boolean;
  /**
   * When true on transparent overlays (e.g. MemoryLayer holograms), multiplies alpha
   * by the explored mask so remembered volumes never leave ghost boxes inside Unexplored.
   */
  readonly fadeAlphaWithExplored?: boolean;
}

/**
 * Applies fog-of-war to any `NodeMaterial` after `setupFog` via `outputNode`,
 * chaining any prior `outputNode` passed in or already assigned on the material.
 * Captures the incoming output in a named WGSL local via `.toVar()` so
 * chained `outputNode` graphs are evaluated once instead of inline-expanded.
 * Opaque materials write `expMask` into `.a` for downstream post passes.
 */
export function applyFtdFog(
  material: NodeMaterial,
  fog: FogUniforms,
  baseOutput?: Node<'vec4'>,
  options?: ApplyFtdFogOptions,
): void {
  if (getAovMode() !== 'beauty') {
    if (baseOutput !== undefined) {
      const existing = baseOutput.toVar('vFtdAovBase');
      material.outputNode = vec4(existing.rgb, material.transparent ? existing.a : float(1));
    }
    return;
  }
  const existingOutput = material.outputNode as Node<'vec4'> | null;
  const baseVar = (baseOutput ?? existingOutput ?? output).toVar('vFtdPreFogOut');
  const fogDist = positionWorld.distance(cameraPosition);
  const fogged = ftdFogApply(
    baseVar.rgb,
    positionWorld,
    fogDist,
    fog,
    options?.surfaceGraphics === true,
    options?.perimeterFrame === true,
  ).toVar('vFtdFoggedOut');
  const transparentAlpha =
    options?.fadeAlphaWithExplored === true
      ? baseVar.a.mul(smoothstep(0.18, 0.62, fogged.a))
      : baseVar.a;
  const outAlpha = material.transparent ? transparentAlpha : fogged.a;
  material.outputNode = vec4(fogged.rgb, outAlpha);
}

export interface FtdStandardNodeMaterialParameters extends MeshStandardNodeMaterialParameters {
  /**
   * Optional post-lighting, pre-scene.fog fragment hook (TSL equivalent of
   * `#include <opaque_fragment>`), executed before `super.setupOutput` runs
   * `scene.fog` and `outputNode` runs `ftdFogApply`.
   */
  preFogOutput?: ((litOutput: Node<'vec4'>) => Node<'vec4'>) | null;
  /**
   * Stable discriminator included in `customProgramCacheKey()` when distinct
   * `preFogOutput` closures are attached so WebGPU's `nodeBuilderCache` never
   * collides across variants.
   */
  cacheKeyTag?: string;
  /**
   * When true, skips `NodeMaterial.setupDiffuseColor`'s automatic
   * `diffuseColor *= instanceColor` multiply so slot-based materials can tint
   * only accent/emissive slots via `instanceColor` explicitly.
   */
  skipAutoInstanceColor?: boolean;
  /** Color node used when `skipAutoInstanceColor` bypasses `super.setupDiffuseColor`. */
  slotColorNode?: Node<'vec3'> | Node<'vec4'> | Node<'color'> | null;
  /** Optional opacity node used when `skipAutoInstanceColor` is true. */
  slotOpacityNode?: Node<'float'> | null;
}

/**
 * `MeshStandardNodeMaterial` extension supporting exact pre-fog post-lit hooks
 * and slot-selective `instanceColor` without multiplying body/trim albedo.
 *
 * Key invariants:
 * 1. Half-res GTAO normal pre-pass (`context.ftdNormalPre === true`) skips
 *    `setupDiffuseColor`, `setupVariants`, and `setupLighting` (`colorNode` is NOT
 *    evaluated). Attached `normalNode` / `roughnessNode` graphs must never rely on
 *    variables populated solely as a side effect of `colorNode`.
 * 2. `customProgramCacheKey()` MUST include `cacheKeyTag`, `slotColorKey`, and
 *    `getAovMode()` — Three.js r187 `NodeBuilder` caches programs by material type +
 *    cache key, so omitting closure discriminators silently reuses stale WGSL across
 *    distinct `preFogOutput` or slot-material variants.
 */
function isNormalPreBuilder(builder: NodeBuilder): boolean {
  const ctx = (
    builder as unknown as {
      readonly context?: { readonly ftdNormalPre?: boolean };
    }
  ).context;
  return ctx?.ftdNormalPre === true;
}

export class FtdStandardNodeMaterial extends MeshStandardNodeMaterial {
  static override get type(): string {
    return 'FtdStandardNodeMaterial';
  }

  preFogOutput: ((litOutput: Node<'vec4'>) => Node<'vec4'>) | null;
  readonly cacheKeyTag: string;
  skipAutoInstanceColor: boolean;
  slotColorNode: Node<'vec3'> | Node<'vec4'> | Node<'color'> | null;
  slotOpacityNode: Node<'float'> | null;
  private readonly aovRgbByBuilder = new WeakMap<
    NodeBuilder,
    Node<'vec3'> & { assign(v: Node<'vec3'>): void }
  >();

  constructor(parameters?: FtdStandardNodeMaterialParameters) {
    const {
      preFogOutput = null,
      cacheKeyTag = '',
      skipAutoInstanceColor = false,
      slotColorNode = null,
      slotOpacityNode = null,
      ...rest
    } = parameters ?? {};
    super(rest);
    this.type = (this.constructor as typeof FtdStandardNodeMaterial).type;
    this.preFogOutput = preFogOutput;
    this.cacheKeyTag = cacheKeyTag;
    this.skipAutoInstanceColor = skipAutoInstanceColor;
    this.slotColorNode = slotColorNode;
    this.slotOpacityNode = slotOpacityNode;
  }

  override customProgramCacheKey(): string {
    const slotColorKey = this.slotColorNode !== null ? this.slotColorNode.getCacheKey(true) : 0;
    const slotOpacityKey =
      this.slotOpacityNode !== null ? this.slotOpacityNode.getCacheKey(true) : 0;
    return `${super.customProgramCacheKey()}|preFog:${this.preFogOutput !== null ? 1 : 0}|skipIC:${this.skipAutoInstanceColor ? 1 : 0}|tag:${this.cacheKeyTag}|sc:${slotColorKey}|so:${slotOpacityKey}|aov:${getAovMode()}`;
  }

  override setupLightingModel(builder?: NodeBuilder) {
    const model = super.setupLightingModel();
    const aov = getAovMode();
    if (aov === 'beauty') {
      return model;
    }
    const aovOutVar = builder !== undefined ? this.aovRgbByBuilder.get(builder) : undefined;
    const directIrrad = aov === 'shadow' ? vec3(0).toVar('ftdAovDirectIrrad') : null;
    if (directIrrad !== null) {
      const origDirect = model.direct.bind(model);
      model.direct = (input, directBuilder) => {
        const { lightDirection, lightColor } = input as unknown as {
          lightDirection: Node<'vec3'>;
          lightColor: Node<'vec3'>;
        };
        const dotNL = normalView.dot(lightDirection).clamp();
        directIrrad.addAssign(dotNL.mul(lightColor));
        origDirect(input, directBuilder);
      };
    }
    const origFinish = model.finish.bind(model);
    model.finish = (data) => {
      origFinish(data);
      const { context } = data as unknown as {
        context: {
          outgoingLight: Node<'vec3'> & { assign(v: Node<'vec3'>): void };
          ambientOcclusion: Node<'float'>;
          reflectedLight: {
            directDiffuse: Node<'vec3'>;
            directSpecular: Node<'vec3'>;
            indirectDiffuse: Node<'vec3'>;
            indirectSpecular: Node<'vec3'>;
          };
        };
      };
      const { outgoingLight, reflectedLight, ambientOcclusion } = context;
      let chosen: Node<'vec3'>;
      if (aov === 'albedo') {
        chosen = diffuseColor.rgb;
      } else if (aov === 'normal') {
        chosen = normalWorld.mul(0.5).add(0.5);
      } else if (aov === 'roughness') {
        chosen = vec3(roughness);
      } else if (aov === 'indirect') {
        chosen = reflectedLight.indirectDiffuse.add(reflectedLight.indirectSpecular);
      } else if (aov === 'direct') {
        chosen = reflectedLight.directDiffuse.add(reflectedLight.directSpecular);
      } else if (aov === 'shadow' && directIrrad !== null) {
        const irradLuma = dot(directIrrad, vec3(0.2126, 0.7152, 0.0722));
        chosen = vec3(clamp(irradLuma.div(3.7), 0.0, 1.0));
      } else {
        chosen = vec3(ambientOcclusion);
      }
      outgoingLight.assign(chosen);
      if (aovOutVar !== undefined) {
        aovOutVar.assign(chosen);
      }
    };
    return model;
  }

  override setupDiffuseColor(builder: NodeBuilder): void {
    if (isNormalPreBuilder(builder) && this.alphaTest <= 0 && this.slotOpacityNode === null) {
      diffuseColor.assign(vec4(1.0));
      return;
    }
    if (!this.skipAutoInstanceColor) {
      super.setupDiffuseColor(builder);
      return;
    }
    const baseColor = this.slotColorNode ?? materialColor;
    diffuseColor.assign(baseColor);
    const alphaNode = this.slotOpacityNode ?? materialOpacity;
    diffuseColor.a.assign(diffuseColor.a.mul(alphaNode));
  }

  override setupVariants(builder: NodeBuilder): void {
    if (isNormalPreBuilder(builder)) {
      return;
    }
    super.setupVariants(builder);
  }

  override setupLighting(builder: NodeBuilder): Node {
    if (isNormalPreBuilder(builder)) {
      return vec3(0, 0, 0);
    }
    if (getAovMode() !== 'beauty') {
      const aovVar = vec3(0).toVar('ftdAovRgb') as Node<'vec3'> & {
        assign(v: Node<'vec3'>): void;
      };
      this.aovRgbByBuilder.set(builder, aovVar);
    }
    return super.setupLighting(builder);
  }

  override setupOutput(builder: NodeBuilder, outputNode: Node): Node {
    if (isNormalPreBuilder(builder)) {
      return super.setupOutput(builder, outputNode);
    }
    const aov = getAovMode();
    if (aov !== 'beauty') {
      const alpha = (outputNode as Node<'vec4'>).a;
      if (aov === 'albedo') {
        return super.setupOutput(builder, vec4(diffuseColor.rgb, alpha));
      }
      if (aov === 'normal') {
        return super.setupOutput(builder, vec4(normalWorld.mul(0.5).add(0.5), alpha));
      }
      if (aov === 'roughness') {
        return super.setupOutput(builder, vec4(vec3(roughness), alpha));
      }
      const captured = this.aovRgbByBuilder.get(builder);
      if (captured !== undefined) {
        return super.setupOutput(builder, vec4(captured, alpha));
      }
      return super.setupOutput(builder, outputNode);
    }
    if (this.preFogOutput === null) {
      return super.setupOutput(builder, outputNode);
    }
    const lit = vec4(0).toVar();
    lit.assign(outputNode);
    return super.setupOutput(builder, this.preFogOutput(lit));
  }
}
