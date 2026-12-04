import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toFactionId, toTick, type Snapshot } from '../core/index';
import type { MatchSetup } from '../protocol/index';
import type { SimClient, SnapshotPair } from './sim-client';
import { createSnapshotReader, subscribeSnapshotClock, useSnapshotValue } from './use-snapshot';

function makeClient(initialTick: number): {
  client: SimClient;
  setTick: (tick: number | null) => void;
  listenerCount: () => number;
} {
  const makeSnap = (t: number): Snapshot => ({
    tick: toTick(t),
    observer: toFactionId(1),
    channels: {},
    events: [],
    layers: {},
    changedLayers: [],
  });
  let pair: SnapshotPair = {
    previous: null,
    latest: makeSnap(initialTick),
    receivedAt: 0,
    intervalMs: 0,
  };
  const listeners = new Set<() => void>();
  const client: SimClient = {
    start: () => undefined,
    restart: () => {
      pair = { previous: null, latest: null, receivedAt: 0, intervalMs: 0 };
      for (const fn of [...listeners]) {
        fn();
      }
    },
    stop: () => undefined,
    isRunning: () => true,
    submit: () => undefined,
    setSpeedIndex: () => undefined,
    togglePause: () => undefined,
    snapshots: () => pair,
    inspect: () => undefined,
    inspection: () => null,
    eventsSince: () => ({ events: [], cursor: 0 }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    client,
    listenerCount: () => listeners.size,
    setTick: (nextTick: number | null) => {
      pair =
        nextTick === null
          ? { previous: null, latest: null, receivedAt: 0, intervalMs: 0 }
          : {
              previous: pair.latest,
              latest: makeSnap(nextTick),
              receivedAt: 100,
              intervalMs: 50,
            };
      for (const fn of [...listeners]) {
        fn();
      }
    },
  };
}

describe('subscribeSnapshotClock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('registers zero timers and fires zero callbacks when idle or paused', () => {
    const intervalSpy = vi.spyOn(globalThis, 'setInterval');
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const { client, listenerCount } = makeClient(1);
    const listener = vi.fn();

    const unsub = subscribeSnapshotClock(client, 100, listener);
    expect(listenerCount()).toBe(1);
    vi.advanceTimersByTime(5000);
    expect(listener).not.toHaveBeenCalled();
    expect(intervalSpy).not.toHaveBeenCalled();
    expect(timeoutSpy).not.toHaveBeenCalled();

    unsub();
    expect(listenerCount()).toBe(0);
  });

  it('fires leading edge immediately at t=0, coalesces bursts into one trailing timer, and cleans up', () => {
    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const { client, setTick, listenerCount } = makeClient(1);
    const { client: otherClient, setTick: setOtherTick } = makeClient(1);

    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();

    const unsubA = subscribeSnapshotClock(client, 100, a);
    const unsubB = subscribeSnapshotClock(client, 100, b);
    const unsubC = subscribeSnapshotClock(otherClient, 100, c);
    expect(listenerCount()).toBe(1);

    // Leading edge at t=0 fires immediately without scheduling a timer.
    setTick(2);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(c).toHaveBeenCalledTimes(0);
    expect(timeoutSpy).toHaveBeenCalledTimes(0);

    // Rapid burst within window schedules a single trailing setTimeout.
    vi.advanceTimersByTime(20);
    setTick(3);
    vi.advanceTimersByTime(20);
    setTick(4);
    expect(a).toHaveBeenCalledTimes(1);
    expect(timeoutSpy).toHaveBeenCalledTimes(1);

    // Trailing timer flushes once at the end of the 100 ms window.
    vi.advanceTimersByTime(60);
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(2);

    // Other client is independent.
    setOtherTick(2);
    expect(c).toHaveBeenCalledTimes(1);

    // Unsubscribing one listener leaves bucket and client subscription active.
    unsubA();
    expect(listenerCount()).toBe(1);
    vi.advanceTimersByTime(100);
    setTick(5);
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(3);

    // Schedule a pending trailing timer, then unsubscribe last listener -> cancels timer & client sub.
    vi.advanceTimersByTime(10);
    setTick(6);
    unsubB();
    unsubB();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(listenerCount()).toBe(0);

    vi.advanceTimersByTime(200);
    expect(b).toHaveBeenCalledTimes(3);

    unsubC();
  });

  it('skips a sibling listener unsubscribed during leading or trailing flush in the same wave', () => {
    const { client, setTick } = makeClient(1);
    const calls: string[] = [];

    // Leading edge: A unsubscribes B before B runs in the same wave.
    let unsubB: () => void = () => undefined;
    const unsubA = subscribeSnapshotClock(client, 100, () => {
      calls.push('A');
      unsubB();
    });
    unsubB = subscribeSnapshotClock(client, 100, () => {
      calls.push('B');
    });

    setTick(2);
    expect(calls).toEqual(['A']);

    unsubA();
    vi.advanceTimersByTime(100);
    calls.length = 0;

    // Trailing flush: trigger leading edge first, then schedule trailing flush
    // where C unsubscribes D before D runs.
    let unsubD: () => void = () => undefined;
    let shouldDropD = false;
    const unsubC = subscribeSnapshotClock(client, 100, () => {
      calls.push('C');
      if (shouldDropD) {
        unsubD();
      }
    });
    unsubD = subscribeSnapshotClock(client, 100, () => {
      calls.push('D');
    });

    // Leading edge at t=0 of this cycle runs both C and D.
    setTick(3);
    expect(calls).toEqual(['C', 'D']);

    // Burst inside the 100 ms window schedules a trailing timer.
    shouldDropD = true;
    vi.advanceTimersByTime(20);
    setTick(4);
    vi.advanceTimersByTime(80);
    expect(calls).toEqual(['C', 'D', 'C']);

    unsubC();
  });
});

