// Fog-safe client route & corridor-width envelope predictor (ADR 0073).
// Runs purely on observer-visible KnownGrid (built in ./known-grid).
import {
  CLEARANCE_HEAVY,
  CLEARANCE_STANDARD,
  clearanceAnchorCell,
  clearanceAnchorCenter,
  type ClearanceTier,
} from '../../terrain/rules/index';
import {
  clsIgnoresSurfaceSlow,
  findNearestPassableAnchor,
  inGridBounds,
  isExplored,
  knownLineWalkable,
  knownPassable,
  knownStepCost,
  snapAnchorGoal,
  type KnownGrid,
} from './known-grid';

const COST_INF = 1e9;
const ASTAR_NODE_BUDGET = 6000;
const RESAMPLE_STEP = 1.25;
const MAX_CORRIDOR_HALF_W = 4.5;
const CORRIDOR_CLEAR_INSET = 0.35;
const CORRIDOR_WIDTH_GROWTH = 0.7;
const APERTURE_LOOKAHEAD = 4.5;
const APERTURE_DENOM_FLOOR = 0.8;
const APERTURE_MIN = 0.22;

// 8-neighbour offsets matching terrain/pathing step rules.
const DIRS: readonly (readonly [number, number])[] = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
];

export interface CorridorSample {
  readonly x: number;
  readonly y: number;
  readonly arc: number;
  readonly tx: number;
  readonly ty: number;
  readonly leftW: number;
  readonly rightW: number;
  readonly aperture: number;
  readonly inFog: boolean;
  readonly speedFactor: number;
}

export interface PredictedCorridorRoute {
  readonly reachable: boolean;
  readonly usedTier: ClearanceTier;
  readonly goalX: number;
  readonly goalY: number;
  readonly arcLength: number;
  readonly samples: readonly CorridorSample[];
}

interface PredictCorridorOptions {
  readonly grid: KnownGrid;
  readonly startX: number;
  readonly startY: number;
  readonly goalX: number;
  readonly goalY: number;
  readonly cls: number;
  readonly preferredTier: ClearanceTier;
  readonly targetHalfW?: number;
}

class MinHeap {
  readonly idx: number[] = [];
  readonly prio: number[] = [];

  push(nodeIdx: number, f: number): void {
    this.idx.push(nodeIdx);
    this.prio.push(f);
    let i = this.idx.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if ((this.prio[p] ?? 0) <= (this.prio[i] ?? 0)) {
        break;
      }
      const ti = this.idx[p] ?? 0;
      const tp = this.prio[p] ?? 0;
      this.idx[p] = this.idx[i] ?? 0;
      this.prio[p] = this.prio[i] ?? 0;
      this.idx[i] = ti;
      this.prio[i] = tp;
      i = p;
    }
  }

  pop(): number {
    const top = this.idx[0] ?? -1;
    const lastIdx = this.idx.pop() ?? 0;
    const lastPrio = this.prio.pop() ?? 0;
    if (this.idx.length > 0) {
      this.idx[0] = lastIdx;
      this.prio[0] = lastPrio;
      let i = 0;
      const n = this.idx.length;
      while (i < n) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < n && (this.prio[l] ?? 0) < (this.prio[smallest] ?? 0)) {
          smallest = l;
        }
        if (r < n && (this.prio[r] ?? 0) < (this.prio[smallest] ?? 0)) {
          smallest = r;
        }
        if (smallest === i) {
          break;
        }
        const ti = this.idx[i] ?? 0;
        const tp = this.prio[i] ?? 0;
        this.idx[i] = this.idx[smallest] ?? 0;
        this.prio[i] = this.prio[smallest] ?? 0;
        this.idx[smallest] = ti;
        this.prio[smallest] = tp;
        i = smallest;
      }
    }
    return top;
  }

  get size(): number {
    return this.idx.length;
  }
}

