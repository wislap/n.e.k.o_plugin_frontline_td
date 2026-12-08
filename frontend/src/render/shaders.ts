// Shared TSL shader nodes and NodeMaterial helpers for terrain, roads,
// scatter props, and slot-tinted instanced PBR materials.
import * as THREE from 'three';
import {
  cameraPosition,
  diffuseColor,
  dot,
  exp,
  float,
  floor,
  fract,
  Fn,
  length,
  materialColor,
  materialOpacity,
  max,
  mix,
  normalize,
  output,
  positionWorld,
  pow,
  sin,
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

/** Deterministic 2D hash → [0, 1). Named WGSL function via setLayout to avoid inlining bloat. */
const ftdHash = Fn(([p]: [Node<'vec2'>]): Node<'float'> => {
  return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
}).setLayout({
  name: 'ftdHash',
  type: 'float',
  inputs: [{ name: 'p', type: 'vec2' }],
});

/** Bilinear 2D value noise built on `ftdHash`. Named WGSL function via setLayout. */
export const ftdValueNoise = Fn(([p]: [Node<'vec2'>]): Node<'float'> => {
  const i = floor(p);
  const fRaw = fract(p);
  const f = fRaw.mul(fRaw).mul(float(3).sub(fRaw.mul(2)));
  const a = mix(ftdHash(i), ftdHash(i.add(vec2(1, 0))), f.x);
  const b = mix(ftdHash(i.add(vec2(0, 1))), ftdHash(i.add(vec2(1, 1))), f.x);
  return mix(a, b, f.y);
}).setLayout({
  name: 'ftdValueNoise',
  type: 'float',
  inputs: [{ name: 'p', type: 'vec2' }],
});

// ── Fog of war & Rayleigh atmosphere ───────────────────────────────
// Dual-channel vision lives in the DataTexture R/G channels (R = explored
// [0/1], G = visible [0/1]), smoothed with a 9-tap circular isotropy kernel
// whose blur radius adapts between 3D spectate (0.80 texel) and 2D tactical
// (0.42 texel to honor single-cell ADR 0069 placement). Monotonic blending
// transitions unexplored -> seen -> visible without dark boundary rings,
// followed by a single world-height + distance Rayleigh atmosphere pass.
const FOG_BLUR_SPECTATE = 0.8;
const FOG_BLUR_TACTICAL = 0.42;
const FOG_KERNEL_CENTER = 0.28;
const FOG_KERNEL_AXIAL = 0.11;
const FOG_KERNEL_DIAG = 0.07;
const FOG_DIAG_OFFSET = 0.70710678;
const FOG_OOB_FADE_START = 0.15;
const FOG_OOB_FADE = 1.0;
const FOG_MASK_LO = 0.18;
const FOG_MASK_HI = 0.82;
const FOG_SEEN_DESAT = 0.32;
const FOG_SEEN_DIM = 0.7;
const FOG_SEEN_FOG_MIX = 0.18;
const FOG_UNEXP_TERRAIN_DESAT = 0.28;
const FOG_UNEXP_TERRAIN_DIM = 0.72;
const FOG_UNEXP_ALPHA_SPECTATE = 0.48;
const FOG_UNEXP_ALPHA_TACTICAL = 0.86;
const FOG_HAZE_START = 56;
const FOG_HAZE_END = 180;
const FOG_RAYLEIGH_HEIGHT_DECAY = 0.38;

const EMPTY_FOG_TEX = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 0, 255]), 1, 1);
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
  uFtdFogColor: UniformNode<'color'>;
  uFtdFogHaze: UniformNode<'color'>;
  uFtdFogMieHaze: UniformNode<'color'>;
  uFtdFogHazeAmt: UniformNode<'float'>;
  uFtdFogExtraDist: UniformNode<'float'>;
  uFtdFogBlend: UniformNode<'float'>;
  uFtdFogHeightBase: UniformNode<'float'>;
  uFtdSunDir: UniformNode<'vec3'>;
}

