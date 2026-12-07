// Worker-side message handling and pump (ADR 0004): validates incoming
// message kinds, builds the sim via an injected resolver, and posts snapshot
// deltas plus throttled stats back to the main thread.
import { FactionModifiersChannel, FactionUnlocksChannel } from '../core/index';
import type { EntityHandle, FactionId, Snapshot } from '../core/index';
import type { QueuedController, SimConfig, SimModule, Simulation } from '../kernel/index';
import { MatchSummaryChannel, parseMatchSetup } from '../protocol/index';
import type { MainToWorker, MatchSetup, MatchSummary, WorkerToMain } from '../protocol/index';
import { createSimHost } from './sim-host';
import type { SimHost } from './sim-host';

export interface Resolved {
  sim: Simulation;
  localQueue: QueuedController | null;
  observer: FactionId;
  // The exact config/modules the sim was built with — needed to restore
  // a serialized sim (restoreSimulation takes the same pair).
  config: SimConfig;
  modules: SimModule[];
  // When provided, the host stops stepping once this reports true
  // (clock frozen; pause/speed ignored). Mode-supplied.
  ended?: () => boolean;
}

type ResolveFn = (setup: MatchSetup) => Resolved | { error: string };

// Minimal worker-scope surface so app/sim-worker.ts can adapt `self` without
// `any` or ts-ignore.
export interface WorkerPort {
  postMessage(message: WorkerToMain, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
}

export interface WorkerHandlerOptions {
  post: (message: WorkerToMain, transfer?: Transferable[]) => void;
  resolve: ResolveFn;
  now: () => number;
  // Optional lifecycle callback fired when the handler transitions between
  // active (running host needing pump) and idle (host === null, crashed,
  // paused, or match ended), letting the worker entry point clear its 16 ms
  // timer while idle.
  onActiveChange?: (active: boolean) => void;
}

const STATS_INTERVAL_MS = 250;

export function createWorkerHandler(options: WorkerHandlerOptions): {
  onMessage(msg: unknown): void;
  pump(): void;
  isActive(): boolean;
} {
  const { post, resolve, now, onActiveChange } = options;
  let host: SimHost | null = null;
  let started = false;
  // A pump exception crashes the match: stop advancing and report once
  // instead of throwing on every interval tick.
  let crashed = false;
  let active = false;
  let lastStatsPost = 0;
  // Current inspect target; attached to every posted snapshot.
  let inspectHandle: EntityHandle | null = null;
  // First posted snapshot carries every layer and epoch channel; later posts
  // carry only changed layers and epoch-bumped modifier/unlock channels.
  let firstSnapshotPosted = false;
  let lastPostedModEpoch: number | null = null;
  let lastPostedUnlockEpoch: number | null = null;
  let activeSessionId = 0;

  function setActive(next: boolean): void {
    if (active === next) {
      return;
    }
    active = next;
    onActiveChange?.(next);
  }

  function isHostIdle(h: SimHost): boolean {
    return h.paused || h.ended;
  }

  function syncActive(): void {
    setActive(host !== null && !crashed && !isHostIdle(host));
  }

  function postStats(nowMs: number): void {
    if (host === null) {
      return;
    }
    lastStatsPost = nowMs;
    post({ kind: 'stats', sessionId: activeSessionId, stats: host.stats(nowMs) });
  }

  function postError(
    message: string,
    launchFailed = false,
    sessionId: number = activeSessionId,
  ): void {
    post(
      launchFailed
        ? { kind: 'error', sessionId, message, launchFailed: true }
        : { kind: 'error', sessionId, message },
    );
  }

  function postSnapshot(): void {
    if (host === null) {
      return;
    }
    const snapshot = host.latestSnapshot();
    const changed = host.takeChangedLayers();
    // Events since the previous post (the kernel snapshot only carries
    // the last tick's; multi-tick runs must not lose the earlier ones).
    const events = host.takeEvents();
    const layers: Snapshot['layers'] = {};
    const transfer: Transferable[] = [];
    const isFirst = !firstSnapshotPosted;
    if (isFirst) {
      for (const [key, layer] of Object.entries(snapshot.layers)) {
        layers[key] = layer.slice();
      }
      firstSnapshotPosted = true;
    } else {
      for (const key of changed) {
        const layer = snapshot.layers[key];
        if (layer !== undefined) {
          layers[key] = layer.slice();
        }
      }
    }
    for (const layer of Object.values(layers)) {
      transfer.push(layer.buffer);
    }
    // The kernel caches the snapshot and controllers keep reading it, so
    // channel arrays must NEVER be transferred (the transfer would detach
    // kernel-held buffers). Every typed array is .slice()d into the posted
    // snapshot and only the copy's buffer is transferred — same rule as the
    // layer copies above.
    const channels: Snapshot['channels'] = {};
    for (const [key, value] of Object.entries(snapshot.channels)) {
      if (key === MatchSummaryChannel.id && !(value as MatchSummary).ended) {
        continue;
      }
      if (key === FactionModifiersChannel.id) {
        const epoch = (value as { epoch: number }).epoch;
        if (!isFirst && epoch === lastPostedModEpoch) {
          continue;
        }
        lastPostedModEpoch = epoch;
      } else if (key === FactionUnlocksChannel.id) {
        const epoch = (value as { epoch: number }).epoch;
        if (!isFirst && epoch === lastPostedUnlockEpoch) {
          continue;
        }
        lastPostedUnlockEpoch = epoch;
      }
      channels[key] = copyChannelValue(value, transfer);
    }
    post(
      {
        kind: 'snapshot',
        sessionId: activeSessionId,
        snapshot: {
          ...snapshot,
          layers,
          changedLayers: Object.keys(layers).sort(),
          channels,
          events,
        },
        inspection: host.inspect(inspectHandle),
      },
      transfer,
    );
  }

  function copyChannelValue(value: unknown, transfer: Transferable[]): unknown {
    if (ArrayBuffer.isView(value)) {
      const copy = copyView(value);
      transfer.push(copy.buffer);
      return copy;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return value;
    }
    // Why not deep-clone nested TypedArrays: snapshot channels are flat records of TypedArrays
    // by protocol contract; shallow cloning avoids per-frame recursive traversal.
    const out: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(value)) {
      if (ArrayBuffer.isView(prop)) {
        const copy = copyView(prop);
        transfer.push(copy.buffer);
        out[key] = copy;
      } else {
        out[key] = prop;
      }
    }
    return out;
  }