function astarCells(
  grid: KnownGrid,
  sx: number,
  sy: number,
  gx: number,
  gy: number,
  cls: number,
  tier: ClearanceTier,
): { x: number; y: number }[] | null {
  const w = grid.width;
  const total = w * grid.height;
  const startIdx = sy * w + sx;
  const goalIdx = gy * w + gx;
  if (startIdx === goalIdx) {
    return [{ x: clearanceAnchorCenter(sx, tier), y: clearanceAnchorCenter(sy, tier) }];
  }
  const gScore = new Float64Array(total).fill(COST_INF);
  const parent = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  gScore[startIdx] = 0;
  const heap = new MinHeap();
  const h0 =
    Math.max(Math.abs(gx - sx), Math.abs(gy - sy)) * 10 +
    Math.min(Math.abs(gx - sx), Math.abs(gy - sy)) * 4;
  heap.push(startIdx, h0);

  let expanded = 0;
  let reached = false;
  while (heap.size > 0 && expanded < ASTAR_NODE_BUDGET) {
    const cur = heap.pop();
    if (closed[cur] !== 0) {
      continue;
    }
    if (cur === goalIdx) {
      reached = true;
      break;
    }
    closed[cur] = 1;
    expanded += 1;
    const cx = cur % w;
    const cy = (cur - cx) / w;
    const curG = gScore[cur] ?? COST_INF;
    for (const dir of DIRS) {
      const nx = cx + dir[0];
      const ny = cy + dir[1];
      if (!inGridBounds(grid, nx, ny)) {
        continue;
      }
      const ni = ny * w + nx;
      if (closed[ni] !== 0) {
        continue;
      }
      const step = knownStepCost(grid, cx, cy, nx, ny, cls, tier);
      if (step < 0) {
        continue;
      }
      const nextG = curG + step;
      if (nextG < (gScore[ni] ?? COST_INF)) {
        gScore[ni] = nextG;
        parent[ni] = cur;
        const adx = Math.abs(gx - nx);
        const ady = Math.abs(gy - ny);
        const h = Math.max(adx, ady) * 10 + Math.min(adx, ady) * 4;
        heap.push(ni, nextG + h);
      }
    }
  }
  if (!reached) {
    return null;
  }
  const cells: { x: number; y: number }[] = [];
  let walk = goalIdx;
  while (walk !== -1) {
    const wx = walk % w;
    const wy = (walk - wx) / w;
    cells.push({ x: clearanceAnchorCenter(wx, tier), y: clearanceAnchorCenter(wy, tier) });
    if (walk === startIdx) {
      break;
    }
    walk = parent[walk] ?? -1;
  }
  cells.reverse();
  return cells;
}

function stringPullPolyline(
  grid: KnownGrid,
  cls: number,
  tier: ClearanceTier,
  rawPoints: readonly { x: number; y: number }[],
): { x: number; y: number }[] {
  const first = rawPoints[0];
  if (rawPoints.length <= 2 || first === undefined) {
    return [...rawPoints];
  }
  const pulled: { x: number; y: number }[] = [first];
  let anchorIdx = 0;
  while (anchorIdx < rawPoints.length - 1) {
    const anchor = rawPoints[anchorIdx];
    if (anchor === undefined) break;
    let nextIdx = anchorIdx + 1;
    for (let probe = rawPoints.length - 1; probe > anchorIdx + 1; probe--) {
      const candidate = rawPoints[probe];
      if (
        candidate !== undefined &&
        knownLineWalkable(grid, cls, anchor.x, anchor.y, candidate.x, candidate.y, tier)
      ) {
        nextIdx = probe;
        break;
      }
    }
    const chosen = rawPoints[nextIdx];
    if (chosen !== undefined) {
      pulled.push(chosen);
    }
    anchorIdx = nextIdx;
  }
  return pulled;
}

// One Chaikin corner-smoothing pass guarded by lineWalkable so curves stay obstacle-free.
function smoothPolylineCorners(
  grid: KnownGrid,
  cls: number,
  tier: ClearanceTier,
  pts: readonly { x: number; y: number }[],
): { x: number; y: number }[] {
  const first = pts[0];
  if (pts.length <= 2 || first === undefined) {
    return [...pts];
  }
  const out: { x: number; y: number }[] = [first];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const next = pts[i + 1];
    const outTail = out[out.length - 1];
    if (prev === undefined || cur === undefined || next === undefined || outTail === undefined) {
      continue;
    }
    const qx = cur.x * 0.75 + prev.x * 0.25;
    const qy = cur.y * 0.75 + prev.y * 0.25;
    const rx = cur.x * 0.75 + next.x * 0.25;
    const ry = cur.y * 0.75 + next.y * 0.25;
    if (
      knownLineWalkable(grid, cls, outTail.x, outTail.y, qx, qy, tier) &&
      knownLineWalkable(grid, cls, qx, qy, rx, ry, tier) &&
      knownLineWalkable(grid, cls, rx, ry, next.x, next.y, tier)
    ) {
      out.push({ x: qx, y: qy }, { x: rx, y: ry });
    } else {
      out.push(cur);
    }
  }
  const last = pts[pts.length - 1];
  if (last !== undefined) {
    out.push(last);
  }
  return out;
}

