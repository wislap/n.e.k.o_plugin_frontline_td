// Vision layer + memory + channel filtering tests (M5 batch B). The
// shared world lives in ./test-world.ts.
import { describe, expect, it } from 'vitest';
import { loadContent, type ResolvedSurface } from '../../../content/index';
import { contentId, evaluateStat } from '../../../core/index';
import { createSimulation, restoreSimulation, type SimModule } from '../../../kernel/index';
import { Faction, InWorld } from '../../../kernel/index';
import {
  createCombatModule,
  structureParts as combatStructureParts,
  Weapon,
} from '../../combat/sim/index';
import { createConstructionModule, Structure } from '../../construction/sim/index';
import type { StructurePartsFn } from '../../construction/sim/index';
import { StructuresChannel } from '../../construction/protocol';
import type { ConstructionStructures } from '../../construction/protocol';
import {
  CargoStore,
  createLogisticsModule,
  structureParts as logisticsStructureParts,
} from '../../logistics/sim/index';
import { createMovementModule } from '../../movement/sim/index';
import { createPathingModule } from '../../pathing/sim/index';
import { createTerrainModule } from '../../terrain/sim/index';
import { VisionMemoryChannel, VisionRange, type VisionMemory } from '../protocol';
import { createVisionModule, structureVisionParts, VisionLayer } from './index';
import { Vision } from './components';
import {
  DEPOT,
  despawnFirstMover,
  despawnStructure,
  depotStart,
  F1,
  F2,
  HIVE,
  makeWorld,
  OUTPOST,
  robotStart,
  spawnBareStructure,
  spawnRobot,
  structureKinds,
  W,
} from './test-world';

describe('vision layer (M5 batch B)', () => {
  it('stamps visible discs and downgrades to explored when sight leaves', () => {
    // Robot (vision 7) at (4,4); despawns at tick 6 before the tick-10
    // recompute, so its old disc lands on 'explored'.
    const w = makeWorld({
      starts: [robotStart(1, 4, 4)],
      extra: [despawnFirstMover(6)],
    });
    w.run(1);
    let layer = w.layer(F1);
    expect(layer[4 * W + 4]).toBe(2);
    expect(layer[39 * W + 39]).toBe(0);
    w.run(10);
    layer = w.layer(F1);
    // Sight gone: previously visible cells downgrade 2 -> 1, never 0.
    expect(layer[4 * W + 4]).toBe(1);
    expect(layer[39 * W + 39]).toBe(0);
  });

  it('hides hostile units outside vision and shows them inside', () => {
    // F1 robot at (4,4) sees radius 7. F2 crawlers: one at (8,4) inside,
    // one at (35,35) outside.
    const w = makeWorld({
      starts: [robotStart(1, 4, 4), robotStart(2, 8, 4), robotStart(2, 35, 35)],
    });
    w.run(1);
    const dense = w.dense(F1);
    // F1 sees its own robot plus the nearby crawler, not the far one.
    expect(dense.handles.length).toBe(2);
    // F2 sees both own units — plus the F1 robot, which the near
    // crawler's vision exposes (symmetric fog).
    const dense2 = w.dense(F2);
    expect(dense2.handles.length).toBe(3);
    let f1Seen = 0;
    for (let i = 0; i < dense2.handles.length; i++) {
      if (dense2.faction[i] === 1) {
        f1Seen++;
      }
    }
    expect(f1Seen).toBe(1);
  });
});

