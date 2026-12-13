// CPU-only detail maps. Sky and mist use different periodic hashes, matching
// their authored patterns even when baked together in a single worker.
import { bakeIndustrialDetail } from './micro-detail-data';
import { clampByte, periodicValueNoise2D, smoothstepCpu } from './noise';

export const CLOUD_ATLAS_SIZE = 256;

function hashPeriodic2D(ix: number, iy: number, period: number, seed: number): number {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let h =
    Math.imul(wx, 374761393) ^ Math.imul(wy, 668265263) ^ Math.imul(seed, 1442695041) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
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
  const a = hashPeriodic2D(ix, iy, period, seed);
  const b = hashPeriodic2D(ix + 1, iy, period, seed);
  const c = hashPeriodic2D(ix, iy + 1, period, seed);
  const d = hashPeriodic2D(ix + 1, iy + 1, period, seed);
  return a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy;
}

function buildPeriodicWorleyGrid(period: number, seed: number): Float32Array {
  const pts = new Float32Array(period * period * 2);
  for (let cy = 0; cy < period; cy++) {
    for (let cx = 0; cx < period; cx++) {
      const base = (cy * period + cx) * 2;
      pts[base] = 0.08 + hashPeriodic2D(cx, cy, period, seed) * 0.84;
      pts[base + 1] = 0.08 + hashPeriodic2D(cx, cy, period, seed + 97) * 0.84;
    }
  }
  return pts;
}

function samplePeriodicWorley(u: number, v: number, period: number, pts: Float32Array): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  let baseIx = ix % period;
  if (baseIx < 0) baseIx += period;
  let baseIy = iy % period;
  if (baseIy < 0) baseIy += period;
  let bestD2 = 4.0;
  for (let dy = -1; dy <= 1; dy++) {
    let cy = baseIy + dy;
    if (cy < 0) cy += period;
    else if (cy >= period) cy -= period;
    const row = cy * period;
    for (let dx = -1; dx <= 1; dx++) {
      let cx = baseIx + dx;
      if (cx < 0) cx += period;
      else if (cx >= period) cx -= period;
      const base = (row + cx) * 2;
      const px = dx + (pts[base] ?? 0.5) - fx;
      const py = dy + (pts[base + 1] ?? 0.5) - fy;
      const d2 = px * px + py * py;
      if (d2 < bestD2) {
        bestD2 = d2;
      }
    }
  }
  return bestD2 >= 1.0 ? 1.0 : Math.sqrt(bestD2);
}

/**
 * Pure-code deterministic tileable 256x256 RGBA Perlin-Worley cloud atlas:
 *   R = 4-octave periodic macro FBM cloud mass
 *   G = 4-octave periodic inverted Worley cumulus cauliflower billow
 *   B = periodic domain-warp X
 *   A = periodic domain-warp Y
 * Pre-baked once with hardware mipmaps so sky clouds and ground cloud shadows
 * render crisply without per-pixel Worley loops.
 */
