import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FactionModifiersChannel, FactionUnlocksChannel, toFactionId, toTick } from '../core/index';
import type { Snapshot } from '../core/index';
import type { MainToWorker, MatchSetup, RuntimeStats, WorkerToMain } from '../protocol/index';
import type { CaptureSpec } from './capture-mode';
import { useRuntimeStore } from './runtime-store';
import type { WorkerLike } from './sim-client';

let captureSpec: CaptureSpec | null = null;
vi.mock('./capture-mode', () => ({
  getCapture: () => captureSpec,
}));

const { createSimClient, MAX_INTERP_INTERVAL_MS } = await import('./sim-client');

const SETUP = { mapId: 'frontline_td:valley', seed: 1 } as MatchSetup;

function snapshot(tick: number, layers: Snapshot['layers']): Snapshot {
  return {
    tick: toTick(tick),
    observer: toFactionId(1),
    channels: {},
    events: [],
    layers,
    changedLayers: Object.keys(layers),
  };
}

function stats(tick: number): RuntimeStats {
  return {
    tick: toTick(tick),
    speedIndex: 1,
    paused: false,
    tickRate: 20,
    entityCount: 0,
    systems: [],
    probes: {},
  };
}

type TrackedWorker = WorkerLike & {
  posted: MainToWorker[];
  terminated: boolean;
  emit(message: WorkerToMain): void;
};

function fakeWorker(onCreate?: (w: TrackedWorker) => void): TrackedWorker {
  let listener: ((event: MessageEvent<WorkerToMain>) => void) | null = null;
  const w: TrackedWorker = {
    posted: [],
    terminated: false,
    postMessage: (msg) => {
      w.posted.push(msg);
    },
    addEventListener: (_type, cb) => {
      listener = cb;
    },
    terminate: () => {
      w.terminated = true;
    },
    emit(message) {
      listener?.({ data: message } as MessageEvent<WorkerToMain>);
    },
  };
  onCreate?.(w);
  return w;
}