export function createFogUniforms(): FogUniforms {
  return {
    uFtdFogMap: createDataTextureSlot(EMPTY_FOG_TEX),
    uFtdFogTexel: uniform(new THREE.Vector2(1, 1)),
    uFtdFogMapSize: uniform(new THREE.Vector2(1, 1)),
    uFtdFogColor: uniform(new THREE.Color('#3b4d4e')),
    uFtdFogHaze: uniform(new THREE.Color('#d6e6ec')),
    uFtdFogMieHaze: uniform(new THREE.Color('#f2eee2')),
    uFtdFogHazeAmt: uniform(1),
    uFtdFogExtraDist: uniform(0),
    uFtdFogBlend: uniform(0),
    uFtdFogHeightBase: uniform(0),
    uFtdSunDir: uniform(new THREE.Vector3(-0.56, 0.66, -0.42).normalize()),
  };
}

function buildFogApplyFn(fog: FogUniforms) {
  return Fn(
    ([color, worldPos, vDist]: [Node<'vec3'>, Node<'vec3'>, Node<'float'>]): Node<'vec4'> => {
      const worldXZ = worldPos.xz;
      const sampleUv = worldXZ.div(fog.uFtdFogMapSize);
      const blurR = mix(FOG_BLUR_SPECTATE, FOG_BLUR_TACTICAL, fog.uFtdFogBlend);
      const o = fog.uFtdFogTexel.mul(blurR);
      const d = o.mul(FOG_DIAG_OFFSET);
      const lod0 = float(0);

      // 9-tap circular isotropy kernel reading R (explored) and G (visible) at LOD 0.
      const s0 = fog.uFtdFogMap.node.sample(sampleUv).level(lod0).xy;
      const sPx = fog.uFtdFogMap.node.sample(sampleUv.add(vec2(o.x, 0))).level(lod0).xy;
      const sNx = fog.uFtdFogMap.node.sample(sampleUv.sub(vec2(o.x, 0))).level(lod0).xy;
      const sPy = fog.uFtdFogMap.node.sample(sampleUv.add(vec2(0, o.y))).level(lod0).xy;
      const sNy = fog.uFtdFogMap.node.sample(sampleUv.sub(vec2(0, o.y))).level(lod0).xy;
      const sPP = fog.uFtdFogMap.node.sample(sampleUv.add(d)).level(lod0).xy;
      const sPN = fog.uFtdFogMap.node.sample(sampleUv.add(vec2(d.x, d.y.negate()))).level(lod0).xy;
      const sNP = fog.uFtdFogMap.node.sample(sampleUv.add(vec2(d.x.negate(), d.y))).level(lod0).xy;
      const sNN = fog.uFtdFogMap.node.sample(sampleUv.sub(d)).level(lod0).xy;

      const rawRG = s0
        .mul(FOG_KERNEL_CENTER)
        .add(sPx.add(sNx).add(sPy).add(sNy).mul(FOG_KERNEL_AXIAL))
        .add(sPP.add(sPN).add(sNP).add(sNN).mul(FOG_KERNEL_DIAG));

      const outVec = max(vec2(0).sub(worldXZ), max(worldXZ.sub(fog.uFtdFogMapSize), vec2(0)));
      const outDist = length(outVec);
      const rg = mix(rawRG, vec2(0, 0), smoothstep(FOG_OOB_FADE_START, FOG_OOB_FADE, outDist));

      const expMask = smoothstep(FOG_MASK_LO, FOG_MASK_HI, rg.x);
      const visMask = smoothstep(FOG_MASK_LO, FOG_MASK_HI, rg.y);

      const luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
      const seenCol = mix(
        mix(color, vec3(luma), FOG_SEEN_DESAT).mul(FOG_SEEN_DIM),
        fog.uFtdFogColor,
        FOG_SEEN_FOG_MIX,
      );
      const afterSeen = mix(seenCol, color, visMask);

      // Translucent atmospheric veil over continuous lit 3D terrain so cliffs,
      // ramps, and outskirts hills continue naturally into the bright horizon.
      const unexpTerrain = mix(color, vec3(luma), FOG_UNEXP_TERRAIN_DESAT).mul(
        FOG_UNEXP_TERRAIN_DIM,
      );
      const unexpAlpha = mix(
        float(FOG_UNEXP_ALPHA_SPECTATE),
        float(FOG_UNEXP_ALPHA_TACTICAL),
        fog.uFtdFogBlend,
      );
      const unexpTarget = mix(unexpTerrain, fog.uFtdFogColor, unexpAlpha);
      const afterFow = mix(unexpTarget, afterSeen, expMask);

      // Continuous height-weighted daylight aerial perspective across both explored
      // and unexplored distant hills beyond the crisp playfield band (>= 52m).
      const effDist = max(0, vDist.sub(fog.uFtdFogExtraDist));
      const heightFactor = exp(
        max(0, worldPos.y.sub(fog.uFtdFogHeightBase)).mul(-FOG_RAYLEIGH_HEIGHT_DECAY),
      );
      const heightWeight = float(0.5).add(heightFactor.mul(0.5));
      const viewDir = normalize(worldPos.sub(cameraPosition));
      const sunAlign = max(dot(viewDir, fog.uFtdSunDir), 0.0);
      const anisoHaze = mix(fog.uFtdFogHaze, fog.uFtdFogMieHaze, pow(sunAlign, 6.0).mul(0.35));
      const distFog = smoothstep(FOG_HAZE_START, FOG_HAZE_END, effDist)
        .mul(heightWeight)
        .mul(fog.uFtdFogHazeAmt)
        .mul(mix(float(0.76), float(0.58), expMask));
      const finalRgb = mix(afterFow, anisoHaze, distFog);
      return vec4(finalRgb, expMask);
    },
  );
}

