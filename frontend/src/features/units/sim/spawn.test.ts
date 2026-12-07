// Unit spawn intent (A3): the capture_fog resolver picks the nearest
// passable free cell in the start-spawn spiral, emits units.spawned when
// the handle is known, and the entity becomes query-visible next tick.
import { describe, expect, it } from 'vitest';
import { contentId, toFactionId } from '../../../core/index';
import { createSimulation, InWorld } from '../../../kernel/index';
import type { EntityId, Serializable } from '../../../core/index';
import type { SimConfig, SimModule } from '../../../kernel/index';
import { createMovementModule, Mover } from '../../movement/sim/index';
import { loadContent } from '../../../content/load';
import type { ContentDb, ResolvedSurface } from '../../../content/load';
import { createPathingModule } from '../../pathing/sim/index';
import { createTerrainModule } from '../../terrain/sim/index';
import { SpawnIntent, UnitsSpawned } from '../protocol';
import { createUnitsModule } from './index';
import type { FactionStart } from './index';
import { denseUnits, makeGrid } from '../../../testing/index';

const F1 = toFactionId(1);
const HEAVY_ID = contentId('frontline_td:heavy_test');

function makeHeavyDb(): ContentDb {
  const base = loadContent();
  const robot = base.units.list[0];
  if (robot === undefined) {
    throw new Error('base robot unit missing');
  }
  const heavy = {
    ...robot,
    id: HEAVY_ID,
    index: base.units.list.length,
    radius: 0.8,
  };
  const list = [...base.units.list, heavy];
  const byId = new Map<string, (typeof list)[number]>(list.map((u) => [u.id, u]));
  return {
    ...base,
    units: {
      byId: (id) => byId.get(id),
      byIndex: (index) => list[index],
      list,
    },
  };
}

function makeGridSim(
  rows: string[],
  starts: readonly FactionStart[],
  extra: readonly SimModule[],
  db: ContentDb = loadContent(),
) {
  const grid = makeGrid(rows);
  const allCosts = db.movementClasses.list.map(() => 10);
  const wallCosts = db.movementClasses.list.map((c) => (c.ignoresBlockers ? 10 : -1));
  const surfaces: ResolvedSurface[] = [
    { id: contentId('a:g'), index: 0, costs: allCosts, speedBp: 10000, color: '#000000' },
    { id: contentId('a:x'), index: 1, costs: wallCosts, speedBp: 10000, color: '#000000' },
  ];
  const terrain = createTerrainModule(grid, surfaces, db.movementClasses.list);
  const pathing = createPathingModule(terrain.api, db.movementClasses.list.length);
  const movement = createMovementModule(terrain.api, pathing.api);
  const units = createUnitsModule(db, terrain.api, starts);
  const config: SimConfig = {
    seed: 5,
    factions: [{ id: F1 }],
    relations: [],
    grid: { width: grid.width, height: grid.height },
    rngStreams: [],
    controllers: [],
  };
  const sim = createSimulation(config, [terrain.module, pathing.module, movement, units, ...extra]);
  return { sim, terrain: terrain.api, db };
}

function makeSim(extra: readonly SimModule[]) {
  const db = loadContent();
  const map = db.maps.byId(contentId('frontline_td:proto_01'));
  if (map === undefined) {
    throw new Error('proto_01 missing');
  }
  const terrain = createTerrainModule(map.grid, db.surfaces.list);
  const pathing = createPathingModule(terrain.api, db.movementClasses.list.length);
  const movement = createMovementModule(terrain.api, pathing.api);
  const units = createUnitsModule(db, terrain.api, []);
  const config: SimConfig = {
    seed: 5,
    factions: [{ id: F1 }],
    relations: [],
    grid: { width: map.width, height: map.height },
    rngStreams: [],
    controllers: [],
  };
  const sim = createSimulation(config, [terrain.module, pathing.module, movement, units, ...extra]);
  return { sim, terrain: terrain.api };
}

function emitter(queue: Serializable[]): SimModule {
  return {
    id: 'frontline_td:test.emitter',
    install(builder) {
      builder.system({
        id: 'frontline_td:test.emitter',
        phase: 'command',
        emits: [SpawnIntent],
        run(ctx) {
          for (const payload of queue.splice(0)) {
            ctx.emit(SpawnIntent, payload as never);
          }
        },
      });
    },
  };
}

