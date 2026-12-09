// Pure-code procedural outskirts geological field, map-edge biome continuation,
// and precomputed 512x512 high-res normal / heightfield sun self-shadow /
// valley AO / macro biome DataTextures.
//
// Automatically adapts to any map layout purely from perimeter heights & surface
// masks (zero hardcoded map IDs):
//   - Archipelago / ocean perimeters -> continuous open sea + coastal turquoise shoals + volcanic islets
//   - River exits -> tangent-aligned meandering river valleys carving through rolling foothills
//   - Rocky canyon/citadel rims -> stepped sedimentary mesa benches & stratified highland crags
//   - Continental plains -> sculpted rolling foothills rising to 52-88m domain-warped ridged peaks
import { cellCornerHeights } from '../../../client/world';
import {
  bakeOutskirtsTextures,
  type OutskirtsBounds,
  type OutskirtsTextures,
} from './outskirts-bake';

export const OUTSKIRTS_TEX_SIZE = 512;
export const OUTSKIRTS_WATER_LEVEL = -0.028;
export type { OutskirtsTextures };

interface RiverExit {
  readonly edge: 'N' | 'S' | 'W' | 'E';
  readonly x0: number;
  readonly z0: number;
  readonly dirX: number;
  readonly dirZ: number;
  readonly tanX: number;
  readonly tanZ: number;
  readonly halfWidth: number;
  readonly phase: number;
}

export interface OutskirtsField {
  readonly isOceanMap: boolean;
  readonly bounds: OutskirtsBounds;
  readonly sampleHeight: (x: number, z: number) => number;
  readonly sampleWater: (x: number, z: number) => number;
  readonly bakeTextures: (
    sunDir: readonly [number, number, number],
    texSize?: number,
  ) => OutskirtsTextures;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

const LUT_SIZE = 256;
const LUT_MASK = LUT_SIZE - 1;
const NOISE_LUT = (() => {
  const lut = new Float32Array(LUT_SIZE * LUT_SIZE);
  const inv = 1 / 4294967296;
  for (let iz = 0; iz < LUT_SIZE; iz++) {
    const row = iz * LUT_SIZE;
    for (let ix = 0; ix < LUT_SIZE; ix++) {
      let h = Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663) ^ 0x9e3779b9;
      h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
      h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
      lut[row + ix] = ((h ^ (h >>> 15)) >>> 0) * inv;
    }
  }
  return lut;
})();

function valueNoise2D(x: number, z: number, seed: number): number {
  const ox = (seed * 37) & LUT_MASK;
  const oz = (seed * 73) & LUT_MASK;
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const x0 = (ix + ox) & LUT_MASK;
  const x1 = (x0 + 1) & LUT_MASK;
  const r0 = ((iz + oz) & LUT_MASK) << 8;
  const r1 = ((iz + oz + 1) & LUT_MASK) << 8;
  const a = NOISE_LUT[r0 | x0] ?? 0;
  const b = NOISE_LUT[r0 | x1] ?? 0;
  const c = NOISE_LUT[r1 | x0] ?? 0;
  const d = NOISE_LUT[r1 | x1] ?? 0;
  return a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sz;
}

function fbm2D(x: number, z: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let fx = x;
  let fz = z;
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise2D(fx, fz, seed + o * 17) * amp;
    norm += amp;
    const nx = fx * 1.72 - fz * 1.12 + 13.7;
    const nz = fx * 1.12 + fz * 1.72 + 29.3;
    fx = nx;
    fz = nz;
    amp *= 0.5;
  }
  return norm > 0 ? sum / norm : 0;
}

function ridgedMultifractal2D(x: number, z: number, octaves: number, seed: number): number {
  let sum = 0;
  let weight = 1.0;
  let amp = 0.55;
  let norm = 0;
  let fx = x;
  let fz = z;
  for (let o = 0; o < octaves; o++) {
    const n = valueNoise2D(fx, fz, seed + o * 31);
    let sig = 1.0 - Math.abs(2.0 * n - 1.0);
    sig = sig * sig;
    sig *= weight;
    weight = sig * 1.95;
    if (weight < 0.14) weight = 0.14;
    else if (weight > 1.0) weight = 1.0;
    sum += sig * amp;
    norm += amp;
    const nx = fx * 1.76 - fz * 1.16 + 19.1;
    const nz = fx * 1.16 + fz * 1.76 + 37.7;
    fx = nx;
    fz = nz;
    amp *= 0.48;
  }
  return norm > 0 ? sum / norm : 0;
}

