// Unit tests for the purely derived logistics economic flow ledger:
// passive CargoStore rates, 5s sliding-window non-production burst tracking,
// 'production' ConsumeIntent deduplication, and save/load determinism.
import { describe, expect, it } from 'vitest';
import { restoreSimulation } from '../../../kernel/index';
import { CARGO_RESERVE, ConsumeIntent } from '../protocol';
import { DB, ENERGY, F1, buildWorld, consumerParts, makeWorld, run, storeInit } from './test-world';

const AMMO = DB.cargos.byId('frontline_td:ammo')?.index ?? -1;

describe('logistics economic flow ledger', () => {
  it('computes passive production and upkeep rates and drops output-jammed producers', () => {
    const w = makeWorld({
      rows: ['..........', '..........'],
      entities: [
        {
          // Generator slot (+2/s = +2000/cycle) starting below cap, plus robot drain (-0.05/s = -50/cycle)
          parts: consumerParts(
            2,
            1,
            storeInit([
              { cargo: ENERGY, cap: 5000, amt: 0, cls: CARGO_RESERVE, rate: 2000 },
              { cargo: ENERGY, cap: 60000, amt: 60000, cls: 0, rate: -50 },
            ]),
          ),
        },
      ],
    });

    // Export slot is below cap (0 < 5000) -> +2000/s prod, -50/s cons, +1950/s net.
    const netOpen = w.network(F1);
    expect(netOpen.prodRate[ENERGY]).toBe(2000);
    expect(netOpen.consRate[ENERGY]).toBe(50);
    expect(netOpen.netRate[ENERGY]).toBe(1950);

    // Output-full generator (amt === cap) -> passive generation pauses (0/s prod).
    const wFull = makeWorld({
      rows: ['..........', '..........'],
      entities: [
        {
          parts: consumerParts(
            2,
            1,
            storeInit([
              { cargo: ENERGY, cap: 5000, amt: 5000, cls: CARGO_RESERVE, rate: 2000 },
              { cargo: ENERGY, cap: 60000, amt: 0, cls: 0, rate: -50 },
            ]),
          ),
        },
      ],
    });
    const netJammed = wFull.network(F1);
    expect(netJammed.prodRate[ENERGY]).toBe(0);
    // Empty lifeline battery still reports structural upkeep demand (-50/s) so UI never turns misleadingly green.
    expect(netJammed.consRate[ENERGY]).toBe(50);
    expect(netJammed.netRate[ENERGY]).toBe(-50);
  });

  it('tracks non-production ConsumeIntent in a 5s burst window and excludes source=production', () => {
    const emitted: { cargo: number; amount: number; source?: 'combat' | 'production' }[] = [];
    const w = buildWorld({
      rows: ['..........', '..........'],
      entities: [
        {
          parts: consumerParts(
            2,
            1,
            storeInit([
              { cargo: AMMO, cap: 100_000, amt: 100_000, cls: 0, rate: 0 },
              { cargo: ENERGY, cap: 100_000, amt: 100_000, cls: 0, rate: 0 },
            ]),
          ),
        },
      ],
    });
    w.modules.push({
      id: 'test:burst_emitter',
      install(builder) {
        builder.system({
          id: 'test:emit_burst',
          phase: 'resolve',
          emits: [ConsumeIntent],
          run(ctx) {
            for (const item of emitted.splice(0)) {
              const h = w.handles[0];
              if (h !== undefined) {
                ctx.emit(ConsumeIntent, {
                  handle: Number(h),
                  cargo: item.cargo,
                  amount: item.amount,
                  ...(item.source !== undefined ? { source: item.source } : {}),
                });
              }
            }
          },
        });
      },
    });
    w.open();

    // Combat fires 10 ammo at tick 1 -> averaged over the 5s (100 tick) window = 2000 milli/s.
    emitted.push({ cargo: AMMO, amount: 10_000, source: 'combat' });
    // Production-tagged consume must NOT enter burst ledger.
    emitted.push({ cargo: ENERGY, amount: 25_000, source: 'production' });
    run(w.sim, 2);

    const afterShot = w.network(F1);
    expect(afterShot.consRate[AMMO]).toBe(2000);
    expect(afterShot.netRate[AMMO]).toBe(-2000);
    expect(afterShot.consRate[ENERGY]).toBe(0);

    // Still inside 5s window after 50 ticks (total ~2.6s elapsed).
    run(w.sim, 50);
    expect(w.network(F1).consRate[AMMO]).toBe(2000);

    // Past 5s window (additional 55 ticks -> >100 ticks elapsed) decays cleanly back to 0.
    run(w.sim, 55);
    expect(w.network(F1).consRate[AMMO]).toBe(0);
    expect(w.network(F1).netRate[AMMO]).toBe(0);
  });

  it('keeps burst ledger unserialized so save/load leaves sim.hash() identical', () => {
    const wA = makeWorld({
      rows: ['..........', '..........'],
      entities: [
        {
          parts: consumerParts(
            2,
            1,
            storeInit([{ cargo: AMMO, cap: 50_000, amt: 50_000, cls: 0 }]),
          ),
        },
      ],
    });
    const hashBefore = wA.sim.hash();
    const saved = wA.sim.serialize();
    const restored = restoreSimulation(wA.config, wA.modules, saved);
    expect(restored.hash()).toBe(hashBefore);
  });
});