describe('units.spawn', () => {
  it('spawns a unit next tick at the nearest free cell and emits spawned', () => {
    const queue: Serializable[] = [
      { faction: 1, kind: 'frontline_td:robot', x: 30.5, y: 30.5, source: 0 },
    ];
    const { sim } = makeSim([emitter(queue)]);
    const before = denseUnits(sim, F1).handles.length;
    sim.step();
    // The spawn lands structurally at tick end: visible from tick 1.
    const events = sim.snapshot(F1).events;
    expect(denseUnits(sim, F1).handles.length).toBe(before + 1);
    expect(events.some((e) => e.type === UnitsSpawned.type)).toBe(true);
    const x = denseUnits(sim, F1).x[before] ?? -1;
    const y = denseUnits(sim, F1).y[before] ?? -1;
    // Nearest passable free cell around the requested point.
    expect(Math.abs(x - 30.5)).toBeLessThan(3);
    expect(Math.abs(y - 30.5)).toBeLessThan(3);
  });

  it('ignores an unknown unit kind', () => {
    const queue: Serializable[] = [
      { faction: 1, kind: 'frontline_td:nope', x: 30.5, y: 30.5, source: 0 },
    ];
    const { sim } = makeSim([emitter(queue)]);
    const before = denseUnits(sim, F1).handles.length;
    sim.step();
    expect(denseUnits(sim, F1).handles.length).toBe(before);
    expect(sim.snapshot(F1).events.some((e) => e.type === UnitsSpawned.type)).toBe(false);
  });

  it('later intents fill distinct cells of the spiral', () => {
    const queue: Serializable[] = [
      { faction: 1, kind: 'frontline_td:robot', x: 30.5, y: 30.5, source: 0 },
      { faction: 1, kind: 'frontline_td:robot', x: 30.5, y: 30.5, source: 0 },
    ];
    const { sim } = makeSim([emitter(queue)]);
    const before = denseUnits(sim, F1).handles.length;
    sim.step();
    const d = denseUnits(sim, F1);
    expect(d.handles.length).toBe(before + 2);
    const c0 = `${d.x[before]},${d.y[before]}`;
    const c1 = `${d.x[before + 1]},${d.y[before + 1]}`;
    expect(c0).not.toBe(c1);
  });

  it('places large-radius units on unified single-cell center anchors (x+0.5, y+0.5)', () => {
    const rows = ['########', '#.#....#', '###....#', '#......#', '########'];
    const db = makeHeavyDb();
    const queue: Serializable[] = [{ faction: 1, kind: HEAVY_ID, x: 1.5, y: 1.5, source: 0 }];
    const { sim } = makeGridSim(rows, [], [emitter(queue)], db);
    sim.step();
    const d1 = denseUnits(sim, F1);
    expect(d1.handles.length).toBe(1);
    expect(d1.x[0]).toBe(1.5);
    expect(d1.y[0]).toBe(1.5);
  });

  it('isolates occupied cells by separationLayer so air and ground spawns do not displace each other', () => {
    const rows = ['........', '........', '........', '........', '........'];
    const db = loadContent();
    const airUnit = db.units.list.find(
      (u) => db.movementClasses.byIndex(u.movementClass)?.layer === 'air',
    );
    const groundUnit = db.units.byId('frontline_td:robot');
    if (airUnit === undefined || groundUnit === undefined) {
      throw new Error('air or ground unit missing from base pack');
    }
    const queue: Serializable[] = [
      { faction: 1, kind: airUnit.id, x: 3.5, y: 2.5, source: 0 },
      { faction: 1, kind: groundUnit.id, x: 3.5, y: 2.5, source: 0 },
    ];
    // Start with a ground unit at (2, 2) and an air unit at (2, 2) on the exact same cell.
    const { sim } = makeGridSim(
      rows,
      [
        {
          faction: F1,
          units: [
            { kind: groundUnit.index, x: 2, y: 2, count: 1 },
            { kind: airUnit.index, x: 2, y: 2, count: 1 },
          ],
        },
      ],
      [emitter(queue)],
      db,
    );
    // Start spawns share (2.5, 2.5) across air and ground layers.
    const startDense = denseUnits(sim, F1);
    expect(startDense.handles.length).toBe(2);
    expect(startDense.x[0]).toBe(2.5);
    expect(startDense.y[0]).toBe(2.5);
    expect(startDense.x[1]).toBe(2.5);
    expect(startDense.y[1]).toBe(2.5);

    // Same-tick SpawnIntents for air + ground at (3.5, 2.5) both land at (3.5, 2.5).
    sim.step();
    const afterStep = denseUnits(sim, F1);
    expect(afterStep.handles.length).toBe(4);
    expect(afterStep.x[2]).toBe(3.5);
    expect(afterStep.y[2]).toBe(2.5);
    expect(afterStep.x[3]).toBe(3.5);
    expect(afterStep.y[3]).toBe(2.5);

    // A second ground spawn at (3.5, 2.5) IS displaced by the live ground unit there.
    queue.push({ faction: 1, kind: groundUnit.id, x: 3.5, y: 2.5, source: 0 });
    sim.step();
    const afterSecond = denseUnits(sim, F1);
    expect(afterSecond.handles.length).toBe(5);
    expect(`${afterSecond.x[4]},${afterSecond.y[4]}`).not.toBe('3.5,2.5');
  });

  it('skips pending-despawn entities when building occupied cells for SpawnIntent', () => {
    const rows = ['........', '........', '........', '........', '........'];
    const db = loadContent();
    const robot = db.units.byId('frontline_td:robot');
    if (robot === undefined) {
      throw new Error('robot missing');
    }
    const queue: Serializable[] = [{ faction: 1, kind: robot.id, x: 3.5, y: 2.5, source: 0 }];
    const despawnAtTick0: SimModule = {
      id: 'frontline_td:test.despawn_at_0',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.despawn_at_0.sys',
          phase: 'cleanup',
          run(ctx) {
            if (ctx.tick !== 0) {
              return;
            }
            for (const id of ctx.query([Mover, InWorld])) {
              const h = ctx.handleOf(id as EntityId);
              if (h !== null) {
                ctx.despawn(h);
              }
            }
          },
        });
      },
    };
    const { sim } = makeGridSim(
      rows,
      [{ faction: F1, units: [{ kind: robot.index, x: 3, y: 2, count: 1 }] }],
      [emitter(queue), despawnAtTick0],
      db,
    );
    sim.step();
    const after = denseUnits(sim, F1);
    // Original unit despawned on tick 0; new spawn reclaimed exact cell (3.5, 2.5).
    expect(after.handles.length).toBe(1);
    expect(after.x[0]).toBe(3.5);
    expect(after.y[0]).toBe(2.5);
  });
});
