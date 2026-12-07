// Editable client-side pause command queue (ADR 0073): mirrors pause-plan.ts
// for command-mode move/guard/waypoint orders issued while the simulation is
// paused. Supports live trajectory/formation preview, chronological Ctrl+Z
// undo interleaved with construction drafts, and atomic flush on resume.
import { create } from 'zustand';
import { nextPauseUndoSeq } from '../../../client/pause-undo';
import { registerSessionReset } from '../../../client/session';
import type { SimClient } from '../../../client/sim-client';
import type { Snapshot } from '../../../core/index';
import { readChannel } from '../../../core/index';
import { MAX_UNIT_WAYPOINTS, MoveCommand, MoveOrdersChannel } from '../../movement/protocol';
import { MAX_SQUAD_WAYPOINTS, SquadsChannel, SquadsOrder } from '../protocol';

const MAX_HISTORY = 128;

interface PausedCommandWaypoint {
  readonly kind: 'advance' | 'guard';
  readonly x: number;
  readonly y: number;
  readonly radius?: number;
  readonly facing?: { readonly hx: number; readonly hy: number };
}

export interface PausedSquadCommandPlan {
  readonly squad: number;
  readonly mode: 'replace' | 'append';
  readonly waypoints: readonly PausedCommandWaypoint[];
  readonly queuedAtTick: number;
  readonly flushed: boolean;
  readonly flushedAtTick: number | null;
}

export interface PausedUnitCommandPlan {
  readonly handle: number;
  readonly mode: 'replace' | 'append';
  readonly waypoints: readonly { readonly x: number; readonly y: number }[];
  readonly queuedAtTick: number;
  readonly flushed: boolean;
  readonly flushedAtTick: number | null;
}

interface CommandHistoryEntry {
  readonly seq: number;
  readonly prevSquads: readonly PausedSquadCommandPlan[];
  readonly prevUnits: readonly PausedUnitCommandPlan[];
}

export interface PauseCommandStore {
  readonly revision: number;
  readonly squadPlans: readonly PausedSquadCommandPlan[];
  readonly unitPlans: readonly PausedUnitCommandPlan[];
  readonly history: readonly CommandHistoryEntry[];
  queueOrders(input: {
    readonly snapshot: Snapshot | null;
    readonly squads: readonly number[];
    readonly plainUnits: readonly number[];
    readonly x: number;
    readonly y: number;
    readonly guard: boolean;
    readonly append: boolean;
    readonly facing?: { readonly hx: number; readonly hy: number };
    readonly tick: number;
  }): { readonly applied: boolean; readonly capped: boolean };
  lastHistorySeq(): number;
  undo(): boolean;
  pendingCount(): number;
  flush(client: SimClient): void;
  pruneExecuted(currentTick: number): void;
  reset(): void;
}

function existingSquadCount(snapshot: Snapshot | null, squadId: number): number {
  const squads = readChannel(snapshot, SquadsChannel)?.squads;
  const sq = squads?.find((s) => s.id === squadId);
  if (sq === undefined) {
    return 0;
  }
  const active =
    sq.order.kind === 'idle' || (sq.order.kind === 'guard' && sq.phase === 'holding') ? 0 : 1;
  return active + (sq.waypoints?.length ?? 0);
}

function existingUnitCount(snapshot: Snapshot | null, handle: number): number {
  const orders = readChannel(snapshot, MoveOrdersChannel)?.orders;
  const entry = orders?.find((o) => o.handle === handle);
  if (entry === undefined) {
    return 0;
  }
  return 1 + entry.waypoints.length;
}

function pushHistory(
  history: readonly CommandHistoryEntry[],
  prevSquads: readonly PausedSquadCommandPlan[],
  prevUnits: readonly PausedUnitCommandPlan[],
): readonly CommandHistoryEntry[] {
  const next = [...history, { seq: nextPauseUndoSeq(), prevSquads, prevUnits }];
  return next.length > MAX_HISTORY ? next.slice(next.length - MAX_HISTORY) : next;
}

