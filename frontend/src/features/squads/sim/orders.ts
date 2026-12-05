// Per-squad orders update (called on the squad's stagger slot):
// resupply, gather launch, engage split, advance arrival and
// blocked-route retargeting, guard return, persistent role formations,
// 1D geodesic cruise pacing, and stray recovery.
import { distance } from '../../../core/index';
import type { EntityHandle, EntityId, FactionId } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { MoveIntent } from '../../movement/protocol';
import { Position } from '../../movement/sim/index';
import { CLEARANCE_HEAVY, CLEARANCE_STANDARD } from '../../terrain/rules/index';
import { SquadsLaunched } from '../protocol';
import type { SquadsDeps } from './deps';
import { tryEngageHostile } from './engage';
import { meanEnergyBp } from './energy';
import type { FormationMemberInfo } from './formation';
import { nearestCovered, retargetStructure } from './routing';
import type { Squad, SquadSlot, SquadsEnv } from './state';
import {
  ARRIVE_DIST,
  SQUAD_PERIOD,
  STRAY_DIST,
  collectMemberInfos,
  emitTransitGuide,
  groupByMoveClass,
  isGoalReachableWithFallback,
  pickPassableRef,
  releaseGuideIfActive,
  type MoveClassGroup,
} from './transit';
import { ensureSquadSlotsAndEmitMove } from './slot-emit';

export { SQUAD_PERIOD };

const RESUPPLY_LEAVE_BP = 3000;
const RESUPPLY_RETURN_BP = 8000;
const RETARGET_PERIOD = 40;
// Lookahead handoff distance for intermediate waypoints so multi-leg routes
// round corners without stopping to reform at each intermediate node (ADR 0073).
const WAYPOINT_PASS_DIST = 3;

function advanceToNextWaypoint(squad: Squad): boolean {
  const next = squad.waypoints?.shift();
  if (next === undefined) {
    return false;
  }
  if (squad.waypoints !== undefined && squad.waypoints.length === 0) {
    delete squad.waypoints;
  }
  squad.order = {
    kind: next.kind,
    x: next.x,
    y: next.y,
    radius: next.kind === 'guard' ? next.radius : 0,
    ...(next.facing !== undefined ? { facing: next.facing } : {}),
  };
  squad.phase = 'moving';
  delete squad.lastGoal;
  delete squad.heading;
  delete squad.slots;
  delete squad.slotBaseline;
  delete squad.retarget;
  delete squad.blocked;
  return true;
}

function centroid(ctx: SystemContext, ids: readonly number[]): { x: number; y: number } {
  const pos = ctx.read(Position);
  let x = 0;
  let y = 0;
  for (const id of ids) {
    x += pos.x[id] ?? 0;
    y += pos.y[id] ?? 0;
  }
  const n = Math.max(1, ids.length);
  return { x: x / n, y: y / n };
}

// Immobilized units stranded outside live resupply coverage cannot recover on
// their own under hard-stop blackout (ADR 0068). Isolating them prevents one
// stranded unit from locking a multi-unit squad in `resupplying` or skewing
// centroid arrival checks while still letting it rejoin if coverage reaches it.
function isStrandedMember(
  ctx: SystemContext,
  deps: SquadsDeps,
  faction: FactionId,
  m: FormationMemberInfo,
): boolean {
  return m.speed <= 0 && !deps.logistics.resupplyCovered(ctx, faction, m.x, m.y);
}

