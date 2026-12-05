// Fog-safe observer passability grid, anchor snapping, and formation footprint
// projection (ADR 0073). Leaf module shared by `client-route.ts` and
// `features/pathing/rules/index.ts`; reads strictly observer-visible channels
// (StructuresChannel, VisionMemoryChannel, optional paused non-blueprint drafts)
// and map terrain layers — never reads TERRAIN_BLOCKED_LAYER_ID.
import type { ContentDb, ResolvedMap, ResolvedSurface } from '../../../content/index';
import { readChannel, readLayer, type Snapshot } from '../../../core/index';
import { STATE_BLUEPRINT, STATE_WAITING, StructuresChannel } from '../../construction/protocol';
import {
  CLEARANCE_HEAVY,
  CLEARANCE_STANDARD,
  HEAVY_COVER_OFFSETS,
  clearanceAnchorCell,
  clearanceAnchorCenter,
  clearanceFootprintSize,
  heightStepPassable,
  spiralOffsets,
  type ClearanceTier,
} from '../../terrain/rules/index';
import { VISION_STATE_LAYER_ID, VisionMemoryChannel } from '../../vision/protocol';

const COST_INF = 1e9;
const BASE_STEP_COST = 10;
const GOAL_SNAP_RING = 6;
const FORMATION_PROJECT_RING = 10;

interface KnownMovementClassCaps {
  readonly ignoresBlockers: boolean;
  readonly ignoresHeight: boolean;
  readonly ignoresSurfaceSlow: boolean;
}

export interface KnownGrid {
  readonly width: number;
  readonly height: number;
  readonly heights: ArrayLike<number>;
  readonly surfaces: ArrayLike<number>;
  readonly ramps: ArrayLike<number>;
  readonly surfaceList: readonly ResolvedSurface[];
  readonly movementClasses?: readonly KnownMovementClassCaps[];
  readonly blocked: Uint8Array;
  readonly fogLayer: ArrayLike<number> | null;
}

interface ExtraBlockerRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly blueprint?: boolean;
}

export interface KnownFormationMember {
  readonly handle: number;
  readonly radius: number;
  readonly range: number;
  readonly cls: number;
  readonly tier: ClearanceTier;
}

function markRectBlocked(
  blocked: Uint8Array,
  width: number,
  height: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): void {
  const x0 = Math.max(0, Math.floor(rx));
  const y0 = Math.max(0, Math.floor(ry));
  const x1 = Math.min(width, Math.ceil(rx + rw));
  const y1 = Math.min(height, Math.ceil(ry + rh));
  for (let y = y0; y < y1; y++) {
    const row = y * width;
    for (let x = x0; x < x1; x++) {
      blocked[row + x] = 1;
    }
  }
}

// Build a fog-safe KnownGrid using strictly observer-visible structures,
// fog memories, and local non-blueprint paused placement drafts.
export function buildKnownBlockerGrid(
  db: ContentDb,
  map: ResolvedMap,
  snapshot: Snapshot | null,
  observer: number,
  extraDrafts?: readonly ExtraBlockerRect[],
): KnownGrid {
  const { width, height, heights, surfaces, ramps } = map.grid;
  const blocked = new Uint8Array(width * height);
  const structures = readChannel(snapshot, StructuresChannel);
  if (structures !== null) {
    for (let i = 0; i < structures.handles.length; i++) {
      const state = structures.state[i] ?? 0;
      if (state === STATE_BLUEPRINT || state === STATE_WAITING) {
        continue;
      }
      const kind = db.structures.byIndex(structures.kind[i] ?? 0);
      if (kind === undefined) {
        continue;
      }
      markRectBlocked(
        blocked,
        width,
        height,
        structures.x[i] ?? 0,
        structures.y[i] ?? 0,
        kind.footprint.w,
        kind.footprint.h,
      );
    }
  }
  const memory = readChannel(snapshot, VisionMemoryChannel);
  if (memory !== null) {
    for (let i = 0; i < memory.handles.length; i++) {
      const state = memory.state[i] ?? 0;
      if (state === STATE_BLUEPRINT || state === STATE_WAITING) {
        continue;
      }
      const kind = db.structures.byIndex(memory.kind[i] ?? 0);
      if (kind === undefined) {
        continue;
      }
      markRectBlocked(
        blocked,
        width,
        height,
        memory.x[i] ?? 0,
        memory.y[i] ?? 0,
        kind.footprint.w,
        kind.footprint.h,
      );
    }
  }
  if (extraDrafts !== undefined) {
    for (const draft of extraDrafts) {
      if (draft.blueprint === true) {
        continue;
      }
      markRectBlocked(blocked, width, height, draft.x, draft.y, draft.w, draft.h);
    }
  }
  const fogLayer =
    snapshot === null ? null : readLayer(snapshot, `${VISION_STATE_LAYER_ID}#${observer}`);
  return {
    width,
    height,
    heights,
    surfaces,
    ramps,
    surfaceList: db.surfaces.list,
    movementClasses: db.movementClasses.list,
    blocked,
    fogLayer,
  };
}

