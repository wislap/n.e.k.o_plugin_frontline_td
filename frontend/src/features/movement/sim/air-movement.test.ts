// Air movement class integration tests (ADR 0075): air units fly over
// blockers, cliffs, deep water/rock, ignore surface slowdowns, never push
// or get pushed by ground units in separation, never block ground
// construction, and stay deterministic across save/restore.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/load';
import { COMMAND_REJECTED, packHandle, toFactionId, toTick } from '../../../core/index';
import type { ResolvedUnit } from '../../../content/load';
import type { SimBuilder, SpawnInit } from '../../../kernel/index';
import { Faction, InWorld, createSimulation, restoreSimulation } from '../../../kernel/index';
import { denseUnits, must } from '../../../testing/index';
import {
  PlaceCommand,
  STATE_SITE,
  STATE_WAITING,
  StructuresChannel,
  WAITING_NONE,
  WAITING_UNITS_IN_WAY,
  type ConstructionStructures,
} from '../../construction/protocol';
import { createConstructionModule } from '../../construction/sim/index';
import {
  createLogisticsModule,
  structureParts as logisticsStructureParts,
  unitParts as logisticsUnitParts,
} from '../../logistics/sim/index';
import { createPathingModule } from '../../pathing/sim/index';
import {
  createProductionModule,
  structureParts as productionStructureParts,
} from '../../production/sim/index';
import { createTerrainModule } from '../../terrain/sim/index';
import { createUnitsModule, UnitKind, type FactionStart } from '../../units/sim/index';
import { MoveCommand } from '../protocol';
import { createMovementModule, moverComponents } from './index';

const F1 = toFactionId(1);
const DB = loadContent();
const MAT = must(DB.cargos.byId('frontline_td:material'), 'material').index;
const BASE = must(DB.structures.byId('frontline_td:main_base'), 'main_base');
const STATION = must(DB.structures.byId('frontline_td:station'), 'station');
const DRONE = must(DB.units.byId('frontline_td:interceptor_drone'), 'interceptor_drone');
const ROBOT = must(DB.units.byId('frontline_td:robot'), 'robot');
const GROUND_SURF = must(DB.surfaces.byId('frontline_td:ground'), 'ground').index;
const FOREST_SURF = must(DB.surfaces.byId('frontline_td:forest'), 'forest').index;
const DEEP_WATER_SURF = must(DB.surfaces.byId('frontline_td:deep_water'), 'deep_water').index;
const ROCK_SURF = must(DB.surfaces.byId('frontline_td:rock'), 'rock').index;

function buildAirWorld(opts: {
  width: number;
  height: number;
  fillSurface?: number;
  paint?: (surfaces: Uint16Array, heights: Uint8Array, w: number) => void;
  starts?: readonly FactionStart[];
}) {
  const { width, height, fillSurface = GROUND_SURF, paint, starts = [] } = opts;
  const surfaces = new Uint16Array(width * height).fill(fillSurface);
  const heights = new Uint8Array(width * height);
  const ramps = new Uint8Array(width * height);
  paint?.(surfaces, heights, width);
  const grid = { width, height, surfaces, heights, ramps };

  function buildModules() {
    const terrain = createTerrainModule(grid, DB.surfaces.list, DB.movementClasses.list);
    const pathing = createPathingModule(terrain.api, DB.movementClasses.list.length);
    terrain.api.onBlockedChange((c) => {
      pathing.api.invalidateCells(c);
    });
    const movement = createMovementModule(terrain.api, pathing.api);
    const logistics = createLogisticsModule(DB, terrain.api, { starts });
    terrain.api.onBlockedChange((c, b) => {
      logistics.blockersChanged(c, b);
    });
    const construction = createConstructionModule(DB, terrain.api, logistics, {
      structureParts: [logisticsStructureParts, productionStructureParts],
      starts,
    });
    const production = createProductionModule(DB);
    const units = createUnitsModule(DB, terrain.api, starts, [logisticsUnitParts]);
    return {
      terrain,
      modules: [
        terrain.module,
        pathing.module,
        movement,
        logistics,
        construction,
        production,
        units,
      ],
    };
  }

  const config = {
    seed: 17,
    factions: [{ id: F1 }],
    relations: [],
    grid: { width, height },
    rngStreams: [],
    controllers: [],
  };
  return { config, buildModules };
}

function unitInit(u: ResolvedUnit, x: number, y: number): SpawnInit {
  return [
    [UnitKind, { kind: u.index }],
    ...moverComponents(x + 0.5, y + 0.5, u.cellsPerTick, u.radius, u.movementClass),
    ...logisticsUnitParts(u),
  ];
}

