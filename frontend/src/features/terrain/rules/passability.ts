// Shared read-only passability grid contract and deterministic cell/edge
// traversal primitives (ADR 0015 / ADR 0075). Used by both sim TerrainApi
// (truth blockedCells) and client KnownGrid (fog-safe known blockers) so
// passability and step costs cannot drift between simulation and preview.
import { floorDiv } from '../../../core/index';
import type { ResolvedSurface } from '../../../content/load';
import { heightStepPassable } from './edge';

const BASE_STEP_COST = 10;
const DIAGONAL_SCALE_NUM = 14;
const DIAGONAL_SCALE_DEN = 10;

export interface MovementClassCapabilities {
  readonly ignoresBlockers: boolean;
  readonly ignoresHeight: boolean;
  readonly ignoresSurfaceSlow: boolean;
  readonly layer?: 'ground' | 'air';
}

export interface PassabilityGridData {
  readonly width: number;
  readonly height: number;
  readonly heights: ArrayLike<number>;
  readonly surfaces: ArrayLike<number>;
  readonly ramps: ArrayLike<number>;
  readonly surfaceList: readonly ResolvedSurface[];
  readonly movementClasses?: readonly MovementClassCapabilities[];
  readonly blocked: ArrayLike<number>;
}

export interface PassabilityGridView {
  readonly width: number;
  readonly height: number;
  inBounds(x: number, y: number): boolean;
  heightAt(x: number, y: number): number;
  isRamp(x: number, y: number): boolean;
  separationLayer(cls: number): number;
  passable(x: number, y: number, cls: number): boolean;
  staticPassable(x: number, y: number, cls: number): boolean;
  stepCost(ax: number, ay: number, bx: number, by: number, cls: number): number;
}

export function gridInBounds(
  grid: { readonly width: number; readonly height: number },
  x: number,
  y: number,
): boolean {
  return x >= 0 && y >= 0 && x < grid.width && y < grid.height;
}

export function gridHeightAt(grid: PassabilityGridData, x: number, y: number): number {
  if (!gridInBounds(grid, x, y)) {
    return 0;
  }
  return grid.heights[y * grid.width + x] ?? 0;
}

export function gridIsRamp(grid: PassabilityGridData, x: number, y: number): boolean {
  return gridInBounds(grid, x, y) && (grid.ramps[y * grid.width + x] ?? 0) !== 0;
}

export function gridSeparationLayer(
  classes: readonly MovementClassCapabilities[] | undefined,
  cls: number,
): number {
  const m = classes?.[cls];
  if (m === undefined) {
    return 0;
  }
  if (m.layer !== undefined) {
    return m.layer === 'air' ? 1 : 0;
  }
  return m.ignoresBlockers && m.ignoresHeight ? 1 : 0;
}

export function separationCellKey(layer: number, cellIdx: number): number {
  return (layer << 24) | cellIdx;
}

function gridSurfaceCostAt(grid: PassabilityGridData, x: number, y: number, cls: number): number {
  const sIdx = grid.surfaces[y * grid.width + x] ?? 0;
  const raw = grid.surfaceList[sIdx]?.costs[cls] ?? -1;
  if (raw < 0) {
    return -1;
  }
  return grid.movementClasses?.[cls]?.ignoresSurfaceSlow === true ? BASE_STEP_COST : raw;
}

function gridStaticEdgePassable(
  grid: PassabilityGridData,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cls: number,
): boolean {
  if (gridSurfaceCostAt(grid, ax, ay, cls) < 0 || gridSurfaceCostAt(grid, bx, by, cls) < 0) {
    return false;
  }
  if (grid.movementClasses?.[cls]?.ignoresHeight === true) {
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

function gridEdgePassable(
  grid: PassabilityGridData,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cls: number,
): boolean {
  if (
    grid.movementClasses?.[cls]?.ignoresBlockers !== true &&
    ((grid.blocked[ay * grid.width + ax] ?? 0) !== 0 ||
      (grid.blocked[by * grid.width + bx] ?? 0) !== 0)
  ) {
    return false;
  }
  return gridStaticEdgePassable(grid, ax, ay, bx, by, cls);
}

export function gridPassable(
  grid: PassabilityGridData,
  x: number,
  y: number,
  cls: number,
): boolean {
  return (
    gridInBounds(grid, x, y) &&
    (grid.movementClasses?.[cls]?.ignoresBlockers === true ||
      (grid.blocked[y * grid.width + x] ?? 0) === 0) &&
    gridSurfaceCostAt(grid, x, y, cls) >= 0
  );
}

export function gridStaticPassable(
  grid: PassabilityGridData,
  x: number,
  y: number,
  cls: number,
): boolean {
  return gridInBounds(grid, x, y) && gridSurfaceCostAt(grid, x, y, cls) >= 0;
}

export function gridStepCost(
  grid: PassabilityGridData,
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
  if (dx > 1 || dy > 1 || !gridInBounds(grid, ax, ay) || !gridInBounds(grid, bx, by)) {
    return -1;
  }
  if (!gridEdgePassable(grid, ax, ay, bx, by, cls)) {
    return -1;
  }
  const cost = gridSurfaceCostAt(grid, bx, by, cls);
  if (dx === 1 && dy === 1) {
    // No corner cutting: all four orthogonal legs around the 2x2 quad must
    // be passable so diagonal step cost and reachability are symmetric.
    if (
      !gridEdgePassable(grid, ax, ay, bx, ay, cls) ||
      !gridEdgePassable(grid, ax, ay, ax, by, cls) ||
      !gridEdgePassable(grid, bx, ay, bx, by, cls) ||
      !gridEdgePassable(grid, ax, by, bx, by, cls)
    ) {
      return -1;
    }
    return floorDiv(cost * DIAGONAL_SCALE_NUM, DIAGONAL_SCALE_DEN);
  }
  return cost;
}

export function createPassabilityGridView(data: PassabilityGridData): PassabilityGridView {
  return {
    width: data.width,
    height: data.height,
    inBounds: (x, y) => gridInBounds(data, x, y),
    heightAt: (x, y) => gridHeightAt(data, x, y),
    isRamp: (x, y) => gridIsRamp(data, x, y),
    separationLayer: (cls) => gridSeparationLayer(data.movementClasses, cls),
    passable: (x, y, cls) => gridPassable(data, x, y, cls),
    staticPassable: (x, y, cls) => gridStaticPassable(data, x, y, cls),
    stepCost: (ax, ay, bx, by, cls) => gridStepCost(data, ax, ay, bx, by, cls),
  };
}
