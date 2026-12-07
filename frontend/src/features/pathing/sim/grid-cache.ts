// Per-class lazy terrain baking and undirected connected components
// (ADR 0055). All arrays are pre-allocated TypedArrays; cells bake on first
// visit and invalidate locally when dynamic blockers change.
import { heightStepPassable } from '../../terrain/rules/index';
import type { TerrainApi } from '../../terrain/sim/index';

// Neighbour order for direction pick: N, E, S, W, NE, SE, SW, NW.
export const DIR_ORDER = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
] as const;

// dirMask bit layout matching DIR_ORDER indices 0..7.
export const DIR_N = 1;
export const DIR_E = 2;
export const DIR_S = 4;
export const DIR_W = 8;
export const DIR_NE = 16;
export const DIR_SE = 32;
export const DIR_SW = 64;
export const DIR_NW = 128;
export const DIR_CARDINAL = DIR_N | DIR_E | DIR_S | DIR_W;

const stepPassable = heightStepPassable;

// Sub-cell fixed-point cost scale (10 * 32 = 320 per flat ground cell).
export const COST_SCALE = 32;
export const GROUND_COST_SCALED = 320;
const DEFAULT_MAX_STEP_SCALED = 30 * COST_SCALE;
const SURFACE_CACHE_SIZE = 64;

export interface SlotCache {
  readonly width: number;
  readonly height: number;
  readonly size: number;
  readonly cls: number;
  readonly baked: Uint8Array;
  readonly dirMask: Uint8Array;
  readonly enterCost: Int32Array;
  maxStepScaled: number;
  readonly compId: Int32Array;
  compValid: boolean;
  readonly bfsQueue: Int32Array;
  ensureCellBaked(x: number, y: number, idx: number): boolean;
  ensureComponents(): void;
  sameComponent(ax: number, ay: number, bx: number, by: number): boolean;
  invalidate(cells: readonly { x: number; y: number }[]): void;
  reset(): void;
}

