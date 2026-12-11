// Deterministic sine-free 2D hash and bilinear value noise TSL nodes
// (safe across WebGPU/WGSL and ANGLE/D3D11 WebGL2 backends).
//
// Pitfalls & invariants:
// 1. Sine-based hashes (`fract(sin(dot(...)) * 43758.5453)`) suffer float32 phase
//    precision collapse on ANGLE/D3D11 WebGL2 and Intel iGPUs across +-340m outskirts
//    and long `uTime` offsets, producing visible grid banding; keep polynomial `fract`.
// 2. Never use native JS arithmetic (`*`, `+`, `-`, `/`) on TSL `Node` objects: JS
//    coerces nodes to `NaN` and TSL serializes `NaN.0` verbatim into Dawn WGSL
//    (`ShaderCompileError` at runtime). Always chain `.mul()` / `.add()` / `.sub()`.
// 3. `evalFtdHashCpu` and `evalFtdValueNoiseCpu` MUST stay algebraically identical
//    to `ftdHash` and `ftdValueNoise` so pre-baked `macroFieldTex` matches live TSL.
import { dot, float, floor, Fn, fract, mix, vec2, vec3 } from 'three/tsl';
import type { Node } from 'three/webgpu';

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

// ---------------------------------------------------------------------------
// Deterministic CPU-side periodic noise primitives for tileable procedural
// PBR & micro-detail DataTextures (`micro-detail-atlas`, `terrain-pbr-atlas`).
// ---------------------------------------------------------------------------

export function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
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
