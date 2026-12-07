// Squad transit guidance: member info snapshot collection, O(1) component
// reachability & goal snapping, persistent slot assignment/subset preservation,
// and 1D Eikonal geodesic trimmed-median cruise speed pacing (ADR 0054 / ADR 0057).
import type { EntityId } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { FormationGuideIntent } from '../../movement/protocol';
import { effectiveMoveSpeed, Mover, Position } from '../../movement/sim/index';
import {
  clearanceAnchorCell,
  clearanceAnchorCenter,
  snapPassableCell,
} from '../../terrain/rules/index';
import type { SquadsDeps } from './deps';
import {
  computeGeodesicCruiseCap,
  computeGeodesicPacing,
  type FormationMemberInfo,
  type GeodesicSample,
} from './formation';
import type { Squad } from './state';

export const SQUAD_PERIOD = 10;
export const ARRIVE_DIST = 2;
export const STRAY_DIST = 10;

const GUIDE_RELEASE_DIST = 7;
const SQUAD_GOAL_SNAP_RING = 6;
// Formation guide is released when the cruise cap lands within this
// tolerance of the geodesic reference speed.
const GUIDE_RELEASE_CRUISE_TOLERANCE = 1.02;

function resolveSquadGoal(
  terrain: SquadsDeps['terrain'],
  pathing: SquadsDeps['pathing'],
  cls: number,
  goalX: number,
  goalY: number,
  refX: number,
  refY: number,
): { gx: number; gy: number } | null {
  const rx = clearanceAnchorCell(refX);
  const ry = clearanceAnchorCell(refY);
  if (!terrain.inBounds(rx, ry)) {
    return null;
  }
  const cx = Math.floor(goalX);
  const cy = Math.floor(goalY);
  if (!terrain.inBounds(cx, cy)) {
    return null;
  }
  if (terrain.passable(cx, cy, cls)) {
    return pathing.reachable(rx, ry, cx, cy, cls) ? { gx: cx, gy: cy } : null;
  }
  return snapPassableCell(terrain, cls, goalX, goalY, refX, refY, SQUAD_GOAL_SNAP_RING, (sx, sy) =>
    pathing.reachable(rx, ry, sx, sy, cls),
  );
}

export function pickPassableRef(
  terrain: SquadsDeps['terrain'],
  memberInfos: readonly FormationMemberInfo[],
  cls: number,
  c: { x: number; y: number },
): { x: number; y: number } {
  const cx = clearanceAnchorCell(c.x);
  const cy = clearanceAnchorCell(c.y);
  if (terrain.inBounds(cx, cy) && terrain.passable(cx, cy, cls)) {
    return c;
  }
  for (const m of memberInfos) {
    const mx = clearanceAnchorCell(m.x);
    const my = clearanceAnchorCell(m.y);
    if (terrain.inBounds(mx, my) && terrain.passable(mx, my, cls)) {
      return { x: m.x, y: m.y };
    }
  }
  return c;
}

export interface ResolvedSquadGoal {
  gx: number;
  gy: number;
  effX: number;
  effY: number;
}

export function resolveGoalCell(
  terrain: SquadsDeps['terrain'],
  pathing: SquadsDeps['pathing'],
  cls: number,
  goalX: number,
  goalY: number,
  memberInfos: readonly FormationMemberInfo[],
  c: { x: number; y: number },
): ResolvedSquadGoal | null {
  const ref = pickPassableRef(terrain, memberInfos, cls, c);
  const hit = resolveSquadGoal(terrain, pathing, cls, goalX, goalY, ref.x, ref.y);
  if (hit === null) {
    return null;
  }
  const snapped = hit.gx !== Math.floor(goalX) || hit.gy !== Math.floor(goalY);
  return {
    gx: hit.gx,
    gy: hit.gy,
    effX: snapped ? clearanceAnchorCenter(hit.gx) : goalX,
    effY: snapped ? clearanceAnchorCenter(hit.gy) : goalY,
  };
}

// Member-weighted centroid of per-class resolved (snapped) goal coordinates so
// arrival and waypoint handoff checks match the true reachable anchor rather
// than an unwalkable raw click coordinate.
export function effectiveGoalCenter(
  groups: readonly MoveClassGroup[],
  resolvedByCls: ReadonlyMap<number, ResolvedSquadGoal>,
  fallbackX: number,
  fallbackY: number,
): { x: number; y: number } {
  let sx = 0;
  let sy = 0;
  let totalWeight = 0;
  for (const g of groups) {
    const res = resolvedByCls.get(g.cls);
    if (res === undefined) {
      continue;
    }
    const w = Math.max(1, g.members.length);
    sx += res.effX * w;
    sy += res.effY * w;
    totalWeight += w;
  }
  if (totalWeight <= 0) {
    return { x: fallbackX, y: fallbackY };
  }
  return { x: sx / totalWeight, y: sy / totalWeight };
}