export const usePauseCommandStore = create<PauseCommandStore>((set, get) => ({
  revision: 0,
  squadPlans: [],
  unitPlans: [],
  history: [],

  queueOrders(input) {
    const { snapshot, squads, plainUnits, x, y, guard, append, facing, tick } = input;
    if (squads.length === 0 && plainUnits.length === 0) {
      return { applied: false, capped: false };
    }
    const wp: PausedCommandWaypoint = guard
      ? { kind: 'guard', x, y, radius: 6, ...(facing !== undefined ? { facing } : {}) }
      : { kind: 'advance', x, y, ...(facing !== undefined ? { facing } : {}) };

    let applied = false;
    let capped = false;
    set((s) => {
      const prevPendingSquads = s.squadPlans.filter((p) => !p.flushed);
      const nextSquads = [...prevPendingSquads];
      const flushedSquads = s.squadPlans.filter((p) => p.flushed);
      const prevPendingUnits = s.unitPlans.filter((p) => !p.flushed);
      const nextUnits = [...prevPendingUnits];
      const flushedUnits = s.unitPlans.filter((p) => p.flushed);
      let changed = false;

      for (const squadId of squads) {
        const idx = nextSquads.findIndex((p) => p.squad === squadId);
        const cur = idx >= 0 ? nextSquads[idx] : undefined;
        if (!append || (cur === undefined && existingSquadCount(snapshot, squadId) === 0)) {
          const replacement: PausedSquadCommandPlan = {
            squad: squadId,
            mode: 'replace',
            waypoints: [wp],
            queuedAtTick: tick,
            flushed: false,
            flushedAtTick: null,
          };
          if (idx >= 0) {
            nextSquads[idx] = replacement;
          } else {
            nextSquads.push(replacement);
          }
          changed = true;
        } else if (cur !== undefined) {
          const baseCount = cur.mode === 'replace' ? 0 : existingSquadCount(snapshot, squadId);
          if (baseCount + cur.waypoints.length >= MAX_SQUAD_WAYPOINTS) {
            capped = true;
            continue;
          }
          nextSquads[idx] = {
            ...cur,
            waypoints: [...cur.waypoints, wp],
          };
          changed = true;
        } else {
          if (existingSquadCount(snapshot, squadId) >= MAX_SQUAD_WAYPOINTS) {
            capped = true;
            continue;
          }
          nextSquads.push({
            squad: squadId,
            mode: 'append',
            waypoints: [wp],
            queuedAtTick: tick,
            flushed: false,
            flushedAtTick: null,
          });
          changed = true;
        }
      }

      for (const handle of plainUnits) {
        const idx = nextUnits.findIndex((p) => p.handle === handle);
        const cur = idx >= 0 ? nextUnits[idx] : undefined;
        if (!append || (cur === undefined && existingUnitCount(snapshot, handle) === 0)) {
          const replacement: PausedUnitCommandPlan = {
            handle,
            mode: 'replace',
            waypoints: [{ x, y }],
            queuedAtTick: tick,
            flushed: false,
            flushedAtTick: null,
          };
          if (idx >= 0) {
            nextUnits[idx] = replacement;
          } else {
            nextUnits.push(replacement);
          }
          changed = true;
        } else if (cur !== undefined) {
          const baseCount = cur.mode === 'replace' ? 0 : existingUnitCount(snapshot, handle);
          if (baseCount + cur.waypoints.length >= MAX_UNIT_WAYPOINTS) {
            capped = true;
            continue;
          }
          nextUnits[idx] = {
            ...cur,
            waypoints: [...cur.waypoints, { x, y }],
          };
          changed = true;
        } else {
          if (existingUnitCount(snapshot, handle) >= MAX_UNIT_WAYPOINTS) {
            capped = true;
            continue;
          }
          nextUnits.push({
            handle,
            mode: 'append',
            waypoints: [{ x, y }],
            queuedAtTick: tick,
            flushed: false,
            flushedAtTick: null,
          });
          changed = true;
        }
      }

      if (!changed) {
        return s;
      }
      applied = true;
      return {
        revision: s.revision + 1,
        squadPlans: [...flushedSquads, ...nextSquads],
        unitPlans: [...flushedUnits, ...nextUnits],
        history: pushHistory(s.history, prevPendingSquads, prevPendingUnits),
      };
    });
    return { applied, capped };
  },

  lastHistorySeq() {
    const h = get().history;
    return h[h.length - 1]?.seq ?? 0;
  },

  undo() {
    const s = get();
    const last = s.history[s.history.length - 1];
    if (last === undefined) {
      return false;
    }
    // Preserve only currently surviving flushed entries; history tracks
    // unflushed drafts exclusively so pruneExecuted() entries never resurrect.
    const flushedSquads = s.squadPlans.filter((p) => p.flushed);
    const flushedUnits = s.unitPlans.filter((p) => p.flushed);
    set({
      revision: s.revision + 1,
      squadPlans: [...flushedSquads, ...last.prevSquads],
      unitPlans: [...flushedUnits, ...last.prevUnits],
      history: s.history.slice(0, -1),
    });
    return true;
  },

  pendingCount() {
    const s = get();
    let total = 0;
    for (const p of s.squadPlans) {
      if (!p.flushed) {
        total += p.waypoints.length;
      }
    }
    const unitGroups = new Set<string>();
    for (const p of s.unitPlans) {
      if (!p.flushed) {
        const sig = `${p.mode}:${p.waypoints.map((w) => `${w.x},${w.y}`).join(';')}`;
        if (!unitGroups.has(sig)) {
          unitGroups.add(sig);
          total += p.waypoints.length;
        }
      }
    }
    return total;
  },

  flush(client) {
    const s = get();
    const pendingSquads = s.squadPlans.filter((p) => !p.flushed);
    const pendingUnits = s.unitPlans.filter((p) => !p.flushed);
    if (pendingSquads.length === 0 && pendingUnits.length === 0) {
      return;
    }
    for (const plan of pendingSquads) {
      for (let i = 0; i < plan.waypoints.length; i++) {
        const wp = plan.waypoints[i];
        if (wp === undefined) {
          continue;
        }
        const isAppend = plan.mode === 'append' || i > 0;
        client.submit({
          type: SquadsOrder.type,
          payload: {
            squad: plan.squad,
            kind: wp.kind,
            x: wp.x,
            y: wp.y,
            ...(wp.radius !== undefined ? { radius: wp.radius } : {}),
            ...(wp.facing !== undefined ? { hx: wp.facing.hx, hy: wp.facing.hy } : {}),
            ...(isAppend ? { append: true } : {}),
          },
        });
      }
    }
    // Group identical loose-unit command plans so a 30-unit box move emits compact batches.
    const unitBatches = new Map<
      string,
      {
        mode: 'replace' | 'append';
        waypoints: readonly { readonly x: number; readonly y: number }[];
        handles: number[];
      }
    >();
    for (const plan of pendingUnits) {
      const key = `${plan.mode}:${plan.waypoints.map((w) => `${w.x},${w.y}`).join(';')}`;
      let batch = unitBatches.get(key);
      if (batch === undefined) {
        batch = { mode: plan.mode, waypoints: plan.waypoints, handles: [] };
        unitBatches.set(key, batch);
      }
      batch.handles.push(plan.handle);
    }
    for (const batch of unitBatches.values()) {
      for (let i = 0; i < batch.waypoints.length; i++) {
        const wp = batch.waypoints[i];
        if (wp === undefined) {
          continue;
        }
        const isAppend = batch.mode === 'append' || i > 0;
        for (let offset = 0; offset < batch.handles.length; offset += 256) {
          client.submit({
            type: MoveCommand.type,
            payload: {
              units: batch.handles.slice(offset, offset + 256),
              x: wp.x,
              y: wp.y,
              ...(isAppend ? { append: true } : {}),
            },
          });
        }
      }
    }
    const flushTick = Number(client.snapshots().latest?.tick ?? 0);
    set({
      revision: s.revision + 1,
      squadPlans: s.squadPlans.map((p) =>
        p.flushed ? p : { ...p, flushed: true, flushedAtTick: Math.max(p.queuedAtTick, flushTick) },
      ),
      unitPlans: s.unitPlans.map((p) =>
        p.flushed ? p : { ...p, flushed: true, flushedAtTick: Math.max(p.queuedAtTick, flushTick) },
      ),
      history: [],
    });
  },

  pruneExecuted(currentTick) {
    const keepSquad = (p: PausedSquadCommandPlan): boolean =>
      !p.flushed || currentTick < (p.flushedAtTick ?? p.queuedAtTick) + 2;
    const keepUnit = (p: PausedUnitCommandPlan): boolean =>
      !p.flushed || currentTick < (p.flushedAtTick ?? p.queuedAtTick) + 2;
    set((s) => {
      if (s.squadPlans.every(keepSquad) && s.unitPlans.every(keepUnit)) {
        return s;
      }
      return {
        revision: s.revision + 1,
        squadPlans: s.squadPlans.filter(keepSquad),
        unitPlans: s.unitPlans.filter(keepUnit),
      };
    });
  },

  reset() {
    set((s) => ({ revision: s.revision + 1, squadPlans: [], unitPlans: [], history: [] }));
  },
}));

registerSessionReset(() => {
  usePauseCommandStore.getState().reset();
});

export function subscribeCommandPlanPruning(client: SimClient): () => void {
  return client.subscribe(() => {
    const latest = client.snapshots().latest;
    if (latest !== null) {
      usePauseCommandStore.getState().pruneExecuted(Number(latest.tick));
    }
  });
}
