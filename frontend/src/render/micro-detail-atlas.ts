// Page-owned seamless detail textures and triplanar TSL sampling.
import * as THREE from 'three';
import { abs, max, normalize, pow, vec3 } from 'three/tsl';
import type { Node, TextureNode } from 'three/webgpu';
import {
  bakeBattleDetails,
  bakeClouds,
  bakeColdMist,
  CLOUD_ATLAS_SIZE,
  MIST_ATLAS_SIZE,
} from './battle-detail-data';
import { runBake } from './run-bake';
import { bakeIndustrialDetail, bakeTerrainDetail, MICRO_DETAIL_SIZE } from './micro-detail-data';

export function createMicroDetailTexture(data: Uint8Array, anisotropy = 4): THREE.DataTexture {
  return createDetailTexture(data, MICRO_DETAIL_SIZE, anisotropy);
}

function createDetailTexture(data: Uint8Array, size: number, anisotropy: number, mipmaps = true) {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.generateMipmaps = mipmaps;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

let cachedIndustrialTexture: THREE.DataTexture | null = null;
let cachedTerrainTexture: THREE.DataTexture | null = null;
let cachedCloudAtlas: THREE.DataTexture | null = null;
let cachedColdMistAtlas: THREE.DataTexture | null = null;
let baked: ReturnType<typeof bakeBattleDetails> | undefined;
let pending: Promise<void> | undefined;

// Prepare bytes alongside the first map. Keep texture creation lazy so the
// software path skips unused samplers and standalone materials still work.
export function prepareBattleDetails(): Promise<void> {
  pending ??= runBake(
    () => new Worker(new URL('./battle-detail-worker.ts', import.meta.url), { type: 'module' }),
    null,
    bakeBattleDetails,
  ).then((data) => {
    baked = data;
  });
  return pending;
}

export function getCloudNoiseAtlasTexture(): THREE.DataTexture {
  cachedCloudAtlas ??= createDetailTexture(baked?.clouds ?? bakeClouds(), CLOUD_ATLAS_SIZE, 8);
  return cachedCloudAtlas;
}

export function getColdMistAtlasTexture(): THREE.DataTexture {
  cachedColdMistAtlas ??= createDetailTexture(
    baked?.mist ?? bakeColdMist(),
    MIST_ATLAS_SIZE,
    1,
    false,
  );
  return cachedColdMistAtlas;
}

export function getIndustrialMicroDetailTexture(): THREE.DataTexture {
  cachedIndustrialTexture ??= createMicroDetailTexture(baked?.industrial ?? bakeIndustrialDetail());
  return cachedIndustrialTexture;
}

export function getTerrainMicroDetailTexture(): THREE.DataTexture {
  cachedTerrainTexture ??= createMicroDetailTexture(bakeTerrainDetail());
  return cachedTerrainTexture;
}

export interface TriplanarPlaneSamples {
  readonly sx: Node<'vec4'>;
  readonly sy: Node<'vec4'>;
  readonly sz: Node<'vec4'>;
}

export interface TriplanarMicroDetailSample {
  readonly normalOffset: Node<'vec3'>;
  readonly roughnessDelta: Node<'float'>;
  readonly strata: Node<'float'>;
}

/**
 * Samples the 3 axis-aligned world planes (ZY, XZ, XY) of a micro-detail RGBA
 * atlas once via `.toVar()` in uniform control flow so pre-normal and post-normal
 * PBR stages can reuse the exact 3 texture taps without re-sampling.
 */
export function sampleTriplanarPlanes(
  texNode: TextureNode,
  pos3: Node<'vec3'>,
  scale: Node<'float'> | number,
): TriplanarPlaneSamples {
  const scaledPos = pos3.mul(scale).toVar();
  const uvX = scaledPos.zy.toVar();
  const uvY = scaledPos.xz.toVar();
  const uvZ = scaledPos.xy.toVar();

  return {
    sx: texNode.sample(uvX).toVar(),
    sy: texNode.sample(uvY).toVar(),
    sz: texNode.sample(uvZ).toVar(),
  };
}

export function resolveTriplanarMicroDetail(
  planes: TriplanarPlaneSamples,
  norm3: Node<'vec3'>,
): TriplanarMicroDetailSample {
  const { sx, sy, sz } = planes;
  const absN = abs(normalize(norm3));
  const wRaw = pow(max(absN.sub(0.2), vec3(0.001)), vec3(3.0));
  const wSum = max(wRaw.x.add(wRaw.y).add(wRaw.z), 1e-4);
  const w = wRaw.div(wSum).toVar();

  const nx = sx.xy.mul(2).sub(1);
  const ny = sy.xy.mul(2).sub(1);
  const nz = sz.xy.mul(2).sub(1);

  const dx = vec3(0, nx.y, nx.x);
  const dy = vec3(ny.x, 0, ny.y);
  const dz = vec3(nz.x, nz.y, 0);

  const normalOffset = dx.mul(w.x).add(dy.mul(w.y)).add(dz.mul(w.z)).toVar();
  const roughnessAvg = sx.z.mul(w.x).add(sy.z.mul(w.y)).add(sz.z.mul(w.z));
  const roughnessDelta = roughnessAvg.sub(0.5).toVar();
  const strata = sx.w.mul(w.x).add(sy.w.mul(w.y)).add(sz.w.mul(w.z)).toVar();

  return { normalOffset, roughnessDelta, strata };
}

/**
 * Samples a micro-detail RGBA atlas via triplanar box projection in uniform
 * control flow. Materializes weights and plane samples via `.toVar()` so
 * callers stay compliant with WGSL derivative / texture-sampling rules.
 */
export function sampleTriplanarMicroDetail(
  texNode: TextureNode,
  pos3: Node<'vec3'>,
  norm3: Node<'vec3'>,
  scale: Node<'float'> | number,
): TriplanarMicroDetailSample {
  return resolveTriplanarMicroDetail(sampleTriplanarPlanes(texNode, pos3, scale), norm3);
}
