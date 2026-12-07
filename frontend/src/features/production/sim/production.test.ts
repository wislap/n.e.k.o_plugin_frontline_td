// Batch C production tests: recipes run via logistics intents, stall on
// missing inputs and on full outputs; miner placement requires its
// deposit surface; recipes resolve by structure kind index.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { contentId, type EntityHandle } from '../../../core/index';
import { restoreSimulation } from '../../../kernel/index';
import {
  CARGO_RESERVE,
  CARGO_SURPLUS,
  CargoCapacity,
  LogisticsNetworkChannel,
  type LogisticsNetwork,
} from '../../logistics/protocol';
import { CargoStore } from '../../logistics/sim/index';
import { PlaceCommand } from '../../construction/protocol';
import { PRODUCTION_INSPECTOR_ID, ProductionSpeed } from '../protocol';
import { collectActiveProductionRates } from './module';
import {
  CYCLE,
  ENERGY,
  F1,
  FACTORY,
  MAIN_BASE,
  MATERIAL,
  MINER,
  ORE,
  POWER_PLANT,
  buildWorld,
  makeWorld,
  run,
  structureInit,
} from './test-world';

const DB = loadContent();

const W = 40;
const H = 20;
const FLAT = Array.from({ length: H }, () => '.'.repeat(W));

// Miner store slots: 0 = energy (production), 1 = ore export.
const stocked =
  (energy: number, ore: number) =>
  (comp: unknown, init: Record<string, number>): Record<string, number> =>
    comp === CargoStore ? { ...init, amt0: energy, amt1: ore } : init;

describe('production recipes', () => {
  it('miner converts energy into ore once per recipe time', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
    });
    // Recipe: 200 milli energy -> 1000 milli ore every 40 ticks.
    run(w, 41);
    expect(w.storeAmount(0, ORE)).toBe(1000);
    expect(w.storeAmount(0, ENERGY)).toBe(10000 - 200);
    run(w, 40);
    expect(w.storeAmount(0, ORE)).toBe(2000);
  });

  it('stalls with waiting_inputs when an input is missing', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(0, 0)) }],
    });
    run(w, CYCLE);
    const section = w.inspect(0, 'frontline_td:production') as {
      state: string;
      missing: number[];
    };
    expect(section.state).toBe('waiting_inputs');
    expect(section.missing).toEqual([ENERGY]);
    expect(w.storeAmount(0, ORE)).toBe(0);
  });

  it('stalls with output_full when the export slot has no room', () => {
    // ore cap is 20000 milli; fill it exactly.
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 20000)) }],
    });
    run(w, CYCLE);
    const section = w.inspect(0, 'frontline_td:production') as { state: string };
    expect(section.state).toBe('output_full');
    // No input was consumed while stalled.
    expect(w.storeAmount(0, ENERGY)).toBe(10000);
  });

  it('multi-input recipe consumes all inputs', () => {
    // ammo_factory: 1 material + 1 energy -> 2 ammo every 2 s.
    const stockedFactory = (comp: unknown, init: Record<string, number>) =>
      comp === CargoStore ? { ...init, amt0: 10000, amt1: 10000, amt2: 0 } : init;
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(FACTORY, 10, 10, stockedFactory) }],
    });
    // 40-tick recipe: deposit at tick 40, then the next batch's inputs
    // are consumed immediately, so two input sets are gone by tick 45.
    run(w, 45);
    const material = w.storeAmount(0, MATERIAL);
    const energy = w.storeAmount(0, ENERGY);
    expect(material).toBe(10000 - 2000);
    expect(energy).toBe(10000 - 2000);
  });
});

describe('miner deposit rule', () => {
  it('rejects placement off the ore deposit', () => {
    const w = makeWorld({ rows: FLAT, factions: [1] });
    w.issue(PlaceCommand.type, { kind: 'frontline_td:miner', x: 10, y: 10, blueprint: false });
    run(w, 2);
    expect(w.rejections(F1)).toContain('needs_deposit');
  });
});

