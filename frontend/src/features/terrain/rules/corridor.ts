// Shared pure corridor, line-of-walk, aperture profile, and goal-snapping
// primitives over PassabilityGridView. Shared by simulation (movement/squads)
// and client preview (pathing/rules) to eliminate geometry drift.
import { clearanceAnchorCell, clearanceAnchorCenter } from './clearance';
import type { PassabilityGridView } from './passability';
import { spiralOffsets } from './spiral';

export const MAX_CORRIDOR_HALF_W = 4.5;
// Gate half-width inset from measured lateral clearance so lanes clear walls.
// Applied once when computing leftW/rightW; aperture computation reads the
// already-inset halfW without deducting GATE_CLEAR_INSET a second time.
export const GATE_CLEAR_INSET = 0.35;
export const CORRIDOR_WIDTH_GROWTH = 0.7;

const APERTURE_LOOKAHEAD = 4.5;
const APERTURE_DENOM_FLOOR = 0.8;
const APERTURE_MIN = 0.22;

const APERTURE_SMOOTH_SIDE = 0.25;
const APERTURE_SMOOTH_CENTER = 0.5;
const SNAP_SCORE_CELL_WEIGHT = 1024;

// Supercover continuous sub-cell DDA line walk between two world points.
export function lineWalkableOnGrid(
  grid: PassabilityGridView,
  cls: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  let cx = Math.floor(x0);
  let cy = Math.floor(y0);
  const ex = Math.floor(x1);
  const ey = Math.floor(y1);
  if (!grid.inBounds(cx, cy) || !grid.inBounds(ex, ey)) {
    return false;
  }
  if (!grid.passable(cx, cy, cls) || !grid.passable(ex, ey, cls)) {
    return false;
  }
  if (cx === ex && cy === ey) {
    return true;
  }
  const sx = ex > cx ? 1 : ex < cx ? -1 : 0;
  const sy = ey > cy ? 1 : ey < cy ? -1 : 0;
  const adx = Math.abs(x1 - x0);
  const ady = Math.abs(y1 - y0);
  const firstX = sx > 0 ? cx + 1 - x0 : x0 - cx;
  const firstY = sy > 0 ? cy + 1 - y0 : y0 - cy;
  let tMaxX = sx === 0 || adx === 0 ? Infinity : Math.max(0, firstX) / adx;
  let tMaxY = sy === 0 || ady === 0 ? Infinity : Math.max(0, firstY) / ady;
  const tDeltaX = sx === 0 || adx === 0 ? Infinity : 1 / adx;
  const tDeltaY = sy === 0 || ady === 0 ? Infinity : 1 / ady;
  while (cx !== ex || cy !== ey) {
    let nx = cx;
    let ny = cy;
    const canX = cx !== ex;
    const canY = cy !== ey;
    if (canX && canY && Math.abs(tMaxX - tMaxY) <= 1e-12) {
      nx += sx;
      ny += sy;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (canX && (!canY || tMaxX <= tMaxY)) {
      nx += sx;
      tMaxX += tDeltaX;
    } else {
      ny += sy;
      tMaxY += tDeltaY;
    }
    if (grid.stepCost(cx, cy, nx, ny, cls) < 0) {
      return false;
    }
    cx = nx;
    cy = ny;
  }
  return true;
}

// Ray-probe lateral clearance along unit normal (sxStep, syStep) in 0.5-cell increments.
export function probeLateralClearance(
  grid: PassabilityGridView,
  cls: number,
  px: number,
  py: number,
  sxStep: number,
  syStep: number,
  maxHalfW = MAX_CORRIDOR_HALF_W,
): number {
  let clear = 0;
  let prevCx = clearanceAnchorCell(px);
  let prevCy = clearanceAnchorCell(py);
  for (let d = 0.5; d <= maxHalfW + 1e-9; d += 0.5) {
    const sx = px + sxStep * d;
    const sy = py + syStep * d;
    const cx = clearanceAnchorCell(sx);
    const cy = clearanceAnchorCell(sy);
    if (!grid.inBounds(Math.floor(sx), Math.floor(sy)) || !grid.passable(cx, cy, cls)) {
      break;
    }
    if ((cx !== prevCx || cy !== prevCy) && grid.stepCost(prevCx, prevCy, cx, cy, cls) < 0) {
      break;
    }
    prevCx = cx;
    prevCy = cy;
    clear = d;
  }
  return clear;
}

// Lookahead corridor aperture profile over already-inset gate half-widths.
// Writes `count` aperture ratios in [APERTURE_MIN, 1] into `out`, optionally
// applying `smoothPasses` binomial passes for C1-smooth column morphing.
export function computeApertureProfile(
  arcs: ArrayLike<number>,
  halfWidths: ArrayLike<number>,
  count: number,
  nominalHalfW: number,
  out: Float64Array,
  smoothPasses = 0,
): void {
  if (count <= 0) {
    return;
  }
  const denom = Math.max(APERTURE_DENOM_FLOOR, nominalHalfW);
  for (let i = 0; i < count; i++) {
    const lookEnd = (arcs[i] ?? 0) + APERTURE_LOOKAHEAD;
    let minHalfW = nominalHalfW;
    for (let j = i; j < count; j++) {
      if ((arcs[j] ?? 0) > lookEnd) {
        break;
      }
      const hw = halfWidths[j] ?? 0;
      if (hw < minHalfW) {
        minHalfW = hw;
      }
    }
    out[i] = Math.max(APERTURE_MIN, Math.min(1, minHalfW / denom));
  }
  if (smoothPasses <= 0) {
    return;
  }
  let src: Float64Array = out;
  let dst: Float64Array = new Float64Array(count);
  for (let pass = 0; pass < smoothPasses; pass++) {
    for (let i = 0; i < count; i++) {
      const prev = src[i > 0 ? i - 1 : i] as number;
      const cur = src[i] as number;
      const next = src[i + 1 < count ? i + 1 : i] as number;
      dst[i] =
        APERTURE_SMOOTH_SIDE * prev + APERTURE_SMOOTH_CENTER * cur + APERTURE_SMOOTH_SIDE * next;
    }
    const tmp = src;
    src = dst;
    dst = tmp;
  }
  if (src !== out) {
    for (let i = 0; i < count; i++) {
      out[i] = src[i] as number;
    }
  }
}

// Spiral goal snapping around (goalX, goalY): picks the nearest passable cell
// (optionally filtered by `accept`, e.g. reachability), breaking ring ties by
// squared Euclidean distance toward the reference point (refX, refY).
export function snapPassableCell(
  grid: PassabilityGridView,
  cls: number,
  goalX: number,
  goalY: number,
  refX: number,
  refY: number,
  maxRing: number,
  accept?: (cx: number, cy: number) => boolean,
  earlyStopRingFloor?: number,
): { gx: number; gy: number } | null {
  const cx = Math.floor(goalX);
  const cy = Math.floor(goalY);
  if (!grid.inBounds(cx, cy)) {
    return null;
  }
  let bestX = -1;
  let bestY = -1;
  let bestScore = Infinity;
  let stopRing = maxRing;
  for (const [dx, dy] of spiralOffsets(cx, cy, grid.width, grid.height)) {
    const ring = Math.max(Math.abs(dx), Math.abs(dy));
    if (ring > stopRing) {
      break;
    }
    const sx = cx + dx;
    const sy = cy + dy;
    if (!grid.passable(sx, sy, cls) || (accept !== undefined && !accept(sx, sy))) {
      continue;
    }
    if (bestX < 0 && earlyStopRingFloor !== undefined && maxRing > earlyStopRingFloor) {
      stopRing = Math.min(maxRing, ring + 1);
    }
    const ccx = clearanceAnchorCenter(sx);
    const ccy = clearanceAnchorCenter(sy);
    const fdx = ccx - refX;
    const fdy = ccy - refY;
    const score = (dx * dx + dy * dy) * SNAP_SCORE_CELL_WEIGHT + (fdx * fdx + fdy * fdy);
    if (score < bestScore) {
      bestScore = score;
      bestX = sx;
      bestY = sy;
    }
  }
  return bestX >= 0 ? { gx: bestX, gy: bestY } : null;
}