// One staggered update of a single squad. Emits movement intents only.
export function updateSquad(
  ctx: SystemContext,
  env: SquadsEnv,
  deps: SquadsDeps,
  squad: Squad,
): void {
  const pos = ctx.read(Position);

  // Drop dead members and prune dead slot entries; empty squads are deleted
  // (a gathering squad persists until launch).
  const alive = squad.members.filter((h) => ctx.resolve(h as EntityHandle) !== null);
  if (alive.length !== squad.members.length) {
    squad.members = alive;
    if (squad.slots !== undefined) {
      const aliveSet = new Set(alive);
      squad.slots = squad.slots.filter((s) => aliveSet.has(s.handle));
    }
  }
  if (
    squad.members.length === 0 &&
    !(squad.order.kind === 'gather' && ctx.tick < (squad.order.launchTick ?? 0))
  ) {
    env.squads.delete(squad.id);
    return;
  }
  if (squad.members.length === 0) {
    return;
  }
  const ids = squad.members
    .map((h) => ctx.resolve(h as EntityHandle))
    .filter((id): id is EntityId => id !== null);
  const memberInfos = collectMemberInfos(ctx, deps, ids);
  const squadFaction = squad.faction as FactionId;
  const mobileInfos = memberInfos.filter((m) => !isStrandedMember(ctx, deps, squadFaction, m));
  const activeInfos = mobileInfos.length > 0 ? mobileInfos : memberInfos;
  const activeIds =
    mobileInfos.length > 0 && mobileInfos.length < memberInfos.length
      ? activeInfos.map((m) => m.id)
      : ids;
  const c = centroid(ctx, activeIds);

  // Gather launch is a scheduled order transition: it fires before
  // resupply so a drained squad still launches on time.
  if (squad.order.kind === 'gather' && ctx.tick >= (squad.order.launchTick ?? 0)) {
    const g = squad.order;
    squad.order = {
      kind: 'advance',
      x: g.targetX ?? g.x,
      y: g.targetY ?? g.y,
      radius: 0,
    };
    squad.phase = 'moving';
    delete squad.lastGoal;
    delete squad.heading;
    delete squad.slots;
    delete squad.slotBaseline;
    releaseGuideIfActive(ctx, squad);
    ctx.emit(SquadsLaunched, {
      squad: squad.id,
      faction: squad.faction,
      x: squad.order.x,
      y: squad.order.y,
    });
  }

  // Resupply: squads with batteries retreat to the nearest own
  // covered cell while their mean energy is below the threshold.
  const bp = meanEnergyBp(ctx, activeIds, deps.energyCargo);
  if (bp !== null && squad.phase === 'resupplying' && bp >= RESUPPLY_RETURN_BP) {
    squad.phase = 'returning';
  } else if (bp !== null && bp < RESUPPLY_LEAVE_BP && squad.phase !== 'resupplying') {
    squad.phase = 'resupplying';
  }
  if (squad.phase === 'resupplying') {
    releaseGuideIfActive(ctx, squad);
    // Re-evaluated every update: coverage can appear later, and the nearest
    // covered cell shifts as the squad moves. Evaluate passability &
    // reachability across all movement classes present in the squad so a
    // mixed air+ground squad never picks a ground-impassable or cut-off cell.
    const classGroups = groupByMoveClass(activeInfos);
    const moveClasses = classGroups.map((g) => g.cls);
    const classRefs = classGroups.map((g) => {
      const ref = pickPassableRef(deps.terrain, g.members, g.cls, CLEARANCE_STANDARD, g.c);
      return { cls: g.cls, x: ref.x, y: ref.y };
    });
    const cell = nearestCovered(
      ctx,
      deps,
      squad.faction as FactionId,
      c.x,
      c.y,
      moveClasses,
      classRefs,
    );
    if (cell !== null) {
      squad.resupplyTarget = { x: cell.x, y: cell.y };
      ensureSquadSlotsAndEmitMove(ctx, deps, squad, activeInfos, c, cell.x, cell.y);
    } else {
      delete squad.resupplyTarget;
    }
    return;
  }
  delete squad.resupplyTarget;

  // Gather: sit at the gather point until launchTick (handled above —
  // a just-launched squad falls through to the advance path).
  const order = squad.order;
  if (order.kind === 'gather') {
    if (squad.phase !== 'holding') {
      squad.phase = 'moving';
    }
    if (distance(0, 0, order.x - c.x, order.y - c.y) > ARRIVE_DIST) {
      ensureSquadSlotsAndEmitMove(ctx, deps, squad, activeInfos, c, order.x, order.y);
      emitTransitGuide(ctx, deps, squad, activeInfos, c, order.x, order.y);
    } else {
      squad.phase = 'holding';
      releaseGuideIfActive(ctx, squad);
    }
    return;
  }

  const wasEngaging = squad.phase === 'engaging';
  if (tryEngageHostile(ctx, deps, squad, activeIds, activeInfos, c)) {
    return;
  }

  let movedHandles = new Set<number>();
  const blockedHandles = new Set<number>();

  // Waypoint lookahead promotion: when approaching an intermediate waypoint
  // with follow-up legs queued, hand off smoothly before hitting ARRIVE_DIST.
  if (
    (squad.order.kind === 'advance' || squad.order.kind === 'guard') &&
    (squad.waypoints?.length ?? 0) > 0 &&
    distance(0, 0, squad.order.x - c.x, squad.order.y - c.y) <= WAYPOINT_PASS_DIST
  ) {
    advanceToNextWaypoint(squad);
  }

  const curOrder = squad.order;
  const curGoalX = curOrder.x;
  const curGoalY = curOrder.y;

  // No hostile: advance arrives → guard; guard returns to point.
  if (curOrder.kind === 'advance') {
    if (distance(0, 0, curOrder.x - c.x, curOrder.y - c.y) <= ARRIVE_DIST) {
      squad.order = { kind: 'guard', x: curOrder.x, y: curOrder.y, radius: 6 };
      squad.phase = 'holding';
      delete squad.blocked;
      releaseGuideIfActive(ctx, squad);
      return;
    }
    // Re-check reachability per movement class in O(1) via component
    // connectivity so mixed air+ground squads never miss a walled-off ground
    // member just because an air member leads activeIds.
    const classGroups = groupByMoveClass(activeInfos);
    const reachableGroups: MoveClassGroup[] = [];
    const blockedGroups: MoveClassGroup[] = [];
    for (const g of classGroups) {
      const ok = isGoalReachableWithFallback(
        deps.terrain,
        deps.pathing,
        g.cls,
        g.tier,
        curGoalX,
        curGoalY,
        g.members,
        g.c,
      );
      (ok ? reachableGroups : blockedGroups).push(g);
    }
    if (blockedGroups.length === 0) {
      squad.phase = 'moving';
      delete squad.retarget;
      delete squad.blocked;
      movedHandles = ensureSquadSlotsAndEmitMove(
        ctx,
        deps,
        squad,
        activeInfos,
        c,
        curGoalX,
        curGoalY,
        wasEngaging,
      );
      emitTransitGuide(ctx, deps, squad, activeInfos, c, curGoalX, curGoalY);
    } else if (squad.retarget === undefined || ctx.tick - squad.retarget >= RETARGET_PERIOD) {
      squad.retarget = ctx.tick;
      let next: { x: number; y: number } | null = null;
      for (const g of blockedGroups) {
        const ref = pickPassableRef(deps.terrain, g.members, g.cls, g.tier, g.c);
        next = retargetStructure(
          ctx,
          deps,
          squad.faction as FactionId,
          g.cls,
          ref.x,
          ref.y,
          g.tier,
        );
        if (next === null && g.tier === CLEARANCE_HEAVY) {
          const stdRef = pickPassableRef(deps.terrain, g.members, g.cls, CLEARANCE_STANDARD, g.c);
          next = retargetStructure(
            ctx,
            deps,
            squad.faction as FactionId,
            g.cls,
            stdRef.x,
            stdRef.y,
            CLEARANCE_STANDARD,
          );
        }
        if (next !== null) {
          break;
        }
      }
      if (next !== null) {
        squad.phase = 'moving';
        delete squad.blocked;
        movedHandles = ensureSquadSlotsAndEmitMove(
          ctx,
          deps,
          squad,
          activeInfos,
          c,
          next.x,
          next.y,
          wasEngaging,
        );
        emitTransitGuide(ctx, deps, squad, activeInfos, c, next.x, next.y);
      } else if (reachableGroups.length > 0) {
        const reachMembers = reachableGroups.flatMap((g) => g.members);
        const reachC = centroid(
          ctx,
          reachMembers.map((m) => m.id),
        );
        for (const g of blockedGroups) {
          for (const m of g.members) {
            blockedHandles.add(m.handle);
          }
        }
        squad.phase = 'moving';
        squad.blocked = true;
        movedHandles = ensureSquadSlotsAndEmitMove(
          ctx,
          deps,
          squad,
          reachMembers,
          reachC,
          curGoalX,
          curGoalY,
          wasEngaging,
        );
        emitTransitGuide(ctx, deps, squad, reachMembers, reachC, curGoalX, curGoalY);
      } else {
        squad.phase = 'holding';
        squad.blocked = true;
        delete squad.lastGoal;
        releaseGuideIfActive(ctx, squad);
      }
    } else if (reachableGroups.length > 0) {
      for (const g of blockedGroups) {
        for (const m of g.members) {
          blockedHandles.add(m.handle);
        }
      }
    }
  } else if (curOrder.kind === 'guard') {
    delete squad.blocked;
    const far = activeIds.some(
      (id) =>
        distance(0, 0, (pos.x[id] ?? 0) - curOrder.x, (pos.y[id] ?? 0) - curOrder.y) >
        curOrder.radius,
    );
    if (far || squad.phase === 'returning' || wasEngaging) {
      if (distance(0, 0, curOrder.x - c.x, curOrder.y - c.y) > ARRIVE_DIST) {
        squad.phase = 'moving';
        movedHandles = ensureSquadSlotsAndEmitMove(
          ctx,
          deps,
          squad,
          activeInfos,
          c,
          curOrder.x,
          curOrder.y,
          wasEngaging,
        );
        emitTransitGuide(ctx, deps, squad, activeInfos, c, curOrder.x, curOrder.y);
      } else {
        squad.phase = 'holding';
        releaseGuideIfActive(ctx, squad);
      }
    } else {
      squad.phase = 'holding';
      releaseGuideIfActive(ctx, squad);
    }
  }

  // Strays (>10 cells from the centroid, e.g. reinforcements) get
  // a move to their persistent squad slot. Idle squads and blocked
  // advances with no resolved lastGoal have no recall target, so skip.
  if (curOrder.kind === 'idle') {
    releaseGuideIfActive(ctx, squad);
    return;
  }
  const goalTarget = curOrder.kind === 'guard' ? { x: curOrder.x, y: curOrder.y } : squad.lastGoal;
  if (goalTarget === undefined) {
    return;
  }
  const slotByHandle = new Map<number, SquadSlot>();
  for (const s of squad.slots ?? []) {
    slotByHandle.set(s.handle, s);
  }
  const hasUnassignedStray = activeInfos.some(
    (m) =>
      !movedHandles.has(m.handle) &&
      !blockedHandles.has(m.handle) &&
      distance(0, 0, m.x - c.x, m.y - c.y) > STRAY_DIST &&
      !slotByHandle.has(m.handle),
  );
  if (hasUnassignedStray) {
    const newlyMoved = ensureSquadSlotsAndEmitMove(
      ctx,
      deps,
      squad,
      activeInfos,
      c,
      goalTarget.x,
      goalTarget.y,
    );
    for (const h of newlyMoved) {
      movedHandles.add(h);
    }
    slotByHandle.clear();
    for (const s of squad.slots ?? []) {
      slotByHandle.set(s.handle, s);
    }
  }
  const strays = activeInfos.filter(
    (m) =>
      !movedHandles.has(m.handle) &&
      !blockedHandles.has(m.handle) &&
      distance(0, 0, m.x - c.x, m.y - c.y) > STRAY_DIST,
  );
  if (strays.length > 0) {
    const strayHandles: number[] = [];
    const straySlots: { x: number; y: number }[] = [];
    for (const m of strays) {
      const s = slotByHandle.get(m.handle);
      strayHandles.push(m.handle);
      straySlots.push(
        s !== undefined ? { x: s.destX, y: s.destY } : { x: goalTarget.x, y: goalTarget.y },
      );
    }
    ctx.emit(MoveIntent, {
      units: strayHandles,
      x: goalTarget.x,
      y: goalTarget.y,
      slots: straySlots,
    });
  }
}
