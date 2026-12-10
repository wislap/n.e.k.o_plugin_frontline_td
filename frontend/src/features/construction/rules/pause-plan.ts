// Pure pause-planning footprint and cancellation queries (ADR 0069).
// Shared across construction render (GhostPreview) and UI without render -> ui imports.
import type { ContentDb } from '../../../content/index';
import { readChannel, rectsOverlap, type Snapshot } from '../../../core/index';
import {
  STATE_BLUEPRINT,
  STATE_OPERATIONAL,
  STATE_SITE,
  STATE_WAITING,
  StructuresChannel,
} from '../protocol';

interface DraftRectLike {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly flushed: boolean;
}

interface IdentifiedDraftRectLike extends DraftRectLike {
  readonly id: number;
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

// Returns the first unflushed draft overlapping (x, y) on the terrain grid.
export function findPausedPlacementAt<T extends DraftRectLike>(
  placements: readonly T[],
  x: number,
  y: number,
): T | null {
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
  placements: readonly IdentifiedDraftRectLike[],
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
    const footprint = {
      x: structures.x[i] ?? 0,
      y: structures.y[i] ?? 0,
      w: kind.footprint.w,
      h: kind.footprint.h,
    };
    const match = placements.find((p) => !p.flushed && rectsOverlap(p, footprint));
    return match?.id ?? null;
  }
  return null;
}
