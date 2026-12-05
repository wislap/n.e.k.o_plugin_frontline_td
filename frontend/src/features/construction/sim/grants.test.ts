// Operational structure factionGrant tests (ADR 0074): operational
// structures inject unlocks & modifiers into FactionUnlocks/FactionModifiers,
// UnderConstruction sites do not, destruction revokes grants immediately,
// hostile factions work symmetrically, and save/restore stays deterministic.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { BASE_PACK_CONTENT } from '../../../content/packs';
import type { ResolvedSurface } from '../../../content/index';
import {
  COMMAND_REJECTED,
  contentId,
  isContentUnlocked,
  snapshotFactionStat,
  toFactionId,
  toTick,
} from '../../../core/index';
import { createSimulation, restoreSimulation } from '../../../kernel/index';
import type { SimConfig, SimModule } from '../../../kernel/index';
import { makeGrid, must } from '../../../testing/index';
import { DamageIntent } from '../../combat/protocol';
import {
  createCombatModule,
  healthFraction,
  structureParts as combatStructureParts,
  unitParts as combatUnitParts,
} from '../../combat/sim/index';
import {
  createLogisticsModule,
  structureParts as logisticsStructureParts,
  unitParts as logisticsUnitParts,
} from '../../logistics/sim/index';
import { createMovementModule } from '../../movement/sim/index';
import { createPathingModule } from '../../pathing/sim/index';
import { ProductionSpeed } from '../../production/protocol';
import {
  createProductionModule,
  structureParts as productionStructureParts,
} from '../../production/sim/index';
import { createTerrainModule } from '../../terrain/sim/index';
import { createUnitsModule, type FactionStart } from '../../units/sim/index';
import { PlaceCommand } from '../protocol';
import { createConstructionModule } from './module';

const F1 = toFactionId(1);
const F2 = toFactionId(2);
const SURFACES: ResolvedSurface[] = [
  {
    id: contentId('a:g'),
    index: 0,
    costs: [10, 10],
    speedBp: 10000,
    color: '#000000',
  },
];