function probeLateralClearance(
  grid: KnownGrid,
  cls: number,
  tier: ClearanceTier,
  px: number,
  py: number,
  sxStep: number,
  syStep: number,
): number {
  let clear = 0;
  let prevCx = clearanceAnchorCell(px, tier);
  let prevCy = clearanceAnchorCell(py, tier);
  for (let d = 0.5; d <= MAX_CORRIDOR_HALF_W + 1e-9; d += 0.5) {
    const sx = px + sxStep * d;
    const sy = py + syStep * d;
    const cx = clearanceAnchorCell(sx, tier);
    const cy = clearanceAnchorCell(sy, tier);
    if (
      !inGridBounds(grid, Math.floor(sx), Math.floor(sy)) ||
      !knownPassable(grid, cx, cy, cls, tier)
    ) {
      break;
    }
    if (
      (cx !== prevCx || cy !== prevCy) &&
      knownStepCost(grid, prevCx, prevCy, cx, cy, cls, tier) < 0
    ) {
      break;
    }
    prevCx = cx;
    prevCy = cy;
    clear = d;
  }
  return clear;
}

function buildCorridorSamples(
  grid: KnownGrid,
  cls: number,
  tier: ClearanceTier,
  polyline: readonly { x: number; y: number }[],
  targetHalfW: number,
): { samples: CorridorSample[]; arcLength: number } {
  const resampled: { x: number; y: number; arc: number; tx: number; ty: number }[] = [];
  let totalArc = 0;
  for (let i = 0; i < polyline.length - 1; i++) {
    const a = polyline[i];
    const b = polyline[i + 1];
    if (a === undefined || b === undefined) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1e-6) {
      continue;
    }
    const tx = dx / len;
    const ty = dy / len;
    const steps = Math.max(1, Math.ceil(len / RESAMPLE_STEP));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      resampled.push({
        x: a.x + dx * t,
        y: a.y + dy * t,
        arc: totalArc + len * t,
        tx,
        ty,
      });
    }
    totalArc += len;
  }
  const tail = polyline[polyline.length - 1];
  if (tail !== undefined) {
    const prev = resampled[resampled.length - 1];
    resampled.push({
      x: tail.x,
      y: tail.y,
      arc: totalArc,
      tx: prev?.tx ?? 1,
      ty: prev?.ty ?? 0,
    });
  }

  const nominalHalfW = Math.max(0.45, Math.min(MAX_CORRIDOR_HALF_W, targetHalfW));
  const rawLeft = new Float64Array(resampled.length);
  const rawRight = new Float64Array(resampled.length);
  const inFogArr = new Uint8Array(resampled.length);
  const speedArr = new Float64Array(resampled.length);
  for (let i = 0; i < resampled.length; i++) {
    const pt = resampled[i];
    if (pt === undefined) continue;
    const cx = Math.max(0, Math.min(grid.width - 1, Math.floor(pt.x)));
    const cy = Math.max(0, Math.min(grid.height - 1, Math.floor(pt.y)));
    const inFog = !isExplored(grid, cx, cy);
    inFogArr[i] = inFog ? 1 : 0;
    if (inFog) {
      rawLeft[i] = nominalHalfW;
      rawRight[i] = nominalHalfW;
      speedArr[i] = 1.0;
    } else {
      if (clsIgnoresSurfaceSlow(grid, cls)) {
        speedArr[i] = 1.0;
      } else {
        const sIdx = grid.surfaces[cy * grid.width + cx] ?? 0;
        const rawCost = grid.surfaceList[sIdx]?.costs[cls] ?? 10;
        speedArr[i] = rawCost > 0 ? Math.max(0.45, Math.min(1.65, 10 / rawCost)) : 1.0;
      }
      const nx = -pt.ty;
      const ny = pt.tx;
      const rClear = probeLateralClearance(grid, cls, tier, pt.x, pt.y, nx, ny);
      const lClear = probeLateralClearance(grid, cls, tier, pt.x, pt.y, -nx, -ny);
      rawLeft[i] = Math.min(nominalHalfW, Math.max(0.25, lClear - CORRIDOR_CLEAR_INSET));
      rawRight[i] = Math.min(nominalHalfW, Math.max(0.25, rClear - CORRIDOR_CLEAR_INSET));
    }
  }

  // Backward choke propagation matching route-chain width smoothing (ADR 0056).
  for (let i = resampled.length - 2; i >= 0; i--) {
    rawLeft[i] = Math.min(
      rawLeft[i] ?? nominalHalfW,
      (rawLeft[i + 1] ?? nominalHalfW) + CORRIDOR_WIDTH_GROWTH,
    );
    rawRight[i] = Math.min(
      rawRight[i] ?? nominalHalfW,
      (rawRight[i + 1] ?? nominalHalfW) + CORRIDOR_WIDTH_GROWTH,
    );
  }

  const denom = Math.max(APERTURE_DENOM_FLOOR, nominalHalfW);
  const samples: CorridorSample[] = [];
  for (let i = 0; i < resampled.length; i++) {
    const pt = resampled[i];
    if (pt === undefined) continue;
    const lookEnd = pt.arc + APERTURE_LOOKAHEAD;
    let minHalfW = nominalHalfW;
    for (let j = i; j < resampled.length; j++) {
      const pj = resampled[j];
      if (pj === undefined || pj.arc > lookEnd) {
        break;
      }
      const hw = ((rawLeft[j] ?? 0) + (rawRight[j] ?? 0)) * 0.5;
      if (hw < minHalfW) {
        minHalfW = hw;
      }
    }
    const aperture = Math.max(APERTURE_MIN, Math.min(1, minHalfW / denom));
    samples.push({
      x: pt.x,
      y: pt.y,
      arc: pt.arc,
      tx: pt.tx,
      ty: pt.ty,
      leftW: rawLeft[i] ?? nominalHalfW,
      rightW: rawRight[i] ?? nominalHalfW,
      aperture,
      inFog: inFogArr[i] === 1,
      speedFactor: speedArr[i] ?? 1.0,
    });
  }
  return { samples, arcLength: totalArc };
}

