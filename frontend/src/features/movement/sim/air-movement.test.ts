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
import { PlaceCommand } from '../../construction/protocol';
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

  it('isolates air/ground separation while separating air-air, and never blocks ground placement', () => {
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
          // Coincident air drone above groundA: must neither displace groundA nor block PlaceCommand.
          ctx.spawn([[Faction, { id: F1 }], [InWorld], ...unitInit(DRONE, 14, 5)]);
        });
      },
    };
    const sim = createSimulation(w.config, [...b.modules, probeMod]);

    sim.submit({
      tick: toTick(1),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: STATION.id, x: 14, y: 5, blueprint: false },
    });
    for (let t = 0; t < 6; t++) {
      sim.step();
    }

    const snap = sim.snapshot(F1);
    const rejects = snap.events.filter((e) => e.type === COMMAND_REJECTED.type);
    expect(rejects).toHaveLength(0);

    const st = snap.channels['frontline_td:construction.structures'] as {
      handles: Float64Array;
      kind: Uint16Array;
    };
    expect(st.kind.includes(STATION.index)).toBe(true);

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
});