function terraceHeight(h: number, stepMeters: number): number {
  if (h <= 0) return 0;
  const scaled = h / stepMeters;
  const idx = Math.floor(scaled);
  const frac = scaled - idx;
  const stepped = smoothstep(0.18, 0.78, frac);
  return (idx + stepped * 0.86 + frac * 0.14) * stepMeters;
}

function evalRiverMask(x: number, z: number, exits: readonly RiverExit[]): number {
  let maxMask = 0;
  for (let i = 0; i < exits.length; i++) {
    const ex = exits[i];
    if (ex === undefined) continue;
    const rx = x - ex.x0;
    const rz = z - ex.z0;
    const along = rx * ex.dirX + rz * ex.dirZ;
    if (along < -2) continue;
    const meander =
      Math.sin(along * 0.025 + ex.phase) * 11.5 * smoothstep(5, 65, along) +
      Math.sin(along * 0.058 + ex.phase * 1.9) * 3.8 * smoothstep(10, 90, along);
    const lateral = Math.abs(rx * ex.tanX + rz * ex.tanZ - meander);
    const chanHalfW = ex.halfWidth + smoothstep(8, 180, along) * 3.8;
    const wMask =
      smoothstep(chanHalfW + 1.05, chanHalfW - 0.5, lateral) * smoothstep(-2.0, -0.15, along);
    if (wMask > maxMask) maxMask = wMask;
  }
  return maxMask;
}

function hashPerimeterSignature(
  width: number,
  height: number,
  skirtCells: number,
  northEdgeH: Float32Array,
  southEdgeH: Float32Array,
  westEdgeH: Float32Array,
  eastEdgeH: Float32Array,
  isOceanMap: boolean,
  borderRockRatio: number,
  riverCount: number,
): number {
  let h =
    (Math.imul(width, 73856093) ^ Math.imul(height, 19349663) ^ Math.imul(skirtCells, 83492791)) >>>
    0;
  h =
    Math.imul(
      h ^ (isOceanMap ? 1 : 0) ^ (riverCount << 4) ^ Math.round(borderRockRatio * 1000),
      0x2c1b3c6d,
    ) >>> 0;
  for (let i = 0; i < northEdgeH.length; i += 2) {
    h =
      Math.imul(
        h ^ Math.round((northEdgeH[i] ?? 0) * 100) ^ (Math.round((southEdgeH[i] ?? 0) * 100) << 11),
        0x297a2d39,
      ) >>> 0;
  }
  for (let i = 0; i < westEdgeH.length; i += 2) {
    h =
      Math.imul(
        h ^ Math.round((westEdgeH[i] ?? 0) * 100) ^ (Math.round((eastEdgeH[i] ?? 0) * 100) << 11),
        0x297a2d39,
      ) >>> 0;
  }
  return h;
}

interface PerimeterAnalysis {
  readonly isOceanMap: boolean;
  readonly borderRockRatio: number;
  readonly riverExits: readonly RiverExit[];
  readonly borderRock: Float32Array | null;
  readonly borderForest: Float32Array | null;
}