describe('createSimClient', () => {
  beforeEach(() => {
    useRuntimeStore.getState().reset();
  });

  afterEach(() => {
    captureSpec = null;
    delete (globalThis as { __ftdCaptureTick?: number }).__ftdCaptureTick;
    useRuntimeStore.getState().reset();
  });

  it('rotates previous/latest snapshots', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: snapshot(1, { a: new Uint8Array([1]) }),
    });
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: snapshot(2, { a: new Uint8Array([2]) }),
    });
    const pair = client.snapshots();
    expect(pair.previous?.tick).toBe(1);
    expect(pair.latest?.tick).toBe(2);
    expect(pair.receivedAt).toBeGreaterThanOrEqual(0);
  });

  it('carries missing delta layers forward from the previous snapshot', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: snapshot(1, { a: new Uint8Array([1]), b: new Int32Array([5]) }),
    });
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: snapshot(2, { a: new Uint8Array([9]) }),
    });
    const layers = client.snapshots().latest?.layers ?? {};
    expect(layers['a']).toEqual(new Uint8Array([9]));
    expect(layers['b']).toEqual(new Int32Array([5]));
  });

  it('carries omitted channels forward with preserved referential identity and clears on restart', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    const mods1 = { epoch: 1, byFaction: {} };
    const unlocks1 = { epoch: 1, unlocks: ['frontline_td:u.a'] };
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: {
        ...snapshot(1, {}),
        channels: { [FactionModifiersChannel.id]: mods1, [FactionUnlocksChannel.id]: unlocks1 },
      },
    });

    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(2, {}) });
    const latest2 = client.snapshots().latest;
    expect(latest2?.channels[FactionModifiersChannel.id]).toBe(mods1);
    expect(latest2?.channels[FactionUnlocksChannel.id]).toBe(unlocks1);

    const mods2 = { epoch: 2, byFaction: {} };
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: { ...snapshot(3, {}), channels: { [FactionModifiersChannel.id]: mods2 } },
    });
    const latest3 = client.snapshots().latest;
    expect(latest3?.channels[FactionModifiersChannel.id]).toBe(mods2);
    expect(latest3?.channels[FactionUnlocksChannel.id]).toBe(unlocks1);

    // Restart clears carried channels and advances sessionId to 2.
    client.restart(SETUP);
    expect(client.snapshots().latest).toBeNull();
    worker.emit({ kind: 'snapshot', sessionId: 2, snapshot: snapshot(1, {}) });
    expect(client.snapshots().latest?.channels).toEqual({});
  });

  it('routes stats and errors into the runtime store', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    worker.emit({ kind: 'stats', sessionId: 1, stats: stats(4) });
    expect(useRuntimeStore.getState().stats?.tick).toBe(4);
    worker.emit({ kind: 'error', sessionId: 1, message: 'boom' });
    expect(useRuntimeStore.getState().error).toBe('boom');
  });

  it('updates inspection and notifies subscribers without rotating snapshots', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(1, {}) });
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(2, {}) });
    const prevBefore = client.snapshots().previous;
    const latestBefore = client.snapshots().latest;

    let notified = 0;
    const unsub = client.subscribe(() => {
      notified += 1;
    });
    const insp = {
      handle: 42 as unknown as NonNullable<ReturnType<typeof client.inspection>>['handle'],
      alive: true,
      modifiers: [],
      sections: {},
    };
    worker.emit({ kind: 'inspection', sessionId: 1, inspection: insp });
    expect(notified).toBe(1);
    expect(client.inspection()).toEqual(insp);
    expect(client.snapshots().previous).toBe(prevBefore);
    expect(client.snapshots().latest).toBe(latestBefore);

    worker.emit({ kind: 'inspection', sessionId: 1, inspection: null });
    expect(notified).toBe(2);
    expect(client.inspection()).toBeNull();
    unsub();
  });

  it('surfaces worker onerror and messageerror through the runtime store and marks client not running', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    expect(client.isRunning()).toBe(true);
    const postedBeforeError = worker.posted.length;
    worker.onerror?.({ message: 'worker exploded' } as ErrorEvent);
    expect(client.isRunning()).toBe(false);
    expect(useRuntimeStore.getState().error).toBe('worker exploded');
    client.submit({ type: 'cmd', payload: {} });
    client.setSpeedIndex(2);
    client.togglePause();
    client.inspect(null);
    expect(worker.posted).toHaveLength(postedBeforeError);

    client.start(SETUP);
    expect(client.isRunning()).toBe(true);
    const postedBeforeMsgError = worker.posted.length;
    worker.onmessageerror?.({} as MessageEvent);
    expect(client.isRunning()).toBe(false);
    expect(useRuntimeStore.getState().error).toContain('undeliverable');
    client.submit({ type: 'cmd', payload: {} });
    expect(worker.posted).toHaveLength(postedBeforeMsgError);
  });

  it('resets intervalMs to 0 after a long pause/background gap while preserving normal intervals', () => {
    const nowSpy = vi.spyOn(performance, 'now');
    try {
      const worker = fakeWorker();
      const client = createSimClient(worker);
      client.start(SETUP);

      nowSpy.mockReturnValue(1000);
      worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(1, {}) });
      expect(client.snapshots().intervalMs).toBe(0);

      nowSpy.mockReturnValue(1050);
      worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(2, {}) });
      expect(client.snapshots().intervalMs).toBe(50);

      // Pause 10 seconds then resume: rawDelta exceeds MAX_INTERP_INTERVAL_MS -> baseline reset to 0.
      nowSpy.mockReturnValue(11_050);
      worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(3, {}) });
      expect(client.snapshots().intervalMs).toBe(0);

      // Next normal tick restores measured intervalMs.
      nowSpy.mockReturnValue(11_050 + MAX_INTERP_INTERVAL_MS);
      worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(4, {}) });
      expect(client.snapshots().intervalMs).toBe(MAX_INTERP_INTERVAL_MS);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('eventsSince delivers each event exactly once per cursor, fast-paths up-to-date cursors, and slices accurately after ring cap overflow', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    const snap = (tick: number, events: Snapshot['events']) => ({
      ...snapshot(tick, {}),
      events,
    });
    const ev = (n: number) => ({ type: 'frontline_td:test.ev', payload: { n } });
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snap(1, [ev(1), ev(2)]) });
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snap(2, [ev(3)]) });

    let cursor = 0;
    const first = client.eventsSince(cursor);
    cursor = first.cursor;
    expect(first.events.map((e) => (e.payload as { n: number }).n)).toEqual([1, 2, 3]);
    expect(client.eventsSince(cursor).events).toHaveLength(0);
    expect(client.eventsSince(0).events).toHaveLength(3);

    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snap(3, [ev(4)]) });
    expect(client.eventsSince(cursor).events.map((e) => (e.payload as { n: number }).n)).toEqual([
      4,
    ]);

    // Push past EVENT_LOG_CAP (4096) and verify indexed tail slicing + stale-cursor clamp.
    const bulk: Snapshot['events'] = [];
    for (let i = 5; i <= 4200; i += 1) {
      bulk.push(ev(i));
    }
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snap(4, bulk) });
    const tail = client.eventsSince(4198);
    expect(tail.cursor).toBe(4200);
    expect(tail.events.map((e) => (e.payload as { n: number }).n)).toEqual([4199, 4200]);

    const fromZero = client.eventsSince(0);
    expect(fromZero.events).toHaveLength(4096);
    expect((fromZero.events[0]?.payload as { n: number }).n).toBe(105);
    expect((fromZero.events[4095]?.payload as { n: number }).n).toBe(4200);

    // Up-to-date and ahead cursors return empty with current cursor.
    expect(client.eventsSince(4200)).toEqual({ events: [], cursor: 4200 });
    expect(client.eventsSince(9999)).toEqual({ events: [], cursor: 4200 });
  });

  it('lazy-spawns factory worker on first start and recreates on restart/start after onerror', () => {
    const created: TrackedWorker[] = [];
    const client = createSimClient(() => fakeWorker((w) => created.push(w)));
    expect(created).toHaveLength(0);
    // Stopping before first start must not spawn a worker.
    client.stop();
    expect(created).toHaveLength(0);

    client.start(SETUP);
    expect(created).toHaveLength(1);
    const first = created[0];
    if (first === undefined) throw new Error('missing first worker');
    expect(first.posted).toEqual([{ kind: 'start', setup: SETUP, sessionId: 2 }]);

    // Healthy restart reuses the existing worker and resets runtime store.
    workerEmitStatsAndError(first, 2);
    client.restart(SETUP);
    expect(created).toHaveLength(1);
    expect(first.terminated).toBe(false);
    expect(useRuntimeStore.getState().stats).toBeNull();
    expect(useRuntimeStore.getState().error).toBeNull();
    expect(first.posted.map((m) => [m.kind, 'sessionId' in m ? m.sessionId : null])).toEqual([
      ['start', 2],
      ['restart', 3],
    ]);

    // Hard worker failure -> restart terminates dead worker, spawns fresh one, sends start(4).
    first.onerror?.({ message: 'worker crashed' } as ErrorEvent);
    expect(useRuntimeStore.getState().error).toBe('worker crashed');
    client.restart(SETUP);
    expect(first.terminated).toBe(true);
    expect(created).toHaveLength(2);
    const second = created[1];
    if (second === undefined) throw new Error('missing second worker');
    expect(second.posted).toEqual([{ kind: 'start', setup: SETUP, sessionId: 4 }]);
    expect(useRuntimeStore.getState().error).toBeNull();

    // Hard worker failure -> stop() -> start() also respawns cleanly.
    second.onerror?.({ message: 'worker crashed again' } as ErrorEvent);
    client.stop();
    expect(client.isRunning()).toBe(false);
    client.start(SETUP);
    expect(second.terminated).toBe(true);
    expect(created).toHaveLength(3);
    const third = created[2];
    if (third === undefined) throw new Error('missing third worker');
    expect(third.posted).toEqual([{ kind: 'start', setup: SETUP, sessionId: 6 }]);
    second.emit({ kind: 'snapshot', sessionId: 4, snapshot: snapshot(99, {}) });
    expect(client.snapshots().latest).toBeNull();
    third.emit({ kind: 'snapshot', sessionId: 6, snapshot: snapshot(1, {}) });
    expect(client.snapshots().latest?.tick).toBe(1);
  });

  it('drops stale sessionId messages after stop or restart and guards launchFailed errors', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    let notified = 0;
    const unsub = client.subscribe(() => {
      notified += 1;
    });

    // Messages before start are dropped.
    worker.emit({ kind: 'snapshot', sessionId: 0, snapshot: snapshot(1, {}) });
    worker.emit({ kind: 'stats', sessionId: 0, stats: stats(1) });
    worker.emit({ kind: 'error', sessionId: 0, message: 'pre-start' });
    expect(client.snapshots().latest).toBeNull();
    expect(useRuntimeStore.getState().stats).toBeNull();
    expect(useRuntimeStore.getState().error).toBeNull();
    expect(notified).toBe(0);

    // Start session 1 -> notifies subscribers, receives messages, then stop() (session 2) drops stale session 1 messages.
    client.start(SETUP);
    expect(notified).toBe(1);
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(5, {}) });
    expect(notified).toBe(2);
    client.stop();
    expect(notified).toBe(3);

    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(6, {}) });
    worker.emit({ kind: 'stats', sessionId: 1, stats: stats(6) });
    worker.emit({ kind: 'error', sessionId: 1, message: 'stale-error' });
    expect(client.snapshots().latest).toBeNull();
    expect(useRuntimeStore.getState().stats).toBeNull();
    expect(useRuntimeStore.getState().error).toBeNull();
    expect(notified).toBe(3);

    // Start session 3 -> launchFailed sets running = false so follow-up controls are no-ops.
    client.start(SETUP);
    expect(notified).toBe(4);
    worker.emit({
      kind: 'error',
      sessionId: 3,
      message: 'invalid match setup',
      launchFailed: true,
    });
    expect(client.isRunning()).toBe(false);
    expect(useRuntimeStore.getState().error).toBe('invalid match setup');
    const postedBefore = worker.posted.length;
    client.setSpeedIndex(0);
    client.togglePause();
    client.submit({ type: 'cmd', payload: {} });
    client.inspect(null);
    expect(worker.posted).toHaveLength(postedBefore);

    // Start session 4 resets store/buffers, notifies subscribers, and drops stale session 3 messages.
    client.start(SETUP);
    expect(notified).toBe(5);
    expect(useRuntimeStore.getState().error).toBeNull();
    worker.emit({ kind: 'snapshot', sessionId: 3, snapshot: snapshot(9, {}) });
    worker.emit({ kind: 'stats', sessionId: 3, stats: stats(9) });
    expect(client.snapshots().latest).toBeNull();
    expect(useRuntimeStore.getState().stats).toBeNull();

    // Restart session 5 drops stale session 4 messages.
    client.restart(SETUP);
    expect(notified).toBe(6);
    worker.emit({ kind: 'snapshot', sessionId: 4, snapshot: snapshot(10, {}) });
    worker.emit({ kind: 'stats', sessionId: 4, stats: stats(10) });
    expect(client.snapshots().latest).toBeNull();
    expect(useRuntimeStore.getState().stats).toBeNull();
    expect(notified).toBe(6);
    unsub();
  });
});