export function createSlotCache(terrain: TerrainApi, cls: number): SlotCache {
  const width = terrain.width;
  const height = terrain.height;
  const size = width * height;
  const baked = new Uint8Array(size);
  const dirMask = new Uint8Array(size);
  const enterCost = new Int32Array(size);
  const compId = new Int32Array(size);
  const bfsQueue = new Int32Array(size);
  const surfCost = new Int16Array(SURFACE_CACHE_SIZE).fill(-2);
  const clsIgnoresHeight = terrain.ignoresHeight(cls);
  const metaCost = new Int16Array(size).fill(-2);
  const metaHeight = new Int16Array(size);
  const metaRamp = new Uint8Array(size);

  // Surface caching assumes TerrainApi.stepCost depends only on destination
  // cell surface cost plus symmetric heightStepPassable (verified in
  // terrain/rules/passability.ts).
  function ensureCellMeta(cx: number, cy: number, ci: number): number {
    const mc = metaCost[ci] as number;
    if (mc !== -2) {
      return mc;
    }
    if (!terrain.passable(cx, cy, cls)) {
      metaCost[ci] = -1;
      return -1;
    }
    metaHeight[ci] = terrain.heightAt(cx, cy);
    metaRamp[ci] = terrain.isRamp(cx, cy) ? 1 : 0;
    const s = terrain.surfaceAt(cx, cy);
    if (s >= 0 && s < SURFACE_CACHE_SIZE) {
      const cached = surfCost[s] as number;
      if (cached >= 0) {
        metaCost[ci] = cached;
        return cached;
      }
    }
    for (let d = 0; d < 4; d++) {
      const nx = cx + (d === 1 ? 1 : d === 3 ? -1 : 0);
      const ny = cy + (d === 2 ? 1 : d === 0 ? -1 : 0);
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
        continue;
      }
      const into = terrain.stepCost(nx, ny, cx, cy, cls);
      if (into >= 0) {
        if (s >= 0 && s < SURFACE_CACHE_SIZE) {
          surfCost[s] = into;
        }
        metaCost[ci] = into;
        return into;
      }
    }
    metaCost[ci] = 0;
    return 0;
  }

  const cache: SlotCache = {
    width,
    height,
    size,
    cls,
    baked,
    dirMask,
    enterCost,
    maxStepScaled: DEFAULT_MAX_STEP_SCALED,
    compId,
    compValid: false,
    bfsQueue,

    ensureCellBaked(x, y, idx) {
      const b = baked[idx] as number;
      if (b !== 0) {
        return b === 2;
      }
      const c0 = ensureCellMeta(x, y, idx);
      if (c0 < 0) {
        baked[idx] = 1;
        dirMask[idx] = 0;
        enterCost[idx] = 0;
        return false;
      }
      baked[idx] = 2;
      const h0 = metaHeight[idx] as number;
      const r0 = metaRamp[idx] as number;
      let mask = 0;
      for (let d = 0; d < 4; d++) {
        const dx = d === 1 ? 1 : d === 3 ? -1 : 0;
        const dy = d === 2 ? 1 : d === 0 ? -1 : 0;
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) {
          continue;
        }
        const ni = ny * width + nx;
        const cn = ensureCellMeta(nx, ny, ni);
        if (
          cn >= 0 &&
          (clsIgnoresHeight ||
            h0 === (metaHeight[ni] as number) ||
            stepPassable(h0, metaHeight[ni] as number, r0, metaRamp[ni] as number))
        ) {
          mask |= 1 << d;
          const scaled = cn * COST_SCALE;
          if (scaled > cache.maxStepScaled) {
            cache.maxStepScaled = scaled;
          }
        }
      }
      const repEnter = (mask & DIR_CARDINAL) !== 0 ? c0 * COST_SCALE : 0;
      if (repEnter > cache.maxStepScaled) {
        cache.maxStepScaled = repEnter;
      }
      for (let i = 0; i < 4; i++) {
        const legMask = i === 0 ? 3 : i === 1 ? 6 : i === 2 ? 12 : 9;
        if ((mask & legMask) !== legMask) {
          continue;
        }
        const nx = x + (i < 2 ? 1 : -1);
        const ny = y + (i === 1 || i === 2 ? 1 : -1);
        const dni = ny * width + nx;
        const cd = ensureCellMeta(nx, ny, dni);
        if (cd < 0) {
          continue;
        }
        const hd = metaHeight[dni] as number;
        const rd = metaRamp[dni] as number;
        const f1i = y * width + nx;
        const f2i = ny * width + x;
        const h1 = metaHeight[f1i] as number;
        const h2 = metaHeight[f2i] as number;
        if (
          clsIgnoresHeight ||
          ((h0 === hd || stepPassable(h0, hd, r0, rd)) &&
            (h1 === hd || stepPassable(h1, hd, metaRamp[f1i] as number, rd)) &&
            (h2 === hd || stepPassable(h2, hd, metaRamp[f2i] as number, rd)))
        ) {
          mask |= 1 << (4 + i);
          const diagScaled = (((cd * 14) / 10) | 0) * COST_SCALE;
          if (diagScaled > cache.maxStepScaled) {
            cache.maxStepScaled = diagScaled;
          }
        }
      }
      dirMask[idx] = mask;
      enterCost[idx] = repEnter;
      return true;
    },

    ensureComponents() {
      if (cache.compValid) {
        return;
      }
      compId.fill(0);
      let nextComp = 0;
      for (let start = 0; start < size; start++) {
        if ((compId[start] as number) !== 0) {
          continue;
        }
        const sx = start % width;
        const sy = (start - sx) / width;
        if (!cache.ensureCellBaked(sx, sy, start)) {
          continue;
        }
        nextComp += 1;
        compId[start] = nextComp;
        let qHead = 0;
        let qTail = 0;
        bfsQueue[qTail++] = start;
        while (qHead < qTail) {
          const curr = bfsQueue[qHead++] as number;
          const cx = curr % width;
          const cy = (curr - cx) / width;
          const cMask = dirMask[curr] as number;
          for (let d = 0; d < 4; d++) {
            if ((cMask & (1 << d)) === 0) {
              continue;
            }
            const dir = DIR_ORDER[d];
            if (dir === undefined) {
              continue;
            }
            const nx = cx + dir[0];
            const ny = cy + dir[1];
            if (!terrain.inBounds(nx, ny)) {
              continue;
            }
            const ni = ny * width + nx;
            if ((compId[ni] as number) !== 0 || !cache.ensureCellBaked(nx, ny, ni)) {
              continue;
            }
            if (((dirMask[ni] as number) & (1 << ((d + 2) & 3))) === 0) {
              continue;
            }
            compId[ni] = nextComp;
            bfsQueue[qTail++] = ni;
          }
        }
      }
      cache.compValid = true;
    },

    sameComponent(ax, ay, bx, by) {
      if (!terrain.inBounds(ax, ay) || !terrain.inBounds(bx, by)) {
        return false;
      }
      cache.ensureComponents();
      const ca = compId[ay * width + ax] as number;
      if (ca === 0) {
        return false;
      }
      return ca === (compId[by * width + bx] as number);
    },

    invalidate(cells) {
      cache.compValid = false;
      for (const cell of cells) {
        for (let dy = -1; dy <= 1; dy++) {
          const ny = cell.y + dy;
          if (ny < 0 || ny >= height) {
            continue;
          }
          const rowOffset = ny * width;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cell.x + dx;
            if (nx >= 0 && nx < width) {
              const ci = rowOffset + nx;
              baked[ci] = 0;
              metaCost[ci] = -2;
            }
          }
        }
      }
    },

    reset() {
      baked.fill(0);
      surfCost.fill(-2);
      metaCost.fill(-2);
      cache.compValid = false;
      cache.maxStepScaled = DEFAULT_MAX_STEP_SCALED;
    },
  };

  return cache;
}