function analyzePerimeter(
  width: number,
  height: number,
  surfaceRgba?: Uint8Array,
): PerimeterAnalysis {
  if (surfaceRgba === undefined || width <= 1 || height <= 1) {
    return {
      isOceanMap: false,
      borderRockRatio: 0,
      riverExits: [],
      borderRock: null,
      borderForest: null,
    };
  }

  const readSurf = (cx: number, cy: number) => {
    const x = Math.max(0, Math.min(width - 1, cx));
    const y = Math.max(0, Math.min(height - 1, cy));
    const base = (y * width + x) * 4;
    return {
      water: (surfaceRgba[base + 1] ?? 0) / 255,
      rock: (surfaceRgba[base + 2] ?? 0) / 255,
      forest: (surfaceRgba[base + 3] ?? 0) / 255,
    };
  };

  let borderCells = 0;
  let waterCells = 0;
  let rockCells = 0;
  const countCell = (cx: number, cy: number) => {
    const s = readSurf(cx, cy);
    borderCells += 1;
    if (s.water > 0.35) waterCells += 1;
    if (s.rock > 0.35) rockCells += 1;
  };

  for (let x = 0; x < width; x++) {
    countCell(x, 0);
    countCell(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    countCell(0, y);
    countCell(width - 1, y);
  }

  const borderWaterRatio = borderCells > 0 ? waterCells / borderCells : 0;
  const borderRockRatio = borderCells > 0 ? rockCells / borderCells : 0;
  const isOceanMap = borderWaterRatio >= 0.62;

  const riverExits: RiverExit[] = [];
  if (!isOceanMap) {
    const scanEdge = (
      edge: 'N' | 'S' | 'W' | 'E',
      horizontal: boolean,
      fixedCoord: number,
      inwardStep: number,
      worldFixed: number,
      phaseBias: number,
    ) => {
      const span = horizontal ? width : height;
      const crossSpan = horizontal ? height : width;
      const waterAt = (along: number, cross: number) =>
        horizontal ? readSurf(along, cross).water : readSurf(cross, along).water;
      const innerCross = Math.max(0, Math.min(crossSpan - 1, fixedCoord + inwardStep * 5));

      let pos = 0;
      while (pos < span) {
        if (waterAt(pos, fixedCoord) <= 0.35) {
          pos += 1;
          continue;
        }
        const start = pos;
        while (pos < span && waterAt(pos, fixedCoord) > 0.35) {
          pos += 1;
        }
        const center = (start + pos) * 0.5;
        const halfWidth = Math.max(1.2, (pos - start) * 0.52);

        let sumAlong = 0;
        let cnt = 0;
        const lo = Math.max(0, Math.floor(center - 10));
        const hi = Math.min(span - 1, Math.ceil(center + 10));
        for (let s = lo; s <= hi; s++) {
          if (waterAt(s, innerCross) > 0.35) {
            sumAlong += s + 0.5;
            cnt += 1;
          }
        }
        const rawAlong = center - (cnt > 0 ? sumAlong / cnt : center);
        const rawCross = -inwardStep * 5;
        const len = Math.hypot(rawAlong, rawCross) || 1;
        const clampedAlong = Math.max(-0.55, Math.min(0.55, rawAlong / len));
        const normCross = rawCross / len;
        const dirLen = Math.hypot(clampedAlong, normCross) || 1;
        const ndx = (horizontal ? clampedAlong : normCross) / dirLen;
        const ndz = (horizontal ? normCross : clampedAlong) / dirLen;

        riverExits.push({
          edge,
          x0: horizontal ? center : worldFixed,
          z0: horizontal ? worldFixed : center,
          dirX: ndx,
          dirZ: ndz,
          tanX: -ndz,
          tanZ: ndx,
          halfWidth,
          phase: center * 0.27 + phaseBias,
        });
      }
    };

    scanEdge('N', true, 0, 1, 0, 1.1);
    scanEdge('S', true, height - 1, -1, height, 3.7);
    scanEdge('W', false, 0, 1, 0, 2.3);
    scanEdge('E', false, width - 1, -1, width, 5.1);
  }

  const borderRock = new Float32Array(width * height);
  const borderForest = new Float32Array(width * height);
  const fillBorderCell = (cx: number, cy: number) => {
    let rSum = 0;
    let fSum = 0;
    let total = 0;
    for (let dy = -2; dy <= 2; dy++) {
      const sy = cy + dy;
      if (sy < 0 || sy >= height) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const sx = cx + dx;
        if (sx < 0 || sx >= width) continue;
        const base = (sy * width + sx) * 4;
        rSum += (surfaceRgba[base + 2] ?? 0) / 255;
        fSum += (surfaceRgba[base + 3] ?? 0) / 255;
        total += 1;
      }
    }
    const inv = total > 0 ? 1 / total : 0;
    const idx = cy * width + cx;
    borderRock[idx] = rSum * inv;
    borderForest[idx] = fSum * inv;
  };
  for (let x = 0; x < width; x++) {
    fillBorderCell(x, 0);
    fillBorderCell(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    fillBorderCell(0, y);
    fillBorderCell(width - 1, y);
  }

  return { isOceanMap, borderRockRatio, riverExits, borderRock, borderForest };
}

export function createOutskirtsField(
  width: number,
  height: number,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  skirtCells: number,
  surfaceRgba?: Uint8Array,
): OutskirtsField {
  const safeSkirt = Math.max(0, skirtCells);
  const bounds: OutskirtsBounds = {
    minX: -safeSkirt,
    minZ: -safeSkirt,
    spanX: width + safeSkirt * 2,
    spanZ: height + safeSkirt * 2,
  };
  const perim = analyzePerimeter(width, height, surfaceRgba);
  const seedBase = ((width * 31 + height * 17) & 0xffff) + 101;
  const canyonBoost = smoothstep(0.08, 0.3, perim.borderRockRatio);

  const northEdgeH = new Float32Array(width + 1);
  const southEdgeH = new Float32Array(width + 1);
  const westEdgeH = new Float32Array(height + 1);
  const eastEdgeH = new Float32Array(height + 1);
  const sampleEdgeRaw = (x: number, z: number): number => {
    const bx = Math.min(Math.max(x, 0), width);
    const bz = Math.min(Math.max(z, 0), height);
    const cx = Math.min(Math.floor(bx), width - 1);
    const cy = Math.min(Math.floor(bz), height - 1);
    const fx = bx - cx;
    const fy = bz - cy;
    const c = cellCornerHeights(cx, cy, width, height, heights, ramps);
    const north = c.nw + (c.ne - c.nw) * fx;
    const south = c.sw + (c.se - c.sw) * fx;
    return north + (south - north) * fy;
  };
  for (let x = 0; x <= width; x++) {
    northEdgeH[x] = sampleEdgeRaw(x, 0);
    southEdgeH[x] = sampleEdgeRaw(x, height);
  }
  for (let z = 0; z <= height; z++) {
    westEdgeH[z] = sampleEdgeRaw(0, z);
    eastEdgeH[z] = sampleEdgeRaw(width, z);
  }
  const perimHash = hashPerimeterSignature(
    width,
    height,
    safeSkirt,
    northEdgeH,
    southEdgeH,
    westEdgeH,
    eastEdgeH,
    perim.isOceanMap,
    perim.borderRockRatio,
    perim.riverExits.length,
  );

  const edgeH = (x: number, z: number): number => {
    const bx = Math.min(Math.max(x, 0), width);
    const bz = Math.min(Math.max(z, 0), height);
    if (bz <= 0) {
      const i = Math.min(Math.floor(bx), width - 1);
      const t = bx - i;
      return (northEdgeH[i] ?? 0) + ((northEdgeH[i + 1] ?? 0) - (northEdgeH[i] ?? 0)) * t;
    }
    if (bz >= height) {
      const i = Math.min(Math.floor(bx), width - 1);
      const t = bx - i;
      return (southEdgeH[i] ?? 0) + ((southEdgeH[i + 1] ?? 0) - (southEdgeH[i] ?? 0)) * t;
    }
    if (bx <= 0) {
      const i = Math.min(Math.floor(bz), height - 1);
      const t = bz - i;
      return (westEdgeH[i] ?? 0) + ((westEdgeH[i + 1] ?? 0) - (westEdgeH[i] ?? 0)) * t;
    }
    if (bx >= width) {
      const i = Math.min(Math.floor(bz), height - 1);
      const t = bz - i;
      return (eastEdgeH[i] ?? 0) + ((eastEdgeH[i + 1] ?? 0) - (eastEdgeH[i] ?? 0)) * t;
    }
    return sampleEdgeRaw(bx, bz);
  };

  interface SampleResult {
    y: number;
    water: number;
    forest: number;
    rock: number;
  }

  const scratchSample: SampleResult = { y: 0, water: 0, forest: 0, rock: 0 };

  const evalSample = (x: number, z: number): SampleResult => {
    const bx = x < 0 ? 0 : x > width ? width : x;
    const bz = z < 0 ? 0 : z > height ? height : z;
    const dxOut = x - bx;
    const dzOut = z - bz;
    const dEuclid = Math.hypot(dxOut, dzOut);
    const dBox = Math.max(-x, x - width, -z, z - height, 0);

    let base = edgeH(bx, bz);
    if (dBox > 0 && dBox < 4) {
      const invD = 1 / Math.max(dEuclid, 1e-5);
      const ux = dxOut * invD;
      const uz = dzOut * invD;
      const slope = base - edgeH(bx - ux, bz - uz);
      base += slope * dBox * (1 - dBox * 0.25);
    }

    if (dBox <= 1e-4) {
      scratchSample.y = base;
      scratchSample.water = 0;
      scratchSample.forest = 0;
      scratchSample.rock = 0;
      return scratchSample;
    }

    // ── Case A: Ocean / Archipelago Horizon ─────────────────────────────
    if (perim.isOceanMap) {
      // Align open sea flush with in-bounds WATER_SURFACE_Y_OFFSET (-0.028) for zero border seam.
      const seaLevel =
        dBox < 4
          ? base + (OUTSKIRTS_WATER_LEVEL - base) * smoothstep(0, 4, dBox)
          : OUTSKIRTS_WATER_LEVEL;
      const islandAllowed = smoothstep(50, 114, dEuclid);
      if (islandAllowed <= 0) {
        scratchSample.y = seaLevel;
        scratchSample.water = 1;
        scratchSample.forest = 0;
        scratchSample.rock = 0;
        return scratchSample;
      }
      const warpX = (valueNoise2D(x * 0.0085, z * 0.0085, seedBase + 5) - 0.5) * 38;
      const warpZ = (valueNoise2D(x * 0.0085 + 23.1, z * 0.0085 + 11.7, seedBase + 13) - 0.5) * 38;
      const islandMacro = fbm2D((x + warpX) * 0.0082, (z + warpZ) * 0.0082, 3, seedBase + 29);
      const islandRidge = ridgedMultifractal2D(
        (x + warpX) * 0.0155,
        (z + warpZ) * 0.0155,
        4,
        seedBase + 47,
      );
      const landSignal = islandMacro * 0.76 + islandRidge * 0.24;
      const islandFoot = smoothstep(0.55, 0.84, landSignal) * islandAllowed;
      let islandH = 0;
      if (islandFoot > 0) {
        const erosion = ridgedMultifractal2D(
          (x + warpX) * 0.044,
          (z + warpZ) * 0.044,
          2,
          seedBase + 61,
        );
        const distScale = 12 + smoothstep(95, 265, dEuclid) * 24;
        const rawIslandH =
          islandFoot * (2.6 + (islandRidge * 0.54 + islandMacro * 0.46) * distScale) +
          islandFoot * islandFoot * (erosion - 0.36) * 4.5;
        islandH = Math.max(0, rawIslandH);
      }

      const y = seaLevel + islandH;
      const shoalMask = smoothstep(0.45, 0.56, landSignal) * islandAllowed;
      const water =
        islandH > 0.05 ? 0.62 * (1.0 - smoothstep(0.05, 0.62, islandH)) : 1.0 - shoalMask * 0.36;
      const rock =
        islandH > 1.8 ? clamp01(smoothstep(1.8, 10.5, islandH) * (0.58 + islandRidge * 0.42)) : 0;
      const forest =
        islandH > 0.65 && islandH < 24
          ? clamp01(
              smoothstep(0.65, 2.6, islandH) *
                (1 - smoothstep(11, 24, islandH)) *
                smoothstep(0.3, 0.62, fbm2D(x * 0.048, z * 0.048, 2, seedBase + 71)),
            )
          : 0;
      scratchSample.y = y;
      scratchSample.water = clamp01(water);
      scratchSample.forest = forest;
      scratchSample.rock = rock;
      return scratchSample;
    }

    // ── Case B: Continental Ridged Multifractal + River Valleys + Stepped Canyons ──
    const bIdx =
      Math.max(0, Math.min(height - 1, Math.floor(bz))) * width +
      Math.max(0, Math.min(width - 1, Math.floor(bx)));
    const borderRockVal = perim.borderRock !== null ? (perim.borderRock[bIdx] ?? 0) : 0;
    const borderForestVal = perim.borderForest !== null ? (perim.borderForest[bIdx] ?? 0) : 0;

    let riverWater = 0;
    let riverCarve = 1.0;
    let riverBedY = 0;
    for (let i = 0; i < perim.riverExits.length; i++) {
      const ex = perim.riverExits[i];
      if (ex === undefined) continue;
      const rx = x - ex.x0;
      const rz = z - ex.z0;
      const along = rx * ex.dirX + rz * ex.dirZ;
      if (along < -2) continue;
      const meander =
        Math.sin(along * 0.025 + ex.phase) * 11.5 * smoothstep(5, 65, along) +
        Math.sin(along * 0.058 + ex.phase * 1.9) * 3.8 * smoothstep(10, 90, along);
      const lateral = Math.abs(rx * ex.tanX + rz * ex.tanZ - meander);
      const chanHalfW = ex.halfWidth + smoothstep(8, 180, along) * 3.8;
      const valleyHalfW = chanHalfW + 18 + along * 0.22;

      const wMask =
        smoothstep(chanHalfW + 1.05, chanHalfW - 0.5, lateral) * smoothstep(-2.0, -0.15, along);
      if (wMask > riverWater) {
        riverWater = wMask;
      }
      const carve = smoothstep(chanHalfW + 1.8, valleyHalfW, lateral);
      const activeCarve = 1 - (1 - carve) * smoothstep(-1.0, 2.5, along);
      if (activeCarve < riverCarve) {
        riverCarve = activeCarve;
      }
      // Keep extrapolated river surface flush with WATER_SURFACE_Y_OFFSET (-0.028).
      riverBedY = Math.min(riverBedY, OUTSKIRTS_WATER_LEVEL * wMask * smoothstep(0.0, 1.5, along));
    }

    const warpAmp = 18 + smoothstep(24, 220, dEuclid) * 32;
    const wx = x + (valueNoise2D(x * 0.0056, z * 0.0056, seedBase + 11) - 0.5) * warpAmp;
    const wz =
      z + (valueNoise2D(x * 0.0056 + 41.3, z * 0.0056 + 17.9, seedBase + 23) - 0.5) * warpAmp;

    const nearMask = smoothstep(2.0, 20.0, dBox);
    const nearH =
      nearMask > 0
        ? (fbm2D(x * 0.036, z * 0.036, 3, seedBase + 37) - 0.34) *
          6.8 *
          nearMask *
          smoothstep(0, 12, dBox)
        : 0;

    const midRamp = smoothstep(20, 106, dEuclid);
    let midFoothills = 0;
    let midRidge = 0;
    if (midRamp > 0) {
      midRidge = ridgedMultifractal2D(wx * 0.0175, wz * 0.0175, 4, seedBase + 53);
      const midFbm = fbm2D(wx * 0.013, wz * 0.013, 2, seedBase + 59);
      midFoothills = (midFbm * 0.44 + midRidge * 0.56) * (14.0 + canyonBoost * 4.5) * midRamp;
    }

    const borderRockCarry = borderRockVal * (1 - smoothstep(18, 86, dBox));
    const canyonWeight = (borderRockCarry * 0.5 + canyonBoost * 0.42) * smoothstep(10, 46, dBox);
    let canyonRimH = 0;
    if (canyonWeight > 0) {
      const canyonMesaNoise = ridgedMultifractal2D(wx * 0.024, wz * 0.024, 4, seedBase + 67);
      const canyonCrag = ridgedMultifractal2D(wx * 0.062, wz * 0.062, 2, seedBase + 73);
      const canyonRaw = canyonWeight * (2.2 + (canyonMesaNoise * 0.66 + canyonCrag * 0.34) * 12.0);
      canyonRimH = canyonRaw * 0.28 + terraceHeight(canyonRaw, 3.8) * 0.72;
    }

    const farRamp = smoothstep(52, 215, dEuclid);
    let ridgeM = 0;
    let ridgeSpur = 0;
    let mountainBase = 0;
    if (farRamp > 0) {
      ridgeM = ridgedMultifractal2D(wx * 0.0082, wz * 0.0082, 5, seedBase + 83);
      ridgeSpur = ridgedMultifractal2D(wx * 0.023, wz * 0.023, 4, seedBase + 101);
      const chainMod =
        0.42 + 0.58 * valueNoise2D(wx * 0.0044 + 7.1, wz * 0.0044 + 19.3, seedBase + 113);
      const peakScale = 64.0 - canyonBoost * 24.0;
      const rawPeak = farRamp * (3.6 + (ridgeM * 0.66 + ridgeSpur * 0.34) * chainMod * peakScale);
      mountainBase =
        canyonBoost > 0.15
          ? rawPeak * (1 - canyonBoost * 0.42) + terraceHeight(rawPeak, 6.2) * (canyonBoost * 0.42)
          : rawPeak;
    }
    const rimFloor = dBox > 180 ? smoothstep(180, 315, dBox) * 4.8 : 0;
    const preErosionH = mountainBase + midFoothills + canyonRimH;
    const gullyRills =
      preErosionH > 4.5 ? ridgedMultifractal2D(wx * 0.056, wz * 0.056, 2, seedBase + 127) : 0;
    const erosionDetail =
      preErosionH > 5.0 ? (gullyRills - 0.38) * 8.2 * smoothstep(5.0, 24.0, preErosionH) : 0;
    const farMountains = mountainBase + erosionDetail + rimFloor;

    const sculptedRelief = (nearH + midFoothills + canyonRimH + farMountains) * riverCarve;
    const y = Math.max(
      OUTSKIRTS_WATER_LEVEL - 0.06,
      base * (1 - smoothstep(2, 18, dBox) * 0.35) + sculptedRelief + riverBedY,
    );

    const elevForestBand = smoothstep(0.4, 3.2, y) * (1 - smoothstep(22, 42, y));
    let forest = 0;
    if ((elevForestBand > 0 && dBox > 4 && riverWater < 1) || (borderForestVal > 0 && dBox < 36)) {
      const forestNoise = fbm2D(x * 0.03 + 9.4, z * 0.03 + 31.2, 3, seedBase + 131);
      const forestDetail = valueNoise2D(x * 0.105, z * 0.105, seedBase + 139);
      const valleyForest =
        smoothstep(0.28, 0.56, forestNoise * 0.72 + forestDetail * 0.28) *
        elevForestBand *
        smoothstep(4, 16, dBox) *
        (1 - riverWater) *
        (1 - canyonBoost * 0.65);
      const borderForestCarry =
        borderForestVal * (1 - smoothstep(4, 36, dBox)) * smoothstep(0.26, 0.56, forestNoise);
      forest = clamp01(Math.max(valleyForest, borderForestCarry));
    }

    const elevRock = smoothstep(14.0, 34.0, y);
    const spurRock =
      y > 5.0
        ? smoothstep(0.36, 0.66, Math.max(ridgeSpur, midRidge) * 0.62 + gullyRills * 0.38) *
          smoothstep(5.0, 18.0, y)
        : 0;
    const canyonRock = clamp01(
      borderRockCarry * 1.25 + canyonBoost * smoothstep(5, 34, dBox) * 0.92,
    );
    const rockNoise =
      canyonRock > 0 ? fbm2D(wx * 0.036 + 51.3, wz * 0.036 + 17.1, 2, seedBase + 149) : 0;
    const rock = clamp01(
      Math.max(
        elevRock * (0.64 + ridgeM * 0.42),
        spurRock * 0.95,
        canyonRock * (0.72 + rockNoise * 0.28),
      ) *
        (1 - riverWater),
    );

    scratchSample.y = y;
    scratchSample.water = clamp01(riverWater);
    scratchSample.forest = forest;
    scratchSample.rock = rock;
    return scratchSample;
  };

  const sampleHeight = (x: number, z: number): number => evalSample(x, z).y;
  const sampleWater = (x: number, z: number): number =>
    perim.isOceanMap ? 1 : evalRiverMask(x, z, perim.riverExits);

  const evalExactRiverWater =
    !perim.isOceanMap && perim.riverExits.length > 0
      ? (x: number, z: number) => evalRiverMask(x, z, perim.riverExits)
      : null;

  const evalFineErosion = (x: number, z: number, y: number): number => {
    const n1 = valueNoise2D(x * 0.082, z * 0.082, seedBase + 193);
    const n2 = valueNoise2D(x * 0.165 + 17.3, z * 0.165 - 11.9, seedBase + 211);
    const rib1 = 1.0 - Math.abs(2.0 * n1 - 1.0);
    const rib2 = 1.0 - Math.abs(2.0 * n2 - 1.0);
    const sharp = rib1 * rib1 * 0.68 + rib2 * rib2 * 0.32 - 0.36;
    return sharp * 2.9 * smoothstep(2.2, 18.0, y);
  };

  const bakeTextures = (
    sunDir: readonly [number, number, number],
    texSize = OUTSKIRTS_TEX_SIZE,
  ): OutskirtsTextures =>
    bakeOutskirtsTextures({
      width,
      height,
      bounds,
      isOceanMap: perim.isOceanMap,
      perimHash,
      sunDir,
      texSize,
      evalSample,
      evalExactRiverWater,
      evalFineErosion,
    });

  return {
    isOceanMap: perim.isOceanMap,
    bounds,
    sampleHeight,
    sampleWater,
    bakeTextures,
  };
}
