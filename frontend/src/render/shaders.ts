// Shared TSL shader nodes and NodeMaterial helpers for terrain, roads,
// scatter props, and slot-tinted instanced PBR materials.
import * as THREE from 'three';
import {
  abs,
  cameraPosition,
  diffuseColor,
  dot,
  float,
  floor,
  fract,
  fwidth,
  Fn,
  length,
  materialColor,
  materialOpacity,
  max,
  min,
  mix,
  output,
  positionWorld,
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

/**
 * Anti-aliased cell-boundary line factor for world-space XZ coordinates:
 * ~1 on cell borders, 0 inside cells. `p` is in cells (scale before
 * calling for coarser grids).
 *
 * WGSL rule: evaluate outside any fragment-varying `If()` branches so
 * `fwidth(p)` stays in uniform control flow.
 */
export const ftdGridLine = Fn(([p]: [Node<'vec2'>]): Node<'float'> => {
  const c = abs(fract(p.sub(0.5)).sub(0.5)).div(max(fwidth(p), vec2(1e-4)));
  return float(1).sub(min(min(c.x, c.y), 1));
});

// ── Fog of war ─────────────────────────────────────────────────────
// Per-observer vision lives in the DataTexture green channel (0 unexplored
// 0.85, 1 explored 0.45, 2 visible 0), blurred 5-tap with mode-adaptive
// radius (0.80 texel in 3D spectate, tight 0.42 texel in 2D tactical to
// honor single-cell ADR 0069 placement). Explored gray fog and unexplored
// fog use decoupled targets: explored cells dim cleanly without near-field
// horizon haze washout, while unexplored cells blend from original color
// toward horizon-hazed fog in spectate and deep slate (#141918) in tactical.
const FOG_BLUR_SPECTATE = 0.8;
const FOG_BLUR_TACTICAL = 0.42;
const FOG_BLUR_CENTER = 0.44;
const FOG_BLUR_TAP = 0.14;
const FOG_OOB_FADE = 2.5;
const FOG_OOB_ALPHA = 0.85;
const FOG_SEEN_LO = 0.06;
const FOG_SEEN_HI = 0.42;
const FOG_UNEXP_LO = 0.55;
const FOG_UNEXP_HI = 0.82;
const FOG_SEEN_DIM_SPECTATE = 0.68;
const FOG_SEEN_DIM_TACTICAL = 0.48;
const FOG_SEEN_DESAT = 0.24;
const FOG_SEEN_FOG_MIX = 0.22;
const FOG_UNEXP_MIX_SPECTATE = 0.6;
const FOG_UNEXP_MIX_TACTICAL = 0.88;
const FOG_HAZE_START = 35;
const FOG_HAZE_END = 110;
const FOG_HAZE_MIX = 0.65;

const EMPTY_FOG_TEX = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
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
  uFtdFogHazeAmt: UniformNode<'float'>;
  uFtdFogExtraDist: UniformNode<'float'>;
}

export function createFogUniforms(): FogUniforms {
  return {
    uFtdFogMap: createDataTextureSlot(EMPTY_FOG_TEX),
    uFtdFogTexel: uniform(new THREE.Vector2(1, 1)),
    uFtdFogMapSize: uniform(new THREE.Vector2(1, 1)),
    uFtdFogColor: uniform(new THREE.Color('#3d453a')),
    uFtdFogHaze: uniform(new THREE.Color('#3d453a')),
    uFtdFogHazeAmt: uniform(1),
    uFtdFogExtraDist: uniform(0),
  };
}

