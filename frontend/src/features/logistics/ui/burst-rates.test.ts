import { describe, expect, it, vi } from 'vitest';
import type { SimClient, SnapshotPair } from '../../../client/sim-client';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { LogisticsBurstConsumedEvent } from '../protocol';
import { BURST_WINDOW_TICKS, createBurstRateAggregator } from './burst-rates';

interface TestEvent {
  seq: number;
  type: string;
  payload: unknown;
}

function makeFakeClient(observer = 1): {
  client: SimClient;
  setSnapshot: (tick: number | null, obs?: number) => void;
  pushEvent: (type: string, payload: unknown) => void;
  resetLog: () => void;
} {
  let latest: Snapshot | null = null;
  let seq = 0;
  let curObserver = observer;
  const log: TestEvent[] = [];

  const client = {
    start: vi.fn(),
    restart: vi.fn(),
    stop: vi.fn(),
    isRunning: () => true,
    submit: vi.fn(),
    setSpeedIndex: vi.fn(),
    togglePause: vi.fn(),
    snapshots: (): SnapshotPair => ({
      previous: null,
      latest,
      receivedAt: 0,
      intervalMs: 0,
    }),
    inspect: vi.fn(),
    inspection: () => null,
    eventsSince: (cursor: number) => {
      const first = log.findIndex((e) => e.seq > cursor);
      const events = first === -1 ? [] : log.slice(first);
      return { events, cursor: seq };
    },
    subscribe: () => () => undefined,
  } as unknown as SimClient;

  return {
    client,
    setSnapshot: (tick: number | null, obs = curObserver) => {
      curObserver = obs;
      latest =
        tick === null
          ? null
          : {
              tick: toTick(tick),
              observer: toFactionId(obs),
              channels: {},
              events: [],
              layers: {},
              changedLayers: [],
            };
    },
    pushEvent: (type: string, payload: unknown) => {
      seq += 1;
      log.push({ seq, type, payload });
    },
    resetLog: () => {
      seq = 0;
      log.length = 0;
    },
  };
}

describe('createBurstRateAggregator', () => {
  it('aggregates multi-tick catch-up events across cargos and decays to zero after 5s (100 ticks)', () => {
    const { client, setSnapshot, pushEvent } = makeFakeClient(1);
    const agg = createBurstRateAggregator(4);

    // Initial tick with no events yields stable zero array.
    setSnapshot(10);
    const r0 = agg.sync(client);
    expect(r0).toEqual([0, 0, 0, 0]);
    expect(agg.sync(client)).toBe(r0);

    // Multi-tick catch-up: tick jumps 10 -> 25 with multiple burst events + unrelated event.
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 2, amount: 5_000 });
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 2, amount: 5_000 });
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 0, amount: 2_500 });
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 2, cargo: 2, amount: 99_000 }); // hostile ignored
    pushEvent('other:event', { faction: 1, cargo: 2, amount: 99_000 });
    setSnapshot(25);

    // 10_000 milli / 5s = 2_000 milli/s for cargo 2; 2_500 / 5s = 500 milli/s for cargo 0.
    const r1 = agg.sync(client);
    expect(r1).toEqual([500, 0, 2000, 0]);
    // Re-syncing same tick does not double-count consumed events.
    expect(agg.sync(client)).toBe(r1);

    // Still inside 5s window at tick 25 + 99 = 124.
    setSnapshot(25 + BURST_WINDOW_TICKS - 1);
    expect(agg.sync(client)).toEqual([500, 0, 2000, 0]);

    // Exactly 100 ticks later (tick 125), bucket expires and decays to zero.
    setSnapshot(25 + BURST_WINDOW_TICKS);
    expect(agg.sync(client)).toEqual([0, 0, 0, 0]);
  });

  it('expires earlier ticks independently while retaining fresher samples and handles >=100-tick jumps', () => {
    const { client, setSnapshot, pushEvent } = makeFakeClient(1);
    const agg = createBurstRateAggregator(2);

    setSnapshot(50);
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 1, amount: 5_000 });
    expect(agg.sync(client)).toEqual([0, 1000]);

    setSnapshot(90);
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 1, amount: 10_000 });
    expect(agg.sync(client)).toEqual([0, 3000]);

    // At tick 150, tick-50 sample expires (50 + 100) while tick-90 sample stays active.
    setSnapshot(150);
    expect(agg.sync(client)).toEqual([0, 2000]);

    // Large catch-up jump (>= 100 ticks) clears all prior buckets immediately.
    setSnapshot(400);
    expect(agg.sync(client)).toEqual([0, 0]);
  });

  it('clears and resynchronizes on save-load / restart rewind (tick < lastTick and cursor reset)', () => {
    const { client, setSnapshot, pushEvent, resetLog } = makeFakeClient(1);
    const agg = createBurstRateAggregator(2);

    setSnapshot(200);
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 0, amount: 10_000 });
    expect(agg.sync(client)).toEqual([2000, 0]);

    // Case 1: Match restart / save-load resets client eventLog and rewinds tick (even when new seq === old cursor).
    resetLog();
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 1, amount: 5_000 });
    setSnapshot(5);
    expect(agg.sync(client)).toEqual([0, 1000]);

    // Case 2: Restart fast-forwards past previous tick while eventSeq rewound below previous cursor.
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 0, amount: 5_000 });
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 0, amount: 5_000 });
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 0, amount: 5_000 });
    setSnapshot(10);
    expect(agg.sync(client)).toEqual([3000, 1000]);

    resetLog();
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 0, amount: 2_500 });
    setSnapshot(15);
    expect(agg.sync(client)).toEqual([500, 0]);

    // Case 3: Pure tick rewind (save-load to earlier tick with cleared log) zeroes rates immediately.
    resetLog();
    setSnapshot(2);
    expect(agg.sync(client)).toEqual([0, 0]);

    // Null snapshot (stop) clears window and resets cursor.
    setSnapshot(null);
    expect(agg.sync(client)).toEqual([0, 0]);
  });

  it('clears window without replaying retained eventLog on same-session observer switch (1 -> 2 -> 1)', () => {
    const { client, setSnapshot, pushEvent } = makeFakeClient(1);
    const agg = createBurstRateAggregator(2);

    // Observer 1 records a burst at tick 10.
    setSnapshot(10, 1);
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 0, amount: 10_000 });
    expect(agg.sync(client)).toEqual([2000, 0]);

    // Switch to observer 2 at tick 11: window clears, cursor is NOT rewound.
    setSnapshot(11, 2);
    expect(agg.sync(client)).toEqual([0, 0]);

    // Switch back to observer 1 at tick 12: prior seq=1 burst must NOT replay.
    setSnapshot(12, 1);
    expect(agg.sync(client)).toEqual([0, 0]);

    // Fresh burst after switching back is still consumed cleanly.
    pushEvent(LogisticsBurstConsumedEvent.type, { faction: 1, cargo: 0, amount: 5_000 });
    setSnapshot(13, 1);
    expect(agg.sync(client)).toEqual([1000, 0]);
  });
});
