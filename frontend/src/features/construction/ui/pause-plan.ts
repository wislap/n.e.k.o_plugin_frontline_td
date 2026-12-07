// Editable client-side planning queue used while the sim is paused (ADR 0069).
// Holds paused placement drafts, cancels, activations, and deactivations until
// resume, supports removal/undo cleanly without mutating sim state, and flushes
// into the worker deterministically in Cancel -> Place -> Activate -> Deactivate
// order just before unpausing.
import { create } from 'zustand';
import { useInspectorStore } from '../../../client/inspector-store';
import { nextPauseUndoSeq } from '../../../client/pause-undo';
import { registerSessionReset } from '../../../client/session';
import type { SimClient } from '../../../client/sim-client';
import type { ContentDb, ResolvedMap } from '../../../content/index';
import { readChannel, type Snapshot } from '../../../core/index';
import {
  ActivateCommand,
  CancelCommand,
  DeactivateCommand,
  PlaceCommand,
  STATE_BLUEPRINT,
  STATE_OPERATIONAL,
  STATE_SITE,
  STATE_WAITING,
  StructuresChannel,
} from '../protocol';
import { evaluatePlacement } from '../rules/index';

export interface TogglePlacementValidation {
  readonly db: ContentDb;
  readonly map: ResolvedMap;
  readonly snapshot: Snapshot;
  readonly isHostile?: ((observer: number, faction: number) => boolean) | undefined;
}

export interface PausedPlacement {
  readonly id: number;
  readonly kindId: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly blueprint: boolean;
  readonly activate: boolean;
  readonly queuedAtTick: number;
  readonly flushedAtTick: number | null;
  readonly flushed: boolean;
}

type PauseActionEntry =
  | { readonly seq: number; readonly kind: 'add_placement'; readonly id: number }
  | {
      readonly seq: number;
      readonly kind: 'toggle_placement_mode';
      readonly id: number;
      readonly prevBlueprint: boolean;
      readonly prevActivate: boolean;
    }
  | {
      readonly seq: number;
      readonly kind: 'patch_handles';
      readonly prevCancels: readonly number[];
      readonly prevActivates: readonly number[];
      readonly prevDeactivates: readonly number[];
    };

export interface PausePlanStore {
  readonly revision: number;
  readonly nextId: number;
  readonly placements: readonly PausedPlacement[];
  readonly cancels: readonly number[];
  readonly activates: readonly number[];
  readonly deactivates: readonly number[];
  readonly history: readonly PauseActionEntry[];
  addPlacement(item: Omit<PausedPlacement, 'id' | 'flushed' | 'flushedAtTick'>): number | null;
  removePlacementAt(gx: number, gy: number): boolean;
  removePlacementById(id: number): boolean;
  togglePlacementMode(id: number, validation?: TogglePlacementValidation): boolean;
  toggleCancel(handle: number): 'added' | 'removed';
  toggleActivate(handle: number): 'added' | 'removed';
  toggleDeactivate(handle: number): 'added' | 'removed';
  queueCancels(handles: readonly number[]): number;
  queueActivates(handles: readonly number[]): number;
  queueDeactivates(handles: readonly number[]): number;
  lastHistorySeq(): number;
  undo(): boolean;
  hasUnflushed(): boolean;
  flush(client: SimClient): void;
  pruneExecuted(currentTick: number): void;
  reset(): void;
}

const MAX_HISTORY = 128;
const COMMAND_BATCH_LIMIT = 256;

function pushHistory(
  history: readonly PauseActionEntry[],
  entry:
    | { readonly kind: 'add_placement'; readonly id: number }
    | {
        readonly kind: 'toggle_placement_mode';
        readonly id: number;
        readonly prevBlueprint: boolean;
        readonly prevActivate: boolean;
      }
    | {
        readonly kind: 'patch_handles';
        readonly prevCancels: readonly number[];
        readonly prevActivates: readonly number[];
        readonly prevDeactivates: readonly number[];
      },
): readonly PauseActionEntry[] {
  const stamped: PauseActionEntry = { ...entry, seq: nextPauseUndoSeq() };
  const next = [...history, stamped];
  return next.length > MAX_HISTORY ? next.slice(next.length - MAX_HISTORY) : next;
}

function rectsOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): boolean {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

function toggleInList(
  list: readonly number[],
  value: number,
): {
  next: readonly number[];
  op: 'added' | 'removed';
} {
  if (list.includes(value)) {
    return { next: list.filter((h) => h !== value), op: 'removed' };
  }
  return { next: [...list, value], op: 'added' };
}

function mergeUnique(
  base: readonly number[],
  added: readonly number[],
): {
  next: readonly number[];
  count: number;
} {
  const seen = new Set(base);
  const out = [...base];
  let count = 0;
  for (const h of added) {
    if (!seen.has(h)) {
      seen.add(h);
      out.push(h);
      count += 1;
    }
  }
  return { next: out, count };
}

// Compute handle set queued for cancellation during pause planning:
// - Pre-completion blueprints/waiting/sites free their cells immediately on
//   resume (excluding buildable capture sites when `db` is supplied).
// - Operational buildings require demolishTicks, so placement-view treats them
//   as `demolishingOwn` (allowing blueprint reservations over them while still
//   blocking direct live placement).
export function freedHandlesForSnapshot(
  snapshot: Snapshot | null,
  observer: number,
  cancels: readonly number[],
  db?: ContentDb,
): ReadonlySet<number> {
  if (snapshot === null || cancels.length === 0) {
    return new Set();
  }
  const structures = readChannel(snapshot, StructuresChannel);
  if (structures === null) {
    return new Set();
  }
  const cancelSet = new Set(cancels);
  const freed = new Set<number>();
  for (let i = 0; i < structures.handles.length; i++) {
    const h = structures.handles[i] ?? 0;
    if (!cancelSet.has(h) || (structures.faction[i] ?? 0) !== observer) {
      continue;
    }
    const state = structures.state[i] ?? 0;
    if (
      state !== STATE_BLUEPRINT &&
      state !== STATE_WAITING &&
      state !== STATE_SITE &&
      state !== STATE_OPERATIONAL
    ) {
      continue;
    }
    if (db !== undefined) {
      const kind = db.structures.byIndex(structures.kind[i] ?? 0);
      if (state === STATE_SITE && kind?.capture !== undefined) {
        continue;
      }
      if (state === STATE_OPERATIONAL && kind?.build === undefined) {
        continue;
      }
    }
    freed.add(h);
  }
  return freed;
}

function clearStaleDraftInspector(placements: readonly PausedPlacement[]): void {
  const inspector = useInspectorStore.getState();
  const hasActiveDraft = (draftId: number): boolean =>
    placements.some((p) => p.id === draftId && !p.flushed);
  if (
    inspector.hovered?.kind === 'paused_placement' &&
    !hasActiveDraft(inspector.hovered.draftId)
  ) {
    inspector.setHovered(null);
  }
  if (inspector.pinned?.kind === 'paused_placement' && !hasActiveDraft(inspector.pinned.draftId)) {
    inspector.unpin();
  }
}

// Returns the first unflushed draft overlapping (x, y) on the terrain grid.
export function findPausedPlacementAt(
  placements: readonly PausedPlacement[],
  x: number,
  y: number,
): PausedPlacement | null {
  for (const p of placements) {
    if (!p.flushed && x >= p.x && x < p.x + p.w && y >= p.y && y < p.y + p.h) {
      return p;
    }
  }
  return null;
}

// Returns the first unflushed draft id overlapping `handle`'s footprint in `snapshot`.
export function findOverlappingDraftIdForHandle(
  snapshot: Snapshot | null,
  db: ContentDb,
  placements: readonly PausedPlacement[],
  handle: number,
): number | null {
  if (snapshot === null || placements.length === 0) {
    return null;
  }
  const structures = readChannel(snapshot, StructuresChannel);
  if (structures === null) {
    return null;
  }
  for (let i = 0; i < structures.handles.length; i++) {
    if ((structures.handles[i] ?? 0) !== handle) {
      continue;
    }
    const kind = db.structures.byIndex(structures.kind[i] ?? 0);
    if (kind === undefined) {
      return null;
    }
    const sx = structures.x[i] ?? 0;
    const sy = structures.y[i] ?? 0;
    const match = placements.find(
      (p) =>
        !p.flushed && rectsOverlap(p.x, p.y, p.w, p.h, sx, sy, kind.footprint.w, kind.footprint.h),
    );
    return match?.id ?? null;
  }
  return null;
}

export const usePausePlanStore = create<PausePlanStore>((set, get) => ({
  revision: 0,
  nextId: 1,
  placements: [],
  cancels: [],
  activates: [],
  deactivates: [],
  history: [],

  addPlacement(item) {
    let createdId: number | null = null;
    set((s) => {
      if (
        s.placements.some((p) => rectsOverlap(p.x, p.y, p.w, p.h, item.x, item.y, item.w, item.h))
      ) {
        return s;
      }
      const id = s.nextId;
      createdId = id;
      return {
        revision: s.revision + 1,
        nextId: id + 1,
        placements: [...s.placements, { ...item, id, flushedAtTick: null, flushed: false }],
        history: pushHistory(s.history, { kind: 'add_placement', id }),
      };
    });
    return createdId;
  },

  removePlacementAt(gx, gy) {
    const target = get().placements.find(
      (p) => !p.flushed && gx >= p.x && gx < p.x + p.w && gy >= p.y && gy < p.y + p.h,
    );
    if (target === undefined) {
      return false;
    }
    return get().removePlacementById(target.id);
  },

  removePlacementById(id) {
    if (!get().placements.some((p) => p.id === id && !p.flushed)) {
      return false;
    }
    set((s) => ({
      revision: s.revision + 1,
      placements: s.placements.filter((p) => !(p.id === id && !p.flushed)),
      history: s.history.filter(
        (e) => !((e.kind === 'add_placement' || e.kind === 'toggle_placement_mode') && e.id === id),
      ),
    }));
    clearStaleDraftInspector(get().placements);
    return true;
  },

  togglePlacementMode(id, validation) {
    let updated = false;
    set((s) => {
      const target = s.placements.find((p) => p.id === id && !p.flushed);
      if (target === undefined) {
        return s;
      }
      updated = true;
      const toDormantBlueprint = !(target.blueprint && !target.activate);
      let nextBlueprint = true;
      let nextActivate = false;
      if (!toDormantBlueprint) {
        let canDirectPlace = false;
        if (validation !== undefined) {
          const kind = validation.db.structures.byId(target.kindId);
          if (kind !== undefined) {
            const observer = validation.snapshot.observer;
            const freedHandles = freedHandlesForSnapshot(
              validation.snapshot,
              observer,
              s.cancels,
              validation.db,
            );
            const otherReservations = s.placements.filter((p) => p.id !== target.id && !p.flushed);
            const isHostile = validation.isHostile;
            const evaluation = evaluatePlacement({
              db: validation.db,
              map: validation.map,
              snapshot: validation.snapshot,
              observer,
              kind,
              x: target.x,
              y: target.y,
              blueprint: false,
              ...(isHostile !== undefined ? { isHostile: (f) => isHostile(observer, f) } : {}),
              extraReservations: otherReservations,
              freedHandles,
            });
            canDirectPlace = evaluation.code === 'ok';
          }
        }
        nextBlueprint = !canDirectPlace;
        nextActivate = !canDirectPlace;
      }
      return {
        revision: s.revision + 1,
        placements: s.placements.map((p) =>
          p.id === id
            ? {
                ...p,
                blueprint: nextBlueprint,
                activate: nextActivate,
              }
            : p,
        ),
        history: pushHistory(s.history, {
          kind: 'toggle_placement_mode',
          id,
          prevBlueprint: target.blueprint,
          prevActivate: target.activate,
        }),
      };
    });
    return updated;
  },

  toggleCancel(handle) {
    let op: 'added' | 'removed' = 'added';
    set((s) => {
      const toggled = toggleInList(s.cancels, handle);
      op = toggled.op;
      return {
        revision: s.revision + 1,
        cancels: toggled.next,
        activates: op === 'added' ? s.activates.filter((h) => h !== handle) : s.activates,
        deactivates: op === 'added' ? s.deactivates.filter((h) => h !== handle) : s.deactivates,
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return op;
  },

  toggleActivate(handle) {
    let op: 'added' | 'removed' = 'added';
    set((s) => {
      const toggled = toggleInList(s.activates, handle);
      op = toggled.op;
      return {
        revision: s.revision + 1,
        activates: toggled.next,
        cancels: op === 'added' ? s.cancels.filter((h) => h !== handle) : s.cancels,
        deactivates: op === 'added' ? s.deactivates.filter((h) => h !== handle) : s.deactivates,
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return op;
  },

  toggleDeactivate(handle) {
    let op: 'added' | 'removed' = 'added';
    set((s) => {
      const toggled = toggleInList(s.deactivates, handle);
      op = toggled.op;
      return {
        revision: s.revision + 1,
        deactivates: toggled.next,
        cancels: op === 'added' ? s.cancels.filter((h) => h !== handle) : s.cancels,
        activates: op === 'added' ? s.activates.filter((h) => h !== handle) : s.activates,
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return op;
  },

  queueCancels(handles) {
    let addedCount = 0;
    set((s) => {
      const merged = mergeUnique(s.cancels, handles);
      if (merged.count === 0) {
        return s;
      }
      addedCount = merged.count;
      const setH = new Set(merged.next);
      return {
        revision: s.revision + 1,
        cancels: merged.next,
        activates: s.activates.filter((h) => !setH.has(h)),
        deactivates: s.deactivates.filter((h) => !setH.has(h)),
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return addedCount;
  },

  queueActivates(handles) {
    let addedCount = 0;
    set((s) => {
      const merged = mergeUnique(s.activates, handles);
      if (merged.count === 0) {
        return s;
      }
      addedCount = merged.count;
      const setH = new Set(merged.next);
      return {
        revision: s.revision + 1,
        activates: merged.next,
        deactivates: s.deactivates.filter((h) => !setH.has(h)),
        cancels: s.cancels.filter((h) => !setH.has(h)),
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return addedCount;
  },

  queueDeactivates(handles) {
    let addedCount = 0;
    set((s) => {
      const merged = mergeUnique(s.deactivates, handles);
      if (merged.count === 0) {
        return s;
      }
      addedCount = merged.count;
      const setH = new Set(merged.next);
      return {
        revision: s.revision + 1,
        deactivates: merged.next,
        activates: s.activates.filter((h) => !setH.has(h)),
        cancels: s.cancels.filter((h) => !setH.has(h)),
        history: pushHistory(s.history, {
          kind: 'patch_handles',
          prevCancels: s.cancels,
          prevActivates: s.activates,
          prevDeactivates: s.deactivates,
        }),
      };
    });
    return addedCount;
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
    const nextHistory = s.history.slice(0, -1);
    switch (last.kind) {
      case 'add_placement': {
        const nextPlacements = s.placements.filter((p) => p.id !== last.id);
        set({
          revision: s.revision + 1,
          placements: nextPlacements,
          history: nextHistory,
        });
        clearStaleDraftInspector(nextPlacements);
        return true;
      }
      case 'toggle_placement_mode':
        set({
          revision: s.revision + 1,
          placements: s.placements.map((p) =>
            p.id === last.id
              ? { ...p, blueprint: last.prevBlueprint, activate: last.prevActivate }
              : p,
          ),
          history: nextHistory,
        });
        return true;
      case 'patch_handles':
        set({
          revision: s.revision + 1,
          cancels: last.prevCancels,
          activates: last.prevActivates,
          deactivates: last.prevDeactivates,
          history: nextHistory,
        });
        return true;
    }
  },

  hasUnflushed() {
    const s = get();
    return (
      s.placements.some((p) => !p.flushed) ||
      s.cancels.length > 0 ||
      s.activates.length > 0 ||
      s.deactivates.length > 0
    );
  },

  flush(client) {
    const s = get();
    const placements = s.placements.filter((p) => !p.flushed);
    if (
      s.cancels.length === 0 &&
      placements.length === 0 &&
      s.activates.length === 0 &&
      s.deactivates.length === 0
    ) {
      return;
    }
    for (let i = 0; i < s.cancels.length; i += COMMAND_BATCH_LIMIT) {
      client.submit({
        type: CancelCommand.type,
        payload: { targets: s.cancels.slice(i, i + COMMAND_BATCH_LIMIT) },
      });
    }
    for (const p of placements) {
      client.submit({
        type: PlaceCommand.type,
        payload: {
          kind: p.kindId,
          x: p.x,
          y: p.y,
          blueprint: p.blueprint,
          ...(p.blueprint && p.activate ? { activate: true } : {}),
        },
      });
    }
    for (let i = 0; i < s.activates.length; i += COMMAND_BATCH_LIMIT) {
      client.submit({
        type: ActivateCommand.type,
        payload: { blueprints: s.activates.slice(i, i + COMMAND_BATCH_LIMIT) },
      });
    }
    for (let i = 0; i < s.deactivates.length; i += COMMAND_BATCH_LIMIT) {
      client.submit({
        type: DeactivateCommand.type,
        payload: { blueprints: s.deactivates.slice(i, i + COMMAND_BATCH_LIMIT) },
      });
    }
    const flushTick = Number(client.snapshots().latest?.tick ?? 0);
    const nextPlacements = s.placements.map((p) =>
      p.flushed
        ? p
        : {
            ...p,
            flushed: true,
            flushedAtTick: Math.max(p.queuedAtTick, flushTick),
          },
    );
    set({
      revision: s.revision + 1,
      placements: nextPlacements,
      cancels: [],
      activates: [],
      deactivates: [],
      history: [],
    });
    clearStaleDraftInspector(nextPlacements);
  },

  pruneExecuted(currentTick) {
    // QueuedController pops commands on tick K + 1 and schedules them for
    // tick K + 2, so wait until K + 2 before pruning flushed drafts.
    const shouldKeep = (p: PausedPlacement): boolean =>
      !p.flushed || currentTick < (p.flushedAtTick ?? p.queuedAtTick) + 2;
    set((s) => {
      if (s.placements.length === 0 || s.placements.every(shouldKeep)) {
        return s;
      }
      return {
        revision: s.revision + 1,
        placements: s.placements.filter(shouldKeep),
      };
    });
  },

  reset() {
    set((s) => ({
      revision: s.revision + 1,
      nextId: 1,
      placements: [],
      cancels: [],
      activates: [],
      deactivates: [],
      history: [],
    }));
    clearStaleDraftInspector([]);
  },
}));

registerSessionReset(() => {
  usePausePlanStore.getState().reset();
});