function workerEmitStatsAndError(worker: TrackedWorker, sessionId: number): void {
  worker.emit({ kind: 'stats', sessionId, stats: stats(3) });
  worker.emit({ kind: 'error', sessionId, message: 'mid-match err' });
}

describe('createSimClient.subscribe', () => {
  afterEach(() => {
    captureSpec = null;
    delete (globalThis as { __ftdCaptureTick?: number }).__ftdCaptureTick;
    useRuntimeStore.getState().reset();
  });

  it('notifies subscribers after snapshot state updates, not on stats or error', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    const seenTicks: (number | null)[] = [];
    const unsub = client.subscribe(() => {
      seenTicks.push(client.snapshots().latest?.tick ?? null);
    });

    worker.emit({ kind: 'stats', sessionId: 1, stats: stats(1) });
    worker.emit({ kind: 'error', sessionId: 1, message: 'oops' });
    expect(seenTicks).toEqual([]);

    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(10, {}) });
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(11, {}) });
    expect(seenTicks).toEqual([10, 11]);

    unsub();
    unsub();
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(12, {}) });
    expect(seenTicks).toEqual([10, 11]);
  });

  it('notifies only on capture-mode first pin, drops stale capture messages, and clears on restart', () => {
    captureSpec = {
      preset: 'open',
      seed: 1,
      cameraMode: 'spectate',
      interactionMode: 'command',
      center: 'start',
      zoom: null,
    };
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    const seen: (number | null)[] = [];
    client.subscribe(() => {
      seen.push(client.snapshots().latest?.tick ?? null);
    });

    // Stale sessionId must be dropped BEFORE capture-mode set_speed or pin.
    worker.emit({ kind: 'snapshot', sessionId: 99, snapshot: snapshot(4, {}) });
    expect(seen).toEqual([]);
    expect(worker.posted.filter((m) => m.kind === 'set_speed')).toHaveLength(0);

    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(5, {}) });
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(6, {}) });
    expect(seen).toEqual([5]);
    expect(worker.posted.filter((m) => m.kind === 'set_speed')).toHaveLength(1);

    client.restart({ mapId: 'frontline_td:valley', seed: 2 } as MatchSetup);
    expect(seen).toEqual([5, null]);
  });

  it('handles unsubscribe during notification without skipping remaining listeners', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    const calls: string[] = [];
    let unsubA: () => void = () => undefined;
    unsubA = client.subscribe(() => {
      calls.push('A');
      unsubA();
    });
    client.subscribe(() => {
      calls.push('B');
    });

    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(1, {}) });
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(2, {}) });
    expect(calls).toEqual(['A', 'B', 'B']);
  });

  it('does not invoke a sibling listener unsubscribed earlier in the same notification wave', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    const calls: string[] = [];
    let unsubB: () => void = () => undefined;
    client.subscribe(() => {
      calls.push('A');
      unsubB();
    });
    unsubB = client.subscribe(() => {
      calls.push('B');
    });
    client.subscribe(() => {
      calls.push('C');
    });

    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshot(1, {}) });
    expect(calls).toEqual(['A', 'C']);
    client.restart(SETUP);
    expect(calls).toEqual(['A', 'C', 'A', 'C']);
  });
});