describe('createSnapshotReader', () => {
  it('preserves cached reference while isEqual holds and updates on changes or restart', () => {
    const { client, setTick } = makeClient(1);
    const sameBucket = (a: { bucket: number }, b: { bucket: number }): boolean =>
      a.bucket === b.bucket;
    const read = createSnapshotReader(
      client,
      (pair) => ({ bucket: Math.floor((pair.latest?.tick ?? 0) / 10) }),
      sameBucket,
    );

    const first = read();
    expect(first).toEqual({ bucket: 0 });

    // Tick changes within same bucket -> returns exact cached reference.
    setTick(5);
    expect(read()).toBe(first);

    // Tick crosses into next bucket -> returns new object reference.
    setTick(12);
    const second = read();
    expect(second).toEqual({ bucket: 1 });
    expect(second).not.toBe(first);

    // Restart clears latest to null -> updates value.
    client.restart({} as MatchSetup);
    const afterRestart = read();
    expect(afterRestart).toEqual({ bucket: 0 });
    expect(afterRestart).not.toBe(second);
  });

  it('uses Object.is by default when isEqual is omitted', () => {
    const { client, setTick } = makeClient(4);
    const read = createSnapshotReader(client, (pair) => pair.latest?.tick ?? -1);

    expect(read()).toBe(4);
    setTick(7);
    expect(read()).toBe(7);
    setTick(null);
    expect(read()).toBe(-1);
  });
});

describe('useSnapshotValue', () => {
  function SnapshotProbe({
    client,
    selector,
    isEqual,
  }: {
    client: SimClient;
    selector: (pair: SnapshotPair) => { bucket: number };
    isEqual: (a: { bucket: number }, b: { bucket: number }) => boolean;
  }) {
    const value = useSnapshotValue(client, selector, isEqual, 100);
    return createElement('span', null, `bucket:${value.bucket}`);
  }

  it('renders selected snapshot values and reflects updates, restart, and client/selector swaps', () => {
    const { client: clientA, setTick: setTickA } = makeClient(1);
    const { client: clientB } = makeClient(99);
    const sameBucket = (a: { bucket: number }, b: { bucket: number }): boolean =>
      a.bucket === b.bucket;
    const bucketSelector = (pair: SnapshotPair): { bucket: number } => ({
      bucket: Math.floor((pair.latest?.tick ?? 0) / 10),
    });

    expect(
      renderToStaticMarkup(
        createElement(SnapshotProbe, {
          client: clientA,
          selector: bucketSelector,
          isEqual: sameBucket,
        }),
      ),
    ).toBe('<span>bucket:0</span>');

    setTickA(12);
    expect(
      renderToStaticMarkup(
        createElement(SnapshotProbe, {
          client: clientA,
          selector: bucketSelector,
          isEqual: sameBucket,
        }),
      ),
    ).toBe('<span>bucket:1</span>');

    clientA.restart({} as MatchSetup);
    expect(
      renderToStaticMarkup(
        createElement(SnapshotProbe, {
          client: clientA,
          selector: bucketSelector,
          isEqual: sameBucket,
        }),
      ),
    ).toBe('<span>bucket:0</span>');

    expect(
      renderToStaticMarkup(
        createElement(SnapshotProbe, {
          client: clientB,
          selector: bucketSelector,
          isEqual: sameBucket,
        }),
      ),
    ).toBe('<span>bucket:9</span>');

    const plusOneSelector = (pair: SnapshotPair): { bucket: number } => ({
      bucket: (pair.latest?.tick ?? 0) + 1,
    });
    expect(
      renderToStaticMarkup(
        createElement(SnapshotProbe, {
          client: clientB,
          selector: plusOneSelector,
          isEqual: sameBucket,
        }),
      ),
    ).toBe('<span>bucket:100</span>');
  });
});