describe('vision memory (M5 batch B)', () => {
  it('records a seen structure, keeps it unseen, drops it when seen gone', () => {
    // F1 robot at (25,30) sees the F2 depot at (30,30) (footprint cells
    // 30-31 are within radius 7). The robot despawns at tick 6, the depot
    // at tick 12 while invisible, then a new robot re-exposes the cell.
    const w = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
      extra: [despawnFirstMover(6), despawnStructure(DEPOT.index, 12), spawnRobot(25, 30, 16)],
    });
    w.run(1);
    // Visible now: the depot is in the structures channel, not memory.
    expect(structureKinds(w.structures(F1), DEPOT.index)).toBe(1);
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(0);
    w.run(11);
    // Robot gone: depot leaves the structures channel but stays in memory.
    expect(structureKinds(w.structures(F1), DEPOT.index)).toBe(0);
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(1);
    w.run(7);
    // Depot was destroyed unseen (tick 12): the memory entry persists —
    // the replacement robot's disc has not recomputed yet.
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(1);
    // After the next recompute the empty footprint is visible: the
    // stale entry is dropped.
    w.run(5);
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(0);
  });

  it('keeps an unscouted dead memory row isolated when a newly visible structure recycles its entity id (ADR 0040)', () => {
    // F1 scout1 at (25,30) sees F2 depot A at (30,30); F1 scout2 spawns at (4,4) watching (5,5).
    // Tick 6: scout1 despawns -> depot A leaves sight and enters VisionMemoryChannel.
    // Tick 12: depot A despawns unseen at (30,30).
    // Tick 13: depot B spawns in full sight at (5,5), recycling depot A's raw EntityId.
    // With handle-keyed vision memory, visible B must not overwrite/erase remembered A at (30,30).
    const w = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
      extra: [
        spawnRobot(4, 4, 2),
        despawnFirstMover(6),
        despawnStructure(DEPOT.index, 12),
        spawnBareStructure(DEPOT.index, 5, 5, 13),
      ],
    });
    w.run(11);
    const memBefore = w.memory(F1);
    expect(structureKinds(memBefore, DEPOT.index)).toBe(1);
    expect(memBefore.x[0]).toBe(30);
    expect(memBefore.y[0]).toBe(30);

    // Run past tick 16 vision recompute (every 5 ticks: 1, 6, 11, 16).
    w.run(7);
    // Depot B at (5,5) is live and visible in StructuresChannel; old remembered A at (30,30) persists untouched.
    const st = w.structures(F1);
    expect(structureKinds(st, DEPOT.index)).toBe(1);
    expect(st.x[0]).toBe(5);
    const memAfter = w.memory(F1);
    expect(structureKinds(memAfter, DEPOT.index)).toBe(1);
    expect(memAfter.x[0]).toBe(30);
    expect(memAfter.y[0]).toBe(30);

    // Save/restore mid-state preserves identical determinism hashes.
    const saved = w.sim.serialize();
    const b = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
      extra: [
        spawnRobot(4, 4, 2),
        despawnFirstMover(6),
        despawnStructure(DEPOT.index, 12),
        spawnBareStructure(DEPOT.index, 5, 5, 13),
      ],
    });
    const restored = restoreSimulation(b.config, b.modules, saved);
    w.run(5);
    for (let i = 0; i < 5; i++) {
      restored.step();
    }
    expect(restored.hash()).toBe(w.sim.hash());
  });

  it('drops a stale row even when the dead entity id was reused', () => {
    // The remembered depot dies unseen (tick 12) and a replacement
    // structure spawns elsewhere (tick 13) — entity ids recycle, so the
    // stale check must go through the stored handle, not the id.
    const w = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
      extra: [
        despawnFirstMover(6),
        despawnStructure(DEPOT.index, 12),
        spawnBareStructure(DEPOT.index, 35, 5, 13),
        spawnRobot(25, 30, 16),
      ],
    });
    w.run(12);
    // Recorded while visible, dead out of sight: the row persists.
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(1);
    // The replacement entity may reuse the freed id; either way the old
    // footprint is re-exposed at the next recompute and the stale row
    // (dead handle) is dropped. The reused id's own structure shows up
    // in memory only once IT has been seen — it never is here.
    w.run(12);
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(0);
  });

  it('seeds landmark structures of every other faction at the first tick', () => {
    // Landmarks far outside all vision: F2 hive + F1 outpost.
    const w = makeWorld({
      starts: [
        robotStart(1, 4, 4),
        { faction: F2, structures: [{ kind: HIVE.index, x: 30, y: 30 }] },
        { faction: F1, structures: [{ kind: OUTPOST.index, x: 4, y: 20 }] },
      ],
    });
    w.run(1);
    expect(structureKinds(w.memory(F1), HIVE.index)).toBe(1);
    expect(structureKinds(w.memory(F2), OUTPOST.index)).toBe(1);
  });
});

