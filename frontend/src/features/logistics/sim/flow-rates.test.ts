// Unit tests for the purely stateless logistics economic flow calculation,
// FoW-scoped LogisticsBurstConsumedEvent emission, and save/load snapshot parity.
import { describe, expect, it } from 'vitest';
import { toFactionId } from '../../../core/index';
import { restoreSimulation } from '../../../kernel/index';
import { CARGO_RESERVE, ConsumeIntent, LogisticsBurstConsumedEvent } from '../protocol';
import { DB, ENERGY, F1, buildWorld, consumerParts, makeWorld, run, storeInit } from './test-world';

const AMMO = DB.cargos.byId('frontline_td:ammo')?.index ?? -1;
const F2 = toFactionId(2);

describe('logistics economic flow rates', () => {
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

  it('emits faction-scoped LogisticsBurstConsumedEvent only for burst=true ConsumeIntent without mutating sim rates', () => {
    const emitted: { cargo: number; amount: number; burst?: boolean }[] = [];
    const w = buildWorld({
      rows: ['..........', '..........'],
      factions: [1, 2],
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
                  ...(item.burst !== undefined ? { burst: item.burst } : {}),
                });
              }
            }
          },
        });
      },
    });
    w.open();

    // Burst consume (e.g. weapon shot) emits LogisticsBurstConsumedEvent for owning faction only.
    emitted.push({ cargo: AMMO, amount: 10_000, burst: true });
    // Non-burst consume (e.g. production craft) emits no burst event.
    emitted.push({ cargo: ENERGY, amount: 25_000 });
    run(w.sim, 1);

    const f1Events = w.sim
      .snapshot(F1)
      .events.filter((e) => e.type === LogisticsBurstConsumedEvent.type);
    const f2Events = w.sim
      .snapshot(F2)
      .events.filter((e) => e.type === LogisticsBurstConsumedEvent.type);
    expect(f1Events).toEqual([
      {
        type: LogisticsBurstConsumedEvent.type,
        payload: { faction: Number(F1), cargo: AMMO, amount: 10_000 },
      },
    ]);
    // FoW: hostile / other observer never sees F1's burst consumption events.
    expect(f2Events).toEqual([]);

    // Sim-side network rates remain stateless structural rates (no hidden sliding window).
    const afterShot = w.network(F1);
    expect(afterShot.consRate[AMMO]).toBe(0);
    expect(afterShot.netRate[AMMO]).toBe(0);
    expect(afterShot.consRate[ENERGY]).toBe(0);
  });

  it('produces identical sim.hash() and network rate snapshots across save/load', () => {
    const wA = makeWorld({
      rows: ['..........', '..........'],
      entities: [
        {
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
    const hashBefore = wA.sim.hash();
    const netBefore = wA.network(F1);
    const saved = wA.sim.serialize();
    const restored = restoreSimulation(wA.config, wA.modules, saved);
    expect(restored.hash()).toBe(hashBefore);
    wA.attach(restored);
    const netAfter = wA.network(F1);
    expect(netAfter.prodRate).toEqual(netBefore.prodRate);
    expect(netAfter.consRate).toEqual(netBefore.consRate);
    expect(netAfter.netRate).toEqual(netBefore.netRate);
  });
});
