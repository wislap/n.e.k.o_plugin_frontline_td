import { describe, expect, it } from 'vitest';
import type { ContentDb, ResolvedMap } from '../../../content/index';
import type { Snapshot, Tick } from '../../../core/index';
import { toFactionId } from '../../../core/index';
import {
  STATE_BLUEPRINT,
  STATE_OPERATIONAL,
  STATE_RUIN,
  STATE_WAITING,
  StructuresChannel,
  type ConstructionStructures,
} from '../../construction/protocol';
import { TERRAIN_BLOCKED_LAYER_ID } from '../../terrain/protocol';
import { VISION_STATE_LAYER_ID } from '../../vision/protocol';
import { predictCorridorRoute } from './client-route';
import {
  buildKnownBlockerGrid,
  knownLineWalkable,
  knownPassable,
  knownStepCost,
  projectKnownFormationSlots,
} from './known-grid';

function makeDb(w: number, h: number, structureW = 1, structureH = 1): ContentDb {
  const surfaces = [
    { index: 0, id: 'grass', name: 'Grass', speedBp: 10000, deposit: -1, costs: [10] },
    { index: 1, id: 'cliff', name: 'Cliff', speedBp: 10000, deposit: -1, costs: [-1] },
  ];
  const structures = [
    {
      index: 0,
      id: 'wall',
      name: 'Wall',
      footprint: { w: structureW, h: structureH },
      blocksMovement: true,
      visual: { height: 1, color: '#888' },
      tags: [],
    },
  ];
  const movementClasses = [
    {
      id: 'test:ground',
      index: 0,
      ignoresBlockers: false,
      ignoresHeight: false,
      ignoresSurfaceSlow: false,
      layer: 'ground',
    },
  ];
  return {
    surfaces: { list: surfaces, byIndex: (i: number) => surfaces[i], byId: () => surfaces[0] },
    structures: {
      list: structures,
      byIndex: (i: number) => structures[i],
      byId: () => structures[0],
    },
    movementClasses: {
      list: movementClasses,
      byIndex: (i: number) => movementClasses[i],
      byId: () => movementClasses[0],
    },
  } as unknown as ContentDb;
}

function makeMap(width: number, height: number): ResolvedMap {
  return {
    id: 'test:map',
    width,
    height,
    grid: {
      width,
      height,
      heights: new Uint8Array(width * height),
      surfaces: new Uint16Array(width * height),
      ramps: new Uint8Array(width * height),
    },
  } as unknown as ResolvedMap;
}

function makeSnapshot(
  width: number,
  height: number,
  observer: number,
  structures: { x: number; y: number; state: number; faction: number }[],
  fogLayer: Uint8Array | null,
  hiddenBlockedLayer?: Uint8Array,
): Snapshot {
  const n = structures.length;
  const structChan: ConstructionStructures = {
    handles: new Float64Array(n),
    kind: new Uint16Array(n),
    x: new Uint16Array(n),
    y: new Uint16Array(n),
    faction: new Uint16Array(n),
    state: new Uint8Array(n),
    progressBp: new Uint16Array(n),
    hpBp: new Uint16Array(n),
    paidCostBp: new Uint32Array(n),
  };
  for (let i = 0; i < n; i++) {
    const s = structures[i];
    if (s === undefined) continue;
    structChan.handles[i] = i + 1;
    structChan.kind[i] = 0;
    structChan.x[i] = s.x;
    structChan.y[i] = s.y;
    structChan.faction[i] = s.faction;
    structChan.state[i] = s.state;
  }
  const layers: Record<string, Uint8Array> = {};
  if (fogLayer !== null) {
    layers[`${VISION_STATE_LAYER_ID}#${observer}`] = fogLayer;
  }
  if (hiddenBlockedLayer !== undefined) {
    layers[TERRAIN_BLOCKED_LAYER_ID] = hiddenBlockedLayer;
  }
  return {
    tick: 1 as Tick,
    observer: toFactionId(observer),
    layers,
    changedLayers: [],
    channels: { [StructuresChannel.id]: structChan },
    events: [],
  };
}