describe('main_base ore refining', () => {
  it('draws warehouse ore via self-attach, refines material, and exports it to stock', () => {
    const w = makeWorld({
      rows: FLAT,
      starts: [{ faction: F1, units: [], structures: [], stock: new Map([[ORE, 15]]) }],
      entities: [{ parts: structureInit(MAIN_BASE, 10, 10) }],
    });
    run(w, CYCLE * 6);
    const net = w.sim.snapshot(F1).channels[LogisticsNetworkChannel.id] as LogisticsNetwork;
    expect(net.stock[MATERIAL] ?? 0).toBeGreaterThan(0);
    expect((net.stock[ORE] ?? 0) + w.storeAmount(0, ORE)).toBeLessThan(15_000);
  });

  it('gives power_plant (production) priority over main_base (reserve) when ore is scarce', () => {
    const w = makeWorld({
      rows: FLAT,
      starts: [{ faction: F1, units: [], structures: [], stock: new Map([[ORE, 5]]) }],
      entities: [
        { parts: structureInit(MAIN_BASE, 10, 10) },
        { parts: structureInit(POWER_PLANT, 16, 10) },
      ],
    });
    run(w, 1);
    expect(w.storeAmount(1, ORE)).toBe(5_000);
    expect(w.storeAmount(0, ORE)).toBe(0);
  });
});

