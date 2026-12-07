// Main-thread client for the sim worker (ADR 0004). Snapshots are kept
// outside React/zustand for later interpolation; only stats and errors reach
// the stores.
import type { EntityHandle, Inspection, Snapshot, Tick } from '../core/index';
import type { MainToWorker, MatchSetup, WorkerToMain } from '../protocol/index';
import { getCapture } from './capture-mode';
import { useRuntimeStore } from './runtime-store';

// Upper bound for measured snapshot receipt intervals used as interpolation
// denominators. Gaps above this (pause, tab backgrounding) reset intervalMs
// to 0 so interpolation falls back to TICK_MS instead of drifting slowly.
export const MAX_INTERP_INTERVAL_MS = 250;

export interface WorkerLike {
  postMessage(message: MainToWorker): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<WorkerToMain>) => void): void;
  terminate?(): void;
  // Uncaught exception / deserialization failure inside the worker —
  // real Workers surface these on handler properties, not as messages.
  onerror?: ((event: ErrorEvent) => void) | null;
  onmessageerror?: ((event: MessageEvent) => void) | null;
}

export interface SnapshotPair {
  previous: Snapshot | null;
  latest: Snapshot | null;
  receivedAt: number;
  // Time between the two most recent snapshot receipts (0 until two
  // snapshots have arrived) — the interpolation denominator.
  intervalMs: number;
}

export interface SimClient {
  start(setup: MatchSetup): void;
  // Discards buffered snapshots and restarts the worker sim (play-again).
  restart(setup: MatchSetup): void;
  stop(): void;
  isRunning(): boolean;
  submit(command: { type: string; payload: unknown }): void;
  setSpeedIndex(index: number): void;
  togglePause(): void;
  snapshots(): SnapshotPair;
  // Selects the entity the worker inspects; null clears the target.
  inspect(handle: EntityHandle | null): void;
  // Latest inspection attached to the most recent snapshot (null = none).
  inspection(): Inspection | null;
  // Events appended since `cursor` (a previous return's cursor, or 0 for
  // the whole retained log). Each consumer keeps its own cursor, so
  // multiple readers can't steal events from each other.
  eventsSince(cursor: number): { events: ClientEvent[]; cursor: number };
  // Notifies listeners after state updates on snapshot arrivals (normal
  // and capture-mode first-pin), start(), restart(), and stop().
  subscribe(listener: () => void): () => void;
}

interface ClientEvent {
  seq: number;
  type: string;
  payload: Snapshot['events'][number]['payload'];
}

// Retained event log cap — oldest entries are dropped past it.
const EVENT_LOG_CAP = 4096;