describe('air movement layer (ADR 0075)', () => {
  it('flies across structures, cliffs, deep water/rock, and ignores surface slowdowns', () => {
    const w = buildAirWorld({
      width: 24,
      height: 12,
      paint(surfaces, heights, width) {
        for (let y = 0; y < 12; y++) {
          surfaces[y * width + 10] = DEEP_WATER_SURF;
          surfaces[y * width + 11] = ROCK_SURF;
          heights[y * width + 12] = 5;
        }
        for (let y = 0; y < 12; y++) {
          for (let x = 13; x <= 18; x++) {
            surfaces[y * width + x] = FOREST_SURF;
          }
        }
      },
      starts: [
        {
          faction: F1,
          structures: [
            { kind: BASE.index, x: 1, y: 1 },
            { kind: STATION.index, x: 8, y: 5 },
          ],
          stock: new Map([[MAT, 200]]),
        },
      ],
    });

    const b1 = w.buildModules();
    const spawnMod = {
      id: 'frontline_td:test.air_spawn',
      install(builder: SimBuilder) {
        builder.onStart((ctx) => {
          ctx.spawn([[Faction, { id: F1 }], [InWorld], ...unitInit(DRONE, 2, 5)]);
        });
      },
    };
    const sim = createSimulation(w.config, [...b1.modules, spawnMod]);
    const h = packHandle(3, 0);

    sim.submit({
      tick: toTick(1),
      issuer: F1,
      type: MoveCommand.type,
      payload: { units: [h], x: 20, y: 5 },
    });
    for (let t = 0; t < 45; t++) {
      sim.step();
    }
    const saved = sim.serialize();
    for (let t = 0; t < 60; t++) {
      sim.step();
    }

    const d = denseUnits(sim, F1);
    expect(d.handles.length).toBe(1);
    expect(d.x[0]).toBeGreaterThan(19.5);
    expect(b1.terrain.api.speedBpAt(15, 5, DRONE.movementClass)).toBe(10000);
    expect(b1.terrain.api.speedBpAt(15, 5, ROBOT.movementClass)).toBe(6000);

    const b2 = w.buildModules();
    const restored = restoreSimulation(w.config, [...b2.modules, spawnMod], saved);
    for (let t = 0; t < 60; t++) {
      restored.step();
    }
    expect(restored.hash()).toBe(sim.hash());
  });

  it('isolates air/ground separation while separating air-air', () => {
    const w = buildAirWorld({
      width: 20,
      height: 12,
      starts: [
        {
          faction: F1,
          structures: [{ kind: BASE.index, x: 1, y: 1 }],
          stock: new Map([[MAT, 200]]),
        },
      ],
    });
    const b = w.buildModules();
    let droneA = 0;
    let droneB = 0;
    let groundA = 0;
    const probeMod = {
      id: 'frontline_td:test.air_sep',
      install(builder: SimBuilder) {
        builder.onStart((ctx) => {
          droneA = Number(ctx.spawn([[Faction, { id: F1 }], [InWorld], ...unitInit(DRONE, 10, 5)]));
          droneB = Number(ctx.spawn([[Faction, { id: F1 }], [InWorld], ...unitInit(DRONE, 10, 5)]));
          groundA = Number(
            ctx.spawn([[Faction, { id: F1 }], [InWorld], ...unitInit(ROBOT, 14, 5)]),
          );
          // Coincident air drone above groundA must never displace groundA.
          ctx.spawn([[Faction, { id: F1 }], [InWorld], ...unitInit(DRONE, 14, 5)]);
        });
      },
    };
    const sim = createSimulation(w.config, [...b.modules, probeMod]);
    for (let t = 0; t < 6; t++) {
      sim.step();
    }

    const dense = denseUnits(sim, F1);
    const posOf = (handle: number): { x: number; y: number } => {
      for (let i = 0; i < dense.handles.length; i++) {
        if (dense.handles[i] === handle) {
          return { x: dense.x[i] ?? 0, y: dense.y[i] ?? 0 };
        }
      }
      throw new Error(`missing handle ${handle}`);
    };
    const pA = posOf(droneA);
    const pB = posOf(droneB);
    const dx = pA.x - pB.x;
    const dy = pA.y - pB.y;
    expect(Math.sqrt(dx * dx + dy * dy)).toBeGreaterThan(0.15);

    const pG = posOf(groundA);
    expect(pG.x).toBeCloseTo(14.5, 5);
    expect(pG.y).toBeCloseTo(5.5, 5);
  });

  it('never blocks ground placement under hovering air units (enters STATE_SITE directly with zero units_in_way)', () => {
    const w = buildAirWorld({
      width: 20,
      height: 16,
      starts: [
        {
          faction: F1,
          structures: [{ kind: BASE.index, x: 1, y: 1 }],
          stock: new Map([[MAT, 200]]),
        },
      ],
    });
    const b = w.buildModules();
    const probeMod = {
      id: 'frontline_td:test.air_no_block_place',
      install(builder: SimBuilder) {
        builder.onStart((ctx) => {
          // Only an air drone hovers over (8, 5) — inside main_base service radius (12).
          ctx.spawn([[Faction, { id: F1 }], [InWorld], ...unitInit(DRONE, 8, 5)]);
          // Negative control: a ground robot stands on (8, 9) — must reject with units_in_way.
          ctx.spawn([[Faction, { id: F1 }], [InWorld], ...unitInit(ROBOT, 8, 9)]);
        });
      },
    };
    const sim = createSimulation(w.config, [...b.modules, probeMod]);

    sim.submit({
      tick: toTick(1),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: STATION.id, x: 8, y: 5, blueprint: false },
    });
    const airPlaceRejects: { reason?: string }[] = [];
    for (let t = 0; t < 6; t++) {
      sim.step();
      for (const e of sim.snapshot(F1).events) {
        if (e.type === COMMAND_REJECTED.type) {
          airPlaceRejects.push(e.payload as { reason?: string });
        }
      }
    }
    expect(airPlaceRejects).toHaveLength(0);

    const st = sim.snapshot(F1).channels[StructuresChannel.id] as ConstructionStructures;
    let airStationState = -1;
    let airStationWaiting = -1;
    for (let i = 0; i < st.handles.length; i++) {
      if (st.kind[i] === STATION.index && st.x[i] === 8 && st.y[i] === 5) {
        airStationState = st.state[i] ?? -1;
        airStationWaiting = st.waitingReason?.[i] ?? WAITING_NONE;
      }
    }
    expect(airStationState).toBe(STATE_SITE);
    expect(airStationWaiting).toBe(WAITING_NONE);

    // Negative control: placing on top of the ground robot at (8, 9) must NOT enter
    // STATE_SITE — it converts to a STATE_WAITING blueprint with WAITING_UNITS_IN_WAY.
    const groundTick = Number(sim.tick) + 1;
    sim.submit({
      tick: toTick(groundTick),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: STATION.id, x: 8, y: 9, blueprint: false },
    });
    while (Number(sim.tick) <= groundTick + 1) {
      sim.step();
    }
    const stAfter = sim.snapshot(F1).channels[StructuresChannel.id] as ConstructionStructures;
    let groundStationState = -1;
    let groundStationWaiting = -1;
    for (let i = 0; i < stAfter.handles.length; i++) {
      if (stAfter.kind[i] === STATION.index && stAfter.x[i] === 8 && stAfter.y[i] === 9) {
        groundStationState = stAfter.state[i] ?? -1;
        groundStationWaiting = stAfter.waitingReason?.[i] ?? -1;
      }
    }
    expect(groundStationState).toBe(STATE_WAITING);
    expect(groundStationWaiting).toBe(WAITING_UNITS_IN_WAY);
  });

  it('buckets waypoint handoffs by (cls, tier, cell) so ground failure never drops air waypoints', () => {
    const w = buildAirWorld({
      width: 24,
      height: 10,
      paint(surfaces, _heights, width) {
        for (let y = 0; y < 10; y++) {
          surfaces[y * width + 11] = ROCK_SURF;
        }
      },
    });
    const b = w.buildModules();
    let droneH = 0;
    let robotH = 0;
    const spawnMod = {
      id: 'frontline_td:test.mixed_wp_spawn',
      install(builder: SimBuilder) {
        builder.onStart((ctx) => {
          droneH = Number(ctx.spawn([[Faction, { id: F1 }], [InWorld], ...unitInit(DRONE, 7, 5)]));
          robotH = Number(ctx.spawn([[Faction, { id: F1 }], [InWorld], ...unitInit(ROBOT, 7, 5)]));
        });
      },
    };
    const sim = createSimulation(w.config, [...b.modules, spawnMod]);

    // Both start toward WP1 (9, 5) west of the rock wall, then queue WP2 (18, 5) east of the wall.
    // Both reach LOOSE_WAYPOINT_PASS_DIST of WP1 together; ground fails WP2, air must still advance.
    sim.submit({
      tick: toTick(1),
      issuer: F1,
      type: MoveCommand.type,
      payload: { units: [droneH, robotH], x: 9, y: 5 },
    });
    sim.submit({
      tick: toTick(2),
      issuer: F1,
      type: MoveCommand.type,
      payload: { units: [droneH, robotH], x: 18, y: 5, append: true },
    });
    for (let t = 0; t < 120; t++) {
      sim.step();
    }

    const dense = denseUnits(sim, F1);
    let droneX = 0;
    let robotX = 0;
    for (let i = 0; i < dense.handles.length; i++) {
      if (dense.handles[i] === droneH) droneX = dense.x[i] ?? 0;
      if (dense.handles[i] === robotH) robotX = dense.x[i] ?? 0;
    }
    expect(droneX).toBeGreaterThan(17);
    expect(robotX).toBeLessThan(11);
  });
});
