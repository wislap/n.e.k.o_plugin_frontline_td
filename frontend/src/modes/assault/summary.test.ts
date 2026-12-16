// Assault MatchSummary module tests: end-only fog-safe emission, objective counters,
// SubjectTags losses (no killsByTag), exact tick-T sync, capture_fog 1-tick phase
// boundary, and module-array reuse isolation across restoreSimulation.
import { describe, expect, it } from 'vitest';
import { loadContent, localName } from '../../content/index';
import type { ResolvedMap } from '../../content/index';
import { readChannel, toFactionId, toTick, MILLI } from '../../core/index';
import type { ContentId, EntityId, FactionId } from '../../core/index';
import { CaptureCompleted } from '../../features/capture/protocol';
import { DamageIntent } from '../../features/combat/protocol';
import {
  Weapon,
  createCombatModule,
  healthFraction,
  structureParts as combatStructureParts,
  unitParts as combatUnitParts,
} from '../../features/combat/sim/index';
import {
  CancelCommand,
  ConstructionCompleted,
  PlaceCommand,
  RoadSegmentCompleted,
  StructuresChannel,
  type ConstructionStructures,
} from '../../features/construction/protocol';
import { Core, Structure, createConstructionModule } from '../../features/construction/sim/index';
import {
  createLogisticsModule,
  structureParts as logisticsStructureParts,
  unitParts as logisticsUnitParts,
} from '../../features/logistics/sim/index';
import { createMovementModule } from '../../features/movement/sim/index';
import { createPathingModule } from '../../features/pathing/sim/index';
import { SquadsLaunched } from '../../features/squads/protocol';
import { createTerrainModule } from '../../features/terrain/sim/index';
import { UnitKind, createUnitsModule } from '../../features/units/sim/index';
import type { FactionStart } from '../../features/units/sim/index';
import { Faction, InWorld, createSimulation, restoreSimulation } from '../../kernel/index';
import type { SimConfig, SimModule } from '../../kernel/index';
import { must } from '../../testing/index';
import { AssaultChannel, MatchSummaryChannel, assaultModules } from './index';
import { createVictoryModule, createVictoryOutcomeRef } from './victory';
import { createAssaultSummaryModule } from './summary';

const DB = loadContent();
const F1 = toFactionId(1);
const F2 = toFactionId(2);
const F3 = toFactionId(3);

const BASE = must(DB.structures.byId('frontline_td:main_base'), 'main_base');
const HIVE = must(DB.structures.byId('frontline_td:hive'), 'hive');
const ROBOT = must(DB.units.byId('frontline_td:robot'), 'robot');
const CRAWLER = must(DB.units.byId('frontline_td:crawler'), 'crawler');
const MATERIAL = must(DB.cargos.byId('frontline_td:material'), 'material');
const ENERGY = must(DB.cargos.byId('frontline_td:energy'), 'energy');
const GROUND = must(DB.surfaces.byId('frontline_td:ground'), 'ground').index;

const W = 24;
const H = 16;
const MAP: ResolvedMap = {
  id: 'frontline_td:test.summary' as ResolvedMap['id'],
  index: 997,
  width: W,
  height: H,
  points: {},
  grid: {
    width: W,
    height: H,
    heights: new Uint8Array(W * H).fill(1),
    surfaces: new Uint16Array(W * H).fill(GROUND),
    ramps: new Uint8Array(W * H).fill(0),
  },
};

function tagCounts(tags: readonly ContentId[]): Record<ContentId, number> {
  const out: Record<ContentId, number> = {};
  for (const t of tags) {
    out[t] = (out[t] ?? 0) + 1;
  }
  return out;
}

interface TestWorldOptions {
  factions?: readonly FactionId[];
  relations?: SimConfig['relations'];
  starts?: readonly FactionStart[];
  timeLimitTicks?: number;
  extraModules?: readonly SimModule[];
}