export function inGridBounds(grid: KnownGrid, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < grid.width && y < grid.height;
}

function clsIgnoresBlockers(grid: KnownGrid, cls: number): boolean {
  return grid.movementClasses?.[cls]?.ignoresBlockers === true;
}

function clsIgnoresHeight(grid: KnownGrid, cls: number): boolean {
  return grid.movementClasses?.[cls]?.ignoresHeight === true;
}

export function clsIgnoresSurfaceSlow(grid: KnownGrid, cls: number): boolean {
  return grid.movementClasses?.[cls]?.ignoresSurfaceSlow === true;
}

function cellCost(grid: KnownGrid, x: number, y: number, cls: number): number {
  const sIdx = grid.surfaces[y * grid.width + x] ?? 0;
  const raw = grid.surfaceList[sIdx]?.costs[cls] ?? -1;
  if (raw < 0) {
    return -1;
  }
  return clsIgnoresSurfaceSlow(grid, cls) ? BASE_STEP_COST : raw;
}

export function isExplored(grid: KnownGrid, x: number, y: number): boolean {
  if (grid.fogLayer === null || !inGridBounds(grid, x, y)) {
    return true;
  }
  return (grid.fogLayer[y * grid.width + x] ?? 0) > 0;
}

function staticEdgeOk(
  grid: KnownGrid,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cls: number,
): boolean {
  if (cellCost(grid, ax, ay, cls) < 0 || cellCost(grid, bx, by, cls) < 0) {
    return false;
  }
  if (clsIgnoresHeight(grid, cls)) {
    return true;
  }
  const ai = ay * grid.width + ax;
  const bi = by * grid.width + bx;
  return heightStepPassable(
    grid.heights[ai] ?? 0,
    grid.heights[bi] ?? 0,
    grid.ramps[ai] ?? 0,
    grid.ramps[bi] ?? 0,
  );
}

function knownEdgeOk(
  grid: KnownGrid,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cls: number,
): boolean {
  if (
    !clsIgnoresBlockers(grid, cls) &&
    ((grid.blocked[ay * grid.width + ax] ?? 0) !== 0 ||
      (grid.blocked[by * grid.width + bx] ?? 0) !== 0)
  ) {
    return false;
  }
  return staticEdgeOk(grid, ax, ay, bx, by, cls);
}

export function knownPassable(
  grid: KnownGrid,
  x: number,
  y: number,
  cls: number,
  tier: ClearanceTier = CLEARANCE_STANDARD,
): boolean {
  if (tier === CLEARANCE_HEAVY) {
    if (!inGridBounds(grid, x, y) || !inGridBounds(grid, x + 1, y + 1)) {
      return false;
    }
    return (
      knownEdgeOk(grid, x, y, x + 1, y, cls) &&
      knownEdgeOk(grid, x, y, x, y + 1, cls) &&
      knownEdgeOk(grid, x + 1, y, x + 1, y + 1, cls) &&
      knownEdgeOk(grid, x, y + 1, x + 1, y + 1, cls)
    );
  }
  return (
    inGridBounds(grid, x, y) &&
    (clsIgnoresBlockers(grid, cls) || (grid.blocked[y * grid.width + x] ?? 0) === 0) &&
    cellCost(grid, x, y, cls) >= 0
  );
}

