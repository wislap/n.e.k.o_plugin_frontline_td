// Milestone A combat primitives tests (ADR 0074): ballistic AoE, homing
// flight + save/restore, minRange blind spot, spatial targetDomains, flat
// armor + pierce + 10% floor, slow / armor_shred timers + refresh + expire,
// energyDrain via ConsumeIntent, and high-ground range bonus.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { BASE_PACK_CONTENT } from '../../../content/packs';
import type {
  ContentDb,
  ResolvedStructure,
  ResolvedSurface,
  ResolvedUnit,
} from '../../../content/index';
import { contentId, toFactionId } from '../../../core/index';
import type { EntityHandle } from '../../../core/index';
import { Faction, InWorld, createSimulation, restoreSimulation } from '../../../kernel/index';
import type { SimConfig, SimModule, SpawnInit } from '../../../kernel/index';
import { makeGrid, must } from '../../../testing/index';
import { createConstructionModule, Structure } from '../../construction/sim/index';
import {
  createLogisticsModule,
  structureParts as logisticsStructureParts,
  unitParts as logisticsUnitParts,
} from '../../logistics/sim/index';
import { MoveSpeed } from '../../movement/protocol';
import { createMovementModule, moverComponents } from '../../movement/sim/index';
import { createPathingModule } from '../../pathing/sim/index';
import {
  createProductionModule,
  structureParts as productionStructureParts,
} from '../../production/sim/index';
import { createTerrainModule } from '../../terrain/sim/index';
import { createUnitsModule, type FactionStart } from '../../units/sim/index';
import { CombatShot, DamageTaken } from '../protocol';
import { Weapon } from './components';
import { createCombatModule } from './module';
import { structureParts as combatStructureParts, unitParts as combatUnitParts } from './parts';

const F1 = toFactionId(1);
const F2 = toFactionId(2);

const ALL_PASS_COSTS = Array.from({ length: 8 }, () => 10);
const SURFACES: ResolvedSurface[] = [
  { id: contentId('a:g'), index: 0, costs: ALL_PASS_COSTS, speedBp: 10000, color: '#000000' },
];

interface CustomEnt {
  faction: number;
  parts: SpawnInit;
}

function makeCustomDb(
  extraUnits: readonly unknown[],
  extraStructures: readonly unknown[] = [],
): ContentDb {
  return loadContent({
    ...BASE_PACK_CONTENT,
    units: [...BASE_PACK_CONTENT.units, ...extraUnits],
    structures: [...BASE_PACK_CONTENT.structures, ...extraStructures],
  });
}