export function bakeClouds() {
  const N = CLOUD_ATLAS_SIZE;
  const data = new Uint8Array(N * N * 4);
  const wGrid6 = buildPeriodicWorleyGrid(6, 131);
  const wGrid12 = buildPeriodicWorleyGrid(12, 257);
  const wGrid24 = buildPeriodicWorleyGrid(24, 521);
  const wGrid48 = buildPeriodicWorleyGrid(48, 823);

  for (let iy = 0; iy < N; iy++) {
    const v = iy / N;
    for (let ix = 0; ix < N; ix++) {
      const u = ix / N;
      const warpX = periodicValueNoise(u, v, 4, 17) * 0.65 + periodicValueNoise(u, v, 8, 37) * 0.35;
      const warpY = periodicValueNoise(u, v, 4, 59) * 0.65 + periodicValueNoise(u, v, 8, 83) * 0.35;

      const wu = u + (warpX - 0.5) * 0.085;
      const wv = v + (warpY - 0.5) * 0.085;
      const fbm =
        periodicValueNoise(wu, wv, 4, 101) * 0.44 +
        periodicValueNoise(wu, wv, 8, 149) * 0.27 +
        periodicValueNoise(wu, wv, 16, 211) * 0.17 +
        periodicValueNoise(wu, wv, 32, 307) * 0.12;

      const b0 = Math.pow(Math.max(0, 1.0 - samplePeriodicWorley(wu, wv, 6, wGrid6)), 0.78);
      const b1 = Math.pow(Math.max(0, 1.0 - samplePeriodicWorley(wu, wv, 12, wGrid12)), 0.8);
      const b2 = Math.pow(Math.max(0, 1.0 - samplePeriodicWorley(wu, wv, 24, wGrid24)), 0.82);
      const b3 = Math.pow(Math.max(0, 1.0 - samplePeriodicWorley(wu, wv, 48, wGrid48)), 0.85);
      const worleyBillow = b0 * 0.44 + b1 * 0.27 + b2 * 0.18 + b3 * 0.11;

      const idx = (iy * N + ix) * 4;
      data[idx] = clampByte(fbm * 255);
      data[idx + 1] = clampByte(worleyBillow * 255);
      data[idx + 2] = clampByte(warpX * 255);
      data[idx + 3] = clampByte(warpY * 255);
    }
  }

  return data;
}

export const MIST_ATLAS_SIZE = 128;
export const MIST_WORLD_PERIOD = 44.0;

function evalPeriodicMistHeight(u: number, v: number): number {
  const wx = (periodicValueNoise2D(u, v, 3, 401) - 0.5) * 0.11;
  const wz = (periodicValueNoise2D(u, v, 3, 419) - 0.5) * 0.11;
  const pu = u + wx;
  const pv = v + wz;
  const n0 = periodicValueNoise2D(pu, pv, 3, 433);
  const n1 = periodicValueNoise2D(pu, pv, 6, 457);
  const n2 = periodicValueNoise2D(pu, pv, 14, 479);
  const raw = n0 * 0.48 + n1 * 0.34 + n2 * 0.18;
  return Math.pow(smoothstepCpu(0.18, 0.82, raw), 1.15);
}

/**
 * Tileable 128x128 RGBA8 cold-mist turbulence & analytical slope atlas:
 *   R = billow height `h0` [0..1]
 *   G = finite-difference slope `(h(u) - h(u + du)) * 4.5` mapped from [-3, +3] -> [0..1]
 *   B = finite-difference slope `(h(v) - h(v + dv)) * 4.5` mapped from [-3, +3] -> [0..1]
 *   A = periodic organic frontier micro-wave [0..1]
 * Replaces 16 per-pixel real-time `ftdValueNoise` fragment evaluations with 2 scrolling taps.
 */
export function bakeColdMist() {
  const N = MIST_ATLAS_SIZE;
  const data = new Uint8Array(N * N * 4);
  const du = 0.55 / MIST_WORLD_PERIOD;
  for (let iy = 0; iy < N; iy++) {
    const v = iy / N;
    for (let ix = 0; ix < N; ix++) {
      const u = ix / N;
      const h0 = evalPeriodicMistHeight(u, v);
      const hx = evalPeriodicMistHeight(u + du, v);
      const hz = evalPeriodicMistHeight(u, v + du);
      const slopeX = ((h0 - hx) * 4.5) / 3.0;
      const slopeZ = ((h0 - hz) * 4.5) / 3.0;
      const micro = periodicValueNoise2D(u, v, 9, 503);
      const out = (iy * N + ix) * 4;
      data[out] = clampByte(h0 * 255);
      data[out + 1] = clampByte((slopeX * 0.5 + 0.5) * 255);
      data[out + 2] = clampByte((slopeZ * 0.5 + 0.5) * 255);
      data[out + 3] = clampByte(micro * 255);
    }
  }
  return data;
}

export function bakeBattleDetails() {
  return { industrial: bakeIndustrialDetail(), clouds: bakeClouds(), mist: bakeColdMist() };
}
