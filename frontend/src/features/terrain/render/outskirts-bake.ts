// Heightfield GPU texture baker & bounded LRU buffer cache for procedural
// outskirts geology: upsamples band-limited macro relief, injects full-res
// river banks & alpine erosion ribs, and computes 512x512 central-difference
// normals, soft-penumbra sun self-shadows, and multi-radius valley concavity AO.
import * as THREE from 'three';

export interface OutskirtsBounds {
  readonly minX: number;
  readonly minZ: number;
  readonly spanX: number;
  readonly spanZ: number;
}

interface OutskirtsSample {
  readonly y: number;
  readonly water: number;
  readonly forest: number;
  readonly rock: number;
}

export interface OutskirtsTextures {
  // RGBA8: R=nx, G=nz, B=sunSelfShadow, A=valleyAO
  readonly geoTex: THREE.DataTexture;
  // RGBA8: R=waterMask, G=forestMask, B=rockExposure, A=normalizedElevation
  readonly biomeTex: THREE.DataTexture;
  readonly bounds: OutskirtsBounds;
  readonly isOceanMap: boolean;
  readonly dispose: () => void;
}

export interface BakeOutskirtsParams {
  readonly width: number;
  readonly height: number;
  readonly bounds: OutskirtsBounds;
  readonly isOceanMap: boolean;
  readonly perimHash: number;
  readonly sunDir: readonly [number, number, number];
  readonly texSize: number;
  readonly evalSample: (x: number, z: number) => OutskirtsSample;
  readonly evalExactRiverWater: ((x: number, z: number) => number) | null;
  readonly evalFineErosion: (x: number, z: number, y: number) => number;
}

interface CachedBakeEntry {
  readonly geoBytes: Uint8Array;
  readonly biomeBytes: Uint8Array;
}