describe('omniscient + save/restore (M5 batch B)', () => {
  it('omniscient observers see all units regardless of fog', () => {
    const w = makeWorld({
      omniscient: new Set([2]),
      starts: [robotStart(1, 4, 4), robotStart(2, 35, 35)],
    });
    w.run(1);
    expect(w.dense(F2).handles.length).toBe(2);
    expect(w.dense(F1).handles.length).toBe(1);
  });

  it('memory and layer survive save/restore with identical hashes', () => {
    const a = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
    });
    a.run(7);
    const saved = a.sim.serialize();
    const b = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
    });
    const restored = restoreSimulation(b.config, b.modules, saved);
    a.run(13);
    for (let i = 0; i < 13; i++) {
      restored.step();
    }
    expect(restored.hash()).toBe(a.sim.hash());
    // The depot is visible throughout, so parity shows in the
    // structures channel (memory rows only list non-visible entries).
    const st = restored.snapshot(F1).channels[StructuresChannel.id] as ConstructionStructures;
    expect(structureKinds(st, DEPOT.index)).toBe(1);
  });
});

describe('VisionRange stat scaling', () => {
  it('scales unit sight radius logarithmically with diminishing returns', () => {
    // Robot at (20,20) has base vision 7: cell (29,20) is dx=9 (>7), cell (31,20) is dx=11.
    // +10000 rate_bp on log(scaleBp: 5000, pivotBp: 10000) -> +3465 bp -> floor(7 * 1.3465) = 9.
    const w1 = makeWorld({
      starts: [robotStart(1, 20, 20)],
      modifiers: {
        1: [{ stat: VisionRange.id, op: 'rate_bp', value: 10000, source: 'test:optics_1' }],
      },
    });
    w1.run(1);
    const l1 = w1.layer(F1);
    expect(l1[20 * W + 29]).toBe(2);
    expect(l1[20 * W + 30]).toBe(0);

    // +30000 rate_bp -> ln(4)*5000 ≈ 6931 bp -> floor(7 * 1.6931) = 11 (sublinear vs 28).
    const w2 = makeWorld({
      starts: [robotStart(1, 20, 20)],
      modifiers: {
        1: [{ stat: VisionRange.id, op: 'rate_bp', value: 30000, source: 'test:optics_2' }],
      },
    });
    w2.run(1);
    const l2 = w2.layer(F1);
    expect(l2[20 * W + 31]).toBe(2);
    expect(l2[20 * W + 32]).toBe(0);
  });

  it('scales operational structure sight radius, clamps positive vision to >= 1, and preserves 0', () => {
    // Depot at (20,20) has 2x2 footprint (centre 21,21) and base vision 4.
    // +10000 rate_bp -> floor(4 * 1.3465) = 5 -> cell (26,21) is visible.
    const zeroVisionEntity: SimModule = {
      id: 'frontline_td:test.zero_vision',
      install(builder) {
        builder.onStart((ctx) => {
          ctx.spawn([[Faction, { id: 1 }], [InWorld], [Vision, { radius: 0, x: 5, y: 5 }]]);
        });
      },
    };
    const w = makeWorld({
      starts: [depotStart(1, 20, 20)],
      modifiers: {
        1: [{ stat: VisionRange.id, op: 'rate_bp', value: 10000, source: 'test:tower_optics' }],
      },
      extra: [zeroVisionEntity],
    });
    w.run(1);
    const layer = w.layer(F1);
    expect(layer[21 * W + 26]).toBe(2);
    // Zero-radius Vision stays 0 (not clamped up to min 1).
    expect(layer[5 * W + 5]).toBe(0);

    // Extreme negative modifier clamps positive base vision to min 1 (own cell still visible).
    const wMin = makeWorld({
      starts: [robotStart(1, 20, 20)],
      modifiers: {
        1: [{ stat: VisionRange.id, op: 'add', value: -100, source: 'test:blind' }],
      },
    });
    wMin.run(1);
    const lMin = wMin.layer(F1);
    expect(lMin[20 * W + 20]).toBe(2);
    expect(lMin[20 * W + 21]).toBe(2);
    expect(lMin[20 * W + 22]).toBe(0);
  });

  it('picks up dynamic modifier domain updates on the next recompute', () => {
    const dynamicBonus: SimModule = {
      id: 'frontline_td:test.dynamic_vision',
      install(builder) {
        const writer = builder.claimModifierDomain('test:dynamic_vision');
        builder.system({
          id: 'frontline_td:test.dynamic_vision.step',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === 3) {
              ctx.setModifierDomain(writer, F1, [
                { stat: VisionRange.id, op: 'add', value: 3, source: 'test:radar' },
              ]);
            }
          },
        });
      },
    };
    const w = makeWorld({
      starts: [robotStart(1, 20, 20)],
      extra: [dynamicBonus],
    });
    w.run(1);
    expect(w.layer(F1)[20 * W + 29]).toBe(0);
    // Recompute runs every 5 ticks (ticks 1, 6, ...). Tick 3 sets +3 -> radius 10 at tick 6.
    w.run(5);
    expect(w.layer(F1)[20 * W + 30]).toBe(2);
  });

  it('caps VisionRange at 256 and clamps sim disc radius to w + h', () => {
    expect(evaluateStat(VisionRange, 100, 1000, 0, [])).toBe(256);

    // On a 40x40 grid, an uncapped +500 add modifier evaluates to 256 in VisionRange,
    // and the sim clamps the stamped disc radius to w + h (80) without blowing up.
    const w = makeWorld({
      starts: [robotStart(1, 0, 0)],
      modifiers: {
        1: [{ stat: VisionRange.id, op: 'add', value: 500, source: 'test:orbital_scan' }],
      },
    });
    w.run(1);
    const layer = w.layer(F1);
    expect(layer[0]).toBe(2);
    expect(layer[(W - 1) * W + (W - 1)]).toBe(2);
  });

  it('drops dead memory entries against pre-downgrade visibility on mutual kill (P1-07 / H-EB-12)', () => {
    // F1 scout at (25,30) sees F2 depot at (30,30). Both die on tick 6 (between
    // tick 5 and tick 10 recomputes). Pre-downgrade cleanup must drop the dead
    // depot before sight downgrades 2 -> 1 so no permanent phantom ghost remains.
    const w = makeWorld({
      starts: [robotStart(1, 25, 30), depotStart(2, 30, 30)],
      extra: [despawnFirstMover(6), despawnStructure(DEPOT.index, 6)],
    });
    w.run(1);
    expect(structureKinds(w.structures(F1), DEPOT.index)).toBe(1);
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(0);

    // Step past tick 10 recompute: sight at (30,30) downgraded to 1 (fog),
    // and VisionMemoryChannel must contain 0 phantom ghosts.
    w.run(12);
    expect(w.layer(F1)[30 * W + 30]).toBe(1);
    expect(structureKinds(w.structures(F1), DEPOT.index)).toBe(0);
    expect(structureKinds(w.memory(F1), DEPOT.index)).toBe(0);
  });

  it('adds high-ground vision radius bonus (+floor(h/2), cap +2) outside VisionRange scaling (ADR 0074 / Mt3)', () => {
    const heights = new Uint8Array(W * W);
    heights[20 * W + 20] = 6; // +2 vision bonus -> robot radius 7 + 2 = 9
    const w = makeWorld({
      starts: [robotStart(1, 20, 20)],
      heights,
    });
    w.run(1);
    const layer = w.layer(F1);
    expect(layer[20 * W + 29]).toBe(2);
    expect(layer[20 * W + 30]).toBe(0);

    // With +10000 rate_bp VisionRange modifier:
    // stat(VisionRange, 7) = floor(7 * 1.3465) = 9; adding +2 outside gives 11
    // (NOT floor((7 + 2) * 1.3465) = 12).
    const wMod = makeWorld({
      starts: [robotStart(1, 20, 20)],
      heights,
      modifiers: {
        1: [{ stat: VisionRange.id, op: 'rate_bp', value: 10000, source: 'test:optics_hill' }],
      },
    });
    wMod.run(1);
    const lMod = wMod.layer(F1);
    expect(lMod[20 * W + 31]).toBe(2); // dx = 11 -> visible
    expect(lMod[20 * W + 32]).toBe(0); // dx = 12 -> NOT visible
  });

  it('drops blacked-out weaponless facility (tactical_radar) vision to fallback 2 while sparing armed turrets (M2)', () => {
    const db = loadContent();
    const radar = db.structures.byId('frontline_td:tactical_radar');
    const turret = db.structures.byId('frontline_td:turret');
    if (radar === undefined || turret === undefined) {
      throw new Error('tactical_radar or turret missing');
    }
    const buildPowerWorld = (kindIndex: number, emptyEnergy: boolean) => {
      const grid = {
        width: W,
        height: W,
        heights: new Uint8Array(W * W),
        surfaces: new Uint16Array(W * W),
        ramps: new Uint8Array(W * W),
      };
      const surfaces = [
        {
          id: contentId('a:g'),
          index: 0,
          costs: db.movementClasses.list.map(() => 10),
          speedBp: 10000,
          color: '#000000',
        },
      ];
      const starts = [{ faction: F1, structures: [{ kind: kindIndex, x: 20, y: 20 }] }];
      const terrain = createTerrainModule(grid, surfaces, db.movementClasses.list);
      const pathing = createPathingModule(terrain.api, db.movementClasses.list.length);
      const movement = createMovementModule(terrain.api, pathing.api);
      const logistics = createLogisticsModule(db, terrain.api, {
        starts,
        hasWeapon: (ctx, id) => ctx.has(Weapon, id),
      });
      const vision = createVisionModule(db, grid);
      const patchedLogisticsParts: StructurePartsFn = (kind, x, y, phase, tick, costScaleBp) =>
        logisticsStructureParts(kind, x, y, phase, tick, costScaleBp).map((entry) => {
          const [comp, init] = entry;
          return comp === CargoStore && init !== undefined
            ? ([comp, { ...init, amt0: emptyEnergy ? 0 : (init['cap0'] ?? 20_000) }] as const)
            : entry;
        });
      const construction = createConstructionModule(db, terrain.api, logistics, {
        structureParts: [patchedLogisticsParts, combatStructureParts, structureVisionParts],
        starts,
        visible: vision.api.visible,
      });
      const combat = createCombatModule();
      const sim = createSimulation(
        {
          seed: 7,
          factions: [{ id: F1 }],
          relations: [],
          grid: { width: W, height: W },
          rngStreams: [],
          controllers: [],
        },
        [terrain.module, pathing.module, movement, logistics, construction, combat, vision.module],
      );
      // Step through tick 0 (logistics attaches PowerOutModifier on empty lifeline) and tick 5 recompute.
      for (let t = 0; t < 6; t++) {
        sim.step();
      }
      return sim.snapshot(F1).layers[`${VisionLayer.id}#${Number(F1)}`] ?? [];
    };

    // Powered tactical_radar at (20, 20) (center 21, 21) sees radius 18.
    const poweredRadar = buildPowerWorld(radar.index, false);
    expect(poweredRadar[21 * W + 39]).toBe(2);

    // Blacked-out tactical_radar is offline immediately -> vision capped at 2 (never reveals dx=3 on tick 0).
    const blackedOutRadar = buildPowerWorld(radar.index, true);
    expect(blackedOutRadar[21 * W + 23]).toBe(2); // dx = 2 visible
    expect(blackedOutRadar[21 * W + 24]).toBe(0); // dx = 3 never revealed while unpowered

    // Blacked-out armed turret at (20, 20) (center 20.5, 20.5) keeps its normal vision radius 9.
    const blackedOutTurret = buildPowerWorld(turret.index, true);
    expect(blackedOutTurret[20 * W + 29]).toBe(2); // dx = 9 still visible
  });

  it('hard-caps offline weaponless facility vision at 2 even on high ground with VisionRange buffs (P1-17)', () => {
    const db = loadContent();
    const radar = db.structures.byId('frontline_td:tactical_radar');
    if (radar === undefined) {
      throw new Error('tactical_radar missing');
    }
    const W = 48;
    const grid = {
      width: W,
      height: W,
      // Height 4 gives +2 heightBonus on normal entities; offline facility must still cap at 2.
      heights: new Uint8Array(W * W).fill(4),
      surfaces: new Uint16Array(W * W).fill(0),
      ramps: new Uint8Array(W * W).fill(0),
    };
    const surfaces: ResolvedSurface[] = [
      { id: contentId('a:g'), index: 0, costs: [10, 10], speedBp: 10000, color: '#000' },
    ];
    const starts = [{ faction: F1, structures: [{ kind: radar.index, x: 20, y: 20 }] }];
    const terrain = createTerrainModule(grid, surfaces, db.movementClasses.list);
    const pathing = createPathingModule(terrain.api, db.movementClasses.list.length);
    const movement = createMovementModule(terrain.api, pathing.api);
    const logistics = createLogisticsModule(db, terrain.api, {
      starts,
      hasWeapon: (ctx, id) => ctx.has(Weapon, id),
    });
    const vision = createVisionModule(db, grid);
    const emptyEnergyParts: StructurePartsFn = (kind, x, y, phase, tick, costScaleBp) =>
      logisticsStructureParts(kind, x, y, phase, tick, costScaleBp).map((entry) => {
        const [comp, init] = entry;
        return comp === CargoStore && init !== undefined
          ? ([comp, { ...init, amt0: 0 }] as const)
          : entry;
      });
    const construction = createConstructionModule(db, terrain.api, logistics, {
      structureParts: [emptyEnergyParts, combatStructureParts, structureVisionParts],
      starts,
      visible: vision.api.visible,
    });
    const combat = createCombatModule();
    const sim = createSimulation(
      {
        seed: 9,
        factions: [
          {
            id: F1,
            modifiers: [
              {
                stat: VisionRange.id,
                op: 'add',
                value: 3,
                source: contentId('frontline_td:test.vision_buff'),
              },
            ],
          },
        ],
        relations: [],
        grid: { width: W, height: W },
        rngStreams: [],
        controllers: [],
      },
      [terrain.module, pathing.module, movement, logistics, construction, combat, vision.module],
    );
    for (let t = 0; t < 6; t++) {
      sim.step();
    }
    const layer = sim.snapshot(F1).layers[`${VisionLayer.id}#${Number(F1)}`] ?? [];
    expect(layer[21 * W + 23]).toBe(2); // dx = 2 visible
    expect(layer[21 * W + 24]).toBe(0); // dx = 3 strictly capped despite +2 height & +3 buff
  });
});