export function resolveEffectiveGoalCenter(
  terrain: SquadsDeps['terrain'],
  pathing: SquadsDeps['pathing'],
  groups: readonly MoveClassGroup[],
  goalX: number,
  goalY: number,
): { x: number; y: number } {
  const resolved = new Map<number, ResolvedSquadGoal>();
  for (const g of groups) {
    const hit = resolveGoalCell(terrain, pathing, g.cls, goalX, goalY, g.members, g.c);
    if (hit !== null) {
      resolved.set(g.cls, hit);
    }
  }
  return effectiveGoalCenter(groups, resolved, goalX, goalY);
}

export function collectMemberInfos(
  ctx: SystemContext,
  deps: SquadsDeps,
  ids: readonly EntityId[],
): FormationMemberInfo[] {
  const pos = ctx.read(Position);
  const mover = ctx.read(Mover);
  const out: FormationMemberInfo[] = [];
  for (const id of ids) {
    const h = ctx.handleOf(id);
    if (h === null) {
      continue;
    }
    const radius = mover.radius[id] ?? 0;
    const baseSpeed = mover.speed[id] ?? 0;
    out.push({
      handle: Number(h),
      id,
      x: pos.x[id] ?? 0,
      y: pos.y[id] ?? 0,
      radius,
      speed: effectiveMoveSpeed(ctx, id, baseSpeed),
      cls: mover.cls[id] ?? 0,
      range: deps.combat.weaponRange(ctx, id),
    });
  }
  return out;
}

export function releaseGuideIfActive(ctx: SystemContext, squad: Squad): void {
  delete squad.cruiseSpeed;
  if (squad.guideActive === true) {
    if (squad.members.length > 0) {
      ctx.emit(FormationGuideIntent, {
        units: [...squad.members],
        active: false,
      });
    }
    delete squad.guideActive;
  }
}

export function acquireProbe(
  terrain: SquadsDeps['terrain'],
  pathing: SquadsDeps['pathing'],
  cls: number,
  goalX: number,
  goalY: number,
  refX: number,
  refY: number,
): AcquiredProbe | null {
  const resolved = resolveSquadGoal(terrain, pathing, cls, goalX, goalY, refX, refY);
  if (resolved === null) {
    return null;
  }
  const probe = pathing.acquireGoal(resolved.gx, resolved.gy, cls);
  const rx = clearanceAnchorCell(refX);
  const ry = clearanceAnchorCell(refY);
  if (pathing.directionAt(probe, rx, ry) !== null) {
    return { goalId: probe, gx: resolved.gx, gy: resolved.gy };
  }
  pathing.releaseGoal(probe);
  return null;
}

export interface MoveClassGroup {
  cls: number;
  members: FormationMemberInfo[];
  c: { x: number; y: number };
}

export interface AcquiredProbe {
  goalId: number;
  gx: number;
  gy: number;
}

// Partition squad members by movement class (ascending cls order for determinism)
// with per-class centroid.
export function groupByMoveClass(members: readonly FormationMemberInfo[]): MoveClassGroup[] {
  const byCls = new Map<number, FormationMemberInfo[]>();
  for (const m of members) {
    const list = byCls.get(m.cls);
    if (list === undefined) {
      byCls.set(m.cls, [m]);
    } else {
      list.push(m);
    }
  }
  const classes = [...byCls.keys()].sort((a, b) => a - b);
  return classes.map((cls) => {
    const group = byCls.get(cls) ?? [];
    let sx = 0;
    let sy = 0;
    for (const m of group) {
      sx += m.x;
      sy += m.y;
    }
    const n = Math.max(1, group.length);
    return {
      cls,
      members: group,
      c: { x: sx / n, y: sy / n },
    };
  });
}

