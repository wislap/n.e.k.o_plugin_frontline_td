// Fog-safe observer passability grid, anchor snapping, and formation footprint
// projection (ADR 0073). Leaf module shared by `client-route.ts` and
// `features/pathing/rules/index.ts`; reads strictly observer-visible channels
// (StructuresChannel, VisionMemoryChannel, optional paused non-blueprint drafts)
// and map terrain layers — never reads TERRAIN_BLOCKED_LAYER_ID.
import type { ContentDb, ResolvedMap } from '../../../content/index';
import { readChannel, readLayer, type Snapshot } from '../../../core/index';
import { STATE_BLUEPRINT, STATE_WAITING, StructuresChannel } from '../../construction/protocol';
import {
  clearanceAnchorCell,
  clearanceAnchorCenter,
  createPassabilityGridView,
  gridInBounds,
  gridPassable,
  gridSeparationLayer,
  gridStepCost,
  lineWalkableOnGrid,
  separationCellKey,
  snapPassableCell,
  spiralOffsets,
  type PassabilityGridData,
  type PassabilityGridView,
} from '../../terrain/rules/index';
import { VISION_STATE_LAYER_ID, VisionMemoryChannel } from '../../vision/protocol';

const GOAL_SNAP_RING = 6;
const FORMATION_PROJECT_RING = 10;

const gridViewCache = new WeakMap<KnownGrid, PassabilityGridView>();

export interface KnownGrid extends PassabilityGridData {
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
}

interface StructureRectTable {
  readonly handles: ArrayLike<number>;
  readonly kind: ArrayLike<number>;
  readonly x: ArrayLike<number>;
  readonly y: ArrayLike<number>;
  readonly state: ArrayLike<number>;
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

function markStructureTableBlocked(
  blocked: Uint8Array,
  width: number,
  height: number,
  db: ContentDb,
  table: StructureRectTable | null,
): void {
  if (table === null) {
    return;
  }
  for (let i = 0; i < table.handles.length; i++) {
    const state = table.state[i] ?? 0;
    if (state === STATE_BLUEPRINT || state === STATE_WAITING) {
      continue;
    }
    const kind = db.structures.byIndex(table.kind[i] ?? 0);
    if (kind === undefined) {
      continue;
    }
    markRectBlocked(
      blocked,
      width,
      height,
      table.x[i] ?? 0,
      table.y[i] ?? 0,
      kind.footprint.w,
      kind.footprint.h,
    );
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
  markStructureTableBlocked(blocked, width, height, db, readChannel(snapshot, StructuresChannel));
  markStructureTableBlocked(blocked, width, height, db, readChannel(snapshot, VisionMemoryChannel));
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

export function getKnownGridView(grid: KnownGrid): PassabilityGridView {
  let view = gridViewCache.get(grid);
  if (view === undefined) {
    view = createPassabilityGridView(grid);
    gridViewCache.set(grid, view);
  }
  return view;
}

export function clsIgnoresSurfaceSlow(grid: KnownGrid, cls: number): boolean {
  return grid.movementClasses?.[cls]?.ignoresSurfaceSlow === true;
}

export function isExplored(grid: KnownGrid, x: number, y: number): boolean {
  if (grid.fogLayer === null || !gridInBounds(grid, x, y)) {
    return true;
  }
  return (grid.fogLayer[y * grid.width + x] ?? 0) > 0;
}

export function knownPassable(grid: KnownGrid, x: number, y: number, cls: number): boolean {
  return gridPassable(grid, x, y, cls);
}

export function knownStepCost(
  grid: KnownGrid,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cls: number,
): number {
  return gridStepCost(grid, ax, ay, bx, by, cls);
}

export function knownLineWalkable(
  grid: KnownGrid,
  cls: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  return lineWalkableOnGrid(getKnownGridView(grid), cls, x0, y0, x1, y1);
}

export function snapAnchorGoal(
  grid: KnownGrid,
  goalX: number,
  goalY: number,
  refX: number,
  refY: number,
  cls: number,
): { gx: number; gy: number } | null {
  const cx = Math.floor(goalX);
  const cy = Math.floor(goalY);
  if (!gridInBounds(grid, cx, cy)) {
    return null;
  }
  if (knownPassable(grid, cx, cy, cls)) {
    return { gx: cx, gy: cy };
  }
  return snapPassableCell(getKnownGridView(grid), cls, goalX, goalY, refX, refY, GOAL_SNAP_RING);
}

export function findNearestPassableAnchor(
  grid: KnownGrid,
  px: number,
  py: number,
  cls: number,
): { ax: number; ay: number } | null {
  const bx = clearanceAnchorCell(px, grid.width);
  const by = clearanceAnchorCell(py, grid.height);
  if (knownPassable(grid, bx, by, cls)) {
    return { ax: bx, ay: by };
  }
  for (const [dx, dy] of spiralOffsets(bx, by, grid.width, grid.height)) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) > GOAL_SNAP_RING) {
      break;
    }
    const nx = bx + dx;
    const ny = by + dy;
    if (knownPassable(grid, nx, ny, cls)) {
      return { ax: nx, ay: ny };
    }
  }
  return null;
}

