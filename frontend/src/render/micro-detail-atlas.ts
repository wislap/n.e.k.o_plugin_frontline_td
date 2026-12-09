// Deterministic seamless procedural 256x256 RGBA micro-detail atlases and
// triplanar TSL sampler for industrial structures/units and natural terrain.
import * as THREE from 'three';
import { abs, max, normalize, pow, vec3 } from 'three/tsl';
import type { Node, TextureNode } from 'three/webgpu';

export const MICRO_DETAIL_SIZE = 256;

function hash2DPeriodic(ix: number, iy: number, period: number, seed: number): number {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let h = (wx * 374761393 + wy * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function periodicValueNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2DPeriodic(ix, iy, period, seed);
  const b = hash2DPeriodic(ix + 1, iy, period, seed);
  const c = hash2DPeriodic(ix, iy + 1, period, seed);
  const d = hash2DPeriodic(ix + 1, iy + 1, period, seed);
  return a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function buildNormalAtlasTexture(
  size: number,
  heightField: Float32Array,
  roughField: Float32Array,
  alphaField: Float32Array,
  slopeStrength: number,
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const mask = size - 1;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1) & mask;
    const yp = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const idx = y * size + x;
      const dhdx = ((heightField[y * size + xp] ?? 0) - (heightField[y * size + xm] ?? 0)) * 0.5;
      const dhdy = ((heightField[yp * size + x] ?? 0) - (heightField[ym * size + x] ?? 0)) * 0.5;
      const nx = -dhdx * slopeStrength;
      const ny = -dhdy * slopeStrength;
      const invLen = 1 / Math.hypot(nx, ny, 1);

      const base = idx * 4;
      data[base] = clampByte((nx * invLen * 0.5 + 0.5) * 255);
      data[base + 1] = clampByte((ny * invLen * 0.5 + 0.5) * 255);
      data[base + 2] = clampByte((roughField[idx] ?? 0.5) * 255);
      data[base + 3] = clampByte((alphaField[idx] ?? 0.5) * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createIndustrialAtlas(): THREE.DataTexture {
  const size = MICRO_DETAIL_SIZE;
  const count = size * size;
  const heightField = new Float32Array(count);
  const roughField = new Float32Array(count);
  const grainField = new Float32Array(count);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Anisotropic fine brushed machining + isotropic bead-blast grain.
      const brushLo = periodicValueNoise(u * 0.25, v * 2.0, 16, 11);
      const brushHi = periodicValueNoise(u * 0.5, v * 4.0, 32, 23);
      const bead = periodicValueNoise(u, v, 64, 37);
      const micro = periodicValueNoise(u, v, 128, 53);

      const h = brushLo * 0.34 + brushHi * 0.26 + bead * 0.24 + micro * 0.16;
      const idx = y * size + x;
      heightField[idx] = h;
      roughField[idx] = 0.5 + (micro - 0.5) * 0.45 + (bead - 0.5) * 0.35;
      grainField[idx] = micro * 0.6 + bead * 0.4;
    }
  }

  return buildNormalAtlasTexture(size, heightField, roughField, grainField, 3.2);
}

function createTerrainAtlas(): THREE.DataTexture {
  const size = MICRO_DETAIL_SIZE;
  const count = size * size;
  const heightField = new Float32Array(count);
  const roughField = new Float32Array(count);
  const strataField = new Float32Array(count);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Sedimentary horizontal rock strata warped by multi-octave soil/gravel noise.
      const warp =
        (periodicValueNoise(u, v, 8, 71) - 0.5) * 0.08 +
        (periodicValueNoise(u, v, 16, 83) - 0.5) * 0.035;
      const strataPhase = ((v + warp) * 6.0) % 1;
      const strataWave = 0.5 + 0.5 * Math.sin(strataPhase * Math.PI * 2);
      const strataBand = strataWave * strataWave;

      const soilCoarse = periodicValueNoise(u, v, 16, 97);
      const soilMid = periodicValueNoise(u, v, 32, 109);
      const gravel = periodicValueNoise(u, v, 64, 127);
      const grit = periodicValueNoise(u, v, 128, 149);

      const h = strataBand * 0.35 + soilCoarse * 0.25 + soilMid * 0.2 + gravel * 0.12 + grit * 0.08;
      const idx = y * size + x;
      heightField[idx] = h;
      roughField[idx] = 0.5 + (gravel - 0.5) * 0.42 + (grit - 0.5) * 0.28;
      strataField[idx] = strataBand * 0.72 + soilMid * 0.28;
    }
  }

  return buildNormalAtlasTexture(size, heightField, roughField, strataField, 4.4);
}