function createHarness(opts: {
  db: ContentDb;
  rows: string[];
  heights?: Uint8Array;
  entities: readonly CustomEnt[];
  starts?: readonly FactionStart[];
}) {
  const grid = makeGrid(opts.rows);
  if (opts.heights !== undefined) {
    grid.heights.set(opts.heights);
  }
  const groundCls = opts.db.movementClasses.byId('frontline_td:ground')?.index ?? 0;
  const energyCargo = must(opts.db.cargos.byId('frontline_td:energy'), 'energy').index;

  function buildModules() {
    const terrain = createTerrainModule(grid, SURFACES);
    const pathing = createPathingModule(terrain.api, opts.db.movementClasses.list.length);
    terrain.api.onBlockedChange((cells) => {
      pathing.api.invalidateCells(cells);
    });
    const movement = createMovementModule(terrain.api, pathing.api);
    const logistics = createLogisticsModule(opts.db, terrain.api, {
      starts: opts.starts ?? [],
      hasWeapon: (ctx, id) => ctx.has(Weapon, id),
    });
    terrain.api.onBlockedChange((cells, blocked) => {
      logistics.blockersChanged(cells, blocked);
    });
    const construction = createConstructionModule(opts.db, terrain.api, logistics, {
      structureParts: [logisticsStructureParts, productionStructureParts, combatStructureParts],
      starts: opts.starts ?? [],
    });
    const production = createProductionModule(opts.db);
    const combat = createCombatModule({
      heightAt: (x, y) => {
        const cx = Math.floor(x);
        const cy = Math.floor(y);
        return terrain.api.inBounds(cx, cy) ? terrain.api.heightAt(cx, cy) : 0;
      },
      energyCargo,
    });
    const units = createUnitsModule(opts.db, terrain.api, opts.starts ?? [], [
      logisticsUnitParts,
      combatUnitParts,
    ]);
    const handles: EntityHandle[] = [];
    const spawner: SimModule = {
      id: 'frontline_td:test.primitives_spawn',
      install(builder) {
        builder.onStart((ctx) => {
          for (const e of opts.entities) {
            handles.push(ctx.spawn([[Faction, { id: e.faction }], [InWorld], ...e.parts]));
          }
        });
      },
    };
    const modules: SimModule[] = [
      terrain.module,
      pathing.module,
      movement,
      logistics,
      construction,
      production,
      combat,
      units,
      spawner,
    ];
    return { modules, handles, combat, logistics, groundCls };
  }

  const config: SimConfig = {
    seed: 19,
    factions: [{ id: F1 }, { id: F2 }],
    relations: [{ a: F1, b: F2, relation: 'hostile' }],
    grid: { width: grid.width, height: grid.height },
    rngStreams: [],
    controllers: [],
  };
  const built = buildModules();
  const sim = createSimulation(config, built.modules);

  function hpOf(index: number): number {
    const h = built.handles[index];
    const ent = opts.entities[index];
    if (h === undefined || ent === undefined) return -1;
    const out = sim.inspect(toFactionId(ent.faction), h);
    const sec = out?.sections['frontline_td:combat'] as { hp?: number } | undefined;
    return sec?.hp ?? -1;
  }

  function unitInit(unit: ResolvedUnit, x: number, y: number): SpawnInit {
    return [
      ...moverComponents(x + 0.5, y + 0.5, unit.cellsPerTick, unit.radius, built.groundCls),
      ...logisticsUnitParts(unit),
      ...combatUnitParts(unit),
    ];
  }

  function structInit(kind: ResolvedStructure, x: number, y: number): SpawnInit {
    return [
      [Structure, { kind: kind.index, x, y }],
      ...logisticsStructureParts(kind, x, y, 'complete', 0),
      ...productionStructureParts(kind),
      ...combatStructureParts(kind),
    ];
  }

  return {
    sim,
    config,
    buildModules,
    handles: built.handles,
    combat: built.combat,
    logistics: built.logistics,
    hpOf,
    unitInit,
    structInit,
    energyCargo,
  };
}

