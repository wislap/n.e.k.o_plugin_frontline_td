import { describe, expect, it } from 'vitest';
import { COMMAND_REJECTED, defineCommand, defineEvent, s, toFactionId } from '../core/index';
import { createQueuedController, createSimulation, defineComponent } from '../kernel/index';
import type { SimModule } from '../kernel/index';
import { baseConfig, F1 } from '../kernel/testing/helpers';
import { createSimHost } from './sim-host';

const Marker = defineComponent('frontline_td:test.host.marker', { v: 'i32' });
const Mark = defineCommand('frontline_td:test.host.mark', s.object({ v: s.int() }));
const TickPing = defineEvent<{ n: number }>('frontline_td:test.host.tick_ping', 'all');

function markModule(): SimModule {
  return {
    id: 'frontline_td:test.host',
    install(builder) {
      builder.command(Mark, (ctx, payload) => {
        ctx.spawn([[Marker, { v: payload.v }]]);
      });
    },
  };
}

function makeHost() {
  const localQueue = createQueuedController(F1);
  const sim = createSimulation(
    baseConfig({
      factions: [{ id: F1 }],
      controllers: [localQueue],
    }),
    [markModule()],
  );
  const host = createSimHost({ sim, localQueue, observer: F1 });
  return { host, sim, localQueue };
}

