// Target snapping & per-class move grouping helpers (movement/sim internal).
import type { ReadonlyNumberArray } from '../../../kernel/index';
import type { PathingApi } from '../../pathing/sim/index';
import { clearanceAnchorCell, snapPassableCell } from '../../terrain/rules/index';
import type { TerrainApi } from '../../terrain/sim/index';

const INTENT_SNAP_RING = 32;
export const COMMAND_SNAP_RING = 3;

export interface MoveGroup {
  cls: number;
  ids: number[];
}

function snapReachable(
  terrain: TerrainApi,
  pathing: PathingApi,
  pos: { x: ReadonlyNumberArray; y: ReadonlyNumberArray },
  cls: number,
  ids: readonly number[],
  x: number,
  y: number,
  maxRing: number,
): { x: number; y: number } | null {
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i] as number;
    sx += pos.x[id] ?? 0;
    sy += pos.y[id] ?? 0;
  }
  const n = Math.max(1, ids.length);
  const gcx = sx / n;
  const gcy = sy / n;
  const snapped = snapPassableCell(
    terrain,
    cls,
    x,
    y,
    gcx,
    gcy,
    maxRing,
    (tx, ty) =>
      ids.some((id) =>
        pathing.reachable(
          clearanceAnchorCell(pos.x[id] ?? 0),
          clearanceAnchorCell(pos.y[id] ?? 0),
          tx,
          ty,
          cls,
        ),
      ),
    COMMAND_SNAP_RING,
  );
  return snapped !== null ? { x: snapped.gx, y: snapped.gy } : null;
}

export function resolveMoveTarget(
  terrain: TerrainApi,
  pathing: PathingApi,
  pos: { x: ReadonlyNumberArray; y: ReadonlyNumberArray },
  cls: number,
  ids: readonly number[],
  x: number,
  y: number,
  maxSnapRing: number,
): { x: number; y: number } | null {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  if (terrain.passable(cx, cy, cls)) {
    return { x: cx, y: cy };
  }
  return maxSnapRing > 0
    ? snapReachable(terrain, pathing, pos, cls, ids, cx, cy, maxSnapRing)
    : null;
}

export function groupByClass(
  ids: readonly number[],
  mover: { cls: ReadonlyNumberArray },
): MoveGroup[] {
  const groups: MoveGroup[] = [];
  const byCls = new Map<number, MoveGroup>();
  for (const id of ids) {
    const cls = mover.cls[id] ?? 0;
    let group = byCls.get(cls);
    if (group === undefined) {
      group = { cls, ids: [] };
      byCls.set(cls, group);
      groups.push(group);
    }
    group.ids.push(id);
  }
  return groups;
}

export function resolveIntentGroups(
  terrain: TerrainApi,
  pathing: PathingApi,
  pos: { x: ReadonlyNumberArray; y: ReadonlyNumberArray },
  mover: { cls: ReadonlyNumberArray },
  ids: readonly number[],
  px: number,
  py: number,
): { group: MoveGroup; targetCell: { x: number; y: number } }[] {
  const resolved: { group: MoveGroup; targetCell: { x: number; y: number } }[] = [];
  for (const group of groupByClass(ids, mover)) {
    const targetCell = resolveMoveTarget(
      terrain,
      pathing,
      pos,
      group.cls,
      group.ids,
      px,
      py,
      INTENT_SNAP_RING,
    );
    if (targetCell !== null) {
      resolved.push({ group, targetCell });
    }
  }
  return resolved;
}