  function copyView(view: ArrayBufferView): ArrayBufferView {
    if (view instanceof DataView) {
      return new DataView(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
    }
    return (view as ArrayBufferView & { slice(): ArrayBufferView }).slice();
  }

  function resetSession(): void {
    host = null;
    inspectHandle = null;
    started = false;
    crashed = false;
    lastStatsPost = 0;
    firstSnapshotPosted = false;
    lastPostedModEpoch = null;
    lastPostedUnlockEpoch = null;
    setActive(false);
  }

  function launch(setup: unknown): void {
    inspectHandle = null;
    const parsed = parseMatchSetup(setup);
    if (!parsed.ok) {
      setActive(false);
      postError(`invalid match setup: ${parsed.errors.join('; ')}`, true);
      return;
    }
    try {
      const resolved = resolve(parsed.setup);
      if ('error' in resolved) {
        setActive(false);
        postError(resolved.error, true);
        return;
      }
      host = createSimHost({
        sim: resolved.sim,
        localQueue: resolved.localQueue,
        observer: resolved.observer,
        ...(resolved.ended !== undefined ? { ended: resolved.ended } : {}),
      });
      started = true;
      crashed = false;
      lastStatsPost = 0;
      firstSnapshotPosted = false;
      lastPostedModEpoch = null;
      lastPostedUnlockEpoch = null;
      // Emit tick-0 snapshot and initial stats unconditionally so pausing
      // immediately after deploy/restart (or launching an already-ended sim)
      // delivers initial world state, enables inspect queries, and avoids a
      // 250 ms stats === null startup window.
      postSnapshot();
      postStats(now());
      syncActive();
    } catch (error) {
      // Content/setup failures (bad map id, missing content) must reach
      // the main thread as an error message, not an uncaught throw.
      host = null;
      inspectHandle = null;
      started = false;
      setActive(false);
      postError(error instanceof Error ? error.message : String(error), true);
    }
  }

  return {
    isActive(): boolean {
      return active;
    },

    onMessage(msg: unknown): void {
      if (typeof msg !== 'object' || msg === null || !('kind' in msg)) {
        postError('malformed worker message');
        return;
      }
      const message = msg as MainToWorker;
      switch (message.kind) {
        // Why not reject start/restart when sessionId < activeSessionId: main-thread to
        // single-worker postMessage is strictly FIFO, so out-of-order start/restart cannot arrive.
        case 'start':
          if (started) {
            postError('received a second start message', true, message.sessionId);
            return;
          }
          activeSessionId = message.sessionId;
          launch(message.setup);
          return;
        case 'restart':
          // Replace the sim wholesale (M4 play-again): the old host is
          // dropped and the next snapshot re-sends every layer.
          resetSession();
          activeSessionId = message.sessionId;
          launch(message.setup);
          return;
        case 'stop':
          if (message.sessionId >= activeSessionId) {
            activeSessionId = message.sessionId;
            resetSession();
          }
          return;
        case 'command':
          if (host === null || crashed) {
            if (host === null) {
              postError('command before start');
            }
            return;
          }
          try {
            host.submitLocal(message.command);
          } catch (error) {
            postError(error instanceof Error ? error.message : String(error));
          }
          return;
        case 'set_speed':
          if (host === null || crashed) {
            if (host === null) {
              postError('set_speed before start');
            }
            return;
          }
          try {
            const wasPaused = host.paused;
            host.setSpeedIndex(message.index, message.speedSeq);
            const nowMs = now();
            if (wasPaused && !host.paused && !host.ended) {
              // Anchor clock baseline at unpause so paused duration never counts as catch-up.
              host.advance(nowMs);
            }
            postStats(nowMs);
            syncActive();
          } catch (error) {
            postError(error instanceof Error ? error.message : String(error));
          }
          return;
        case 'toggle_pause':
          if (host === null || crashed) {
            if (host === null) {
              postError('toggle_pause before start');
            }
            return;
          }
          try {
            const wasPaused = host.paused;
            host.togglePause(message.speedSeq);
            const nowMs = now();
            if (wasPaused && !host.paused && !host.ended) {
              host.advance(nowMs);
            }
            postStats(nowMs);
            syncActive();
          } catch (error) {
            postError(error instanceof Error ? error.message : String(error));
          }
          return;
        case 'inspect':
          if (host === null || crashed) {
            return;
          }
          inspectHandle = message.handle;
          if (firstSnapshotPosted) {
            post({
              kind: 'inspection',
              sessionId: activeSessionId,
              inspection: host.inspect(inspectHandle),
            });
          }
          return;
        default:
          postError('unknown worker message kind');
      }
    },

    pump(): void {
      if (host === null || crashed || isHostIdle(host)) {
        return;
      }
      try {
        const ran = host.advance(now());
        if (ran > 0) {
          postSnapshot();
        }
        const nowMs = now();
        if (host.ended) {
          postStats(nowMs);
          syncActive();
          return;
        }
        if (nowMs - lastStatsPost >= STATS_INTERVAL_MS) {
          postStats(nowMs);
        }
      } catch (error) {
        crashed = true;
        setActive(false);
        postError(error instanceof Error ? error.message : String(error));
      }
    },
  };
}