describe('ProductionSpeed stat and save/restore parity', () => {
  it('scales cycle completion speed and reports tick-unit progress in inspector', () => {
    // +100% ProductionSpeed (rate_bp: 10000) halves 40-tick miner recipe to 20 ticks.
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
      modifiers: [
        { stat: ProductionSpeed.id, op: 'rate_bp', value: 10000, source: 'test:overclock' },
      ],
    });
    run(w, 10);
    const mid = w.inspect(0, PRODUCTION_INSPECTOR_ID) as {
      state: string;
      progress: number;
      total: number;
    };
    expect(mid.state).toBe('producing');
    expect(mid.progress).toBe(20);
    expect(mid.total).toBe(40);
    // Completes on tick 20; DepositIntent resolves on tick 21.
    run(w, 10);
    expect(w.storeAmount(0, ORE)).toBe(0);
    run(w, 1);
    expect(w.storeAmount(0, ORE)).toBe(1000);
  });

  it('stalls without consuming inputs when ProductionSpeed is 0', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
      modifiers: [{ stat: ProductionSpeed.id, op: 'rate_bp', value: -10000, source: 'test:halt' }],
    });
    run(w, 45);
    expect(w.storeAmount(0, ENERGY)).toBe(10000);
    expect(w.storeAmount(0, ORE)).toBe(0);
    const section = w.inspect(0, PRODUCTION_INSPECTOR_ID) as { state: string; progress: number };
    expect(section.state).toBe('ready');
    expect(section.progress).toBe(0);
  });

  it('preserves fractional milli-work progress across save/restore', () => {
    // -50% ProductionSpeed (500 milli-work/tick): 40,000 / 500 = 80 ticks.
    // Save after the first logistics cycle (tick 22) and restore into a fresh world.
    const mods = [
      { stat: ProductionSpeed.id, op: 'rate_bp' as const, value: -5000, source: 'test:parity' },
    ];
    const wA = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
      modifiers: mods,
    });
    const wB = buildWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
      modifiers: mods,
    });
    run(wA, 22);
    const saved = wA.sim.serialize();
    const restored = restoreSimulation(wB.config, wB.modules, saved);
    wB.attach(restored);
    // Note: spawner.onStart populated wA.handles[0]; mirror handle 0 for storeAmount readout.
    wB.handles.push(...wA.handles);
    run(wA, 59);
    run(wB, 59);
    expect(wB.sim.hash()).toBe(wA.sim.hash());
    expect(wB.storeAmount(0, ORE)).toBe(1000);
    expect(wA.storeAmount(0, ORE)).toBe(1000);
  });

  it('completes 1-tick/high-speed crafts on the starting tick without extra delay (P2-04)', () => {
    // Miner recipe is 40 ticks (40,000 milli-work). +3900% ProductionSpeed (rate_bp: 390000)
    // yields 40,000 milli-work in 1 tick -> must complete on tick 0, deposit resolves on tick 1.
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
      modifiers: [
        { stat: ProductionSpeed.id, op: 'rate_bp', value: 390000, source: 'test:instant_craft' },
      ],
    });
    run(w, 2);
    expect(w.storeAmount(0, ORE)).toBe(1000);
  });

  it('re-validates hasExportRoom before emitting DepositIntent when CargoCapacity shrinks mid-craft (P2-04)', () => {
    // Miner starts with 19,000/20,000 ore (room for 1,000). Mid-craft on tick 10,
    // CargoCapacity shrinks by -50% (cap becomes 10,000, amt clamped to 10,000 -> 0 room!).
    // Craft must hold at 100% without clipping output, then complete when capacity restores.
    let shrinkActive = false;
    const w = buildWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 19000)) }],
    });
    w.modules.push({
      id: 'frontline_td:test.cap_shrink',
      install(builder) {
        const modW = builder.claimModifierDomain('test:cap_shrink');
        builder.system({
          id: 'frontline_td:test.cap_shrink.sys',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === 10 && !shrinkActive) {
              shrinkActive = true;
              ctx.setModifierDomain(modW, F1, [
                { stat: CargoCapacity.id, op: 'mult_bp', value: -5000, source: 'test:shrink' },
              ]);
            } else if (ctx.tick === 45 && shrinkActive) {
              shrinkActive = false;
              ctx.clearModifierDomain(modW, F1);
            }
          },
        });
      },
    });
    w.open();
    // Run to tick 43 (past 40-tick recipe while export cap is full at 10,000/10,000).
    run(w, 43);
    expect(w.storeAmount(0, ORE)).toBe(10000);
    const stalled = w.inspect(0, PRODUCTION_INSPECTOR_ID) as { state: string; progress: number };
    expect(stalled.state).toBe('output_full');
    expect(stalled.progress).toBe(40);
    // Restore capacity at tick 45 -> craft immediately deposits the held 1,000 ore!
    run(w, 5);
    expect(w.storeAmount(0, ORE)).toBe(11000);
  });

  it('skips pending-despawn producers in production.craft (P1-02)', () => {
    // Kill miner in Phase 6 cleanup on its 40th tick (tick 39, before Phase 8 craft).
    const w = buildWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10000, 0)) }],
    });
    w.modules.push({
      id: 'frontline_td:test.kill_producer_on_complete',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.kill_producer_on_complete.sys',
          phase: 'cleanup',
          run(ctx) {
            if (ctx.tick === 39) {
              ctx.despawn(w.handles[0] ?? (0 as EntityHandle));
            }
          },
        });
      },
    });
    w.open();
    run(w, 39);
    // Step tick 39: miner despawns in cleanup -> craft skips it -> no DepositIntent emitted.
    w.sim.step();
    expect(w.sim.snapshot(F1).events).toEqual([]);
  });

  it('caps collectActiveProductionRates at 1 craft/tick using integer ceiling cadence (P2-05)', () => {
    const prodRate = new Array<number>(DB.cargos.list.length).fill(0);
    const consRate = new Array<number>(DB.cargos.list.length).fill(0);
    const w = buildWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(MINER, 10, 10, stocked(10_000, 0)) }],
    });
    // Extreme +1_000_000 rate_bp ProductionSpeed buff -> stepWork >> total (40_000),
    // yet production.craft completes at most 1 craft per tick (20 crafts/s = 20_000 ore/s).
    w.modules.push({
      id: 'frontline_td:test.extreme_prod_speed',
      install(builder) {
        const domain = builder.claimModifierDomain('frontline_td:test.extreme_prod_speed');
        builder.onStart((ctx) => {
          ctx.setModifierDomain(domain, F1, [
            {
              stat: ProductionSpeed.id,
              op: 'rate_bp',
              value: 1_000_000,
              source: contentId('frontline_td:test.extreme_prod_speed'),
            },
          ]);
        });
        builder.system({
          id: 'frontline_td:test.sample_prod_rates',
          phase: 'capture_fog',
          run(ctx) {
            if (ctx.tick === 0) {
              prodRate.fill(0);
              consRate.fill(0);
              collectActiveProductionRates(DB, ctx, Number(F1), prodRate, consRate);
            }
          },
        });
      },
    });
    w.open();
    w.sim.step();
    // 1 ore (1000 milli) per craft * max 20 crafts/sec = 20_000 milli/sec (NOT 101_000!).
    expect(prodRate[ORE]).toBe(20_000);
    // 0.2 energy (200 milli) per craft * max 20 crafts/sec = 4_000 milli/sec.
    expect(consRate[ENERGY]).toBe(4_000);
  });

  it('keeps refinery and main_base ore inputs at surplus priority and prevents draining node emergency reserves (P1-23, #28 A3)', () => {
    const refinery = DB.structures.byId('frontline_td:refinery');
    const depot = DB.structures.byId('frontline_td:supply_depot');
    expect(refinery).toBeDefined();
    expect(depot).toBeDefined();
    if (refinery === undefined || depot === undefined) return;
    const oreSlot = refinery.stores?.find((s) => s.cargo === ORE && !s.export);
    const energySlot = refinery.stores?.find((s) => s.cargo === ENERGY && !s.export);
    const baseOreSlot = MAIN_BASE.stores?.find((s) => s.cargo === ORE && !s.export);
    expect(oreSlot?.cls).toBe(CARGO_SURPLUS);
    expect(energySlot?.cls).toBe(CARGO_SURPLUS);
    expect(baseOreSlot?.cls).toBe(CARGO_SURPLUS);
    expect(depot.stores?.every((s) => s.cls === CARGO_RESERVE)).toBe(true);

    // Scarce ore (5 units in warehouse): power_plant ('production') must receive ore
    // before refinery ('surplus'), preventing blackout starvation.
    const w = makeWorld({
      rows: FLAT,
      starts: [
        {
          faction: F1,
          units: [],
          structures: [],
          stock: new Map([
            [ORE, 5],
            [ENERGY, 20],
          ]),
        },
      ],
      entities: [
        { parts: structureInit(MAIN_BASE, 2, 2) },
        { parts: structureInit(refinery, 8, 2) },
        { parts: structureInit(POWER_PLANT, 12, 2) },
      ],
    });
    run(w, 1);
    expect(w.storeAmount(2, ORE)).toBe(5_000);
    expect(w.storeAmount(1, ORE)).toBe(0);
    expect(w.storeAmount(0, ORE)).toBe(0);

    // Emergency reserve isolation: a disconnected supply_depot holding emergency energy reserve
    // must NOT be drained by a covered refinery ('surplus'), and main_base's own ore input
    // must NOT be stolen by a nearby refinery when warehouse ore is empty.
    const wIso = makeWorld({
      rows: FLAT,
      starts: [{ faction: F1, units: [], structures: [], stock: new Map() }],
      entities: [
        {
          parts: structureInit(MAIN_BASE, 2, 2, (comp, init) =>
            comp === CargoStore ? { ...init, amt1: 8_000 } : init,
          ),
        },
        {
          parts: structureInit(depot, 26, 2, (comp, init) =>
            comp === CargoStore ? { ...init, amt0: 20_000 } : init,
          ),
        },
        { parts: structureInit(refinery, 8, 2) },
        { parts: structureInit(refinery, 22, 2) },
      ],
    });
    run(wIso, 1);
    // main_base retains its own ore (minus at most 1u it started refining itself); refinery near base steals 0.
    expect(wIso.storeAmount(2, ORE)).toBe(0);
    expect(wIso.storeAmount(0, ORE)).toBeGreaterThanOrEqual(7_000);
    // Disconnected supply_depot keeps all 20_000 emergency energy; refinery next to it steals 0.
    expect(wIso.storeAmount(1, ENERGY)).toBe(20_000);
    expect(wIso.storeAmount(3, ENERGY)).toBe(0);
  });
});
