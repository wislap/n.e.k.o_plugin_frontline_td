// CPU-side noise for terrain fields and tileable material atlases.
// Keep the hash and value noise equivalent to the TSL in noise-nodes.ts.
// This module must stay usable without loading Three.js.
export function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

export function smoothstepCpu(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function fractCpu(v: number): number {
  return v - Math.floor(v);
}

/** Exact CPU mirror of `ftdHash` for pre-baking static world-space noise fields. */
function evalFtdHashCpu(px: number, py: number): number {
  let x = fractCpu(px * 0.1031);
  let y = fractCpu(py * 0.1031);
  let z = x;
  const d = x * (y + 33.33) + y * (z + 33.33) + z * (x + 33.33);
  x += d;
  y += d;
  z += d;
  return fractCpu((x + y) * z);
}

/** Exact CPU mirror of `ftdValueNoise` for pre-baking static world-space noise fields. */
export function evalFtdValueNoiseCpu(px: number, py: number): number {
  const ix = Math.floor(px);
  const iy = Math.floor(py);
  const fx = px - ix;
  const fy = py - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a0 = evalFtdHashCpu(ix, iy);
  const b0 = evalFtdHashCpu(ix + 1, iy);
  const c0 = evalFtdHashCpu(ix, iy + 1);
  const d0 = evalFtdHashCpu(ix + 1, iy + 1);
  return a0 + (b0 - a0) * sx + (c0 - a0 + (a0 - b0 - c0 + d0) * sx) * sy;
}

function hashPeriodic2D(ix: number, iy: number, period: number, seed: number): number {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let h = (wx * 374761393 + wy * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

export function periodicValueNoise2D(u: number, v: number, period: number, seed: number): number {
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

export function periodicFbm2D(
  u: number,
  v: number,
  basePeriod: number,
  octaves: number,
  seed: number,
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let period = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += periodicValueNoise2D(u, v, period, seed + o * 37) * amp;
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

/** Seamless periodic Voronoi/cellular distance for cobbles, gravel, and rock plates. */
export function periodicCells2D(
  u: number,
  v: number,
  cells: number,
  seed: number,
): { d1: number; d2: number; cellVal: number } {
  const x = u * cells;
  const y = v * cells;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let d1 = 99;
  let d2 = 99;
  let cellVal = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      const cy = iy + dy;
      const jx = 0.15 + hashPeriodic2D(cx, cy, cells, seed) * 0.7;
      const jy = 0.15 + hashPeriodic2D(cx, cy, cells, seed + 17) * 0.7;
      const px = cx + jx - x;
      const py = cy + jy - y;
      const d = Math.hypot(px, py);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        cellVal = hashPeriodic2D(cx, cy, cells, seed + 53);
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return { d1, d2, cellVal };
}
