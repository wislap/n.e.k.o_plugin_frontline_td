// Per-unit queued follow-up waypoints for loose (non-squad) units (ADR 0073).
// Keyed by numeric EntityHandle (never raw recycled EntityId); sparse map so
// single-point moves and idle units allocate zero memory.
import type { Serializable } from '../../../core/index';
import { MAX_UNIT_WAYPOINTS } from '../protocol';

export interface QueuedWaypoint {
  readonly x: number;
  readonly y: number;
}

export class MoveWaypointQueue {
  private readonly queues = new Map<number, QueuedWaypoint[]>();

  get(handle: number): readonly QueuedWaypoint[] | undefined {
    return this.queues.get(handle);
  }

  has(handle: number): boolean {
    const q = this.queues.get(handle);
    return q !== undefined && q.length > 0;
  }

  get size(): number {
    return this.queues.size;
  }

  append(handle: number, x: number, y: number): boolean {
    const existing = this.queues.get(handle);
    if (existing !== undefined) {
      if (existing.length >= MAX_UNIT_WAYPOINTS - 1) {
        return false;
      }
      existing.push({ x, y });
      return true;
    }
    this.queues.set(handle, [{ x, y }]);
    return true;
  }

  shift(handle: number): QueuedWaypoint | undefined {
    const existing = this.queues.get(handle);
    if (existing === undefined) {
      return undefined;
    }
    const next = existing.shift();
    if (existing.length === 0) {
      this.queues.delete(handle);
    }
    return next;
  }

  clear(handle: number): void {
    this.queues.delete(handle);
  }

  clearAll(): void {
    this.queues.clear();
  }

  save(): Serializable {
    const out: { handle: number; waypoints: { x: number; y: number }[] }[] = [];
    for (const [handle, list] of this.queues) {
      if (list.length > 0) {
        out.push({ handle, waypoints: list.map((w) => ({ x: w.x, y: w.y })) });
      }
    }
    out.sort((a, b) => a.handle - b.handle);
    return out;
  }

  load(data: Serializable | undefined): void {
    this.queues.clear();
    if (!Array.isArray(data)) {
      return;
    }
    for (const entry of data as { handle: number; waypoints: { x: number; y: number }[] }[]) {
      if (
        typeof entry.handle === 'number' &&
        Array.isArray(entry.waypoints) &&
        entry.waypoints.length > 0
      ) {
        this.queues.set(
          entry.handle,
          entry.waypoints.slice(0, MAX_UNIT_WAYPOINTS - 1).map((w) => ({ x: w.x, y: w.y })),
        );
      }
    }
  }
}