describe('createSimHost', () => {
  it('runs 20 ticks per simulated second at x1', () => {
    const { host } = makeHost();
    host.advance(0);
    let ran = 0;
    for (let k = 1; k <= 20; k++) {
      ran += host.advance(k * 50);
    }
    expect(ran).toBe(20);
  });

  it('runs 60 ticks per simulated second at x3', () => {
    const { host } = makeHost();
    host.setSpeedIndex(3);
    host.advance(0);
    let ran = 0;
    for (let k = 1; k <= 20; k++) {
      ran += host.advance(k * 50);
    }
    expect(ran).toBe(60);
  });

  it('runs no ticks while paused', () => {
    const { host } = makeHost();
    host.setSpeedIndex(0);
    host.advance(0);
    expect(host.advance(10_000)).toBe(0);
  });

  it('togglePause restores the last non-zero speed', () => {
    const { host } = makeHost();
    host.setSpeedIndex(2);
    host.togglePause();
    expect(host.paused).toBe(true);
    host.togglePause();
    expect(host.paused).toBe(false);
    expect(host.speedIndex).toBe(2);
  });

  it('caps catch-up at 5 ticks and drops the remainder', () => {
    const { host } = makeHost();
    host.advance(0);
    expect(host.advance(1000)).toBe(5);
    expect(host.advance(1050)).toBe(1);
  });

  it('rejects out-of-range speed indices', () => {
    const { host } = makeHost();
    expect(() => {
      host.setSpeedIndex(4);
    }).toThrow(RangeError);
    expect(() => {
      host.setSpeedIndex(-1);
    }).toThrow(RangeError);
    expect(() => {
      host.setSpeedIndex(1.5);
    }).toThrow(RangeError);
  });

  it('routes a local command into the sim and command log', () => {
    const { host, sim } = makeHost();
    host.submitLocal({ type: Mark.type, payload: { v: 7 } });
    host.advance(0);
    host.advance(50);
    host.advance(100);
    expect(sim.commandLog()).toHaveLength(1);
    const snapshot = sim.snapshot(F1);
    expect(snapshot.tick).toBe(1);
  });

  it('makes an invalid local command produce COMMAND_REJECTED for the issuer', () => {
    const { host, sim } = makeHost();
    host.submitLocal({ type: 'frontline_td:no.such.command', payload: {} });
    host.advance(0);
    host.advance(50);
    const snapshot = sim.snapshot(F1);
    const rejected = snapshot.events.filter((event) => event.type === COMMAND_REJECTED.type);
    expect(rejected).toHaveLength(1);
  });

  it('rejects local submission when no local faction exists', () => {
    const sim = createSimulation(
      baseConfig({ factions: [{ id: toFactionId(5) }], controllers: [] }),
      [],
    );
    const host = createSimHost({ sim, localQueue: null, observer: toFactionId(5) });
    expect(() => {
      host.submitLocal({ type: 'x', payload: null });
    }).toThrow('no local faction');
  });

  it('advance returns the ticks actually stepped when the match ends early', () => {
    let ended = false;
    const localQueue = createQueuedController(F1);
    const sim = createSimulation(
      baseConfig({ factions: [{ id: F1 }], controllers: [localQueue] }),
      [markModule()],
    );
    const host = createSimHost({ sim, localQueue, observer: F1, ended: () => ended });
    expect(host.ended).toBe(false);
    host.advance(0);
    expect(host.advance(50)).toBe(1);
    ended = true;
    expect(host.advance(100)).toBe(0);
    expect(host.ended).toBe(true);
    expect(host.stats(100).tickRate).toBe(0);
    expect(host.advance(1000)).toBe(0);
  });

  it('latches ended immediately on construction or right after the winning sim.step()', () => {
    const localQueue = createQueuedController(F1);
    const simAlreadyEnded = createSimulation(
      baseConfig({ factions: [{ id: F1 }], controllers: [localQueue] }),
      [markModule()],
    );
    const alreadyEndedHost = createSimHost({
      sim: simAlreadyEnded,
      localQueue,
      observer: F1,
      ended: () => true,
    });
    expect(alreadyEndedHost.ended).toBe(true);
    alreadyEndedHost.advance(0);
    expect(alreadyEndedHost.advance(250)).toBe(0);
    expect(alreadyEndedHost.stats(250).tickRate).toBe(0);

    const simMid = createSimulation(
      baseConfig({ factions: [{ id: F1 }], controllers: [createQueuedController(F1)] }),
      [markModule()],
    );
    const midHost = createSimHost({
      sim: simMid,
      localQueue: null,
      observer: F1,
      ended: () => simMid.tick >= 2,
    });
    midHost.advance(0);
    // Catch-up wants 4 ticks (200ms), but match ends right after tick 2.
    expect(midHost.advance(200)).toBe(2);
    expect(midHost.ended).toBe(true);
    expect(simMid.tick).toBe(2);
    expect(midHost.stats(200).tickRate).toBe(0);
  });

  it('clears tickRate and clock baseline when paused so unpausing never bursts catch-up ticks', () => {
    const { host } = makeHost();
    host.advance(0);
    expect(host.advance(100)).toBe(2);
    expect(host.stats(100).tickRate).toBe(2);

    host.setSpeedIndex(0);
    expect(host.stats(100).tickRate).toBe(0);

    // Stay paused for 10 seconds without calling advance(), then unpause.
    host.setSpeedIndex(1);
    // First advance after unpause re-anchors lastNow instead of counting the 10s pause.
    expect(host.advance(10_100)).toBe(0);
    expect(host.advance(10_150)).toBe(1);
  });

  it('takeEvents accumulates events across all stepped ticks and clears on take', () => {
    const localQueue = createQueuedController(F1);
    const sim = createSimulation(baseConfig({ factions: [{ id: F1 }] }), [
      {
        id: 'frontline_td:test.host.emitter',
        install(builder) {
          builder.system({
            id: 'frontline_td:test.host.tick_emitter',
            phase: 'orders',
            emits: [TickPing],
            run(ctx) {
              ctx.emit(TickPing, { n: ctx.tick });
            },
          });
        },
      },
    ]);
    const host = createSimHost({ sim, localQueue, observer: F1 });
    host.advance(0);
    host.advance(200); // 4 ticks → one event each
    const events = host.takeEvents();
    expect(events).toHaveLength(4);
    expect(events.map((e) => (e.payload as { n: number }).n)).toEqual([0, 1, 2, 3]);
    expect(host.takeEvents()).toHaveLength(0);
  });

  it('reports stats: tick, speed, entity count and system timings', () => {
    const { host } = makeHost();
    host.advance(0);
    host.advance(200);
    const stats = host.stats(210);
    expect(stats.tick).toBe(4);
    expect(stats.speedIndex).toBe(1);
    expect(stats.paused).toBe(false);
    expect(stats.tickRate).toBeGreaterThan(0);
    expect(stats.entityCount).toBe(0);
    expect(stats.ackedSpeedSeq).toBe(0);
  });

  it('tracks monotonic ackedSpeedSeq across setSpeedIndex and togglePause', () => {
    const { host } = makeHost();
    expect(host.ackedSpeedSeq).toBe(0);
    host.setSpeedIndex(2, 1);
    expect(host.ackedSpeedSeq).toBe(1);
    expect(host.stats(0).ackedSpeedSeq).toBe(1);
    host.togglePause(2);
    expect(host.paused).toBe(true);
    expect(host.ackedSpeedSeq).toBe(2);
    // Out-of-range index throws before advancing ackedSpeedSeq.
    expect(() => {
      host.setSpeedIndex(99, 5);
    }).toThrow(RangeError);
    expect(host.ackedSpeedSeq).toBe(2);
    host.togglePause(3);
    expect(host.paused).toBe(false);
    expect(host.speedIndex).toBe(2);
    expect(host.stats(50).ackedSpeedSeq).toBe(3);
  });
});