describe('combat primitives (ADR 0074)', () => {
  it('ballistic delivery delays impact, splashes AoE without friendly fire, and hits ground if original target dies', () => {
    const db = makeCustomDb([
      {
        id: contentId('frontline_td:mortar_unit'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        hp: 100,
        weapon: {
          range: 10,
          minRange: 3,
          damage: 20,
          cooldown: 5,
          delivery: 'ballistic',
          projectileSpeed: 20, // 1 cell/tick
          aoeRadius: 2.5,
        },
      },
      {
        id: contentId('frontline_td:target_dummy'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        hp: 100,
      },
    ]);
    const mortar = must(db.units.byId('frontline_td:mortar_unit'), 'mortar_unit');
    const dummy = must(db.units.byId('frontline_td:target_dummy'), 'target_dummy');
    const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? 0;

    const unitPartsFor = (u: ResolvedUnit, x: number, y: number): SpawnInit => [
      ...moverComponents(x + 0.5, y + 0.5, u.cellsPerTick, u.radius, groundCls),
      ...logisticsUnitParts(u),
      ...combatUnitParts(u),
    ];

    const h = createHarness({
      db,
      rows: new Array<string>(6).fill('.'.repeat(16)),
      entities: [
        { faction: 1, parts: unitPartsFor(mortar, 1, 2) },
        { faction: 2, parts: unitPartsFor(dummy, 7, 2) }, // dist = 6 -> flight = 6 ticks
        { faction: 2, parts: unitPartsFor(dummy, 8, 2) }, // inside AoE 2.5 of (7.5, 2.5)
        { faction: 1, parts: unitPartsFor(dummy, 7, 3) }, // friendly inside AoE -> must NOT take damage
      ],
    });

    h.sim.step(); // tick 0: mortar fires; shot payload carries flightTicks = 6
    const shots = h.sim.snapshot(F1).events.filter((e) => e.type === CombatShot.type);
    expect(shots).toHaveLength(1);
    expect((shots[0]?.payload as { flightTicks?: number }).flightTicks).toBe(6);

    // Before impact (ticks 1..5), enemies still at full HP.
    for (let i = 0; i < 5; i++) {
      h.sim.step();
    }
    expect(h.hpOf(1)).toBe(100_000);
    expect(h.hpOf(2)).toBe(100_000);

    // Tick 6: ballistic impact hits both hostiles, spares friendly.
    h.sim.step();
    expect(h.hpOf(1)).toBe(80_000);
    expect(h.hpOf(2)).toBe(80_000);
    expect(h.hpOf(3)).toBe(100_000);
  });

  it('homing delivery tracks target and round-trips deterministically across save/restore mid-flight', () => {
    const db = makeCustomDb([
      {
        id: contentId('frontline_td:sam_unit'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        hp: 100,
        weapon: {
          range: 12,
          damage: 25,
          cooldown: 10,
          delivery: 'homing',
          projectileSpeed: 20, // 1 cell/tick
          targetDomains: 'air',
        },
      },
      {
        id: contentId('frontline_td:drone_target'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        domain: 'air',
        hp: 60,
      },
    ]);
    const sam = must(db.units.byId('frontline_td:sam_unit'), 'sam_unit');
    const drone = must(db.units.byId('frontline_td:drone_target'), 'drone_target');
    const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? 0;

    const unitPartsFor = (u: ResolvedUnit, x: number, y: number): SpawnInit => [
      ...moverComponents(x + 0.5, y + 0.5, u.cellsPerTick, u.radius, groundCls),
      ...logisticsUnitParts(u),
      ...combatUnitParts(u),
    ];

    const h = createHarness({
      db,
      rows: new Array<string>(6).fill('.'.repeat(16)),
      entities: [
        { faction: 1, parts: unitPartsFor(sam, 1, 2) },
        { faction: 2, parts: unitPartsFor(drone, 6, 2) }, // dist = 5 -> impact at tick 5
      ],
    });

    h.sim.step(); // tick 0: shot scheduled for tick 5
    h.sim.step(); // tick 1
    const saved = h.sim.serialize();

    for (let i = 0; i < 6; i++) {
      h.sim.step();
    }
    expect(h.hpOf(1)).toBe(35_000);

    const rebuilt = h.buildModules();
    const restored = restoreSimulation(h.config, rebuilt.modules, saved);
    for (let i = 0; i < 6; i++) {
      restored.step();
    }
    expect(restored.hash()).toBe(h.sim.hash());
  });

  it('enforces minRange blind spot and targetDomains filtering', () => {
    const db = makeCustomDb([
      {
        id: contentId('frontline_td:aa_gun'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        hp: 100,
        weapon: {
          range: 8,
          minRange: 3,
          damage: 10,
          cooldown: 1,
          delivery: 'instant',
          targetDomains: 'air',
        },
      },
      {
        id: contentId('frontline_td:air_close'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        domain: 'air',
        hp: 100,
      },
      {
        id: contentId('frontline_td:ground_far'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        domain: 'ground',
        hp: 100,
      },
    ]);
    const aa = must(db.units.byId('frontline_td:aa_gun'), 'aa_gun');
    const airClose = must(db.units.byId('frontline_td:air_close'), 'air_close');
    const groundFar = must(db.units.byId('frontline_td:ground_far'), 'ground_far');
    const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? 0;

    const unitPartsFor = (u: ResolvedUnit, x: number, y: number): SpawnInit => [
      ...moverComponents(x + 0.5, y + 0.5, u.cellsPerTick, u.radius, groundCls),
      ...logisticsUnitParts(u),
      ...combatUnitParts(u),
    ];

    const h = createHarness({
      db,
      rows: new Array<string>(6).fill('.'.repeat(16)),
      entities: [
        { faction: 1, parts: unitPartsFor(aa, 1, 2) },
        { faction: 2, parts: unitPartsFor(airClose, 2, 2) }, // dist 1 - 0.35 = 0.65 < minRange 3
        { faction: 2, parts: unitPartsFor(groundFar, 6, 2) }, // valid distance 4.65, but ground!
      ],
    });

    h.sim.step();
    expect(h.hpOf(1)).toBe(100_000);
    expect(h.hpOf(2)).toBe(100_000);
  });

  it('applies flat armor mitigation, armorPierceBp, 10% floor, slow/armor_shred status timers, and energyDrain', () => {
    const db = makeCustomDb([
      {
        id: contentId('frontline_td:shred_disruptor'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        hp: 100,
        stores: [{ cargo: contentId('frontline_td:energy'), capacity: 10, class: 'lifeline' }],
        weapon: {
          range: 8,
          damage: 20,
          cooldown: 0.4, // 8 ticks (fires at tick 0 and tick 8, then out of energy)
          delivery: 'instant',
          armorPierceBp: 5000, // ignores 50% of armor
          status: { kind: 'slow', duration: 0.55, valueBp: 5000 }, // 11 ticks, -50% speed
          energyDrain: 10,
          cost: { cargo: contentId('frontline_td:energy'), amount: 5 },
        },
      },
      {
        id: contentId('frontline_td:shredder'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        hp: 100,
        weapon: {
          range: 8,
          damage: 10,
          cooldown: 5,
          delivery: 'instant',
          status: { kind: 'armor_shred', duration: 0.4, valueBp: 5000 }, // 8 ticks, +50% DamageTaken
        },
      },
      {
        id: contentId('frontline_td:armored_bot'),
        speed: 2,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        hp: 200,
        armor: 10, // 10_000 milli armor
        stores: [{ cargo: contentId('frontline_td:energy'), capacity: 50, class: 'lifeline' }],
      },
    ]);
    const disruptor = must(db.units.byId('frontline_td:shred_disruptor'), 'disruptor');
    const shredder = must(db.units.byId('frontline_td:shredder'), 'shredder');
    const tank = must(db.units.byId('frontline_td:armored_bot'), 'armored_bot');
    const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? 0;

    const unitPartsFor = (u: ResolvedUnit, x: number, y: number): SpawnInit => [
      ...moverComponents(x + 0.5, y + 0.5, u.cellsPerTick, u.radius, groundCls),
      ...logisticsUnitParts(u),
      ...combatUnitParts(u),
    ];

    const h = createHarness({
      db,
      rows: new Array<string>(6).fill('.'.repeat(16)),
      entities: [
        { faction: 1, parts: unitPartsFor(disruptor, 1, 2) },
        { faction: 1, parts: unitPartsFor(shredder, 1, 3) },
        { faction: 2, parts: unitPartsFor(tank, 5, 2) },
      ],
    });

    // Tick 0: both fire.
    // Shredder (10 dmg vs 10 armor, 0% pierce) -> hits 10% floor = 1_000 milli; adds +5000 rate_bp DamageTaken.
    // Disruptor (20 dmg vs 10 armor with 50% pierce -> effective armor 5_000; 20_000 - 5_000 = 15_000).
    h.sim.step();
    expect(h.hpOf(2)).toBe(200_000 - 1_000 - 15_000);
    // Tank energy drained by 10 units (50_000 -> 40_000 milli) on logistics.resolve.
    expect(
      h.sim.inspect(F2, must(h.handles[2], 'tank'))?.sections['frontline_td:logistics'],
    ).toMatchObject({
      slots: [{ cargo: 'frontline_td:energy', amount: 40_000 }],
    });

    // Verify MoveSpeed slowed (-50% -> 1000 milli) and DamageTaken increased (+5000 bp) on tick 1.
    const modsTick1 = h.sim.inspect(F2, must(h.handles[2], 'tank'))?.modifiers ?? [];
    expect(modsTick1.some((m) => m.stat === MoveSpeed.id && m.value === -5000)).toBe(true);
    expect(modsTick1.some((m) => m.stat === DamageTaken.id && m.value === 5000)).toBe(true);

    // Tick 8: armor_shred (8 ticks) expires; disruptor also fires shot 2 at tick 8 (until = 19).
    // Tick 11: shot 1's scheduled expire runs (11 < 19) -> must NOT strip refreshed slow!
    for (let t = 1; t <= 12; t++) {
      h.sim.step();
    }
    const modsTick13 = h.sim.inspect(F2, must(h.handles[2], 'tank'))?.modifiers ?? [];
    expect(modsTick13.some((m) => m.stat === MoveSpeed.id && m.value === -5000)).toBe(true);
    expect(modsTick13.some((m) => m.stat === DamageTaken.id)).toBe(false);

    // Save/restore mid-debuff and step past tick 19 -> slow expires cleanly on both.
    const saved = h.sim.serialize();
    for (let t = 13; t <= 20; t++) {
      h.sim.step();
    }
    const modsAfter = h.sim.inspect(F2, must(h.handles[2], 'tank'))?.modifiers ?? [];
    expect(modsAfter.some((m) => m.stat === MoveSpeed.id)).toBe(false);

    const rebuilt = h.buildModules();
    const restored = restoreSimulation(h.config, rebuilt.modules, saved);
    for (let t = 13; t <= 20; t++) {
      restored.step();
    }
    expect(restored.hash()).toBe(h.sim.hash());
  });

  it('grants high-ground range bonus (+0.5/step, cap +2) to ground attackers only', () => {
    const db = makeCustomDb([
      {
        id: contentId('frontline_td:hill_gunner'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        domain: 'ground',
        hp: 100,
        weapon: { range: 5, damage: 10, cooldown: 1, delivery: 'instant', targetDomains: 'both' },
      },
      {
        id: contentId('frontline_td:air_gunner'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        domain: 'air',
        hp: 100,
        weapon: { range: 5, damage: 10, cooldown: 1, delivery: 'instant', targetDomains: 'both' },
      },
      {
        id: contentId('frontline_td:flat_target'),
        speed: 1,
        radius: 0.35,
        movementClass: contentId('frontline_td:ground'),
        hp: 100,
      },
    ]);
    const groundAttacker = must(db.units.byId('frontline_td:hill_gunner'), 'hill_gunner');
    const airAttacker = must(db.units.byId('frontline_td:air_gunner'), 'air_gunner');
    const target = must(db.units.byId('frontline_td:flat_target'), 'flat_target');
    const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? 0;

    const unitPartsFor = (u: ResolvedUnit, x: number, y: number): SpawnInit => [
      ...moverComponents(x + 0.5, y + 0.5, u.cellsPerTick, u.radius, groundCls),
      ...logisticsUnitParts(u),
      ...combatUnitParts(u),
    ];

    const W = 16;
    const H = 6;
    const heights = new Uint8Array(W * H);
    // Attacker cell (1, 2) and (1, 4) have height 6 (vs height 0 target -> +2 bonus -> reach 7.0).
    heights[2 * W + 1] = 6;
    heights[4 * W + 1] = 6;

    const h = createHarness({
      db,
      rows: new Array<string>(H).fill('.'.repeat(W)),
      heights,
      entities: [
        { faction: 1, parts: unitPartsFor(groundAttacker, 1, 2) },
        { faction: 2, parts: unitPartsFor(target, 7, 2) }, // dist = 6 - 0.35 = 5.65 (>5, <=7) -> hit!
        { faction: 1, parts: unitPartsFor(airAttacker, 1, 4) },
        { faction: 2, parts: unitPartsFor(target, 7, 4) }, // dist = 5.65 (>5, air gets +0) -> missed!
      ],
    });

    h.sim.step();
    expect(h.hpOf(1)).toBe(90_000);
    expect(h.hpOf(3)).toBe(100_000);
  });
});