function buildTestWorld(opts: TestWorldOptions = {}) {
  const factions = opts.factions ?? [F1, F2];
  const starts: FactionStart[] = [...(opts.starts ?? [])];
  const terrain = createTerrainModule(MAP.grid, DB.surfaces.list);
  const pathing = createPathingModule(terrain.api, DB.movementClasses.list.length);
  terrain.api.onBlockedChange((cells) => {
    pathing.api.invalidateCells(cells);
  });
  const movement = createMovementModule(terrain.api, pathing.api);
  const logistics = createLogisticsModule(DB, terrain.api, {
    starts,
    healthBp: healthFraction,
    hasWeapon: (ctx, id) => ctx.has(Weapon, id),
  });
  terrain.api.onBlockedChange((cells, blocked) => {
    logistics.blockersChanged(cells, blocked);
  });
  const construction = createConstructionModule(DB, terrain.api, logistics, {
    structureParts: [logisticsStructureParts, combatStructureParts],
    starts,
    healthBp: healthFraction,
  });
  const units = createUnitsModule(DB, terrain.api, starts, [logisticsUnitParts, combatUnitParts], {
    hpBp: healthFraction,
    energyBp: (ctx, id) => logistics.energyBp(ctx, id as EntityId),
  });
  const combat = createCombatModule();
  const modeMods = assaultModules(
    { db: DB, map: MAP, factions, logistics },
    opts.timeLimitTicks !== undefined ? { timeLimitTicks: opts.timeLimitTicks } : {},
  );
  const modules: SimModule[] = [
    terrain.module,
    pathing.module,
    movement,
    logistics,
    construction,
    units,
    combat,
    ...modeMods,
    ...(opts.extraModules ?? []),
  ];
  const config: SimConfig = {
    seed: 1,
    factions: factions.map((id) => ({ id, vision: 'omniscient' as const })),
    relations: opts.relations ?? [{ a: F1, b: F2, relation: 'hostile' }],
    grid: { width: W, height: H },
    rngStreams: [],
    controllers: [],
  };
  const sim = createSimulation(config, modules);
  return { sim, config, modules, logistics };
}

function makeObjectiveEmitter(atTick = 0): SimModule {
  return {
    id: 'frontline_td:test.summary.emitter',
    install(builder) {
      builder.system({
        id: 'frontline_td:test.summary.events',
        phase: 'orders',
        emits: [SquadsLaunched, ConstructionCompleted, RoadSegmentCompleted],
        run(ctx) {
          if (ctx.tick === atTick) {
            ctx.emit(SquadsLaunched, { squad: 1, faction: F2, x: 10, y: 8 });
            ctx.emit(SquadsLaunched, { squad: 2, faction: F2, x: 10, y: 8 });
            ctx.emit(ConstructionCompleted, {
              handle: 1,
              kind: BASE.index,
              issuer: F1,
              x: 4,
              y: 4,
            });
            ctx.emit(RoadSegmentCompleted, { issuer: F1, level: 1, cells: 8 });
            ctx.emit(RoadSegmentCompleted, { issuer: F1, level: 1, cells: 4 });
          }
        },
      });
    },
  };
}

function makeCaptureFogEmitter(atTick = 0): SimModule {
  return {
    id: 'frontline_td:test.summary.capture_fog_emitter',
    install(builder) {
      builder.system({
        id: 'frontline_td:test.summary.capture_emit',
        phase: 'capture_fog',
        emits: [CaptureCompleted],
        run(ctx) {
          if (ctx.tick === atTick) {
            ctx.emit(CaptureCompleted, { ruin: 0, faction: F1, kind: BASE.index, x: 0, y: 0 });
          }
        },
      });
    },
  };
}

function makeUnitKiller(targets: readonly FactionId[], atTick = 1): SimModule {
  return {
    id: 'frontline_td:test.summary.unit_killer',
    install(builder) {
      builder.system({
        id: 'frontline_td:test.summary.unit_kill',
        phase: 'combat_intent',
        emits: [DamageIntent],
        run(ctx) {
          if (ctx.tick !== atTick) {
            return;
          }
          const fac = ctx.read(Faction);
          for (const targetFaction of targets) {
            for (const id of ctx.query([UnitKind, Faction, InWorld])) {
              if ((fac.id[id] ?? 0) !== targetFaction) {
                continue;
              }
              const handle = ctx.handleOf(id as EntityId);
              if (handle !== null) {
                ctx.emit(DamageIntent, { target: Number(handle), amount: 1_000_000_000 });
                break;
              }
            }
          }
        },
      });
    },
  };
}