type FogApplyFn = ReturnType<typeof buildFogApplyFn>;
const fogApplyCache = new WeakMap<FogUniforms, FogApplyFn>();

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
): Node<'vec4'> {
  let fn = fogApplyCache.get(fog);
  if (fn === undefined) {
    fn = buildFogApplyFn(fog);
    fogApplyCache.set(fog, fn);
  }
  return fn(color, worldPos, vDist);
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
): void {
  const existingOutput = material.outputNode as Node<'vec4'> | null;
  const baseVar = (baseOutput ?? existingOutput ?? output).toVar('vFtdPreFogOut');
  const fogDist = positionWorld.distance(cameraPosition);
  const fogged = ftdFogApply(baseVar.rgb, positionWorld, fogDist, fog).toVar('vFtdFoggedOut');
  const outAlpha = material.transparent ? baseVar.a : fogged.a;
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
 */
export class FtdStandardNodeMaterial extends MeshStandardNodeMaterial {
  static override get type(): string {
    return 'FtdStandardNodeMaterial';
  }

  preFogOutput: ((litOutput: Node<'vec4'>) => Node<'vec4'>) | null;
  readonly cacheKeyTag: string;
  skipAutoInstanceColor: boolean;
  slotColorNode: Node<'vec3'> | Node<'vec4'> | Node<'color'> | null;
  slotOpacityNode: Node<'float'> | null;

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
    return `${super.customProgramCacheKey()}|preFog:${this.preFogOutput !== null ? 1 : 0}|skipIC:${this.skipAutoInstanceColor ? 1 : 0}|tag:${this.cacheKeyTag}|sc:${slotColorKey}|so:${slotOpacityKey}`;
  }

  override setupDiffuseColor(builder: NodeBuilder): void {
    if (!this.skipAutoInstanceColor) {
      super.setupDiffuseColor(builder);
      return;
    }
    const baseColor = this.slotColorNode ?? materialColor;
    diffuseColor.assign(baseColor);
    const alphaNode = this.slotOpacityNode ?? materialOpacity;
    diffuseColor.a.assign(diffuseColor.a.mul(alphaNode));
  }

  override setupOutput(builder: NodeBuilder, outputNode: Node): Node {
    if (this.preFogOutput === null) {
      return super.setupOutput(builder, outputNode);
    }
    const lit = vec4(0).toVar();
    lit.assign(outputNode);
    return super.setupOutput(builder, this.preFogOutput(lit));
  }
}
