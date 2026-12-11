// Editable client-side pause command queue (ADR 0073): lives in the shared
// client shell so both CommandOrderLayer and HUD/intent handlers read one store
// without render -> ui imports; movement/squads protocol limits and command
// flushing are wired via `configurePauseCommandAdapter`.
import { create } from 'zustand';
import type { Snapshot } from '../core/index';
import { nextPauseUndoSeq } from './pause-undo';
import { registerSessionReset } from './session';
import type { SimClient } from './sim-client';

const MAX_HISTORY = 128;
const DEFAULT_MAX_WAYPOINTS = 8;

interface PausedCommandWaypoint {
  readonly kind: 'advance' | 'guard';
  readonly x: number;
  readonly y: number;
  readonly radius?: number;
  readonly facing?: { readonly hx: number; readonly hy: number };
}

interface PausedSquadCommandPlan {
  readonly squad: number;
  readonly mode: 'replace' | 'append';
  readonly waypoints: readonly PausedCommandWaypoint[];
  readonly queuedAtTick: number;
  readonly flushed: boolean;
  readonly flushedAtTick: number | null;
}

interface PausedUnitCommandPlan {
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

interface PauseCommandStore {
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

interface PauseCommandAdapter {
  readonly maxSquadWaypoints: number;
  readonly maxUnitWaypoints: number;
  existingSquadCount(snapshot: Snapshot | null, squadId: number): number;
  existingUnitCount(snapshot: Snapshot | null, handle: number): number;
  submitFlushCommands(
    client: SimClient,
    pendingSquads: readonly PausedSquadCommandPlan[],
    pendingUnits: readonly PausedUnitCommandPlan[],
  ): void;
}

let pauseCommandAdapter: PauseCommandAdapter | null = null;

export function configurePauseCommandAdapter(adapter: PauseCommandAdapter | null): void {
  pauseCommandAdapter = adapter;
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
    const maxSquadWaypoints = pauseCommandAdapter?.maxSquadWaypoints ?? DEFAULT_MAX_WAYPOINTS;
    const maxUnitWaypoints = pauseCommandAdapter?.maxUnitWaypoints ?? DEFAULT_MAX_WAYPOINTS;
    const existingSquadCount = (squadId: number): number =>
      pauseCommandAdapter?.existingSquadCount(snapshot, squadId) ?? 0;
    const existingUnitCount = (handle: number): number =>
      pauseCommandAdapter?.existingUnitCount(snapshot, handle) ?? 0;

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
        if (!append || (cur === undefined && existingSquadCount(squadId) === 0)) {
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
          const baseCount = cur.mode === 'replace' ? 0 : existingSquadCount(squadId);
          if (baseCount + cur.waypoints.length >= maxSquadWaypoints) {
            capped = true;
            continue;
          }
          nextSquads[idx] = {
            ...cur,
            waypoints: [...cur.waypoints, wp],
          };
          changed = true;
        } else {
          if (existingSquadCount(squadId) >= maxSquadWaypoints) {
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
        if (!append || (cur === undefined && existingUnitCount(handle) === 0)) {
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
          const baseCount = cur.mode === 'replace' ? 0 : existingUnitCount(handle);
          if (baseCount + cur.waypoints.length >= maxUnitWaypoints) {
            capped = true;
            continue;
          }
          nextUnits[idx] = {
            ...cur,
            waypoints: [...cur.waypoints, { x, y }],
          };
          changed = true;
        } else {
          if (existingUnitCount(handle) >= maxUnitWaypoints) {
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
    if (pauseCommandAdapter === null) {
      throw new Error('PauseCommandStore.flush requires configurePauseCommandAdapter');
    }
    pauseCommandAdapter.submitFlushCommands(client, pendingSquads, pendingUnits);
    // Clear undo `history` on flush so post-resume `undo()` cannot revert orders
    // already posted to the sim worker, while keeping `flushed: true` overlays alive
    // until `flushedAtTick + 2` (`QueuedController` pops at K+1 and applies at K+2).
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