// Predict a fog-safe route polyline + corridor width envelope from (startX, startY) to (goalX, goalY).
export function predictCorridorRoute(options: PredictCorridorOptions): PredictedCorridorRoute {
  const { grid, startX, startY, goalX, goalY, cls, preferredTier, targetHalfW = 1.1 } = options;
  const clampedStartX = Math.max(0.5, Math.min(grid.width - 0.5, startX));
  const clampedStartY = Math.max(0.5, Math.min(grid.height - 0.5, startY));
  const clampedGoalX = Math.max(0.5, Math.min(grid.width - 0.5, goalX));
  const clampedGoalY = Math.max(0.5, Math.min(grid.height - 0.5, goalY));

  const attempts = preferredTier === CLEARANCE_HEAVY ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const tier = attempt === 0 ? preferredTier : CLEARANCE_STANDARD;
    const startAnchor = findNearestPassableAnchor(grid, clampedStartX, clampedStartY, cls, tier);
    const goalSnap = snapAnchorGoal(
      grid,
      clampedGoalX,
      clampedGoalY,
      clampedStartX,
      clampedStartY,
      cls,
      tier,
    );
    if (startAnchor === null || goalSnap === null) {
      continue;
    }
    const rawCells = astarCells(
      grid,
      startAnchor.ax,
      startAnchor.ay,
      goalSnap.gx,
      goalSnap.gy,
      cls,
      tier,
    );
    if (rawCells === null) {
      continue;
    }
    const endCenter = {
      x: clearanceAnchorCenter(goalSnap.gx, tier),
      y: clearanceAnchorCenter(goalSnap.gy, tier),
    };
    const anchored = [{ x: clampedStartX, y: clampedStartY }, ...rawCells.slice(1, -1), endCenter];
    const pulled = stringPullPolyline(grid, cls, tier, anchored);
    const smoothed = smoothPolylineCorners(grid, cls, tier, pulled);
    const { samples, arcLength } = buildCorridorSamples(grid, cls, tier, smoothed, targetHalfW);
    return {
      reachable: true,
      usedTier: tier,
      goalX: endCenter.x,
      goalY: endCenter.y,
      arcLength,
      samples,
    };
  }

  // Fallback unreachable straight preview so the UI can clearly render red failure state.
  const dx = clampedGoalX - clampedStartX;
  const dy = clampedGoalY - clampedStartY;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const tx = dist > 1e-6 ? dx / dist : 1;
  const ty = dist > 1e-6 ? dy / dist : 0;
  const startFog = !isExplored(grid, Math.floor(clampedStartX), Math.floor(clampedStartY));
  const endFog = !isExplored(grid, Math.floor(clampedGoalX), Math.floor(clampedGoalY));
  return {
    reachable: false,
    usedTier: preferredTier,
    goalX: clampedGoalX,
    goalY: clampedGoalY,
    arcLength: dist,
    samples: [
      {
        x: clampedStartX,
        y: clampedStartY,
        arc: 0,
        tx,
        ty,
        leftW: 0.45,
        rightW: 0.45,
        aperture: 1,
        inFog: startFog,
        speedFactor: 1,
      },
      {
        x: clampedGoalX,
        y: clampedGoalY,
        arc: dist,
        tx,
        ty,
        leftW: 0.45,
        rightW: 0.45,
        aperture: 1,
        inFog: endFog,
        speedFactor: 1,
      },
    ],
  };
}
