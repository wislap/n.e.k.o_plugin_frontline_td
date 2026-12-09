// Shared TSL shader nodes and NodeMaterial helpers for terrain, roads,
// scatter props, and slot-tinted instanced PBR materials.
import * as THREE from 'three';
import {
  cameraPosition,
  clamp,
  diffuseColor,
  dot,
  float,
  floor,
  fract,
  Fn,
  length,
  materialColor,
  materialOpacity,
  max,
  mix,
  normalView,
  normalWorld,
  normalize,
  output,
  positionWorld,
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
import { getAovMode } from './lookdev/aov-debug';
import {
  evalAnalyticalHeightFog,
  evalGroundCloudShadow,
  evalPhysicalSkyRadiance,
} from './theme/atmosphere';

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

/** Sine-free deterministic 2D hash -> [0, 1) (safe across ANGLE/D3D11 WebGL2 and WebGPU). */
export const ftdHash = Fn(([p]: [Node<'vec2'>]): Node<'float'> => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar('hP3');
  p3.addAssign(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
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
// Dual-mode vision lives in the DataTexture RGBA channels (R = 4-pass and
// G = 2-pass binomial-smoothed explored/visible for organic 3D cloud-shadow
// penumbra, B/A = crisp binary explored/visible for single-cell ADR 0069 2D tactical).
// Smooth 9-tap circular sampling blends unexplored -> seen -> visible via
// natural illumination dimming in 3D, with far aerial perspective (105..332m)
// fading distant hills cleanly into the blue-white sky horizon.
const FOG_BLUR_SPECTATE = 0.85;
const FOG_BLUR_TACTICAL = 0.42;
const FOG_KERNEL_CENTER = 0.28;
const FOG_KERNEL_AXIAL = 0.11;
const FOG_KERNEL_DIAG = 0.07;
const FOG_DIAG_OFFSET = 0.70710678;
const FOG_MASK_LO = 0.2;
const FOG_MASK_HI = 0.8;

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
  uFtdFogColor: UniformNode<'color'>;
  uFtdFogHaze: UniformNode<'color'>;
  uFtdFogMieHaze: UniformNode<'color'>;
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
    uFtdFogColor: uniform(new THREE.Color('#384b62')),
    uFtdFogHaze: uniform(new THREE.Color('#e6f0fa')),
    uFtdFogMieHaze: uniform(new THREE.Color('#f5f2e8')),
    uFtdFogHazeAmt: uniform(1),
    uFtdFogExtraDist: uniform(0),
    uFtdFogFocusDist: uniform(26),
    uFtdFogBlend: uniform(0),
    uFtdFogHeightBase: uniform(0),
    uFtdSunDir: uniform(new THREE.Vector3(-0.58, 0.54, -0.44).normalize()),
    uFtdTime: uniform(60),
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

      // 9-tap circular isotropy kernel reading R/G (smoothed) and B/A (binary crisp) at LOD 0.
      const s0 = fog.uFtdFogMap.node.sample(sampleUv).level(lod0);
      const sPx = fog.uFtdFogMap.node.sample(sampleUv.add(vec2(o.x, 0))).level(lod0);
      const sNx = fog.uFtdFogMap.node.sample(sampleUv.sub(vec2(o.x, 0))).level(lod0);
      const sPy = fog.uFtdFogMap.node.sample(sampleUv.add(vec2(0, o.y))).level(lod0);
      const sNy = fog.uFtdFogMap.node.sample(sampleUv.sub(vec2(0, o.y))).level(lod0);
      const sPP = fog.uFtdFogMap.node.sample(sampleUv.add(d)).level(lod0);
      const sPN = fog.uFtdFogMap.node.sample(sampleUv.add(vec2(d.x, d.y.negate()))).level(lod0);
      const sNP = fog.uFtdFogMap.node.sample(sampleUv.add(vec2(d.x.negate(), d.y))).level(lod0);
      const sNN = fog.uFtdFogMap.node.sample(sampleUv.sub(d)).level(lod0);

      const rawRGBA = s0
        .mul(FOG_KERNEL_CENTER)
        .add(sPx.add(sNx).add(sPy).add(sNy).mul(FOG_KERNEL_AXIAL))
        .add(sPP.add(sPN).add(sNP).add(sNN).mul(FOG_KERNEL_DIAG));

      const modeRG = mix(rawRGBA.xy, rawRGBA.zw, fog.uFtdFogBlend);
      const outVec = max(vec2(0).sub(worldXZ), max(worldXZ.sub(fog.uFtdFogMapSize), vec2(0)));
      const outDist = length(outVec);
      // Preserve explored border continuity past the map rect until oobSunlit has blended
      // ground into daylight (avoiding a dark unexplored moat along river mouths/coastlines),
      // while 2D tactical still clips sharply at 1m outside the map.
      const oobRgFade3d = smoothstep(float(18.0), float(30.0), outDist);
      const oobRgFadeTac = smoothstep(float(0.0), float(1.0), outDist);
      const rg = mix(modeRG, vec2(0, 0), mix(oobRgFade3d, oobRgFadeTac, fog.uFtdFogBlend));

      const expMask = smoothstep(FOG_MASK_LO, FOG_MASK_HI, rg.x);
      const visMask = smoothstep(FOG_MASK_LO, FOG_MASK_HI, rg.y);

      const sunDir = normalize(fog.uFtdSunDir);
      const cloudSun = evalGroundCloudShadow(worldXZ, sunDir, fog.uFtdTime);
      const cloudTint = mix(vec3(0.88, 0.93, 1.01), vec3(1.04, 1.02, 0.97), cloudSun);
      const sunlitColor = mix(color, color.mul(cloudTint), float(1.0).sub(fog.uFtdFogBlend));

      const luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
      const seenDesat = mix(float(0.16), float(0.36), fog.uFtdFogBlend);
      const seenDim = mix(float(0.88), float(0.66), fog.uFtdFogBlend);
      const seenTint = mix(float(0.08), float(0.2), fog.uFtdFogBlend);
      const seenCol = mix(
        mix(color, vec3(luma), seenDesat).mul(seenDim),
        fog.uFtdFogColor,
        seenTint,
      );
      const afterSeen = mix(seenCol, sunlitColor, visMask);

      // Unexplored land in 3D uses uniform cool-slate overcast shading under the sculpted 3D
      // cloud-sea canopy (concealing terrain silhouettes through airy valleys); 2D tactical keeps crisp dark slate.
      const unexpDesat = mix(float(0.88), float(0.66), fog.uFtdFogBlend);
      const unexpDim = mix(float(0.52), float(0.4), fog.uFtdFogBlend);
      const unexpTintMix = mix(float(0.84), float(0.86), fog.uFtdFogBlend);
      const unexpTerrain = mix(color, vec3(luma), unexpDesat).mul(unexpDim);
      const unexpTarget = mix(unexpTerrain, fog.uFtdFogColor, unexpTintMix);
      const afterMapFow = mix(unexpTarget, afterSeen, expMask);
      const oobSunlit = smoothstep(float(0.0), float(18.0), outDist).mul(
        float(1).sub(fog.uFtdFogBlend),
      );
      const afterFow = mix(afterMapFow, sunlitColor, oobSunlit);

      // Closed-form analytical exponential height fog whose in-scattering matches ThemeBackground.
      const effDist = max(0, vDist.sub(fog.uFtdFogExtraDist));
      const viewDir = normalize(worldPos.sub(cameraPosition));
      const horizonViewDir = normalize(vec3(viewDir.x, max(viewDir.y, float(0.012)), viewDir.z));
      const physHazeCol = evalPhysicalSkyRadiance(horizonViewDir, sunDir, float(0.0));
      const aerialFrac = evalAnalyticalHeightFog(
        cameraPosition.y,
        worldPos.y,
        fog.uFtdFogHeightBase,
        effDist,
        fog.uFtdFogFocusDist,
        outDist,
      ).mul(fog.uFtdFogHazeAmt);
      const finalRgb = mix(afterFow, physHazeCol, aerialFrac);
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
