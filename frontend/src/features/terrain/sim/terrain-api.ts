// Read-only queries over a decoded TerrainGrid plus the resolved surface
// table, and the dynamic blocker overlay (M3: buildings mark cells blocked;
// passability stays terrain's public concept). All query methods are
// allocation-free — this is the hot path for pathing and movement.
import type { Serializable } from '../../../core/index';
import type { ResolvedSurface } from '../../../content/load';
import {
  gridHeightAt,
  gridInBounds,
  gridIsRamp,
  gridPassable,
  gridSeparationLayer,
  gridStaticPassable,
  gridStepCost,
  type MovementClassCapabilities,
  type PassabilityGridData,
  type PassabilityGridView,
} from '../rules/index';
import type { TerrainGrid } from '../content';

export type { MovementClassCapabilities };

export interface TerrainApi extends PassabilityGridView {
  // Surface registry index at the cell.
  surfaceAt(x: number, y: number): number;
  // Deposit cargo index on the cell's surface, -1 when none.
  depositAt(x: number, y: number): number;
  ignoresBlockers(cls: number): boolean;
  ignoresHeight(cls: number): boolean;
  speedBpAt(x: number, y: number, cls?: number): number;
  // Dynamic blocker overlay: blocked cells are impassable for classes without ignoresBlockers.
  blocked(x: number, y: number): boolean;
  setBlocked(cells: readonly { x: number; y: number }[], value: boolean): void;
  // Wiring-time subscription (pathing/logistics register invalidation hooks); called
  // synchronously from setBlocked with the cells that actually changed
  // and the value they were set to.
  onBlockedChange(
    listener: (cells: readonly { x: number; y: number }[], blocked: boolean) => void,
  ): void;
}

// Module-facing serialization hooks for the overlay; the terrain module
// persists it via builder.state without broadcasting it as a global layer.
export interface TerrainBlockedStore {
  save(): Uint8Array;
  load(data: Serializable): void;
}

function buildApi(
  grid: TerrainGrid,
  surfaces: readonly ResolvedSurface[],
  classes: readonly MovementClassCapabilities[] = [],
): { api: TerrainApi; store: TerrainBlockedStore } {
  const { width, height } = grid;
  const blockedCells = new Uint8Array(width * height);
  const listeners: ((cells: readonly { x: number; y: number }[], blocked: boolean) => void)[] = [];
  const data: PassabilityGridData = {
    width,
    height,
    heights: grid.heights,
    surfaces: grid.surfaces,
    ramps: grid.ramps,
    surfaceList: surfaces,
    movementClasses: classes,
    blocked: blockedCells,
  };

  function idx(x: number, y: number): number {
    return y * width + x;
  }

  function inBounds(x: number, y: number): boolean {
    return gridInBounds(data, x, y);
  }

  const api: TerrainApi = {
    width,
    height,

    inBounds,
    heightAt(x, y) {
      return gridHeightAt(data, x, y);
    },
    surfaceAt(x, y) {
      if (!inBounds(x, y)) {
        return 0;
      }
      return grid.surfaces[idx(x, y)] ?? 0;
    },
    depositAt(x, y) {
      if (!inBounds(x, y)) {
        return -1;
      }
      const surface = surfaces[grid.surfaces[idx(x, y)] ?? 0];
      return surface?.deposit ?? -1;
    },
    isRamp(x, y) {
      return gridIsRamp(data, x, y);
    },
    ignoresBlockers(cls) {
      return classes[cls]?.ignoresBlockers === true;
    },
    ignoresHeight(cls) {
      return classes[cls]?.ignoresHeight === true;
    },
    separationLayer(cls) {
      return gridSeparationLayer(classes, cls);
    },
    passable(x, y, cls) {
      return gridPassable(data, x, y, cls);
    },
    staticPassable(x, y, cls) {
      return gridStaticPassable(data, x, y, cls);
    },
    stepCost(ax, ay, bx, by, cls) {
      return gridStepCost(data, ax, ay, bx, by, cls);
    },
    speedBpAt(x, y, cls) {
      if (!inBounds(x, y)) {
        return 0;
      }
      if (cls !== undefined && classes[cls]?.ignoresSurfaceSlow === true) {
        return 10000;
      }
      const surface = surfaces[grid.surfaces[idx(x, y)] ?? 0];
      return surface?.speedBp ?? 0;
    },
    blocked(x, y) {
      return inBounds(x, y) && blockedCells[idx(x, y)] === 1;
    },
    setBlocked(cells, value) {
      const changed: { x: number; y: number }[] = [];
      const next = value ? 1 : 0;
      for (const cell of cells) {
        if (!inBounds(cell.x, cell.y)) {
          continue;
        }
        const index = idx(cell.x, cell.y);
        if (blockedCells[index] !== next) {
          blockedCells[index] = next;
          changed.push({ x: cell.x, y: cell.y });
        }
      }
      if (changed.length === 0) {
        return;
      }
      for (const listener of listeners) {
        listener(changed, value);
      }
    },
    onBlockedChange(listener) {
      listeners.push(listener);
    },
  };

  const store: TerrainBlockedStore = {
    save() {
      return blockedCells.slice();
    },
    load(raw) {
      blockedCells.set(raw as Uint8Array);
    },
  };
  return { api, store };
}

export function createTerrainApi(
  grid: TerrainGrid,
  surfaces: readonly ResolvedSurface[],
  classes?: readonly MovementClassCapabilities[],
): TerrainApi {
  return buildApi(grid, surfaces, classes).api;
}

// The module variant additionally exposes the overlay's serialization hooks;
// plain createTerrainApi callers get the same api without the store.
export function createTerrainApiWithStore(
  grid: TerrainGrid,
  surfaces: readonly ResolvedSurface[],
  classes?: readonly MovementClassCapabilities[],
): { api: TerrainApi; blocked: TerrainBlockedStore } {
  const built = buildApi(grid, surfaces, classes);
  return { api: built.api, blocked: built.store };
}