let cachedIndustrialTexture: THREE.DataTexture | null = null;
let cachedTerrainTexture: THREE.DataTexture | null = null;
let cachedWaterWaveTexture: THREE.DataTexture | null = null;

// Multi-directional periodic wave trains (integer cycles per tile in U/V so tiling is exact,
// spanning varied azimuths so grazing-angle ocean views never show horizontal stripe banding).
const WAVE_TRAINS: ReadonlyArray<readonly [number, number, number, number]> = [
  [2, 1, 0.24, 0.4],
  [-1, 2, 0.21, 1.7],
  [3, -2, 0.16, 2.9],
  [2, 3, 0.14, 4.1],
  [-4, 3, 0.1, 0.8],
  [5, 2, 0.08, 3.6],
  [-3, -5, 0.07, 5.2],
  [6, -4, 0.055, 1.3],
];

function createWaterWaveAtlas(): THREE.DataTexture {
  const size = MICRO_DETAIL_SIZE;
  const count = size * size;
  const heightField = new Float32Array(count);
  const crestField = new Float32Array(count);
  const cragField = new Float32Array(count);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let waveH = 0;
      for (let i = 0; i < WAVE_TRAINS.length; i++) {
        const train = WAVE_TRAINS[i];
        if (train === undefined) continue;
        const phase = (u * train[0] + v * train[1]) * Math.PI * 2 + train[3];
        const s = Math.sin(phase);
        waveH += (s + 0.22 * Math.cos(phase * 2.0)) * train[2];
      }
      const nMid = periodicValueNoise(u, v, 16, 173) - 0.5;
      const nFine = periodicValueNoise(u, v, 32, 197) - 0.5;
      const nCap = periodicValueNoise(u, v, 64, 223) - 0.5;
      const h = 0.5 + waveH * 0.44 + nMid * 0.16 + nFine * 0.1 + nCap * 0.06;

      // Isotropic fractured crag & canopy stipple channel (zero horizontal strata stripes).
      const c1 = periodicValueNoise(u, v, 8, 241);
      const c2 = periodicValueNoise(u, v, 16, 263);
      const c3 = periodicValueNoise(u, v, 32, 281);
      const c4 = periodicValueNoise(u, v, 64, 311);
      const ridge1 = 1.0 - Math.abs(c1 * 2.0 - 1.0);
      const ridge2 = 1.0 - Math.abs(c2 * 2.0 - 1.0);
      const crag = ridge1 * ridge1 * 0.36 + ridge2 * ridge2 * 0.28 + c3 * 0.22 + c4 * 0.14;

      const idx = y * size + x;
      heightField[idx] = h;
      crestField[idx] = Math.max(0, Math.min(1, h));
      cragField[idx] = Math.max(0, Math.min(1, crag));
    }
  }

  const tex = buildNormalAtlasTexture(size, heightField, crestField, cragField, 11.5);
  tex.anisotropy = 8;
  return tex;
}

export function getIndustrialMicroDetailTexture(): THREE.DataTexture {
  cachedIndustrialTexture ??= createIndustrialAtlas();
  return cachedIndustrialTexture;
}

export function getTerrainMicroDetailTexture(): THREE.DataTexture {
  cachedTerrainTexture ??= createTerrainAtlas();
  return cachedTerrainTexture;
}

export function getWaterWaveAtlasTexture(): THREE.DataTexture {
  cachedWaterWaveTexture ??= createWaterWaveAtlas();
  return cachedWaterWaveTexture;
}

export interface TriplanarMicroDetailSample {
  readonly normalOffset: Node<'vec3'>;
  readonly roughnessDelta: Node<'float'>;
  readonly strata: Node<'float'>;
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
  const scaledPos = pos3.mul(scale).toVar();
  const absN = abs(normalize(norm3));
  const wRaw = pow(max(absN.sub(0.2), vec3(0.001)), vec3(3.0));
  const wSum = max(wRaw.x.add(wRaw.y).add(wRaw.z), 1e-4);
  const w = wRaw.div(wSum).toVar();

  const uvX = scaledPos.zy.toVar();
  const uvY = scaledPos.xz.toVar();
  const uvZ = scaledPos.xy.toVar();

  const sx = texNode.sample(uvX).toVar();
  const sy = texNode.sample(uvY).toVar();
  const sz = texNode.sample(uvZ).toVar();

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
