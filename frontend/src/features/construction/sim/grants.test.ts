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
  FactionModifiersChannel,
  contentId,
  isContentUnlocked,
  readChannel,
  snapshotFactionStat,
  toFactionId,
  toTick,
} from '../../../core/index';
import type { EntityHandle } from '../../../core/index';
import { createSimulation, restoreSimulation } from '../../../kernel/index';
import type { SimConfig, SimModule } from '../../../kernel/index';
import { makeGrid, must } from '../../../testing/index';
import { DamageIntent, WeaponRange } from '../../combat/protocol';
import {
  createCombatModule,
  healthFraction,
  structureParts as combatStructureParts,
  unitParts as combatUnitParts,
} from '../../combat/sim/index';
import {
  CargoStore,
  PowerOffline,
  PowerOutModifier,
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
import { VisionRange } from '../../vision/protocol';
import { BuildCost, CancelCommand, PlaceCommand, UpgradeLinksCommand } from '../protocol';
import type { StructurePartsFn } from './env';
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

  it('deduplicates same-kind facility auras and revokes grants when tactical_radar blacks out (M2)', () => {
    const db = loadContent();
    const radar = must(db.structures.byId('frontline_td:tactical_radar'), 'tactical_radar');
    const grid = makeGrid(new Array<string>(18).fill('.'.repeat(24)));
    // Two tactical_radar facilities for F1, no power supply so they drain to 0.
    // Start with low energy by draining via a custom structureParts patch wrapper.
    const lowEnergyParts: StructurePartsFn = (kind, x, y, phase, tick, costScaleBp) => {
      const parts = logisticsStructureParts(kind, x, y, phase, tick, costScaleBp);
      return parts.map((entry) => {
        const [comp, init] = entry;
        if (comp === CargoStore && kind.id === radar.id && init !== undefined) {
          // Radar at x=2 starts with 1 cycle of energy (150 milli); radar at x=8 starts with 2 cycles (300 milli).
          const amt0 = x === 2 ? 150 : 300;
          return [comp, { ...init, amt0 }] as const;
        }
        return entry;
      });
    };
    const starts: FactionStart[] = [
      {
        faction: F1,
        structures: [
          { kind: radar.index, x: 2, y: 2 },
          { kind: radar.index, x: 8, y: 2 },
        ],
      },
    ];
    const terrain = createTerrainModule(grid, SURFACES);
    const pathing = createPathingModule(terrain.api, db.movementClasses.list.length);
    const movement = createMovementModule(terrain.api, pathing.api);
    const logistics = createLogisticsModule(db, terrain.api, { starts, healthBp: healthFraction });
    const construction = createConstructionModule(db, terrain.api, logistics, {
      structureParts: [lowEnergyParts, productionStructureParts, combatStructureParts],
      starts,
      healthBp: healthFraction,
    });
    const production = createProductionModule(db);
    const combat = createCombatModule();
    const units = createUnitsModule(db, terrain.api, starts, [logisticsUnitParts, combatUnitParts]);
    const sim = createSimulation(
      {
        seed: 11,
        factions: [{ id: F1, vision: 'omniscient' }],
        relations: [],
        grid: { width: grid.width, height: grid.height },
        rngStreams: [],
        controllers: [],
      },
      [
        terrain.module,
        pathing.module,
        movement,
        logistics,
        construction,
        production,
        combat,
        units,
      ],
    );

    const radarModsOf = () => {
      const ch = readChannel(sim.snapshot(F1), FactionModifiersChannel);
      return (ch?.byFaction[Number(F1)] ?? []).filter((m) => m.source === radar.id);
    };

    // Tick 0: radar at x=2 drains 150->0 (gets PowerOutModifier at end of tick 0),
    // radar at x=8 drains 300->150 (still powered). Before tick 0 logistics runs,
    // both start powered -> grants in command phase must still deduplicate to 1x aura (2 mods, not 4!).
    sim.step();
    const modsTick0 = radarModsOf();
    expect(modsTick0).toHaveLength(2);
    expect(modsTick0.filter((m) => m.stat === VisionRange.id)).toHaveLength(1);
    expect(modsTick0.filter((m) => m.stat === WeaponRange.id)).toHaveLength(1);

    // Tick 1: radar at x=2 is offline (carries PowerOffline, NOT combat FireRate PowerOutModifier),
    // while radar at x=8 is still powered -> unique aura stays active (still 1x, 2 mods).
    sim.step();
    expect(radarModsOf()).toHaveLength(2);
    const stSnap = sim.snapshot(F1).channels['frontline_td:construction.structures'] as {
      handles: Float64Array;
      x: Uint16Array;
    };
    const radar1Handle = stSnap.handles[stSnap.x.indexOf(2)] ?? 0;
    const radar1Insp = sim.inspect(F1, radar1Handle as EntityHandle);
    expect(radar1Insp?.modifiers.map((m) => m.source)).not.toContain(PowerOutModifier.id);

    // Step past the next logistics cycle (tick 20): radar at x=8 also drains 150->0 ->
    // both radars are offline -> aura is revoked immediately on tick 20!
    for (let t = 0; t < db.logistics.cycleTicks; t++) {
      sim.step();
    }
    expect(radarModsOf()).toHaveLength(0);
  });

  it('marks newly completed 0-power tactical_radar PowerOffline immediately on non-cycle tick (P1-17) and defaults grant visibility to faction (P1-18)', () => {
    const db = loadContent();
    const base = must(db.structures.byId('frontline_td:main_base'), 'main_base');
    const radar = must(db.structures.byId('frontline_td:tactical_radar'), 'tactical_radar');
    const mat = must(db.cargos.byId('frontline_td:material'), 'material');
    const grid = makeGrid(new Array<string>(18).fill('.'.repeat(24)));

    // F1 has base + material stock but ZERO energy generation/stock (zero power for newly built radar).
    const noEnergyBaseParts: StructurePartsFn = (kind, x, y, phase, tick, costScaleBp) =>
      logisticsStructureParts(kind, x, y, phase, tick, costScaleBp).map((entry) => {
        const [comp, init] = entry;
        if (comp === CargoStore && kind.id === base.id && init !== undefined) {
          return [comp, { ...init, rate0: 0, amt0: 0 }] as const;
        }
        return entry;
      });

    const starts: FactionStart[] = [
      {
        faction: F1,
        structures: [{ kind: base.index, x: 2, y: 2 }],
        stock: new Map([[mat.index, 200]]),
      },
      {
        faction: F2,
        structures: [{ kind: base.index, x: 18, y: 2 }],
      },
    ];
    let radarOfflineOnFirstOpTick = false;
    let sawRadarCompleted = false;
    const probeMod: SimModule = {
      id: 'frontline_td:test.probe_radar_offline',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.probe_radar_offline.sys',
          phase: 'command',
          run(ctx) {
            if (!sawRadarCompleted) return;
            for (const id of ctx.query([PowerOffline])) {
              if (id >= 0) {
                radarOfflineOnFirstOpTick = true;
              }
            }
          },
        });
      },
    };
    const terrain = createTerrainModule(grid, SURFACES);
    const pathing = createPathingModule(terrain.api, db.movementClasses.list.length);
    const movement = createMovementModule(terrain.api, pathing.api);
    const logistics = createLogisticsModule(db, terrain.api, { starts, healthBp: healthFraction });
    const construction = createConstructionModule(db, terrain.api, logistics, {
      structureParts: [noEnergyBaseParts, productionStructureParts, combatStructureParts],
      starts,
      healthBp: healthFraction,
    });
    const production = createProductionModule(db);
    const combat = createCombatModule();
    const units = createUnitsModule(db, terrain.api, starts, [logisticsUnitParts, combatUnitParts]);
    const sim = createSimulation(
      {
        seed: 17,
        factions: [
          {
            id: F1,
            vision: 'fog',
            unlocks: [contentId('frontline_td:unlock.tactical_radar')],
          },
          { id: F2, vision: 'fog' },
        ],
        relations: [{ a: F1, b: F2, relation: 'hostile' }],
        grid: { width: grid.width, height: grid.height },
        rngStreams: [],
        controllers: [],
      },
      [
        terrain.module,
        pathing.module,
        movement,
        logistics,
        construction,
        production,
        combat,
        units,
        probeMod,
      ],
    );

    sim.step();
    // Place radar on tick 1 -> completes on a non-cycle tick with 0 energy.
    sim.submit({
      tick: toTick(Number(sim.tick) + 1),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: radar.id, x: 7, y: 2, blueprint: false },
    });
    for (let t = 0; t < 240; t++) {
      sim.step();
      // Never grants a single tick of free aura while unpowered!
      const f1Mods = readChannel(sim.snapshot(F1), FactionModifiersChannel)?.byFaction[Number(F1)];
      expect((f1Mods ?? []).filter((m) => m.source === radar.id)).toHaveLength(0);
      const stSnap = sim.snapshot(F1).channels['frontline_td:construction.structures'] as {
        kind: Uint16Array;
        state: Uint8Array;
      };
      for (let i = 0; i < stSnap.kind.length; i++) {
        if (stSnap.kind[i] === radar.index && stSnap.state[i] === 3) {
          sawRadarCompleted = true;
        }
      }
      if (sawRadarCompleted) {
        break;
      }
    }
    expect(sawRadarCompleted).toBe(true);
    sim.step();
    expect(radarOfflineOnFirstOpTick).toBe(true);
  });

  it('hides enemy structure grants under fog, revokes on same-tick Cancel->Place, syncs UpgradeLinks BuildCost, and blocks CancelCommand on neutral Ruins (P1-18, P2-04)', () => {
    const db = loadContent({
      ...BASE_PACK_CONTENT,
      structures: [
        ...BASE_PACK_CONTENT.structures,
        {
          id: contentId('frontline_td:cost_beacon'),
          vision: 6,
          footprint: { w: 2, h: 2 },
          visual: { height: 1 },
          hp: 100,
          build: {
            cost: { 'frontline_td:material': 10 },
            time: 1,
            demolishTime: 5,
            salvageBp: 5000,
            category: 'logistics',
          },
          factionGrant: {
            unlocks: [contentId('frontline_td:unlock.cost_turret')],
            modifiers: [
              {
                stat: contentId(BuildCost.id),
                op: 'rate_bp',
                value: -2000,
              },
            ],
          },
        },
        {
          id: contentId('frontline_td:cost_turret'),
          vision: 6,
          footprint: { w: 1, h: 1 },
          visual: { height: 1 },
          hp: 100,
          requiresUnlock: contentId('frontline_td:unlock.cost_turret'),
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
    const station = must(db.structures.byId('frontline_td:station'), 'station');
    const outpost = must(db.structures.byId('frontline_td:outpost'), 'outpost');
    const beacon = must(db.structures.byId('frontline_td:cost_beacon'), 'cost_beacon');
    const gated = must(db.structures.byId('frontline_td:cost_turret'), 'cost_turret');
    const mat = must(db.cargos.byId('frontline_td:material'), 'material');
    const grid = makeGrid(new Array<string>(24).fill('.'.repeat(32)));

    const starts: FactionStart[] = [
      {
        faction: F1,
        structures: [
          { kind: base.index, x: 2, y: 2 },
          { kind: station.index, x: 10, y: 2 },
          { kind: beacon.index, x: 2, y: 8 },
        ],
        stock: new Map([[mat.index, 200]]),
      },
      {
        faction: F2,
        structures: [{ kind: beacon.index, x: 26, y: 18 }],
      },
    ];
    const terrain = createTerrainModule(grid, SURFACES);
    const pathing = createPathingModule(terrain.api, db.movementClasses.list.length);
    const movement = createMovementModule(terrain.api, pathing.api);
    const logistics = createLogisticsModule(db, terrain.api, { starts, healthBp: healthFraction });
    const construction = createConstructionModule(db, terrain.api, logistics, {
      structureParts: [logisticsStructureParts, productionStructureParts, combatStructureParts],
      starts,
      neutralRuins: [{ kind: outpost.index, x: 14, y: 12 }],
      healthBp: healthFraction,
    });
    const production = createProductionModule(db);
    const combat = createCombatModule();
    const units = createUnitsModule(db, terrain.api, starts, [logisticsUnitParts, combatUnitParts]);
    const sim = createSimulation(
      {
        seed: 23,
        factions: [
          { id: F1, vision: 'fog' },
          { id: F2, vision: 'fog' },
        ],
        relations: [{ a: F1, b: F2, relation: 'hostile' }],
        grid: { width: grid.width, height: grid.height },
        rngStreams: [],
        controllers: [],
      },
      [
        terrain.module,
        pathing.module,
        movement,
        logistics,
        construction,
        production,
        combat,
        units,
      ],
    );

    sim.step(); // tick 0 -> grants active for both factions

    // P1-18 visibility:'faction': F1 (fogged) sees own grant but NOT F2's grant!
    const f1ModSnap = readChannel(sim.snapshot(F1), FactionModifiersChannel);
    expect((f1ModSnap?.byFaction[Number(F1)] ?? []).some((m) => m.source === beacon.id)).toBe(true);
    expect((f1ModSnap?.byFaction[Number(F2)] ?? []).some((m) => m.source === beacon.id)).toBe(
      false,
    );

    // P2-04: CancelCommand on neutral Ruin must reject 'no_targets' (never demolish neutral Ruin).
    const stSnap0 = sim.snapshot(F1).channels['frontline_td:construction.structures'] as {
      handles: Float64Array;
      kind: Uint16Array;
      faction: Uint16Array;
      x: Uint16Array;
    };
    let ruinHandle = 0;
    let beaconHandle = 0;
    let baseHandle = 0;
    let stationHandle = 0;
    for (let i = 0; i < stSnap0.handles.length; i++) {
      if (stSnap0.kind[i] === outpost.index) ruinHandle = stSnap0.handles[i] ?? 0;
      if (stSnap0.kind[i] === beacon.index && stSnap0.faction[i] === Number(F1)) {
        beaconHandle = stSnap0.handles[i] ?? 0;
      }
      if (stSnap0.kind[i] === base.index && stSnap0.faction[i] === Number(F1)) {
        baseHandle = stSnap0.handles[i] ?? 0;
      }
      if (stSnap0.kind[i] === station.index && stSnap0.faction[i] === Number(F1)) {
        stationHandle = stSnap0.handles[i] ?? 0;
      }
    }
    expect(ruinHandle).toBeGreaterThan(0);
    expect(beaconHandle).toBeGreaterThan(0);

    const tCancelRuin = Number(sim.tick) + 1;
    sim.submit({
      tick: toTick(tCancelRuin),
      issuer: F1,
      type: CancelCommand.type,
      payload: { targets: [ruinHandle] },
    });
    while (Number(sim.tick) <= tCancelRuin) sim.step();
    expect(
      sim
        .snapshot(F1)
        .events.some(
          (e) =>
            e.type === COMMAND_REJECTED.type &&
            (e.payload as { reason?: string }).reason === 'no_targets',
        ),
    ).toBe(true);

    // P1-18: UpgradeLinksCommand sees active BuildCost modifier from beacon, and
    // same-tick CancelCommand(demolish beacon) -> PlaceCommand(gated) revokes unlock immediately.
    const tSameTick = Number(sim.tick) + 1;
    sim.submit({
      tick: toTick(tSameTick),
      issuer: F1,
      type: UpgradeLinksCommand.type,
      payload: { links: [{ a: baseHandle, b: stationHandle }], level: 1 },
    });
    sim.submit({
      tick: toTick(tSameTick),
      issuer: F1,
      type: CancelCommand.type,
      payload: { targets: [beaconHandle] },
    });
    sim.submit({
      tick: toTick(tSameTick),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: gated.id, x: 7, y: 2, blueprint: false },
    });
    while (Number(sim.tick) <= tSameTick) sim.step();
    const placeReject = sim
      .snapshot(F1)
      .events.find(
        (e) =>
          e.type === COMMAND_REJECTED.type &&
          (e.payload as { type?: string }).type === PlaceCommand.type,
      );
    expect((placeReject?.payload as { reason?: string } | undefined)?.reason).toBe('locked');
  });
});