describe('pathing/rules client-route', () => {
  it('routes around visible structures and ruins while ignoring blueprints and waiting reservations', () => {
    const w = 12;
    const h = 9;
    const db = makeDb(w, h);
    const map = makeMap(w, h);
    const structs = [];
    for (let y = 1; y <= 6; y++) {
      structs.push({ x: 6, y, state: STATE_OPERATIONAL, faction: 1 });
    }
    structs.push({ x: 6, y: 7, state: STATE_RUIN, faction: 0 });
    // Blueprints and waiting reservations along row 0/8 do not block movement.
    structs.push({ x: 6, y: 0, state: STATE_BLUEPRINT, faction: 1 });
    structs.push({ x: 6, y: 8, state: STATE_WAITING, faction: 1 });
    const snap = makeSnapshot(w, h, 1, structs, null);
    const grid = buildKnownBlockerGrid(db, map, snap, 1);

    expect(knownPassable(grid, 6, 0, 0)).toBe(true);
    expect(knownPassable(grid, 6, 8, 0)).toBe(true);
    expect(knownPassable(grid, 6, 7, 0)).toBe(false);
    expect(knownPassable(grid, 6, 4, 0)).toBe(false);

    const route = predictCorridorRoute({
      grid,
      startX: 1.5,
      startY: 4.5,
      goalX: 10.5,
      goalY: 4.5,
      cls: 0,
    });
    expect(route.reachable).toBe(true);
    expect(route.samples.length).toBeGreaterThan(2);
    // Never intersects the operational wall column (x=6, y=1..7).
    for (const s of route.samples) {
      const cx = Math.floor(s.x);
      const cy = Math.floor(s.y);
      if (cx === 6) {
        expect(cy === 0 || cy === 8).toBe(true);
      }
    }
  });

  it('never reads TERRAIN_BLOCKED_LAYER_ID and never detours around unexplored fog obstacles', () => {
    const w = 14;
    const h = 7;
    const db = makeDb(w, h);
    const map = makeMap(w, h);
    const fog = new Uint8Array(w * h).fill(2);
    // Mark middle column x=7 as completely unexplored fog (0), while putting a
    // secret full-height wall inside TERRAIN_BLOCKED_LAYER_ID.
    const hiddenBlocked = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      fog[y * w + 7] = 0;
      hiddenBlocked[y * w + 7] = 1;
    }
    const snap = makeSnapshot(w, h, 1, [], fog, hiddenBlocked);
    const grid = buildKnownBlockerGrid(db, map, snap, 1);

    const route = predictCorridorRoute({
      grid,
      startX: 1.5,
      startY: 3.5,
      goalX: 12.5,
      goalY: 3.5,
      cls: 0,
    });
    expect(route.reachable).toBe(true);
    expect(route.samples.some((s) => s.inFog)).toBe(true);
    // Direct path straight across row 3.5 without revealing the hidden fog wall.
    for (const s of route.samples) {
      expect(Math.abs(s.y - 3.5)).toBeLessThan(0.5);
    }
  });

  it('pinches corridor width through narrow choke points and detects unreachable', () => {
    const w = 15;
    const h = 9;
    const db = makeDb(w, h);
    const map = makeMap(w, h);
    // Leave only a 1-cell gap at (7, 4).
    const structs = [];
    for (let y = 0; y < h; y++) {
      if (y !== 4) {
        structs.push({ x: 7, y, state: STATE_OPERATIONAL, faction: 1 });
      }
    }
    const snap = makeSnapshot(w, h, 1, structs, null);
    const grid = buildKnownBlockerGrid(db, map, snap, 1);

    const route = predictCorridorRoute({
      grid,
      startX: 2.5,
      startY: 4.5,
      goalX: 12.5,
      goalY: 4.5,
      cls: 0,
      targetHalfW: 2.5,
    });
    expect(route.reachable).toBe(true);
    const minWidth = Math.min(...route.samples.map((s) => s.leftW + s.rightW));
    const maxWidth = Math.max(...route.samples.map((s) => s.leftW + s.rightW));
    expect(minWidth).toBeLessThan(maxWidth);

    // Completely sealed wall returns reachable: false.
    const sealed = buildKnownBlockerGrid(
      db,
      map,
      makeSnapshot(
        w,
        h,
        1,
        [...structs, { x: 7, y: 4, state: STATE_OPERATIONAL, faction: 1 }],
        null,
      ),
      1,
    );
    const blockedRoute = predictCorridorRoute({
      grid: sealed,
      startX: 2.5,
      startY: 4.5,
      goalX: 12.5,
      goalY: 4.5,
      cls: 0,
    });
    expect(blockedRoute.reachable).toBe(false);
  });

  it('projects non-overlapping formation ghost footprints onto passable cells', () => {
    const w = 10;
    const h = 10;
    const db = makeDb(w, h);
    const map = makeMap(w, h);
    const snap = makeSnapshot(
      w,
      h,
      1,
      [{ x: 5, y: 5, state: STATE_OPERATIONAL, faction: 1 }],
      null,
    );
    const grid = buildKnownBlockerGrid(db, map, snap, 1);
    const members = [
      { handle: 1, radius: 0.35, range: 2, cls: 0 },
      { handle: 2, radius: 0.35, range: 5, cls: 0 },
    ] as const;
    const offsets = new Map([
      [1, { fwd: 0, right: 0 }],
      [2, { fwd: -1, right: 0 }],
    ]);
    const slots = projectKnownFormationSlots(grid, 5.5, 5.5, 1, 0, members, offsets);
    expect(slots).toHaveLength(2);
    for (const s of slots) {
      const cx = Math.floor(s.x);
      const cy = Math.floor(s.y);
      expect(cx === 5 && cy === 5).toBe(false);
    }
    const s0 = slots[0];
    const s1 = slots[1];
    expect(s0).toBeDefined();
    expect(s1).toBeDefined();
    if (s0 !== undefined && s1 !== undefined) {
      expect(s0.x === s1.x && s0.y === s1.y).toBe(false);
    }
  });

  it('respects movement class capabilities so air crosses walls, cliffs, and slow terrain while ground is blocked', () => {
    const w = 12;
    const h = 7;
    const surfaces = [
      { index: 0, id: 'grass', name: 'Grass', speedBp: 10000, deposit: -1, costs: [10, 10] },
      { index: 1, id: 'swamp', name: 'Swamp', speedBp: 5000, deposit: -1, costs: [20, 20] },
    ];
    const structures = [
      {
        index: 0,
        id: 'wall',
        name: 'Wall',
        footprint: { w: 1, h: 1 },
        blocksMovement: true,
        visual: { height: 1, color: '#888' },
        tags: [],
      },
    ];
    const movementClasses = [
      {
        id: 'test:ground',
        index: 0,
        ignoresBlockers: false,
        ignoresHeight: false,
        ignoresSurfaceSlow: false,
        layer: 'ground',
      },
      {
        id: 'test:air',
        index: 1,
        ignoresBlockers: true,
        ignoresHeight: true,
        ignoresSurfaceSlow: true,
        layer: 'air',
      },
    ];
    const db = {
      surfaces: { list: surfaces, byIndex: (i: number) => surfaces[i], byId: () => surfaces[0] },
      structures: {
        list: structures,
        byIndex: (i: number) => structures[i],
        byId: () => structures[0],
      },
      movementClasses: {
        list: movementClasses,
        byIndex: (i: number) => movementClasses[i],
        byId: (id: string) => movementClasses.find((c) => c.id === id),
      },
    } as unknown as ContentDb;

    const map = makeMap(w, h);
    // Raised un-ramped cliff on x >= 6 and slow swamp strip along x = 3..4.
    const { heights, surfaces: surfGrid } = map.grid;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (x >= 6) {
          heights[y * w + x] = 2;
        }
        if (x === 3 || x === 4) {
          surfGrid[y * w + x] = 1;
        }
      }
    }
    // Full operational wall column at x = 5.
    const structs = Array.from({ length: h }, (_, y) => ({
      x: 5,
      y,
      state: STATE_OPERATIONAL,
      faction: 1,
    }));
    const snap = makeSnapshot(w, h, 1, structs, null);
    const grid = buildKnownBlockerGrid(db, map, snap, 1);

    // Blocker cell (5, 3): blocked for ground (cls=0), passable for air (cls=1).
    expect(knownPassable(grid, 5, 3, 0)).toBe(false);
    expect(knownPassable(grid, 5, 3, 1)).toBe(true);

    // Un-ramped cliff step (5,3) -> (6,3) and wall+cliff line walkability.
    expect(knownStepCost(grid, 5, 3, 6, 3, 0)).toBe(-1);
    expect(knownStepCost(grid, 5, 3, 6, 3, 1)).toBe(10);
    expect(knownLineWalkable(grid, 0, 1.5, 3.5, 10.5, 3.5)).toBe(false);
    expect(knownLineWalkable(grid, 1, 1.5, 3.5, 10.5, 3.5)).toBe(true);

    // Slow swamp cell (3,3) -> (4,3): ground pays 20, air ignores surface slow and pays flat 10.
    expect(knownStepCost(grid, 3, 3, 4, 3, 0)).toBe(20);
    expect(knownStepCost(grid, 3, 3, 4, 3, 1)).toBe(10);

    const groundRoute = predictCorridorRoute({
      grid,
      startX: 1.5,
      startY: 3.5,
      goalX: 10.5,
      goalY: 3.5,
      cls: 0,
    });
    expect(groundRoute.reachable).toBe(false);

    const airRoute = predictCorridorRoute({
      grid,
      startX: 1.5,
      startY: 3.5,
      goalX: 10.5,
      goalY: 3.5,
      cls: 1,
    });
    expect(airRoute.reachable).toBe(true);
    for (const s of airRoute.samples) {
      expect(Math.abs(s.y - 3.5)).toBeLessThan(0.1);
      expect(s.speedFactor).toBe(1);
    }
  });

  it('reuses A* scratch cleanly across grid sizes and keeps heuristic admissible on fast road surfaces (cost < 10)', () => {
    const surfaces = [
      { index: 0, id: 'grass', name: 'Grass', speedBp: 10000, deposit: -1, costs: [10, 10] },
      { index: 1, id: 'road', name: 'Road', speedBp: 16500, deposit: -1, costs: [6, 6] },
    ];
    const movementClasses = [
      {
        id: 'test:ground',
        index: 0,
        ignoresBlockers: false,
        ignoresHeight: false,
        ignoresSurfaceSlow: false,
        layer: 'ground',
      },
      {
        id: 'test:air',
        index: 1,
        ignoresBlockers: true,
        ignoresHeight: true,
        ignoresSurfaceSlow: true,
        layer: 'air',
      },
    ];
    const db = {
      surfaces: { list: surfaces, byIndex: (i: number) => surfaces[i], byId: () => surfaces[0] },
      structures: { list: [], byIndex: () => undefined, byId: () => undefined },
      movementClasses: {
        list: movementClasses,
        byIndex: (i: number) => movementClasses[i],
        byId: (id: string) => movementClasses.find((c) => c.id === id),
      },
    } as unknown as ContentDb;

    // Small grid first, then larger grid, then small grid again to exercise scratch growth & stamp reuse.
    const smallMap = makeMap(10, 8);
    const bigMap = makeMap(24, 14);
    for (let x = 1; x <= 22; x++) {
      bigMap.grid.surfaces[6 * 24 + x] = 1; // fast road along row y = 6
    }

    const smallGrid = buildKnownBlockerGrid(db, smallMap, null, 1);
    const bigGrid = buildKnownBlockerGrid(db, bigMap, null, 1);

    const rSmall1 = predictCorridorRoute({
      grid: smallGrid,
      startX: 1.5,
      startY: 3.5,
      goalX: 8.5,
      goalY: 3.5,
      cls: 0,
    });
    const rBig = predictCorridorRoute({
      grid: bigGrid,
      startX: 2.5,
      startY: 6.5,
      goalX: 21.5,
      goalY: 6.5,
      cls: 0,
    });
    const rSmall2 = predictCorridorRoute({
      grid: smallGrid,
      startX: 1.5,
      startY: 3.5,
      goalX: 8.5,
      goalY: 3.5,
      cls: 0,
    });

    expect(rSmall1.reachable).toBe(true);
    expect(rSmall2).toEqual(rSmall1);
    expect(rBig.reachable).toBe(true);
    // Ground on fast road (cost=6) gets speedFactor clamped at 1.65; air ignores surface override and stays 1.0.
    expect(rBig.samples.every((s) => s.speedFactor > 1.5 && s.speedFactor <= 1.65)).toBe(true);
    expect(knownStepCost(bigGrid, 2, 6, 3, 6, 0)).toBe(6);
    expect(knownStepCost(bigGrid, 2, 6, 3, 6, 1)).toBe(10);
  });
});