function knownStepCost0(
  grid: KnownGrid,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cls: number,
): number {
  if (ax === bx && ay === by) {
    return -1;
  }
  const dx = Math.abs(bx - ax);
  const dy = Math.abs(by - ay);
  if (dx > 1 || dy > 1 || !inGridBounds(grid, ax, ay) || !inGridBounds(grid, bx, by)) {
    return -1;
  }
  if (!knownEdgeOk(grid, ax, ay, bx, by, cls)) {
    return -1;
  }
  const cost = cellCost(grid, bx, by, cls);
  if (dx === 1 && dy === 1) {
    if (
      !knownEdgeOk(grid, ax, ay, bx, ay, cls) ||
      !knownEdgeOk(grid, ax, ay, ax, by, cls) ||
      !knownEdgeOk(grid, bx, ay, bx, by, cls) ||
      !knownEdgeOk(grid, ax, by, bx, by, cls)
    ) {
      return -1;
    }
    return Math.floor((cost * 14) / 10);
  }
  return cost;
}

export function knownStepCost(
  grid: KnownGrid,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cls: number,
  tier: ClearanceTier = CLEARANCE_STANDARD,
): number {
  if (tier === CLEARANCE_STANDARD) {
    return knownStepCost0(grid, ax, ay, bx, by, cls);
  }
  if (ax === bx && ay === by) {
    return -1;
  }
  const dx = Math.abs(bx - ax);
  const dy = Math.abs(by - ay);
  if (dx > 1 || dy > 1) {
    return -1;
  }
  if (
    !knownPassable(grid, ax, ay, cls, CLEARANCE_HEAVY) ||
    !knownPassable(grid, bx, by, cls, CLEARANCE_HEAVY)
  ) {
    return -1;
  }
  if (
    dx === 1 &&
    dy === 1 &&
    (!knownPassable(grid, bx, ay, cls, CLEARANCE_HEAVY) ||
      !knownPassable(grid, ax, by, cls, CLEARANCE_HEAVY))
  ) {
    return -1;
  }
  const c00 = knownStepCost0(grid, ax, ay, bx, by, cls);
  if (c00 < 0) return -1;
  const c10 = knownStepCost0(grid, ax + 1, ay, bx + 1, by, cls);
  if (c10 < 0) return -1;
  const c01 = knownStepCost0(grid, ax, ay + 1, bx, by + 1, cls);
  if (c01 < 0) return -1;
  const c11 = knownStepCost0(grid, ax + 1, ay + 1, bx + 1, by + 1, cls);
  if (c11 < 0) return -1;
  return Math.max(c00, c10, c01, c11);
}