const BAKE_CACHE_LIMIT = 6;
const bakedBufferCache = new Map<string, CachedBakeEntry>();
const MARCH_DISTS = [2.6, 6.4, 12.0, 20.0, 31.5, 47.0, 68.0, 98.0, 146.0];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function createLinearDataTexture(data: Uint8Array, size: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function wrapTextures(
  geoBytes: Uint8Array,
  biomeBytes: Uint8Array,
  size: number,
  bounds: OutskirtsBounds,
  isOceanMap: boolean,
): OutskirtsTextures {
  const geoTex = createLinearDataTexture(geoBytes, size);
  const biomeTex = createLinearDataTexture(biomeBytes, size);
  return {
    geoTex,
    biomeTex,
    bounds,
    isOceanMap,
    dispose: () => {
      geoTex.dispose();
      biomeTex.dispose();
    },
  };
}

function bilerp(
  grid: Float32Array,
  i00: number,
  i10: number,
  i01: number,
  i11: number,
  tx: number,
  tz: number,
): number {
  const a = (grid[i00] ?? 0) + ((grid[i10] ?? 0) - (grid[i00] ?? 0)) * tx;
  const b = (grid[i01] ?? 0) + ((grid[i11] ?? 0) - (grid[i01] ?? 0)) * tx;
  return a + (b - a) * tz;
}

function populateHeightAndBiome(
  params: BakeOutskirtsParams,
  N: number,
  hGrid: Float32Array,
  biomeData: Uint8Array,
): void {
  const { bounds, evalSample, evalExactRiverWater, evalFineErosion } = params;
  const stepX = bounds.spanX / (N - 1);
  const stepZ = bounds.spanZ / (N - 1);
  const invElevNorm = 1 / 72.0;

  if (N < 256) {
    for (let iz = 0; iz < N; iz++) {
      const z = bounds.minZ + iz * stepZ;
      const row = iz * N;
      for (let ix = 0; ix < N; ix++) {
        const x = bounds.minX + ix * stepX;
        const idx = row + ix;
        const s = evalSample(x, z);
        hGrid[idx] = s.y;
        const b4 = idx * 4;
        biomeData[b4] = clampByte(s.water * 255);
        biomeData[b4 + 1] = clampByte(s.forest * 255);
        biomeData[b4 + 2] = clampByte(s.rock * 255);
        biomeData[b4 + 3] = clampByte(clamp01(Math.max(0, s.y) * invElevNorm) * 255);
      }
    }
    return;
  }

  const C = Math.ceil((N - 1) / 2) + 1;
  const cStepX = bounds.spanX / (C - 1);
  const cStepZ = bounds.spanZ / (C - 1);
  const cCount = C * C;
  const cY = new Float32Array(cCount);
  const cWater = new Float32Array(cCount);
  const cForest = new Float32Array(cCount);
  const cRock = new Float32Array(cCount);

  for (let iz = 0; iz < C; iz++) {
    const z = bounds.minZ + iz * cStepZ;
    const row = iz * C;
    for (let ix = 0; ix < C; ix++) {
      const x = bounds.minX + ix * cStepX;
      const idx = row + ix;
      const s = evalSample(x, z);
      cY[idx] = s.y;
      cWater[idx] = s.water;
      cForest[idx] = s.forest;
      cRock[idx] = s.rock;
    }
  }

  const scaleToCoarse = (C - 1) / (N - 1);
  const maxC = C - 1;
  for (let iz = 0; iz < N; iz++) {
    const z = bounds.minZ + iz * stepZ;
    const fzRaw = iz * scaleToCoarse;
    const cz0 = fzRaw < maxC ? fzRaw | 0 : maxC - 1;
    const tz = fzRaw - cz0;
    const r0 = cz0 * C;
    const r1 = r0 + C;
    const row = iz * N;
    for (let ix = 0; ix < N; ix++) {
      const x = bounds.minX + ix * stepX;
      const fxRaw = ix * scaleToCoarse;
      const cx0 = fxRaw < maxC ? fxRaw | 0 : maxC - 1;
      const tx = fxRaw - cx0;

      const i00 = r0 + cx0;
      const i10 = i00 + 1;
      const i01 = r1 + cx0;
      const i11 = i01 + 1;

      let y = bilerp(cY, i00, i10, i01, i11, tx, tz);
      let water = bilerp(cWater, i00, i10, i01, i11, tx, tz);
      let forest = bilerp(cForest, i00, i10, i01, i11, tx, tz);
      let rock = bilerp(cRock, i00, i10, i01, i11, tx, tz);

      if (evalExactRiverWater !== null) {
        const exactRiver = evalExactRiverWater(x, z);
        water = exactRiver;
        if (exactRiver > 0.01) {
          const dry = 1 - exactRiver;
          forest *= dry;
          rock *= dry;
        }
      }
      if (y > 2.2) {
        y += evalFineErosion(x, z, y);
      }

      const idx = row + ix;
      hGrid[idx] = y;
      const b4 = idx * 4;
      biomeData[b4] = clampByte(water * 255);
      biomeData[b4 + 1] = clampByte(forest * 255);
      biomeData[b4 + 2] = clampByte(rock * 255);
      biomeData[b4 + 3] = clampByte(clamp01(Math.max(0, y) * invElevNorm) * 255);
    }
  }
}

export function bakeOutskirtsTextures(params: BakeOutskirtsParams): OutskirtsTextures {
  const { width, height, bounds, isOceanMap, perimHash, sunDir } = params;
  const N = Math.max(8, Math.floor(params.texSize));
  const sunKey = `${Math.round(sunDir[0] * 1000)},${Math.round(sunDir[1] * 1000)},${Math.round(sunDir[2] * 1000)}`;
  const cacheKey = `${perimHash}|${N}|${sunKey}`;
  const cached = bakedBufferCache.get(cacheKey);
  if (cached !== undefined) {
    return wrapTextures(cached.geoBytes, cached.biomeBytes, N, bounds, isOceanMap);
  }

  const count = N * N;
  const hGrid = new Float32Array(count);
  const biomeData = new Uint8Array(count * 4);
  const geoData = new Uint8Array(count * 4);
  populateHeightAndBiome(params, N, hGrid, biomeData);

  const stepX = bounds.spanX / (N - 1);
  const stepZ = bounds.spanZ / (N - 1);
  const sunLen = Math.hypot(sunDir[0], sunDir[1], sunDir[2]) || 1;
  const sdx = sunDir[0] / sunLen;
  const sdy = Math.max(0.18, sunDir[1] / sunLen);
  const sdz = sunDir[2] / sunLen;
  const horizSun = Math.hypot(sdx, sdz) || 1;
  const rayStepU = sdx / horizSun / stepX;
  const rayStepV = sdz / horizSun / stepZ;
  const sunSlope = (sdy / horizSun) * 0.72;

  const marchCount = MARCH_DISTS.length;
  const inv2StepX = 1 / (2 * stepX);
  const inv2StepZ = 1 / (2 * stepZ);
  const maxCoord = N - 1;
  const penumbraK = 0.072;

  for (let iz = 0; iz < N; iz++) {
    const izm = iz > 0 ? iz - 1 : 0;
    const izp = iz < maxCoord ? iz + 1 : maxCoord;
    const zWorld = bounds.minZ + iz * stepZ;
    const row = iz * N;
    const rowM = izm * N;
    const rowP = izp * N;
    const zInside = zWorld > 2 && zWorld < height - 2;

    for (let ix = 0; ix < N; ix++) {
      const ixm = ix > 0 ? ix - 1 : 0;
      const ixp = ix < maxCoord ? ix + 1 : maxCoord;
      const idx = row + ix;
      const hC = hGrid[idx] ?? 0;

      const dhdx = ((hGrid[row + ixp] ?? hC) - (hGrid[row + ixm] ?? hC)) * inv2StepX;
      const dhdz = ((hGrid[rowP + ix] ?? hC) - (hGrid[rowM + ix] ?? hC)) * inv2StepZ;
      const nLen = Math.hypot(-dhdx, 1.0, -dhdz) || 1;
      const nx = -dhdx / nLen;
      const nz = -dhdz / nLen;

      const xWorld = bounds.minX + ix * stepX;
      const insideMap = zInside && xWorld > 2 && xWorld < width - 2;

      let shadow = 1.0;
      let ao = 1.0;

      if (!insideMap) {
        if (!(isOceanMap && hC <= 0.02)) {
          for (let m = 0; m < marchCount; m++) {
            const dist = MARCH_DISTS[m] ?? 0;
            const sx = ix + rayStepU * dist;
            const sz = iz + rayStepV * dist;
            if (sx < 0 || sx >= maxCoord || sz < 0 || sz >= maxCoord) {
              break;
            }
            const x0 = sx | 0;
            const z0 = sz | 0;
            const fx = sx - x0;
            const fz = sz - z0;
            const r0 = z0 * N;
            const r1 = r0 + N;
            const h00 = hGrid[r0 + x0] ?? 0;
            const h10 = hGrid[r0 + x0 + 1] ?? 0;
            const h01 = hGrid[r1 + x0] ?? 0;
            const h11 = hGrid[r1 + x0 + 1] ?? 0;
            const sampleH =
              h00 + (h10 - h00) * fx + (h01 - h00 + (h00 - h10 - h01 + h11) * fx) * fz;
            const rayY = hC + dist * sunSlope;
            const clearance = (rayY - sampleH) / (dist * penumbraK);
            if (clearance < shadow) {
              shadow = clearance;
              if (shadow <= 0) {
                shadow = 0;
                break;
              }
            }
          }
          shadow = smoothstep(0.0, 1.0, clamp01(shadow));
        }

        const rNear = 3;
        const rFar = 8;
        const xNm = ix >= rNear ? ix - rNear : 0;
        const xNp = ix + rNear <= maxCoord ? ix + rNear : maxCoord;
        const zNm = iz >= rNear ? iz - rNear : 0;
        const zNp = iz + rNear <= maxCoord ? iz + rNear : maxCoord;
        const hAvgNear =
          ((hGrid[row + xNm] ?? hC) +
            (hGrid[row + xNp] ?? hC) +
            (hGrid[zNm * N + ix] ?? hC) +
            (hGrid[zNp * N + ix] ?? hC)) *
          0.25;

        const xFm = ix >= rFar ? ix - rFar : 0;
        const xFp = ix + rFar <= maxCoord ? ix + rFar : maxCoord;
        const zFm = iz >= rFar ? iz - rFar : 0;
        const zFp = iz + rFar <= maxCoord ? iz + rFar : maxCoord;
        const hAvgFar =
          ((hGrid[row + xFm] ?? hC) +
            (hGrid[row + xFp] ?? hC) +
            (hGrid[zFm * N + ix] ?? hC) +
            (hGrid[zFp * N + ix] ?? hC)) *
          0.25;

        const concavity = Math.max(0, hAvgNear - hC) * 0.28 + Math.max(0, hAvgFar - hC) * 0.12;
        ao = clamp01(1.0 - concavity * 0.72);
      }

      const g4 = idx * 4;
      geoData[g4] = clampByte((nx * 0.5 + 0.5) * 255);
      geoData[g4 + 1] = clampByte((nz * 0.5 + 0.5) * 255);
      geoData[g4 + 2] = clampByte(shadow * 255);
      geoData[g4 + 3] = clampByte(ao * 255);
    }
  }

  if (bakedBufferCache.size >= BAKE_CACHE_LIMIT) {
    const oldestKey = bakedBufferCache.keys().next().value;
    if (oldestKey !== undefined) {
      bakedBufferCache.delete(oldestKey);
    }
  }
  bakedBufferCache.set(cacheKey, { geoBytes: geoData, biomeBytes: biomeData });

  return wrapTextures(geoData, biomeData, N, bounds, isOceanMap);
}