// Acquire one probe GoalField per movement class group; caller must always
// release every probe in `finally` via `releaseClassProbes`.
export function acquireClassProbes(
  terrain: SquadsDeps['terrain'],
  pathing: SquadsDeps['pathing'],
  groups: readonly MoveClassGroup[],
  goalX: number,
  goalY: number,
): Map<number, AcquiredProbe> {
  const probes = new Map<number, AcquiredProbe>();
  for (const g of groups) {
    const ref = pickPassableRef(terrain, g.members, g.cls, g.c);
    const probe = acquireProbe(terrain, pathing, g.cls, goalX, goalY, ref.x, ref.y);
    if (probe !== null) {
      probes.set(g.cls, probe);
    }
  }
  return probes;
}

export function releaseClassProbes(
  pathing: SquadsDeps['pathing'],
  probes: ReadonlyMap<number, AcquiredProbe>,
): void {
  for (const probe of probes.values()) {
    pathing.releaseGoal(probe.goalId);
  }
}

export function emitTransitGuide(
  ctx: SystemContext,
  deps: SquadsDeps,
  squad: Squad,
  memberInfos: readonly FormationMemberInfo[],
  c: { x: number; y: number },
  goalX: number,
  goalY: number,
): void {
  if (
    (squad.phase !== 'moving' && squad.phase !== 'returning') ||
    memberInfos.length < 2 ||
    squad.slots === undefined
  ) {
    releaseGuideIfActive(ctx, squad);
    return;
  }

  const groups = groupByMoveClass(memberInfos);
  const probes =
    groups.length === 1
      ? (() => {
          const g = groups[0];
          const map = new Map<number, AcquiredProbe>();
          if (g !== undefined) {
            const ref = pickPassableRef(deps.terrain, memberInfos, g.cls, c);
            const p = acquireProbe(deps.terrain, deps.pathing, g.cls, goalX, goalY, ref.x, ref.y);
            if (p !== null) {
              map.set(g.cls, p);
            }
          }
          return map;
        })()
      : acquireClassProbes(deps.terrain, deps.pathing, groups, goalX, goalY);
  if (probes.size === 0) {
    releaseGuideIfActive(ctx, squad);
    return;
  }

  try {
    const fwdByHandle = new Map<number, number>();
    for (const s of squad.slots) {
      fwdByHandle.set(s.handle, s.fwd);
    }
    const cappedUnits: number[] = [];
    const cappedMaxSpeeds: number[] = [];
    const uncappedUnits: number[] = [];
    let minCruise = Infinity;
    for (const g of groups) {
      const probe = probes.get(g.cls);
      if (probe === undefined || g.members.length < 2) {
        for (const m of g.members) {
          uncappedUnits.push(m.handle);
        }
        continue;
      }
      const distByHandle = new Map<number, number | null>();
      const samples: GeodesicSample[] = [];
      for (const m of g.members) {
        const d = deps.pathing.distanceAt(probe.goalId, m.x, m.y);
        distByHandle.set(m.handle, d);
        if (d !== null) {
          samples.push({
            handle: m.handle,
            dist: d,
            fwd: fwdByHandle.get(m.handle) ?? 0,
            speed: m.speed,
          });
        }
      }
      // Pace each movement class on its own Eikonal field so air straight-line
      // distances and ground detoured distances never mix in one 1D median.
      const pacing = computeGeodesicPacing(samples, STRAY_DIST);
      if (
        pacing === null ||
        (pacing.sRef <= GUIDE_RELEASE_DIST &&
          pacing.vMax <= pacing.vCruise * GUIDE_RELEASE_CRUISE_TOLERANCE)
      ) {
        for (const m of g.members) {
          uncappedUnits.push(m.handle);
        }
        continue;
      }
      if (pacing.vCruise < minCruise) {
        minCruise = pacing.vCruise;
      }
      for (const m of g.members) {
        cappedUnits.push(m.handle);
        cappedMaxSpeeds.push(
          computeGeodesicCruiseCap(
            m.speed,
            distByHandle.get(m.handle) ?? null,
            fwdByHandle.get(m.handle) ?? 0,
            pacing,
            STRAY_DIST,
          ),
        );
      }
    }
    if (cappedUnits.length === 0) {
      releaseGuideIfActive(ctx, squad);
      return;
    }
    if (uncappedUnits.length > 0 && squad.guideActive === true) {
      ctx.emit(FormationGuideIntent, {
        units: uncappedUnits,
        active: false,
      });
    }
    ctx.emit(FormationGuideIntent, {
      units: cappedUnits,
      active: true,
      maxSpeeds: cappedMaxSpeeds,
    });
    squad.guideActive = true;
    if (Number.isFinite(minCruise)) {
      squad.cruiseSpeed = minCruise;
    }
  } finally {
    releaseClassProbes(deps.pathing, probes);
  }
}