// DDA supercover line-of-sight walkability mirroring features/movement/sim/line.ts.
export function knownLineWalkable(
  grid: KnownGrid,
  cls: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  tier: ClearanceTier,
): boolean {
  let cx = clearanceAnchorCell(x0, tier);
  let cy = clearanceAnchorCell(y0, tier);
  const ex = clearanceAnchorCell(x1, tier);
  const ey = clearanceAnchorCell(y1, tier);
  if (!knownPassable(grid, cx, cy, cls, tier) || !knownPassable(grid, ex, ey, cls, tier)) {
    return false;
  }
  if (cx === ex && cy === ey) {
    return true;
  }
  const ox = tier === CLEARANCE_HEAVY ? x0 - 0.5 : x0;
  const oy = tier === CLEARANCE_HEAVY ? y0 - 0.5 : y0;
  const tx = tier === CLEARANCE_HEAVY ? x1 - 0.5 : x1;
  const ty = tier === CLEARANCE_HEAVY ? y1 - 0.5 : y1;
  const dx = tx - ox;
  const dy = ty - oy;
  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  const tDeltaX = absDx > 1e-12 ? 1 / absDx : COST_INF;
  const tDeltaY = absDy > 1e-12 ? 1 / absDy : COST_INF;
  let tMaxX = absDx > 1e-12 ? (dx > 0 ? cx + 1 - ox : ox - cx) / absDx : COST_INF;
  let tMaxY = absDy > 1e-12 ? (dy > 0 ? cy + 1 - oy : oy - cy) / absDy : COST_INF;
  const maxSteps = (Math.abs(ex - cx) + Math.abs(ey - cy)) * 2 + 4;
  for (let i = 0; i < maxSteps && (cx !== ex || cy !== ey); i++) {
    let nx = cx;
    let ny = cy;
    if (Math.abs(tMaxX - tMaxY) < 1e-9) {
      nx += stepX;
      ny += stepY;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (tMaxX < tMaxY) {
      nx += stepX;
      tMaxX += tDeltaX;
    } else {
      ny += stepY;
      tMaxY += tDeltaY;
    }
    if (knownStepCost(grid, cx, cy, nx, ny, cls, tier) < 0) {
      return false;
    }
    cx = nx;
    cy = ny;
  }
  return cx === ex && cy === ey;
}

export function snapAnchorGoal(
  grid: KnownGrid,
  goalX: number,
  goalY: number,
  refX: number,
  refY: number,
  cls: number,
  tier: ClearanceTier,
): { gx: number; gy: number } | null {
  const cx = Math.floor(goalX);
  const cy = Math.floor(goalY);
  if (!inGridBounds(grid, cx, cy)) {
    return null;
  }
  if (tier === CLEARANCE_STANDARD) {
    if (knownPassable(grid, cx, cy, cls, CLEARANCE_STANDARD)) {
      return { gx: cx, gy: cy };
    }
  } else {
    for (const [ox, oy] of HEAVY_COVER_OFFSETS) {
      const ax = cx - ox;
      const ay = cy - oy;
      if (knownPassable(grid, ax, ay, cls, CLEARANCE_HEAVY)) {
        return { gx: ax, gy: ay };
      }
    }
  }
  let bestScore = Infinity;
  let bestX = -1;
  let bestY = -1;
  for (const [dx, dy] of spiralOffsets(cx, cy, grid.width, grid.height)) {
    const ring = Math.max(Math.abs(dx), Math.abs(dy));
    if (ring > GOAL_SNAP_RING) {
      break;
    }
    const sx = cx + dx;
    const sy = cy + dy;
    if (!knownPassable(grid, sx, sy, cls, tier)) {
      continue;
    }
    const ccx = clearanceAnchorCenter(sx, tier);
    const ccy = clearanceAnchorCenter(sy, tier);
    const faceDistSq = (ccx - refX) * (ccx - refX) + (ccy - refY) * (ccy - refY);
    const score = (dx * dx + dy * dy) * 1024 + faceDistSq;
    if (score < bestScore) {
      bestScore = score;
      bestX = sx;
      bestY = sy;
    }
  }
  return bestX >= 0 ? { gx: bestX, gy: bestY } : null;
}

export function findNearestPassableAnchor(
  grid: KnownGrid,
  px: number,
  py: number,
  cls: number,
  tier: ClearanceTier,
): { ax: number; ay: number } | null {
  const bx = clearanceAnchorCell(px, tier, grid.width);
  const by = clearanceAnchorCell(py, tier, grid.height);
  if (knownPassable(grid, bx, by, cls, tier)) {
    return { ax: bx, ay: by };
  }
  for (const [dx, dy] of spiralOffsets(bx, by, grid.width, grid.height)) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) > GOAL_SNAP_RING) {
      break;
    }
    const nx = bx + dx;
    const ny = by + dy;
    if (knownPassable(grid, nx, ny, cls, tier)) {
      return { ax: nx, ay: ny };
    }
  }
  return null;
}