describe('vision Tick-0 initialization and multi-sim isolation', () => {
  it('materializes sight discs, omniscient layers, and landmark memory on the Tick-0 pre-step snapshot', () => {
    const w = makeWorld({
      omniscient: new Set([2]),
      starts: [
        robotStart(1, 4, 4),
        { faction: F2, structures: [{ kind: HIVE.index, x: 30, y: 30 }] },
      ],
    });
    // Before ANY sim.step(): F1 already sees around its starting robot,
    // F2 (omniscient) already has full layer=2, and F1 already has F2's hive landmark in memory.
    const f1Layer = w.layer(F1);
    expect(f1Layer[4 * W + 4]).toBe(2);
    expect(f1Layer[39 * W + 39]).toBe(0);
    const f2Layer = w.layer(F2);
    expect(f2Layer[0]).toBe(2);
    expect(f2Layer[39 * W + 39]).toBe(2);
    expect(structureKinds(w.memory(F1), HIVE.index)).toBe(1);
  });

  it('exposes Tick-0 starting vision during orders phase before capture_fog runs', () => {
    const db = loadContent();
    const grid = {
      width: W,
      height: W,
      heights: new Uint8Array(W * W),
      surfaces: new Uint16Array(W * W),
      ramps: new Uint8Array(W * W),
    };
    const surfaces: ResolvedSurface[] = [
      {
        id: contentId('a:g'),
        index: 0,
        costs: db.movementClasses.list.map(() => 10),
        speedBp: 10000,
        color: '#000000',
      },
    ];
    const terrain = createTerrainModule(grid, surfaces, db.movementClasses.list);
    const vision = createVisionModule(db, grid);
    let tick0Visible = false;
    const probeMod: SimModule = {
      id: 'frontline_td:test.tick0_orders_vision',
      install(builder) {
        builder.onStart((ctx) => {
          ctx.spawn([[Faction, { id: F1 }], [InWorld], [Vision, { radius: 6, x: 10.5, y: 10.5 }]]);
        });
        builder.system({
          id: 'frontline_td:test.tick0_orders_vision.check',
          phase: 'orders',
          run(ctx) {
            if (ctx.tick === 0) {
              tick0Visible = vision.api.visible(ctx, F1, 13, 10);
            }
          },
        });
      },
    };
    const sim = createSimulation(
      {
        seed: 3,
        factions: [{ id: F1 }, { id: F2 }],
        relations: [{ a: F1, b: F2, relation: 'hostile' }],
        grid: { width: W, height: W },
        rngStreams: [],
        controllers: [],
      },
      [terrain.module, probeMod, vision.module],
    );
    sim.step();
    expect(tick0Visible).toBe(true);
  });

  it('isolates memory, seeded, and rememberedOccupied across concurrent simulations sharing the same modules[]', () => {
    const db = loadContent();
    const grid = {
      width: W,
      height: W,
      heights: new Uint8Array(W * W),
      surfaces: new Uint16Array(W * W),
      ramps: new Uint8Array(W * W),
    };
    const vision = createVisionModule(db, grid);
    const scenarioMod: SimModule = {
      id: 'frontline_td:test.shared_vision_scenario',
      install(builder) {
        builder.ownComponent(Structure);
        builder.onStart((ctx) => {
          ctx.spawn([[Faction, { id: F1 }], [InWorld], [Vision, { radius: 8, x: 25.5, y: 30.5 }]]);
          // Visible F2 depot at (30,30) + out-of-sight F2 hive landmark at (4,4).
          ctx.spawn([
            [Faction, { id: F2 }],
            [InWorld],
            [Structure, { kind: DEPOT.index, x: 30, y: 30 }],
          ]);
          ctx.spawn([
            [Faction, { id: F2 }],
            [InWorld],
            [Structure, { kind: HIVE.index, x: 4, y: 4 }],
          ]);
        });
        builder.system({
          id: 'frontline_td:test.shared_vision_scenario.mutate',
          phase: 'cleanup',
          run(ctx) {
            if (ctx.tick === 3) {
              // Mid-match depot appears inside F1 sight so tick-5 recompute records it into memory.
              ctx.spawn([
                [Faction, { id: F2 }],
                [InWorld],
                [Structure, { kind: DEPOT.index, x: 22, y: 30 }],
              ]);
            }
            if (ctx.tick === 7) {
              for (const id of ctx.query([Vision, Faction, InWorld])) {
                const h = ctx.handleOf(id as never);
                if (h !== null) {
                  ctx.despawn(h);
                }
              }
            }
          },
        });
        builder.probe('frontline_td:test.mem_mid_depot', (ctx) =>
          vision.api.rememberedOccupied(ctx, F1, 22, 30) ? 1 : 0,
        );
        builder.probe('frontline_td:test.mem_hive', (ctx) =>
          vision.api.rememberedOccupied(ctx, F1, 4, 4) ? 1 : 0,
        );
      },
    };
    const sharedModules: SimModule[] = [scenarioMod, vision.module];
    const config = {
      seed: 11,
      factions: [{ id: F1 }, { id: F2 }],
      relations: [{ a: F1, b: F2, relation: 'hostile' as const }],
      grid: { width: W, height: W },
      rngStreams: [],
      controllers: [],
    };

    // sim1 saves at tick 0 (mid-match depot does not exist yet), then advances past tick 10
    // so mid-match depot spawns (tick 3), is seen (tick 5), and enters memory when scout dies (tick 7 -> 10).
    const sim1 = createSimulation(config, sharedModules);
    const savedAt0 = sim1.serialize();
    for (let t = 0; t < 11; t++) {
      sim1.step();
    }
    const sim1MemBeforeRestore = sim1.snapshot(F1).channels[VisionMemoryChannel.id] as VisionMemory;
    expect(structureKinds(sim1MemBeforeRestore, DEPOT.index)).toBe(2);
    expect(structureKinds(sim1MemBeforeRestore, HIVE.index)).toBe(1);
    expect(sim1.probes()['frontline_td:test.mem_mid_depot']).toBe(1);

    // Restore sim2 from savedAt0 using the EXACT SAME sharedModules[].
    // sim2.load() must NOT clear or overwrite sim1's memory!
    const sim2 = restoreSimulation(config, sharedModules, savedAt0);
    const sim1MemAfterRestore = sim1.snapshot(F1).channels[VisionMemoryChannel.id] as VisionMemory;
    expect(structureKinds(sim1MemAfterRestore, DEPOT.index)).toBe(2);
    expect(structureKinds(sim1MemAfterRestore, HIVE.index)).toBe(1);
    expect(sim1.probes()['frontline_td:test.mem_mid_depot']).toBe(1);

    // sim2 at tick 0 has NOT seen the mid-match depot, only the hive landmark in memory.
    const sim2MemAt0 = sim2.snapshot(F1).channels[VisionMemoryChannel.id] as VisionMemory;
    expect(structureKinds(sim2MemAt0, DEPOT.index)).toBe(0);
    expect(structureKinds(sim2MemAt0, HIVE.index)).toBe(1);
    expect(sim2.probes()['frontline_td:test.mem_mid_depot']).toBe(0);
    expect(sim2.probes()['frontline_td:test.mem_hive']).toBe(1);

    // Creating a fresh sim3 reusing sharedModules[] starts unseeded and cleanly seeds landmarks
    // without inheriting sim1's mid-match depot.
    const sim3 = createSimulation(config, sharedModules);
    const sim3Mem = sim3.snapshot(F1).channels[VisionMemoryChannel.id] as VisionMemory;
    expect(structureKinds(sim3Mem, HIVE.index)).toBe(1);
    expect(structureKinds(sim3Mem, DEPOT.index)).toBe(0);
    expect(sim3.probes()['frontline_td:test.mem_mid_depot']).toBe(0);
    expect(sim3.probes()['frontline_td:test.mem_hive']).toBe(1);
    // sim1 still intact!
    expect(sim1.probes()['frontline_td:test.mem_mid_depot']).toBe(1);

    // Back-to-back restoreSimulation() calls sharing sharedModules[]: before ANY
    // snapshot() or step() runs on either restored instance, rememberedOccupied
    // must immediately read each instance's exact restored memory with zero leakage.
    const savedAt11 = sim1.serialize();
    const r1 = restoreSimulation(config, sharedModules, savedAt11);
    const r2 = restoreSimulation(config, sharedModules, savedAt0);
    expect(r1.probes()['frontline_td:test.mem_mid_depot']).toBe(1);
    expect(r2.probes()['frontline_td:test.mem_mid_depot']).toBe(0);
    expect(r2.probes()['frontline_td:test.mem_hive']).toBe(1);
  });
});
