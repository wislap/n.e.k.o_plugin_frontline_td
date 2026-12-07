// Squad transit guidance: member info snapshot collection, O(1) component
// reachability checks with Heavy->Standard fallback, persistent slot
// assignment/subset preservation, and 1D Eikonal geodesic trimmed-median
// cruise speed pacing (ADR 0054 / ADR 0057).
import type { EntityId } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { FormationGuideIntent } from '../../movement/protocol';
import { effectiveMoveSpeed, Mover, Position } from '../../movement/sim/index';
import {
  CLEARANCE_HEAVY,
  CLEARANCE_STANDARD,
  HEAVY_COVER_OFFSETS,
  clearanceAnchorCell,
  clearanceAnchorCenter,
  clearanceTierForRadius,
  spiralOffsets,
  type ClearanceTier,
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
// Slot score: squared snap-ring distance dominates, anchor-facing distance
// breaks ties (scaled up so any ring step outweighs facing).
const SLOT_SCORE_CELL_WEIGHT = 1024;
// Formation guide is released when the cruise cap lands within this
// tolerance of the geodesic reference speed.
const GUIDE_RELEASE_CRUISE_TOLERANCE = 1.02;

function resolveSquadGoalAtTier(
  terrain: SquadsDeps['terrain'],
  pathing: SquadsDeps['pathing'],
  cls: number,
  tier: ClearanceTier,
  goalX: number,
  goalY: number,
  refX: number,
  refY: number,
): { gx: number; gy: number } | null {
  const rx = clearanceAnchorCell(refX, tier);
  const ry = clearanceAnchorCell(refY, tier);
  if (!terrain.inBounds(rx, ry)) {
    return null;
  }
  const cx = Math.floor(goalX);
  const cy = Math.floor(goalY);
  if (!terrain.inBounds(cx, cy)) {
    return null;
  }
  if (tier === CLEARANCE_STANDARD) {
    if (terrain.passable(cx, cy, cls, CLEARANCE_STANDARD)) {
      return pathing.reachable(rx, ry, cx, cy, cls, CLEARANCE_STANDARD) ? { gx: cx, gy: cy } : null;
    }
  } else {
    let hasPassableCover = false;
    for (const [ox, oy] of HEAVY_COVER_OFFSETS) {
      const ax = cx - ox;
      const ay = cy - oy;
      if (terrain.passable(ax, ay, cls, CLEARANCE_HEAVY)) {
        hasPassableCover = true;
        if (pathing.reachable(rx, ry, ax, ay, cls, CLEARANCE_HEAVY)) {
          return { gx: ax, gy: ay };
        }
      }
    }
    if (hasPassableCover) {
      return null;
    }
  }
  let bestScore = Infinity;
  let bestX = -1;
  let bestY = -1;
  for (const [dx, dy] of spiralOffsets(cx, cy, terrain.width, terrain.height)) {
    const ring = Math.max(Math.abs(dx), Math.abs(dy));
    if (ring > SQUAD_GOAL_SNAP_RING) {
      break;
    }
    const sx = cx + dx;
    const sy = cy + dy;
    if (!terrain.passable(sx, sy, cls, tier) || !pathing.reachable(rx, ry, sx, sy, cls, tier)) {
      continue;
    }
    const ccx = clearanceAnchorCenter(sx, tier);
    const ccy = clearanceAnchorCenter(sy, tier);
    const faceDistSq = (ccx - refX) * (ccx - refX) + (ccy - refY) * (ccy - refY);
    const score = (dx * dx + dy * dy) * SLOT_SCORE_CELL_WEIGHT + faceDistSq;
    if (score < bestScore) {
      bestScore = score;
      bestX = sx;
      bestY = sy;
    }
  }
  return bestX >= 0 ? { gx: bestX, gy: bestY } : null;
}

export function pickPassableRef(
  terrain: SquadsDeps['terrain'],
  memberInfos: readonly FormationMemberInfo[],
  cls: number,
  tier: ClearanceTier,
  c: { x: number; y: number },
): { x: number; y: number } {
  const cx = clearanceAnchorCell(c.x, tier);
  const cy = clearanceAnchorCell(c.y, tier);
  if (terrain.inBounds(cx, cy) && terrain.passable(cx, cy, cls, tier)) {
    return c;
  }
  for (const m of memberInfos) {
    const mx = clearanceAnchorCell(m.x, tier);
    const my = clearanceAnchorCell(m.y, tier);
    if (terrain.inBounds(mx, my) && terrain.passable(mx, my, cls, tier)) {
      return { x: m.x, y: m.y };
    }
  }
  return c;
}

export function squadGoalTier(members: readonly FormationMemberInfo[]): ClearanceTier {
  return members.some((m) => m.tier === CLEARANCE_HEAVY) ? CLEARANCE_HEAVY : CLEARANCE_STANDARD;
}

export function resolveGoalCellWithFallback(
  terrain: SquadsDeps['terrain'],
  pathing: SquadsDeps['pathing'],
  cls: number,
  preferredTier: ClearanceTier,
  goalX: number,
  goalY: number,
  memberInfos: readonly FormationMemberInfo[],
  c: { x: number; y: number },
): { gx: number; gy: number; tier: ClearanceTier } | null {
  const attempts = preferredTier === CLEARANCE_HEAVY ? 2 : 1;
  for (let i = 0; i < attempts; i++) {
    const tier = i === 0 ? preferredTier : CLEARANCE_STANDARD;
    const ref = pickPassableRef(terrain, memberInfos, cls, tier, c);
    const hit = resolveSquadGoalAtTier(terrain, pathing, cls, tier, goalX, goalY, ref.x, ref.y);
    if (hit !== null) {
      return { gx: hit.gx, gy: hit.gy, tier };
    }
  }
  return null;
}

export function isGoalReachableWithFallback(
  terrain: SquadsDeps['terrain'],
  pathing: SquadsDeps['pathing'],
  cls: number,
  preferredTier: ClearanceTier,
  goalX: number,
  goalY: number,
  memberInfos: readonly FormationMemberInfo[],
  c: { x: number; y: number },
): boolean {
  return (
    resolveGoalCellWithFallback(
      terrain,
      pathing,
      cls,
      preferredTier,
      goalX,
      goalY,
      memberInfos,
      c,
    ) !== null
  );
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
      tier: clearanceTierForRadius(radius),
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

export function acquireProbeWithFallback(
  terrain: SquadsDeps['terrain'],
  pathing: SquadsDeps['pathing'],
  cls: number,
  preferredTier: ClearanceTier,
  goalX: number,
  goalY: number,
  refX: number,
  refY: number,
): { goalId: number; tier: ClearanceTier; gx: number; gy: number } | null {
  const attempts = preferredTier === CLEARANCE_HEAVY ? 2 : 1;
  for (let i = 0; i < attempts; i++) {
    const tier = i === 0 ? preferredTier : CLEARANCE_STANDARD;
    const resolved = resolveSquadGoalAtTier(terrain, pathing, cls, tier, goalX, goalY, refX, refY);
    if (resolved === null) {
      continue;
    }
    const probe = pathing.acquireGoal(resolved.gx, resolved.gy, cls, tier);
    const rx = clearanceAnchorCell(refX, tier);
    const ry = clearanceAnchorCell(refY, tier);
    if (pathing.directionAt(probe, rx, ry) !== null) {
      return { goalId: probe, tier, gx: resolved.gx, gy: resolved.gy };
    }
    pathing.releaseGoal(probe);
  }
  return null;
}

export interface MoveClassGroup {
  cls: number;
  members: FormationMemberInfo[];
  tier: ClearanceTier;
  c: { x: number; y: number };
}

export interface AcquiredProbe {
  goalId: number;
  tier: ClearanceTier;
  gx: number;
  gy: number;
}

// Partition squad members by movement class (ascending cls order for determinism)
// with per-class clearance tier and centroid.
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
      tier: squadGoalTier(group),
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
    const ref = pickPassableRef(terrain, g.members, g.cls, g.tier, g.c);
    const probe = acquireProbeWithFallback(
      terrain,
      pathing,
      g.cls,
      g.tier,
      goalX,
      goalY,
      ref.x,
      ref.y,
    );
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
            const ref = pickPassableRef(deps.terrain, memberInfos, g.cls, g.tier, c);
            const p = acquireProbeWithFallback(
              deps.terrain,
              deps.pathing,
              g.cls,
              g.tier,
              goalX,
              goalY,
              ref.x,
              ref.y,
            );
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

  const stdFallbackByCls = new Map<number, number>();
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
        let d = deps.pathing.distanceAt(probe.goalId, m.x, m.y);
        if (d === null && probe.tier === CLEARANCE_HEAVY && m.tier === CLEARANCE_STANDARD) {
          let fb = stdFallbackByCls.get(m.cls);
          if (fb === undefined) {
            fb = deps.pathing.acquireGoal(probe.gx, probe.gy, m.cls, CLEARANCE_STANDARD);
            stdFallbackByCls.set(m.cls, fb);
          }
          d = deps.pathing.distanceAt(fb, m.x, m.y);
        }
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
      ctx.emit(FormationGuideIntent, { units: uncappedUnits, active: false });
    }
    ctx.emit(FormationGuideIntent, {
      units: cappedUnits,
      maxSpeeds: cappedMaxSpeeds,
      active: true,
    });
    squad.guideActive = true;
    squad.cruiseSpeed = minCruise;
  } finally {
    for (const fb of stdFallbackByCls.values()) {
      deps.pathing.releaseGoal(fb);
    }
    releaseClassProbes(deps.pathing, probes);
  }
}