export function createSimClient(workerOrFactory: WorkerLike | (() => WorkerLike)): SimClient {
  // The worker posts layer DELTAS (only changed layers); the client
  // re-completes each snapshot by carrying untouched layers forward from the
  // previous one.
  let previous: Snapshot | null = null;
  let latest: Snapshot | null = null;
  let receivedAt = 0;
  let intervalMs = 0;
  // Capture mode (?capture=): the first snapshot is pinned and the sim is
  // paused at the next processed message; later snapshots/stats are dropped
  // so the rendered tick cannot drift between screenshot runs.
  let pinnedTick: Tick | null = null;
  let latestInspection: Inspection | null = null;
  let eventSeq = 0;
  const eventLog: ClientEvent[] = [];
  const listeners = new Set<() => void>();
  let activeWorker: WorkerLike | null = null;
  let hardFailed = false;
  let running = false;
  let activeSessionId = 0;
  let lastNonZeroIndex = 1;
  let speedSeq = 0;

  const clearBufferedState = (): void => {
    previous = null;
    latest = null;
    receivedAt = 0;
    intervalMs = 0;
    pinnedTick = null;
    latestInspection = null;
    eventSeq = 0;
    eventLog.length = 0;
    lastNonZeroIndex = 1;
    speedSeq = 0;
  };

  const notify = (): void => {
    for (const fn of [...listeners]) {
      if (listeners.has(fn)) {
        fn();
      }
    }
  };

  // Reported on the console too: the runtime store is UI-optional but
  // a worker crash must never pass silently.
  const report = (message: string): void => {
    console.error('sim worker error:', message);
    useRuntimeStore.getState().setError(message);
  };

  const attachWorker = (worker: WorkerLike): void => {
    activeWorker = worker;
    worker.onerror = (event) => {
      if (worker !== activeWorker) {
        return;
      }
      hardFailed = true;
      running = false;
      report(event.message === '' ? 'sim worker threw an uncaught error' : event.message);
    };
    worker.onmessageerror = () => {
      if (worker !== activeWorker) {
        return;
      }
      hardFailed = true;
      running = false;
      report('sim worker posted an undeliverable message');
    };

    worker.addEventListener('message', (event) => {
      const message = event.data;
      // Why not guard useRuntimeStore against follow-up worker errors after launchFailed: once
      // running flips false on launchFailed, this early return drops any subsequent messages
      // for the failed session before they reach report().
      if (worker !== activeWorker || !running || message.sessionId !== activeSessionId) {
        return;
      }
      if (message.kind === 'snapshot') {
        if (getCapture() !== null) {
          if (pinnedTick !== null) {
            return;
          }
          const incoming = message.snapshot;
          const layers = { ...(latest?.layers ?? {}), ...incoming.layers };
          const channels = { ...(latest?.channels ?? {}), ...incoming.channels };
          const completed: Snapshot = { ...incoming, layers, channels };
          latestInspection = message.inspection ?? null;
          previous = completed;
          latest = completed;
          pinnedTick = completed.tick;
          (globalThis as { __ftdCaptureTick?: number }).__ftdCaptureTick = pinnedTick;
          speedSeq += 1;
          worker.postMessage({ kind: 'set_speed', index: 0, speedSeq });
          notify();
          return;
        }
        const incoming = message.snapshot;
        const layers = { ...(latest?.layers ?? {}), ...incoming.layers };
        const channels = { ...(latest?.channels ?? {}), ...incoming.channels };
        const completed: Snapshot = { ...incoming, layers, channels };
        for (const e of incoming.events) {
          eventSeq += 1;
          eventLog.push({ seq: eventSeq, type: e.type, payload: e.payload });
        }
        if (eventLog.length > EVENT_LOG_CAP) {
          eventLog.splice(0, eventLog.length - EVENT_LOG_CAP);
        }
        latestInspection = message.inspection ?? null;
        previous = latest;
        latest = completed;
        const now = performance.now();
        const rawDelta = receivedAt === 0 ? 0 : now - receivedAt;
        // Gaps larger than MAX_INTERP_INTERVAL_MS indicate pause or background-tab
        // resume; reset intervalMs to 0 so interpolation falls back to TICK_MS
        // instead of stretching one tick across seconds of wall time.
        intervalMs = rawDelta > MAX_INTERP_INTERVAL_MS ? 0 : rawDelta;
        receivedAt = now;
        notify();
        return;
      }
      if (message.kind === 'inspection') {
        latestInspection = message.inspection;
        notify();
        return;
      }
      if (message.kind === 'stats') {
        const acked = message.stats.ackedSpeedSeq;
        if (acked !== undefined && acked < speedSeq) {
          return;
        }
        if (pinnedTick === null && message.stats.speedIndex > 0) {
          lastNonZeroIndex = message.stats.speedIndex;
        }
        const stats =
          pinnedTick !== null
            ? { ...message.stats, tick: pinnedTick, tickRate: 0, paused: true }
            : message.stats;
        useRuntimeStore.getState().setStats(stats);
        return;
      }
      if (message.launchFailed === true) {
        running = false;
      }
      report(message.message);
    });
  };

  // Pre-constructed WorkerLike instances attach immediately (used by unit tests);
  // factory functions defer Worker spawning until the first start()/restart()
  // so Hub stays zero-idle-worker (ADR 0071).
  if (typeof workerOrFactory !== 'function') {
    attachWorker(workerOrFactory);
  }

  const ensureWorker = (): { worker: WorkerLike; spawned: boolean } => {
    if (activeWorker !== null && !hardFailed) {
      return { worker: activeWorker, spawned: false };
    }
    if (hardFailed) {
      hardFailed = false;
      if (typeof workerOrFactory === 'function') {
        activeWorker?.terminate?.();
        const fresh = workerOrFactory();
        attachWorker(fresh);
        return { worker: fresh, spawned: true };
      }
      if (activeWorker !== null) {
        return { worker: activeWorker, spawned: false };
      }
    }
    if (typeof workerOrFactory === 'function') {
      const fresh = workerOrFactory();
      attachWorker(fresh);
      return { worker: fresh, spawned: true };
    }
    attachWorker(workerOrFactory);
    return { worker: workerOrFactory, spawned: false };
  };

  return {
    start(setup: MatchSetup): void {
      activeSessionId += 1;
      clearBufferedState();
      useRuntimeStore.getState().reset();
      running = true;
      const { worker } = ensureWorker();
      worker.postMessage({ kind: 'start', setup, sessionId: activeSessionId });
      notify();
    },
    restart(setup: MatchSetup): void {
      activeSessionId += 1;
      clearBufferedState();
      useRuntimeStore.getState().reset();
      running = true;
      const { worker, spawned } = ensureWorker();
      worker.postMessage({
        kind: spawned ? 'start' : 'restart',
        setup,
        sessionId: activeSessionId,
      });
      notify();
    },
    stop(): void {
      activeSessionId += 1;
      running = false;
      clearBufferedState();
      useRuntimeStore.getState().reset();
      if (activeWorker !== null) {
        activeWorker.postMessage({ kind: 'stop', sessionId: activeSessionId });
      }
      notify();
    },
    isRunning(): boolean {
      return running;
    },
    submit(command: { type: string; payload: unknown }): void {
      if (!running || activeWorker === null) {
        return;
      }
      activeWorker.postMessage({ kind: 'command', command });
    },
    setSpeedIndex(index: number): void {
      if (!running || activeWorker === null) {
        return;
      }
      if (index > 0) {
        lastNonZeroIndex = index;
      }
      speedSeq += 1;
      const seq = speedSeq;
      const stats = useRuntimeStore.getState().stats;
      if (stats !== null && pinnedTick === null) {
        useRuntimeStore.getState().setStats({
          ...stats,
          speedIndex: index,
          paused: index === 0,
          ackedSpeedSeq: seq,
        });
      }
      activeWorker.postMessage({ kind: 'set_speed', index, speedSeq: seq });
    },
    togglePause(): void {
      if (!running || activeWorker === null) {
        return;
      }
      speedSeq += 1;
      const seq = speedSeq;
      const stats = useRuntimeStore.getState().stats;
      if (stats !== null && pinnedTick === null) {
        const paused = !stats.paused;
        if (paused && stats.speedIndex > 0) {
          lastNonZeroIndex = stats.speedIndex;
        }
        useRuntimeStore.getState().setStats({
          ...stats,
          paused,
          speedIndex: paused ? 0 : lastNonZeroIndex,
          ackedSpeedSeq: seq,
        });
      }
      activeWorker.postMessage({ kind: 'toggle_pause', speedSeq: seq });
    },
    snapshots(): SnapshotPair {
      return { previous, latest, receivedAt, intervalMs };
    },
    inspect(handle: EntityHandle | null): void {
      if (!running || activeWorker === null) {
        return;
      }
      activeWorker.postMessage({ kind: 'inspect', handle });
    },
    inspection(): Inspection | null {
      return latestInspection;
    },
    eventsSince(cursor: number): { events: ClientEvent[]; cursor: number } {
      if (cursor >= eventSeq || eventLog.length === 0) {
        return { events: [], cursor: eventSeq };
      }
      // eventLog stores contiguous strictly increasing seq values (firstSeq + i).
      const firstEntry = eventLog[0];
      if (firstEntry === undefined) {
        return { events: [], cursor: eventSeq };
      }
      const startIndex = Math.max(0, Math.floor(cursor) + 1 - firstEntry.seq);
      const events = startIndex >= eventLog.length ? [] : eventLog.slice(startIndex);
      return { events, cursor: eventSeq };
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      let active = true;
      return () => {
        if (!active) {
          return;
        }
        active = false;
        listeners.delete(listener);
      };
    },
  };
}