function buildFogApplyFn(fog: FogUniforms) {
  return Fn(
    ([color, worldXZ, vDist]: [Node<'vec3'>, Node<'vec2'>, Node<'float'>]): Node<'vec3'> => {
      const sampleUv = worldXZ.div(fog.uFtdFogMapSize);
      const blurR = mix(FOG_BLUR_TACTICAL, FOG_BLUR_SPECTATE, fog.uFtdFogHazeAmt);
      const o = fog.uFtdFogTexel.mul(blurR);

      const s0 = fog.uFtdFogMap.node.sample(sampleUv).g;
      const sPx = fog.uFtdFogMap.node.sample(sampleUv.add(vec2(o.x, 0))).g;
      const sNx = fog.uFtdFogMap.node.sample(sampleUv.sub(vec2(o.x, 0))).g;
      const sPy = fog.uFtdFogMap.node.sample(sampleUv.add(vec2(0, o.y))).g;
      const sNy = fog.uFtdFogMap.node.sample(sampleUv.sub(vec2(0, o.y))).g;
      const rawA = s0.mul(FOG_BLUR_CENTER).add(sPx.add(sNx).add(sPy).add(sNy).mul(FOG_BLUR_TAP));

      const outVec = max(vec2(0).sub(worldXZ), max(worldXZ.sub(fog.uFtdFogMapSize), vec2(0)));
      const outDist = length(outVec);
      const a = mix(rawA, FOG_OOB_ALPHA, smoothstep(0, FOG_OOB_FADE, outDist));
      const fogSeen = smoothstep(FOG_SEEN_LO, FOG_SEEN_HI, a);
      const fogUnexp = smoothstep(FOG_UNEXP_LO, FOG_UNEXP_HI, a);

      const effSeenDim = mix(FOG_SEEN_DIM_TACTICAL, FOG_SEEN_DIM_SPECTATE, fog.uFtdFogHazeAmt);
      const luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
      const seenBase = mix(color, vec3(luma), FOG_SEEN_DESAT).mul(effSeenDim);
      const c1 = mix(color, mix(seenBase, fog.uFtdFogColor, FOG_SEEN_FOG_MIX), fogSeen);

      const effDist = max(0, vDist.sub(fog.uFtdFogExtraDist));
      const hz = smoothstep(FOG_HAZE_START, FOG_HAZE_END, effDist).mul(fog.uFtdFogHazeAmt);
      const unexpCol = mix(fog.uFtdFogColor, fog.uFtdFogHaze, hz.mul(FOG_HAZE_MIX));
      const unexpAlpha = mix(FOG_UNEXP_MIX_TACTICAL, FOG_UNEXP_MIX_SPECTATE, fog.uFtdFogHazeAmt);
      const unexpTarget = mix(color, unexpCol, unexpAlpha);
      return mix(c1, unexpTarget, fogUnexp);
    },
  );
}

type FogApplyFn = ReturnType<typeof buildFogApplyFn>;
const fogApplyCache = new WeakMap<FogUniforms, FogApplyFn>();

/**
 * Branchless fog-of-war + horizon-haze blend in Linear working space.
 * Safe in any control flow and designed to run after `scene.fog` (`outputNode`).
 */
function ftdFogApply(
  color: Node<'vec3'>,
  worldXZ: Node<'vec2'>,
  vDist: Node<'float'>,
  fog: FogUniforms,
): Node<'vec3'> {
  let fn = fogApplyCache.get(fog);
  if (fn === undefined) {
    fn = buildFogApplyFn(fog);
    fogApplyCache.set(fog, fn);
  }
  return fn(color, worldXZ, vDist);
}

/**
 * Applies fog-of-war to any `NodeMaterial` after `setupFog` via `outputNode`,
 * chaining any prior `outputNode` passed in or already assigned on the material.
 * Camera distance is evaluated per vertex (`toVarying`) so haze falloff matches
 * the legacy vertex-interpolated fog behavior.
 */
export function applyFtdFog(
  material: NodeMaterial,
  fog: FogUniforms,
  baseOutput?: Node<'vec4'>,
): void {
  const existingOutput = material.outputNode as Node<'vec4'> | null;
  const prevOut = baseOutput ?? existingOutput ?? output;
  const fogDist = positionWorld.distance(cameraPosition).toVarying('vFtdFogDist');
  material.outputNode = vec4(ftdFogApply(prevOut.rgb, positionWorld.xz, fogDist, fog), prevOut.a);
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