function buildGrantsWorld() {
  const db = loadContent({
    ...BASE_PACK_CONTENT,
    structures: [
      ...BASE_PACK_CONTENT.structures,
      {
        id: contentId('frontline_td:tech_beacon'),
        vision: 6,
        footprint: { w: 2, h: 2 },
        visual: { height: 1 },
        hp: 100,
        build: {
          cost: { 'frontline_td:material': 10 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
          category: 'logistics',
        },
        factionGrant: {
          unlocks: [contentId('frontline_td:unlock.beacon_turret')],
          modifiers: [
            {
              stat: contentId(ProductionSpeed.id),
              op: 'rate_bp',
              value: 5000,
              tags: [contentId('frontline_td:kind.structure')],
            },
          ],
        },
      },
      {
        id: contentId('frontline_td:gated_turret'),
        vision: 6,
        footprint: { w: 1, h: 1 },
        visual: { height: 1 },
        hp: 100,
        requiresUnlock: contentId('frontline_td:unlock.beacon_turret'),
        build: {
          cost: { 'frontline_td:material': 10 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
          category: 'military',
        },
      },
    ],
  });

  const base = must(db.structures.byId('frontline_td:main_base'), 'main_base');
  const beacon = must(db.structures.byId('frontline_td:tech_beacon'), 'tech_beacon');
  const gated = must(db.structures.byId('frontline_td:gated_turret'), 'gated_turret');
  const mat = must(db.cargos.byId('frontline_td:material'), 'material');
  const grid = makeGrid(new Array<string>(18).fill('.'.repeat(24)));

  const starts: FactionStart[] = [
    {
      faction: F1,
      structures: [{ kind: base.index, x: 2, y: 2 }],
      stock: new Map([[mat.index, 200]]),
    },
    {
      faction: F2,
      structures: [{ kind: beacon.index, x: 18, y: 2 }],
    },
  ];

  function createModules(extra: readonly SimModule[] = []) {
    const terrain = createTerrainModule(grid, SURFACES);
    const pathing = createPathingModule(terrain.api, db.movementClasses.list.length);
    terrain.api.onBlockedChange((c) => {
      pathing.api.invalidateCells(c);
    });
    const movement = createMovementModule(terrain.api, pathing.api);
    const logistics = createLogisticsModule(db, terrain.api, { starts, healthBp: healthFraction });
    terrain.api.onBlockedChange((c, b) => {
      logistics.blockersChanged(c, b);
    });
    const construction = createConstructionModule(db, terrain.api, logistics, {
      structureParts: [logisticsStructureParts, productionStructureParts, combatStructureParts],
      starts,
      healthBp: healthFraction,
    });
    const production = createProductionModule(db);
    const combat = createCombatModule();
    const units = createUnitsModule(db, terrain.api, starts, [logisticsUnitParts, combatUnitParts]);
    return [
      terrain.module,
      pathing.module,
      movement,
      logistics,
      construction,
      production,
      combat,
      units,
      ...extra,
    ];
  }

  const config: SimConfig = {
    seed: 5,
    factions: [
      { id: F1, vision: 'omniscient' },
      { id: F2, vision: 'omniscient' },
    ],
    relations: [{ a: F1, b: F2, relation: 'hostile' }],
    grid: { width: grid.width, height: grid.height },
    rngStreams: [],
    controllers: [],
  };

  return { db, base, beacon, gated, config, createModules };
}

describe('operational structure factionGrant (ADR 0074)', () => {
  it('grants unlocks/modifiers only while operational, revokes on death, works for F2, and preserves determinism on restore', () => {
    const w = buildGrantsWorld();
    let beaconToKill = 0;
    let killTick = -1;
    const killerMod: SimModule = {
      id: 'frontline_td:test.kill_beacon',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.kill_beacon.sys',
          phase: 'combat_intent',
          emits: [DamageIntent],
          run(ctx) {
            if (killTick >= 0 && Number(ctx.tick) === killTick && beaconToKill !== 0) {
              ctx.emit(DamageIntent, { target: beaconToKill, amount: 500_000 });
            }
          },
        });
      },
    };
    const sim = createSimulation(w.config, w.createModules([killerMod]));

    sim.step(); // tick 0 -> F2 starting tech_beacon grants unlock & modifier
    const f2Snap = sim.snapshot(F2);
    expect(isContentUnlocked(f2Snap, w.gated.requiresUnlock)).toBe(true);
    expect(
      snapshotFactionStat(f2Snap, F2, ProductionSpeed, 1000, [
        contentId('frontline_td:kind.structure'),
      ]),
    ).toBe(1500);

    // F1 lacks the beacon -> gated_turret is rejected with reason 'locked'.
    const lockCheckTick = Number(sim.tick) + 1;
    sim.submit({
      tick: toTick(lockCheckTick),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: w.gated.id, x: 7, y: 2, blueprint: false },
    });
    while (Number(sim.tick) <= lockCheckTick) {
      sim.step();
    }
    const rejects = sim.snapshot(F1).events.filter((e) => e.type === COMMAND_REJECTED.type);
    expect(rejects).toHaveLength(1);
    expect((rejects[0]?.payload as { reason?: string }).reason).toBe('locked');

    // F1 places a tech_beacon site -> while UnderConstruction it does NOT grant yet.
    const placeBeaconTick = Number(sim.tick) + 1;
    sim.submit({
      tick: toTick(placeBeaconTick),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: w.beacon.id, x: 7, y: 2, blueprint: false },
    });
    while (Number(sim.tick) <= placeBeaconTick) {
      sim.step();
    }
    expect(isContentUnlocked(sim.snapshot(F1), w.gated.requiresUnlock)).toBe(false);

    // Wait for F1 beacon to finish construction (bounded wait).
    for (let t = 0; t < 120; t++) {
      sim.step();
      if (isContentUnlocked(sim.snapshot(F1), w.gated.requiresUnlock)) break;
    }
    const f1BuiltSnap = sim.snapshot(F1);
    expect(isContentUnlocked(f1BuiltSnap, w.gated.requiresUnlock)).toBe(true);
    expect(
      snapshotFactionStat(f1BuiltSnap, F1, ProductionSpeed, 1000, [
        contentId('frontline_td:kind.structure'),
      ]),
    ).toBe(1500);

    // F1 can now place gated_turret!
    const placeGatedTick = Number(sim.tick) + 1;
    sim.submit({
      tick: toTick(placeGatedTick),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: w.gated.id, x: 10, y: 2, blueprint: false },
    });
    while (Number(sim.tick) <= placeGatedTick) {
      sim.step();
    }
    const rejectsAfter = sim.snapshot(F1).events.filter((e) => e.type === COMMAND_REJECTED.type);
    expect(rejectsAfter).toHaveLength(0);

    // Find F1 beacon handle from StructuresChannel to destroy it dynamically.
    const stSnap = sim.snapshot(F1).channels['frontline_td:construction.structures'] as {
      handles: Float64Array;
      kind: Uint16Array;
      faction: Uint16Array;
    };
    for (let i = 0; i < stSnap.handles.length; i++) {
      if (stSnap.faction[i] === Number(F1) && stSnap.kind[i] === w.beacon.index) {
        beaconToKill = stSnap.handles[i] ?? 0;
      }
    }
    expect(beaconToKill).toBeGreaterThan(0);

    // Save before destruction, step past killTick, verify unlock & modifier revoked.
    killTick = Number(sim.tick) + 10;
    const saved = sim.serialize();
    while (Number(sim.tick) <= killTick + 2) {
      sim.step();
    }
    const f1DeadSnap = sim.snapshot(F1);
    expect(isContentUnlocked(f1DeadSnap, w.gated.requiresUnlock)).toBe(false);
    expect(
      snapshotFactionStat(f1DeadSnap, F1, ProductionSpeed, 1000, [
        contentId('frontline_td:kind.structure'),
      ]),
    ).toBe(1000);

    // Restore and step past killTick -> identical deterministic hash.
    const restored = restoreSimulation(w.config, w.createModules([killerMod]), saved);
    while (Number(restored.tick) <= killTick + 2) {
      restored.step();
    }
    expect(restored.hash()).toBe(sim.hash());
  });
});