function markFootprint(
  used: Set<number>,
  width: number,
  height: number,
  cx: number,
  cy: number,
  tier: ClearanceTier,
): void {
  const ax = clearanceAnchorCell(cx, tier);
  const ay = clearanceAnchorCell(cy, tier);
  const size = clearanceFootprintSize(tier);
  for (let dy = 0; dy < size; dy++) {
    const y = ay + dy;
    if (y < 0 || y >= height) continue;
    for (let dx = 0; dx < size; dx++) {
      const x = ax + dx;
      if (x < 0 || x >= width) continue;
      used.add(y * width + x);
    }
  }
}

function footprintFree(
  used: ReadonlySet<number>,
  width: number,
  cx: number,
  cy: number,
  tier: ClearanceTier,
): boolean {
  const ax = clearanceAnchorCell(cx, tier);
  const ay = clearanceAnchorCell(cy, tier);
  const size = clearanceFootprintSize(tier);
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      if (used.has((ay + dy) * width + (ax + dx))) {
        return false;
      }
    }
  }
  return true;
}

// Project formation ghost footprints onto passable non-overlapping cells around (centerX, centerY)
// using observer-known passability (mirrors squads/sim projectFormationSlots).
export function projectKnownFormationSlots(
  grid: KnownGrid,
  centerX: number,
  centerY: number,
  hx: number,
  hy: number,
  members: readonly KnownFormationMember[],
  offsets: ReadonlyMap<number, { fwd: number; right: number }>,
): { handle: number; x: number; y: number }[] {
  const result: { handle: number; x: number; y: number }[] = [];
  const used = new Set<number>();
  const rx = -hy;
  const ry = hx;

  for (const m of members) {
    const off = offsets.get(m.handle) ?? { fwd: 0, right: 0 };
    const px = centerX + hx * off.fwd + rx * off.right;
    const py = centerY + hy * off.fwd + ry * off.right;
    const baseAx = Math.min(Math.max(0, clearanceAnchorCell(px, m.tier)), grid.width - 1);
    const baseAy = Math.min(Math.max(0, clearanceAnchorCell(py, m.tier)), grid.height - 1);

    let chosen: { x: number; y: number } | null = null;
    let fallback: { x: number; y: number } | null = null;
    for (const [dx, dy] of spiralOffsets(baseAx, baseAy, grid.width, grid.height)) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) > FORMATION_PROJECT_RING) {
        break;
      }
      const ax = baseAx + dx;
      const ay = baseAy + dy;
      if (!knownPassable(grid, ax, ay, m.cls, m.tier)) {
        continue;
      }
      const cx = clearanceAnchorCenter(ax, m.tier);
      const cy = clearanceAnchorCenter(ay, m.tier);
      if (fallback === null) {
        fallback = { x: cx, y: cy };
      }
      if (!footprintFree(used, grid.width, cx, cy, m.tier)) {
        continue;
      }
      chosen = { x: cx, y: cy };
      break;
    }
    const slot = chosen ??
      fallback ?? {
        x: Math.min(Math.max(0.5, centerX), grid.width - 0.5),
        y: Math.min(Math.max(0.5, centerY), grid.height - 0.5),
      };
    markFootprint(used, grid.width, grid.height, slot.x, slot.y, m.tier);
    result.push({ handle: m.handle, x: slot.x, y: slot.y });
  }
  return result;
}

function collectConnectedAnchorKeys(
  grid: KnownGrid,
  cls: number,
  tier: ClearanceTier,
  startX: number,
  startY: number,
  centerX: number,
  centerY: number,
  maxRing: number,
): Set<number> {
  const visited = new Set<number>();
  if (!knownPassable(grid, startX, startY, cls, tier)) {
    return visited;
  }
  const seedKey = startY * grid.width + startX;
  const queue: number[] = [seedKey];
  visited.add(seedKey);
  for (let qi = 0; qi < queue.length; qi++) {
    const k = queue[qi];
    if (k === undefined) continue;
    const x = k % grid.width;
    const y = (k - x) / grid.width;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (
          nx < 0 ||
          ny < 0 ||
          nx >= grid.width ||
          ny >= grid.height ||
          Math.max(Math.abs(nx - centerX), Math.abs(ny - centerY)) > maxRing
        ) {
          continue;
        }
        const nk = ny * grid.width + nx;
        if (visited.has(nk) || !knownPassable(grid, nx, ny, cls, tier)) {
          continue;
        }
        if (
          dx !== 0 &&
          dy !== 0 &&
          (!knownPassable(grid, x + dx, y, cls, tier) || !knownPassable(grid, x, y + dy, cls, tier))
        ) {
          continue;
        }
        visited.add(nk);
        queue.push(nk);
      }
    }
  }
  return visited;
}

