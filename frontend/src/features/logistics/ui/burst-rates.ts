// Client-side 5s (100-tick) sliding-window burst consumption aggregator
// (ADR 0025 / Batch 3): consumes stateless LogisticsBurstConsumedEvent entries
// from SimClient.eventsSince(cursor) so sim-side logistics remains free of
// UI-only smoothing state while StockPanel still reflects sporadic drains
// (e.g. weapon shots) in consRate and netRate.
import type { SimClient } from '../../../client/sim-client';
import { TICKS_PER_SECOND } from '../../../core/index';
import { LogisticsBurstConsumedEvent, type LogisticsBurstConsumedPayload } from '../protocol';

const BURST_WINDOW_SECONDS = 5;
export const BURST_WINDOW_TICKS = BURST_WINDOW_SECONDS * TICKS_PER_SECOND;

function isBurstPayload(payload: unknown): payload is LogisticsBurstConsumedPayload {
  if (typeof payload !== 'object' || payload === null) {
    return false;
  }
  const candidate = payload as Record<string, unknown>;
  return (
    typeof candidate['faction'] === 'number' &&
    typeof candidate['cargo'] === 'number' &&
    typeof candidate['amount'] === 'number'
  );
}

function slotOf(tick: number): number {
  return ((tick % BURST_WINDOW_TICKS) + BURST_WINDOW_TICKS) % BURST_WINDOW_TICKS;
}

export interface BurstRateAggregator {
  // Advances the sliding window to the client's latest snapshot tick, drains
  // new LogisticsBurstConsumedEvent entries via eventsSince(cursor), and
  // returns per-cargo burst consumption rates in milli/s (stable array
  // reference whenever rates are unchanged).
  sync(client: SimClient): readonly number[];
  rates(): readonly number[];
  reset(): void;
}

export function createBurstRateAggregator(initialCargoCount = 0): BurstRateAggregator {
  const buckets: Float64Array[] = [];
  const totals: number[] = [];
  let cachedRates: readonly number[] = [];
  let lastTick = -1;
  let lastObserver = -1;
  let cursor = 0;

  const ensureCargoCount = (count: number): void => {
    while (buckets.length < count) {
      buckets.push(new Float64Array(BURST_WINDOW_TICKS));
      totals.push(0);
    }
  };

  const recomputeRates = (): readonly number[] => {
    const len = totals.length;
    let changed = cachedRates.length !== len;
    if (!changed) {
      for (let c = 0; c < len; c++) {
        const sum = totals[c] ?? 0;
        const rate = sum > 0 ? Math.round((sum * TICKS_PER_SECOND) / BURST_WINDOW_TICKS) : 0;
        if (cachedRates[c] !== rate) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) {
      return cachedRates;
    }
    const next = new Array<number>(len);
    for (let c = 0; c < len; c++) {
      const sum = totals[c] ?? 0;
      next[c] = sum > 0 ? Math.round((sum * TICKS_PER_SECOND) / BURST_WINDOW_TICKS) : 0;
    }
    cachedRates = next;
    return cachedRates;
  };

  const clearWindow = (): void => {
    for (let c = 0; c < buckets.length; c++) {
      buckets[c]?.fill(0);
      totals[c] = 0;
    }
  };

  ensureCargoCount(Math.max(0, Math.trunc(initialCargoCount)));
  recomputeRates();

  return {
    sync(client: SimClient): readonly number[] {
      const latest = client.snapshots().latest;
      if (latest === null) {
        clearWindow();
        lastTick = -1;
        lastObserver = -1;
        cursor = 0;
        return recomputeRates();
      }

      const tick = Number(latest.tick);
      const observer = Number(latest.observer);
      const tickRewound = lastTick !== -1 && tick < lastTick;
      if (tickRewound) {
        clearWindow();
        lastTick = tick;
        lastObserver = observer;
        // SimClient.start()/restart() clears eventLog and resets eventSeq to 0;
        // reset cursor so events from the new session with seq <= old cursor are not skipped.
        cursor = 0;
      } else if (lastTick !== -1 && observer !== lastObserver) {
        // Same-session observer switch: drop the previous faction's window without
        // rewinding cursor so retained eventLog history is never replayed.
        clearWindow();
        lastObserver = observer;
      }

      let polled = client.eventsSince(cursor);
      if (polled.cursor < cursor) {
        // SimClient cleared its retained event log even though tick >= lastTick.
        clearWindow();
        lastTick = tick;
        lastObserver = observer;
        cursor = 0;
        polled = client.eventsSince(0);
      }
      cursor = polled.cursor;

      if (lastTick === -1) {
        lastTick = tick;
        lastObserver = observer;
      } else if (tick > lastTick) {
        const delta = tick - lastTick;
        if (delta >= BURST_WINDOW_TICKS) {
          clearWindow();
        } else {
          for (let step = 1; step <= delta; step++) {
            const slot = slotOf(lastTick + step);
            for (let c = 0; c < buckets.length; c++) {
              const ring = buckets[c];
              if (ring === undefined) {
                continue;
              }
              const expired = ring[slot] ?? 0;
              if (expired !== 0) {
                ring[slot] = 0;
                const remaining = (totals[c] ?? 0) - expired;
                totals[c] = remaining > 0 ? remaining : 0;
              }
            }
          }
        }
        lastTick = tick;
      }

      const writeSlot = slotOf(tick);
      for (const ev of polled.events) {
        if (ev.type !== LogisticsBurstConsumedEvent.type || !isBurstPayload(ev.payload)) {
          continue;
        }
        const { faction, cargo, amount } = ev.payload;
        if (
          faction !== observer ||
          !Number.isInteger(cargo) ||
          cargo < 0 ||
          !Number.isFinite(amount) ||
          amount <= 0
        ) {
          continue;
        }
        ensureCargoCount(cargo + 1);
        const ring = buckets[cargo];
        if (ring !== undefined) {
          ring[writeSlot] = (ring[writeSlot] ?? 0) + amount;
          totals[cargo] = (totals[cargo] ?? 0) + amount;
        }
      }

      return recomputeRates();
    },

    rates(): readonly number[] {
      return cachedRates;
    },

    reset(): void {
      clearWindow();
      lastTick = -1;
      lastObserver = -1;
      cursor = 0;
      recomputeRates();
    },
  };
}