function makeCoreKiller(targetFaction: FactionId, atTick = 5): SimModule {
  return {
    id: 'frontline_td:test.summary.core_killer',
    install(builder) {
      builder.system({
        id: 'frontline_td:test.summary.kill_core',
        phase: 'combat_intent',
        emits: [DamageIntent],
        run(ctx) {
          if (ctx.tick !== atTick) {
            return;
          }
          const fac = ctx.read(Faction);
          for (const id of ctx.query([Structure, Core, Faction, InWorld])) {
            if ((fac.id[id] ?? 0) === targetFaction) {
              const handle = ctx.handleOf(id as EntityId);
              if (handle !== null) {
                ctx.emit(DamageIntent, { target: Number(handle), amount: 1_000_000_000 });
              }
            }
          }
        },
      });
    },
  };
}

describe('assault summary module', () => {
  it('returns empty factions before match end (fog-safe) and full telemetry without killsByTag on end', () => {
    const { sim, logistics } = buildTestWorld({
      factions: [F1, F2, F3],
      relations: [{ a: F1, b: F2, relation: 'hostile' }],
      starts: [
        {
          faction: F1,
          structures: [{ kind: BASE.index, x: 2, y: 2 }],
          units: [{ kind: ROBOT.index, x: 3, y: 8, count: 2 }],
          stock: new Map([
            [MATERIAL.index, 120],
            [ENERGY.index, 45],
          ]),
        },
        {
          faction: F2,
          structures: [{ kind: HIVE.index, x: 16, y: 2 }],
          units: [{ kind: CRAWLER.index, x: 15, y: 8, count: 2 }],
          stock: new Map([[MATERIAL.index, 10]]),
        },
        {
          faction: F3,
          structures: [{ kind: BASE.index, x: 2, y: 10 }],
          units: [{ kind: ROBOT.index, x: 8, y: 10, count: 1 }],
        },
      ],
      timeLimitTicks: 20,
      extraModules: [
        makeObjectiveEmitter(0),
        makeCaptureFogEmitter(0),
        makeUnitKiller([F2, F3], 1),
      ],
    });

    // Mid-match (tick 2): ended is false -> factions must be empty so enemy telemetry never leaks.
    for (let t = 0; t < 3; t++) {
      sim.step();
    }
    const mid = readChannel(sim.snapshot(F1), MatchSummaryChannel);
    expect(mid).toEqual({
      ended: false,
      winner: -1,
      tick: 0,
      factions: [],
    });

    // Advance to time-limit draw at tick 20 (step 18 more times: ticks 3..20).
    for (let t = 0; t < 18; t++) {
      sim.step();
    }
    const summary = readChannel(sim.snapshot(F1), MatchSummaryChannel);
    expect(summary).not.toBeNull();
    if (summary === null) {
      return;
    }

    expect(summary.ended).toBe(true);
    expect(summary.winner).toBe(-1);
    expect(summary.tick).toBe(20);

    const f1 = summary.factions.find((f) => f.faction === F1);
    const f2 = summary.factions.find((f) => f.faction === F2);
    const f3 = summary.factions.find((f) => f.faction === F3);
    expect(f1).toMatchObject({
      faction: F1,
      unitsAlive: 2,
      structuresAlive: 1,
      wavesLaunched: 0,
      capturesCompleted: 1,
      constructionsCompleted: 1,
      roadSegmentsCompleted: 2,
      lowestCoreHpBp: 10000,
      peakUnitsAlive: 2,
      lossesByTag: {},
      capturesByTag: tagCounts(BASE.tags),
    });
    expect(f1?.stock[localName(MATERIAL.id)]).toBe(120);
    expect(f1?.stock[localName(ENERGY.id)]).toBe(
      Math.floor((logistics.stockOf(F1)[ENERGY.index] ?? 0) / MILLI),
    );
    expect(f1 !== undefined && 'killsByTag' in f1).toBe(false);

    expect(f2).toMatchObject({
      faction: F2,
      unitsAlive: 1,
      structuresAlive: 1,
      wavesLaunched: 2,
      capturesCompleted: 0,
      constructionsCompleted: 0,
      roadSegmentsCompleted: 0,
      lowestCoreHpBp: 10000,
      lossesByTag: tagCounts(CRAWLER.tags),
    });
    expect(f2?.stock[localName(MATERIAL.id)]).toBe(10);
    expect(f2 !== undefined && 'killsByTag' in f2).toBe(false);

    expect(f3).toMatchObject({
      faction: F3,
      unitsAlive: 0,
      structuresAlive: 1,
      lossesByTag: tagCounts(ROBOT.tags),
    });
    expect(f3 !== undefined && 'killsByTag' in f3).toBe(false);
  });

  it('documents capture_fog 1-tick phase boundary for CaptureCompleted', () => {
    // CaptureCompleted emitted in capture_fog on tick 20 is NOT readable by
    // assault.summary.collect (also in capture_fog) until tick 21.
    const emitAt20 = buildTestWorld({
      starts: [
        { faction: F1, structures: [{ kind: BASE.index, x: 2, y: 2 }] },
        { faction: F2, structures: [{ kind: HIVE.index, x: 16, y: 2 }] },
      ],
      timeLimitTicks: 20,
      extraModules: [makeCaptureFogEmitter(20)],
    });
    for (let t = 0; t <= 20; t++) {
      emitAt20.sim.step();
    }
    const endAt20 = readChannel(emitAt20.sim.snapshot(F1), MatchSummaryChannel);
    expect(endAt20?.ended).toBe(true);
    expect(endAt20?.factions.find((f) => f.faction === F1)?.capturesCompleted).toBe(0);

    // Emitting on tick 19 allows tick 20 capture_fog to collect it before tick 20 ends.
    const emitAt19 = buildTestWorld({
      starts: [
        { faction: F1, structures: [{ kind: BASE.index, x: 2, y: 2 }] },
        { faction: F2, structures: [{ kind: HIVE.index, x: 16, y: 2 }] },
      ],
      timeLimitTicks: 20,
      extraModules: [makeCaptureFogEmitter(19)],
    });
    for (let t = 0; t <= 20; t++) {
      emitAt19.sim.step();
    }
    const endAt20After19 = readChannel(emitAt19.sim.snapshot(F1), MatchSummaryChannel);
    expect(endAt20After19?.ended).toBe(true);
    expect(endAt20After19?.factions.find((f) => f.faction === F1)?.capturesCompleted).toBe(1);
  });

  it('publishes exact ended, winner, and tick on the exact tick victory decides', () => {
    const { sim } = buildTestWorld({
      starts: [
        { faction: F1, structures: [{ kind: BASE.index, x: 2, y: 2 }] },
        { faction: F2, structures: [{ kind: HIVE.index, x: 16, y: 2 }] },
      ],
      extraModules: [makeCoreKiller(F2, 5)],
    });

    // Step until AssaultChannel flips ended = 1 (victory checks every 20 ticks -> tick 20).
    let endedAt = -1;
    for (let t = 0; t < 25; t++) {
      sim.step();
      const assault = readChannel(sim.snapshot(F1), AssaultChannel);
      if (assault?.ended === 1) {
        endedAt = assault.tick;
        break;
      }
    }
    expect(endedAt).toBe(20);

    // Must already be ended on tick 20's snapshot without requiring tick 21.
    const summary = readChannel(sim.snapshot(F1), MatchSummaryChannel);
    expect(summary?.ended).toBe(true);
    expect(summary?.winner).toBe(F1);
    expect(summary?.tick).toBe(20);
    const f2 = summary?.factions.find((f) => f.faction === F2);
    expect(f2?.lossesByTag).toEqual(tagCounts(HIVE.tags));
    expect(f2?.lowestCoreHpBp).toBe(-1);
  });

  it('isolates victory and summary state when restoreSimulation reuses the same modules array', () => {
    const w = buildTestWorld({
      starts: [
        {
          faction: F1,
          structures: [{ kind: BASE.index, x: 2, y: 2 }],
          units: [{ kind: ROBOT.index, x: 3, y: 8, count: 2 }],
        },
        {
          faction: F2,
          structures: [{ kind: HIVE.index, x: 16, y: 2 }],
          units: [{ kind: CRAWLER.index, x: 15, y: 8, count: 2 }],
        },
      ],
      timeLimitTicks: 40,
      extraModules: [makeObjectiveEmitter(0), makeUnitKiller([F2], 2)],
    });

    for (let t = 0; t < 10; t++) {
      w.sim.step();
    }
    const saved = w.sim.serialize();

    // Reuse the EXACT same w.modules array in restoreSimulation().
    const restored = restoreSimulation(w.config, w.modules, saved);

    // Advance restored past time-limit draw at tick 40 while w.sim stays at tick 10.
    for (let t = 0; t < 35; t++) {
      restored.step();
    }
    expect(readChannel(restored.snapshot(F1), AssaultChannel)?.ended).toBe(1);
    expect(readChannel(restored.snapshot(F1), MatchSummaryChannel)?.ended).toBe(true);
    expect(readChannel(restored.snapshot(F1), MatchSummaryChannel)?.winner).toBe(-1);

    // Original w.sim must remain unended and uncontaminated at tick 10.
    expect(readChannel(w.sim.snapshot(F1), AssaultChannel)?.ended).toBe(0);
    expect(readChannel(w.sim.snapshot(F1), MatchSummaryChannel)).toEqual({
      ended: false,
      winner: -1,
      tick: 0,
      factions: [],
    });

    // Also verify independent concurrent stepping of original + restored sharing the
    // exact same victory + summary module instances (without stateful construction module).
    const terrain = createTerrainModule(MAP.grid, DB.surfaces.list);
    const logistics = createLogisticsModule(DB, terrain.api, {
      starts: [],
      healthBp: healthFraction,
    });
    const coreSpawnMod: SimModule = {
      id: 'frontline_td:test.summary.cores',
      install(builder) {
        builder.ownComponent(Structure);
        builder.ownComponent(Core);
        builder.onStart((ctx) => {
          ctx.spawn([[Structure], [Core], [Faction, { id: F1 }], [InWorld]]);
          ctx.spawn([[Structure], [Core], [Faction, { id: F2 }], [InWorld]]);
        });
      },
    };
    const outcomeRef = createVictoryOutcomeRef();
    const sharedModules: SimModule[] = [
      coreSpawnMod,
      createVictoryModule({ timeLimitTicks: 40 }, outcomeRef),
      createAssaultSummaryModule(DB, logistics, [F1, F2], outcomeRef),
      makeObjectiveEmitter(12),
    ];
    const sharedConfig: SimConfig = {
      seed: 1,
      factions: [
        { id: F1, vision: 'omniscient' },
        { id: F2, vision: 'omniscient' },
      ],
      relations: [{ a: F1, b: F2, relation: 'hostile' }],
      grid: { width: W, height: H },
      rngStreams: [],
      controllers: [],
    };
    const simA = createSimulation(sharedConfig, sharedModules);
    for (let t = 0; t < 10; t++) {
      simA.step();
    }
    const savedA = simA.serialize();
    const simB = restoreSimulation(sharedConfig, sharedModules, savedA);

    // Step simB to tick 40 (passes tick 12 emitter and hits draw); simA stays at tick 10.
    for (let t = 0; t < 35; t++) {
      simB.step();
    }
    expect(readChannel(simB.snapshot(F1), MatchSummaryChannel)?.ended).toBe(true);
    expect(
      readChannel(simB.snapshot(F1), MatchSummaryChannel)?.factions.find((f) => f.faction === F2)
        ?.wavesLaunched,
    ).toBe(2);
    expect(readChannel(simA.snapshot(F1), AssaultChannel)?.ended).toBe(0);
    expect(readChannel(simA.snapshot(F1), MatchSummaryChannel)?.ended).toBe(false);

    // Step simA independently to tick 40; parity holds with zero cross-contamination.
    for (let t = 0; t < 35; t++) {
      simA.step();
    }
    expect(readChannel(simA.snapshot(F1), MatchSummaryChannel)).toEqual(
      readChannel(simB.snapshot(F1), MatchSummaryChannel),
    );
    expect(simA.hash()).toBe(simB.hash());
  });

  it('round-trips counters, lossesByTag, and draw outcome deterministically across save/restore', () => {
    const opts: TestWorldOptions = {
      starts: [
        {
          faction: F1,
          structures: [{ kind: BASE.index, x: 2, y: 2 }],
          units: [{ kind: ROBOT.index, x: 3, y: 8, count: 2 }],
        },
        {
          faction: F2,
          structures: [{ kind: HIVE.index, x: 16, y: 2 }],
          units: [{ kind: CRAWLER.index, x: 15, y: 8, count: 2 }],
        },
      ],
      timeLimitTicks: 40,
      extraModules: [makeObjectiveEmitter(0), makeUnitKiller([F2], 2)],
    };

    const a = buildTestWorld(opts);
    for (let t = 0; t < 10; t++) {
      a.sim.step();
    }

    const saved = a.sim.serialize();
    const b = buildTestWorld(opts);
    const restored = restoreSimulation(b.config, b.modules, saved);

    expect(readChannel(restored.snapshot(F1), MatchSummaryChannel)).toEqual(
      readChannel(a.sim.snapshot(F1), MatchSummaryChannel),
    );

    // Advance both past the time-limit draw at tick 40.
    for (let t = 0; t < 35; t++) {
      a.sim.step();
      restored.step();
    }

    expect(restored.hash()).toBe(a.sim.hash());
    const finalSummary = readChannel(restored.snapshot(F1), MatchSummaryChannel);
    expect(finalSummary).toEqual(readChannel(a.sim.snapshot(F1), MatchSummaryChannel));
    expect(finalSummary?.ended).toBe(true);
    expect(finalSummary?.winner).toBe(-1);
    expect(finalSummary?.tick).toBe(40);
  });

  it('declares survivor winner when last core is destroyed on the exact time-limit check tick', () => {
    const { sim } = buildTestWorld({
      starts: [
        { faction: F1, structures: [{ kind: BASE.index, x: 2, y: 2 }] },
        { faction: F2, structures: [{ kind: HIVE.index, x: 16, y: 2 }] },
      ],
      timeLimitTicks: 20,
      // Kill F2's core on tick 20 itself (same tick as victory.check & timeLimitTicks).
      extraModules: [makeCoreKiller(F2, 20)],
    });
    for (let t = 0; t <= 20; t++) {
      sim.step();
    }
    const assault = readChannel(sim.snapshot(F1), AssaultChannel);
    const summary = readChannel(sim.snapshot(F1), MatchSummaryChannel);
    expect(assault?.ended).toBe(1);
    expect(assault?.winner).toBe(F1);
    expect(summary?.ended).toBe(true);
    expect(summary?.winner).toBe(F1);
    expect(summary?.factions.find((f) => f.faction === F2)?.lowestCoreHpBp).toBe(-1);
  });

  it('works regardless of victory/summary registration order and shares waves probe with summary', () => {
    const terrain = createTerrainModule(MAP.grid, DB.surfaces.list);
    const logistics = createLogisticsModule(DB, terrain.api, {
      starts: [],
      healthBp: healthFraction,
    });
    const coreSpawnMod: SimModule = {
      id: 'frontline_td:test.summary.rev_cores',
      install(builder) {
        builder.ownComponent(Structure);
        builder.ownComponent(Core);
        builder.onStart((ctx) => {
          ctx.spawn([[Structure], [Core], [Faction, { id: F1 }], [InWorld]]);
          ctx.spawn([[Structure], [Core], [Faction, { id: F2 }], [InWorld]]);
        });
      },
    };
    const outcomeRef = createVictoryOutcomeRef();
    // Register summary BEFORE victory (reversed order): explicit per-sim ref pairing must still work.
    const reversedMods: SimModule[] = [
      coreSpawnMod,
      createAssaultSummaryModule(DB, logistics, [F1, F2], outcomeRef),
      createVictoryModule({ timeLimitTicks: 20 }, outcomeRef),
      makeObjectiveEmitter(0),
    ];
    const cfg: SimConfig = {
      seed: 1,
      factions: [
        { id: F1, vision: 'omniscient' },
        { id: F2, vision: 'omniscient' },
      ],
      relations: [{ a: F1, b: F2, relation: 'hostile' }],
      grid: { width: W, height: H },
      rngStreams: [],
      controllers: [],
    };
    const sim = createSimulation(cfg, reversedMods);
    for (let t = 0; t <= 20; t++) {
      sim.step();
    }
    const saved = sim.serialize();
    // Restore ended sim and immediately read MatchSummaryChannel without stepping first.
    const restored = restoreSimulation(cfg, reversedMods, saved);
    const summary = readChannel(restored.snapshot(F1), MatchSummaryChannel);
    expect(summary?.ended).toBe(true);
    expect(summary?.winner).toBe(-1);

    // Also verify assault.waves probe matches MatchSummary wavesLaunched via assaultModules.
    const w = buildTestWorld({
      starts: [
        { faction: F1, structures: [{ kind: BASE.index, x: 2, y: 2 }] },
        { faction: F2, structures: [{ kind: HIVE.index, x: 16, y: 2 }] },
      ],
      timeLimitTicks: 20,
      extraModules: [makeObjectiveEmitter(0)],
    });
    for (let t = 0; t <= 20; t++) {
      w.sim.step();
    }
    expect(w.sim.probes()[`frontline_td:assault.waves.f${F2}`]).toBe(2);
    const wRestored = restoreSimulation(w.config, w.modules, w.sim.serialize());
    expect(wRestored.probes()[`frontline_td:assault.waves.f${F2}`]).toBe(2);
  });

  it('tracks powerOutEntityTicks, interceptedCycles, peakUnitsAlive across save/restore (ADR 0074)', () => {
    const TURRET = must(DB.structures.byId('frontline_td:turret'), 'turret');
    const RAIDER = must(DB.units.byId('frontline_td:raider'), 'raider');
    const STATION = must(DB.structures.byId('frontline_td:station'), 'station');

    // F1 has base at (2,2), station at (10,2), and an unpowered turret (0 energy)
    // plus 2 initial robots (1 gets killed at tick 5 -> peakUnitsAlive = 2, alive = 1).
    // F2 raider stands on the link (7, 2) to trigger link interception on cycle ticks (0, 20).
    const w = buildTestWorld({
      starts: [
        {
          faction: F1,
          structures: [
            { kind: BASE.index, x: 2, y: 2 },
            { kind: STATION.index, x: 10, y: 2 },
            { kind: TURRET.index, x: 20, y: 12 }, // far out of service coverage -> blacked out
          ],
          units: [{ kind: ROBOT.index, x: 3, y: 6, count: 2 }],
        },
        {
          faction: F2,
          structures: [{ kind: HIVE.index, x: 16, y: 8 }],
          units: [{ kind: RAIDER.index, x: 7, y: 3, count: 2 }],
        },
      ],
      relations: [{ a: F1, b: F2, relation: 'hostile' }],
      timeLimitTicks: 40,
      extraModules: [makeUnitKiller([F1], 5)],
    });

    for (let t = 0; t <= 12; t++) {
      w.sim.step();
    }
    const saved = w.sim.serialize();
    for (let t = 13; t <= 40; t++) {
      w.sim.step();
    }

    const f1 = readChannel(w.sim.snapshot(F1), MatchSummaryChannel)?.factions.find(
      (f) => f.faction === F1,
    );
    expect(f1?.peakUnitsAlive).toBe(2);
    expect(f1?.unitsAlive).toBe(1);
    expect(f1?.powerOutEntityTicks).toBeGreaterThan(0);
    expect(f1?.interceptedCycles).toBeGreaterThanOrEqual(1);

    const w2 = buildTestWorld({
      starts: [
        {
          faction: F1,
          structures: [
            { kind: BASE.index, x: 2, y: 2 },
            { kind: STATION.index, x: 10, y: 2 },
            { kind: TURRET.index, x: 20, y: 12 },
          ],
          units: [{ kind: ROBOT.index, x: 3, y: 6, count: 2 }],
        },
        {
          faction: F2,
          structures: [{ kind: HIVE.index, x: 16, y: 8 }],
          units: [{ kind: RAIDER.index, x: 7, y: 3, count: 2 }],
        },
      ],
      relations: [{ a: F1, b: F2, relation: 'hostile' }],
      timeLimitTicks: 40,
      extraModules: [makeUnitKiller([F1], 5)],
    });
    const restored = restoreSimulation(w2.config, w2.modules, saved);
    for (let t = 13; t <= 40; t++) {
      restored.step();
    }
    expect(restored.hash()).toBe(w.sim.hash());
  });

  it('excludes demolishing and under-construction structures from powerOutEntityTicks and structuresAlive (P1-24)', () => {
    const TURRET = must(DB.structures.byId('frontline_td:turret'), 'turret');
    const w = buildTestWorld({
      starts: [
        {
          faction: F1,
          structures: [
            { kind: BASE.index, x: 2, y: 2 },
            // Out of coverage -> blacked out on tick 0; we immediately start demolishing it on tick 2.
            { kind: TURRET.index, x: 20, y: 12 },
          ],
          stock: new Map([[MATERIAL.index, 200]]),
        },
        {
          faction: F2,
          structures: [{ kind: HIVE.index, x: 16, y: 2 }],
        },
      ],
      timeLimitTicks: 40,
    });

    // Tick 0: turret catches PowerOffline (lands at end of tick 0).
    // Tick 1: turret is operational & offline -> powerOutEntityTicks increments by 1.
    w.sim.step();
    w.sim.step();

    const structs = readChannel(w.sim.snapshot(F1), StructuresChannel) as
      ConstructionStructures | undefined;
    let turretHandle = 0;
    for (let i = 0; i < (structs?.handles.length ?? 0); i++) {
      if (structs?.kind[i] === TURRET.index && structs.faction[i] === Number(F1)) {
        turretHandle = structs.handles[i] ?? 0;
      }
    }
    expect(turretHandle).toBeGreaterThan(0);

    // Tick 2: demolish the blacked-out turret (takes 60 ticks) AND place a build site (UnderConstruction).
    w.sim.submit({
      tick: toTick(Number(w.sim.tick) + 1),
      issuer: F1,
      type: CancelCommand.type,
      payload: { targets: [turretHandle] },
    });
    w.sim.submit({
      tick: toTick(Number(w.sim.tick) + 1),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: TURRET.id, x: 7, y: 2, blueprint: false },
    });

    while (Number(w.sim.tick) <= 40) {
      w.sim.step();
    }
    const f1 = readChannel(w.sim.snapshot(F1), MatchSummaryChannel)?.factions.find(
      (f) => f.faction === F1,
    );
    expect(f1).toBeDefined();
    // Demolishing turret must stop accumulating powerOutEntityTicks as soon as
    // UnderConstruction attaches (tick 3) -> only ticks 1..3 count (<= 3, NOT 39!).
    expect(f1?.powerOutEntityTicks).toBeLessThanOrEqual(3);
    // Only operational main_base counts (neither demolishing turret nor incomplete site).
    expect(f1?.structuresAlive).toBe(1);
  });
});