// Mirror of movement/sim/slots.ts:collectSlots + intents.ts:138-165 on KnownGrid so loose-unit
// hover previews predict the exact axis-aligned compact block created on right-click.
export function collectKnownSpiralSlots(
  grid: KnownGrid,
  targetX: number,
  targetY: number,
  cls: number,
  tier: ClearanceTier,
  handles: readonly number[],
): { handle: number; x: number; y: number }[] {
  const n = handles.length;
  if (n === 0) {
    return [];
  }
  const tx = clearanceAnchorCell(targetX, tier, grid.width);
  const ty = clearanceAnchorCell(targetY, tier, grid.height);
  const fallback = {
    x: clearanceAnchorCenter(tx, tier),
    y: clearanceAnchorCenter(ty, tier),
  };
  const step = clearanceFootprintSize(tier);
  const maxRing = Math.ceil(Math.sqrt(n)) * step + 8;
  const cells: { x: number; y: number }[] = [];
  const used = new Set<number>();

  // Pass 1: unobstructed line-walkable spiral cells (mirrors intents.ts lines 138-155).
  for (const [dx, dy] of spiralOffsets(tx, ty, grid.width, grid.height)) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) > maxRing || cells.length >= n) {
      break;
    }
    const x = tx + dx;
    const y = ty + dy;
    const key = y * grid.width + x;
    if (used.has(key) || !knownPassable(grid, x, y, cls, tier)) {
      continue;
    }
    if (
      !knownLineWalkable(
        grid,
        cls,
        fallback.x,
        fallback.y,
        clearanceAnchorCenter(x, tier),
        clearanceAnchorCenter(y, tier),
        tier,
      )
    ) {
      continue;
    }
    if (step > 1 && cells.some((c) => Math.max(Math.abs(x - c.x), Math.abs(y - c.y)) < step)) {
      continue;
    }
    used.add(key);
    cells.push({ x, y });
  }

  // Pass 2: bounded BFS connected fallback around target so slots never jump across rivers/cliffs.
  if (cells.length < n) {
    let seed = knownPassable(grid, tx, ty, cls, tier) ? { x: tx, y: ty } : (cells[0] ?? null);
    if (seed === null) {
      for (const [dx, dy] of spiralOffsets(tx, ty, grid.width, grid.height)) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) > maxRing) {
          break;
        }
        const sx = tx + dx;
        const sy = ty + dy;
        if (knownPassable(grid, sx, sy, cls, tier)) {
          seed = { x: sx, y: sy };
          break;
        }
      }
    }
    const connected =
      seed !== null
        ? collectConnectedAnchorKeys(grid, cls, tier, seed.x, seed.y, tx, ty, maxRing)
        : new Set<number>();
    for (const [dx, dy] of spiralOffsets(tx, ty, grid.width, grid.height)) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) > maxRing || cells.length >= n) {
        break;
      }
      const x = tx + dx;
      const y = ty + dy;
      const key = y * grid.width + x;
      if (used.has(key) || !connected.has(key) || !knownPassable(grid, x, y, cls, tier)) {
        continue;
      }
      if (step > 1 && cells.some((c) => Math.max(Math.abs(x - c.x), Math.abs(y - c.y)) < step)) {
        continue;
      }
      used.add(key);
      cells.push({ x, y });
    }
  }

  if (cells.length === 0) {
    cells.push({ x: tx, y: ty });
  }
  return handles.map((handle, i) => {
    const c = cells[i % cells.length] ?? { x: tx, y: ty };
    return {
      handle,
      x: clearanceAnchorCenter(c.x, tier),
      y: clearanceAnchorCenter(c.y, tier),
    };
  });
}