describe('createSimClient stop/idle lifecycle', () => {
  it('ignores setSpeedIndex, togglePause, submit, and inspect while idle or stopped', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    expect(client.isRunning()).toBe(false);

    client.setSpeedIndex(2);
    client.togglePause();
    client.submit({ type: 'frontline_td:test.cmd', payload: {} });
    client.inspect(1 as unknown as NonNullable<ReturnType<typeof client.inspection>>['handle']);
    expect(worker.posted).toEqual([]);

    client.start(SETUP);
    expect(client.isRunning()).toBe(true);
    client.setSpeedIndex(2);
    client.togglePause();
    client.submit({ type: 'frontline_td:test.cmd', payload: {} });
    client.inspect(null);
    expect(worker.posted.map((m) => m.kind)).toEqual([
      'start',
      'set_speed',
      'toggle_pause',
      'command',
      'inspect',
    ]);

    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: {
        ...snapshot(5, { a: new Uint8Array([3]) }),
        events: [{ type: 'frontline_td:test.ev', payload: { n: 1 } }],
      },
    });
    worker.emit({ kind: 'stats', sessionId: 1, stats: stats(5) });
    expect(client.snapshots().latest?.tick).toBe(5);
    expect(client.eventsSince(0).events).toHaveLength(1);
    expect(useRuntimeStore.getState().stats?.tick).toBe(5);

    client.stop();
    expect(client.isRunning()).toBe(false);
    expect(client.snapshots()).toEqual({
      previous: null,
      latest: null,
      receivedAt: 0,
      intervalMs: 0,
    });
    expect(client.inspection()).toBeNull();
    expect(client.eventsSince(0)).toEqual({ events: [], cursor: 0 });
    expect(useRuntimeStore.getState().stats).toBeNull();
    expect(useRuntimeStore.getState().error).toBeNull();
    expect(worker.posted[worker.posted.length - 1]).toEqual({ kind: 'stop', sessionId: 2 });

    const countBefore = worker.posted.length;
    client.setSpeedIndex(1);
    client.togglePause();
    client.submit({ type: 'frontline_td:test.cmd', payload: {} });
    client.inspect(null);
    expect(worker.posted).toHaveLength(countBefore);

    client.restart(SETUP);
    expect(client.isRunning()).toBe(true);
    expect(worker.posted[worker.posted.length - 1]).toEqual({
      kind: 'restart',
      setup: SETUP,
      sessionId: 3,
    });
  });

  it('tracks lastNonZeroIndex and speedSeq/ackedSpeedSeq so stale stats never unpause and unpause restores 2x/3x speed', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start(SETUP);
    worker.emit({
      kind: 'stats',
      sessionId: 1,
      stats: { ...stats(1), speedIndex: 1, paused: false, ackedSpeedSeq: 0 },
    });

    // Switch to 3x speed (index 3) -> speedSeq = 1.
    client.setSpeedIndex(3);
    expect(useRuntimeStore.getState().stats?.speedIndex).toBe(3);
    expect(useRuntimeStore.getState().stats?.paused).toBe(false);
    expect(worker.posted[worker.posted.length - 1]).toEqual({
      kind: 'set_speed',
      index: 3,
      speedSeq: 1,
    });

    // Pause -> speedSeq = 2; stale in-flight stats (ackedSpeedSeq: 1, paused: false) must be ignored.
    client.setSpeedIndex(0);
    expect(useRuntimeStore.getState().stats?.paused).toBe(true);
    expect(useRuntimeStore.getState().stats?.speedIndex).toBe(0);
    worker.emit({
      kind: 'stats',
      sessionId: 1,
      stats: { ...stats(2), speedIndex: 3, paused: false, ackedSpeedSeq: 1 },
    });
    expect(useRuntimeStore.getState().stats?.paused).toBe(true);
    expect(useRuntimeStore.getState().stats?.speedIndex).toBe(0);

    // Acked paused stats arrive -> accepted.
    worker.emit({
      kind: 'stats',
      sessionId: 1,
      stats: { ...stats(2), speedIndex: 0, paused: true, ackedSpeedSeq: 2 },
    });
    expect(useRuntimeStore.getState().stats?.paused).toBe(true);
    expect(useRuntimeStore.getState().stats?.speedIndex).toBe(0);

    // Unpause via togglePause() -> must optimistically restore 3x (lastNonZeroIndex = 3), not 1x.
    client.togglePause();
    expect(useRuntimeStore.getState().stats?.paused).toBe(false);
    expect(useRuntimeStore.getState().stats?.speedIndex).toBe(3);
    expect(worker.posted[worker.posted.length - 1]).toEqual({
      kind: 'toggle_pause',
      speedSeq: 3,
    });

    // Stale paused stats (ackedSpeedSeq: 2) must not re-pause.
    worker.emit({
      kind: 'stats',
      sessionId: 1,
      stats: { ...stats(2), speedIndex: 0, paused: true, ackedSpeedSeq: 2 },
    });
    expect(useRuntimeStore.getState().stats?.paused).toBe(false);
    expect(useRuntimeStore.getState().stats?.speedIndex).toBe(3);
  });
});