// Project formation ghost footprints onto passable non-overlapping cells around (centerX, centerY)
// using observer-known passability (mirrors squads/sim projectFormationSlots), isolated by
// separation layer so ground and air footprints do not displace each other.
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
    const layer = gridSeparationLayer(grid.movementClasses, m.cls);
    const off = offsets.get(m.handle) ?? { fwd: 0, right: 0 };
    const px = centerX + hx * off.fwd + rx * off.right;
    const py = centerY + hy * off.fwd + ry * off.right;
    const baseAx = clearanceAnchorCell(px, grid.width);
    const baseAy = clearanceAnchorCell(py, grid.height);

    let chosen: { x: number; y: number } | null = null;
    let fallback: { x: number; y: number } | null = null;
    for (const [dx, dy] of spiralOffsets(baseAx, baseAy, grid.width, grid.height)) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) > FORMATION_PROJECT_RING) {
        break;
      }
      const ax = baseAx + dx;
      const ay = baseAy + dy;
      if (!knownPassable(grid, ax, ay, m.cls)) {
        continue;
      }
      const cx = clearanceAnchorCenter(ax);
      const cy = clearanceAnchorCenter(ay);
      if (fallback === null) {
        fallback = { x: cx, y: cy };
      }
      if (used.has(separationCellKey(layer, ay * grid.width + ax))) {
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
    const slotAx = clearanceAnchorCell(slot.x, grid.width);
    const slotAy = clearanceAnchorCell(slot.y, grid.height);
    used.add(separationCellKey(layer, slotAy * grid.width + slotAx));
    result.push({ handle: m.handle, x: slot.x, y: slot.y });
  }
  return result;
}

function collectConnectedAnchorKeys(
  grid: KnownGrid,
  cls: number,
  startX: number,
  startY: number,
  centerX: number,
  centerY: number,
  maxRing: number,
): Set<number> {
  const visited = new Set<number>();
  if (!knownPassable(grid, startX, startY, cls)) {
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
        if (visited.has(nk) || knownStepCost(grid, x, y, nx, ny, cls) < 0) {
          continue;
        }
        visited.add(nk);
        queue.push(nk);
      }
    }
  }
  return visited;
}

// Mirror of movement/sim/slots.ts:collectSlots + intents.ts on KnownGrid so loose-unit
// hover previews predict the exact axis-aligned compact block created on right-click.
export function collectKnownSpiralSlots(
  grid: KnownGrid,
  targetX: number,
  targetY: number,
  cls: number,
  handles: readonly number[],
): { handle: number; x: number; y: number }[] {
  const n = handles.length;
  if (n === 0) {
    return [];
  }
  const tx = clearanceAnchorCell(targetX, grid.width);
  const ty = clearanceAnchorCell(targetY, grid.height);
  const fallback = {
    x: clearanceAnchorCenter(tx),
    y: clearanceAnchorCenter(ty),
  };
  const maxRing = Math.ceil(Math.sqrt(n)) + 8;
  const cells: { x: number; y: number }[] = [];
  const used = new Set<number>();

  // Pass 1: unobstructed line-walkable spiral cells.
  for (const [dx, dy] of spiralOffsets(tx, ty, grid.width, grid.height)) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) > maxRing || cells.length >= n) {
      break;
    }
    const x = tx + dx;
    const y = ty + dy;
    const key = y * grid.width + x;
    if (used.has(key) || !knownPassable(grid, x, y, cls)) {
      continue;
    }
    if (
      !knownLineWalkable(
        grid,
        cls,
        fallback.x,
        fallback.y,
        clearanceAnchorCenter(x),
        clearanceAnchorCenter(y),
      )
    ) {
      continue;
    }
    used.add(key);
    cells.push({ x, y });
  }

  // Pass 2: bounded BFS connected fallback around target so slots never jump across rivers/cliffs.
  if (cells.length < n) {
    let seed = knownPassable(grid, tx, ty, cls) ? { x: tx, y: ty } : (cells[0] ?? null);
    if (seed === null) {
      for (const [dx, dy] of spiralOffsets(tx, ty, grid.width, grid.height)) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) > maxRing) {
          break;
        }
        const sx = tx + dx;
        const sy = ty + dy;
        if (knownPassable(grid, sx, sy, cls)) {
          seed = { x: sx, y: sy };
          break;
        }
      }
    }
    const connected =
      seed !== null
        ? collectConnectedAnchorKeys(grid, cls, seed.x, seed.y, tx, ty, maxRing)
        : new Set<number>();
    for (const [dx, dy] of spiralOffsets(tx, ty, grid.width, grid.height)) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) > maxRing || cells.length >= n) {
        break;
      }
      const x = tx + dx;
      const y = ty + dy;
      const key = y * grid.width + x;
      if (used.has(key) || !connected.has(key) || !knownPassable(grid, x, y, cls)) {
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
      x: clearanceAnchorCenter(c.x),
      y: clearanceAnchorCenter(c.y),
    };
  });
}
