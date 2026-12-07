// Per-squad orders update (called on the squad's stagger slot):
// resupply, gather launch, engage split, advance arrival and
// blocked-route retargeting, guard return, persistent role formations,
// 1D geodesic cruise pacing, and stray recovery.
import { distance } from '../../../core/index';
import type { EntityHandle, EntityId, FactionId } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { FormationGuideIntent, MoveIntent, StopIntent } from '../../movement/protocol';
import { FormationGuide, MoveTarget, Position } from '../../movement/sim/index';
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
  effectiveGoalCenter,
  emitTransitGuide,
  groupByMoveClass,
  pickPassableRef,
  releaseGuideIfActive,
  resolveEffectiveGoalCenter,
  resolveGoalCell,
  type MoveClassGroup,
  type ResolvedSquadGoal,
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

function partitionReachableGroups(
  deps: SquadsDeps,
  classGroups: readonly MoveClassGroup[],
  goalX: number,
  goalY: number,
): {
  reachableGroups: MoveClassGroup[];
  blockedGroups: MoveClassGroup[];
  resolvedByCls: Map<number, ResolvedSquadGoal>;
} {
  const reachableGroups: MoveClassGroup[] = [];
  const blockedGroups: MoveClassGroup[] = [];
  const resolvedByCls = new Map<number, ResolvedSquadGoal>();
  for (const g of classGroups) {
    const resolved = resolveGoalCell(
      deps.terrain,
      deps.pathing,
      g.cls,
      goalX,
      goalY,
      g.members,
      g.c,
    );
    if (resolved !== null) {
      reachableGroups.push(g);
      resolvedByCls.set(g.cls, resolved);
    } else {
      blockedGroups.push(g);
    }
  }
  return { reachableGroups, blockedGroups, resolvedByCls };
}

function findBlockedRetarget(
  ctx: SystemContext,
  deps: SquadsDeps,
  faction: FactionId,
  blockedGroups: readonly MoveClassGroup[],
): { x: number; y: number } | null {
  for (const g of blockedGroups) {
    const ref = pickPassableRef(deps.terrain, g.members, g.cls, g.c);
    const next = retargetStructure(ctx, deps, faction, g.cls, ref.x, ref.y);
    if (next !== null) {
      return next;
    }
  }
  return null;
}

function markBlockedHandles(
  blockedHandles: Set<number>,
  blockedGroups: readonly MoveClassGroup[],
): void {
  for (const g of blockedGroups) {
    for (const m of g.members) {
      blockedHandles.add(m.handle);
    }
  }
}

// Halt blocked movement classes and clear any lingering FormationGuide cruise
// speed cap so blocked ground members in mixed air+ground squads do not keep
// drifting on stale routes or stay permanently speed-capped.
function stopAndClearBlockedGroups(
  ctx: SystemContext,
  blockedGroups: readonly MoveClassGroup[],
): void {
  const tgt = ctx.read(MoveTarget);
  const guide = ctx.read(FormationGuide);
  const stopHandles: number[] = [];
  const clearGuideHandles: number[] = [];
  for (const g of blockedGroups) {
    for (const m of g.members) {
      if ((tgt.active[m.id] ?? 0) !== 0) {
        stopHandles.push(m.handle);
      }
      if ((guide.active[m.id] ?? 0) !== 0) {
        clearGuideHandles.push(m.handle);
      }
    }
  }
  if (stopHandles.length > 0) {
    ctx.emit(StopIntent, { units: stopHandles });
  }
  if (clearGuideHandles.length > 0) {
    ctx.emit(FormationGuideIntent, { units: clearGuideHandles, active: false });
  }
}

// Secondary arrival check for large wall-hugging formations: if every active
// member has an assigned slot for the current goal, entered MoveTarget.active=2
// (holding), and sits within ARRIVE_DIST of its slot, the formation has settled.
function allMembersHoldingAtSlots(
  ctx: SystemContext,
  squad: Squad,
  members: readonly FormationMemberInfo[],
  goalX: number,
  goalY: number,
): boolean {
  if (
    members.length === 0 ||
    squad.slots === undefined ||
    squad.lastGoal === undefined ||
    squad.lastGoal.x !== goalX ||
    squad.lastGoal.y !== goalY
  ) {
    return false;
  }
  const slotByHandle = new Map<number, SquadSlot>();
  for (const s of squad.slots) {
    slotByHandle.set(s.handle, s);
  }
  const tgt = ctx.read(MoveTarget);
  for (const m of members) {
    const s = slotByHandle.get(m.handle);
    if (
      s === undefined ||
      (tgt.active[m.id] ?? 0) !== 2 ||
      distance(m.x, m.y, s.destX, s.destY) > ARRIVE_DIST
    ) {
      return false;
    }
  }
  return true;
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
      const ref = pickPassableRef(deps.terrain, g.members, g.cls, g.c);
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
    const gatherGroups = groupByMoveClass(activeInfos);
    const gatherTarget = resolveEffectiveGoalCenter(
      deps.terrain,
      deps.pathing,
      gatherGroups,
      order.x,
      order.y,
    );
    const arrivedGather =
      distance(0, 0, gatherTarget.x - c.x, gatherTarget.y - c.y) <= ARRIVE_DIST ||
      allMembersHoldingAtSlots(ctx, squad, activeInfos, order.x, order.y);
    if (!arrivedGather) {
      ensureSquadSlotsAndEmitMove(ctx, deps, squad, activeInfos, c, order.x, order.y);
      emitTransitGuide(ctx, deps, squad, activeInfos, c, order.x, order.y);
    } else {
      squad.phase = 'holding';
      releaseGuideIfActive(ctx, squad);
    }
    return;
  }

  const wasEngaging = squad.phase === 'engaging';
  const wasReturning = squad.phase === 'returning';
  const classGroups = groupByMoveClass(activeInfos);
  let engageC = c;
  let wpGroups = classGroups;
  let wpMembers = activeInfos;
  let prePartition: ReturnType<typeof partitionReachableGroups> | null = null;
  if (squad.order.kind === 'advance' && squad.blocked === true && classGroups.length > 1) {
    prePartition = partitionReachableGroups(deps, classGroups, squad.order.x, squad.order.y);
    if (prePartition.blockedGroups.length > 0 && prePartition.reachableGroups.length > 0) {
      wpGroups = prePartition.reachableGroups;
      wpMembers = prePartition.reachableGroups.flatMap((g) => g.members);
      engageC = centroid(
        ctx,
        wpMembers.map((m) => m.id),
      );
    }
  }
  if (tryEngageHostile(ctx, deps, squad, activeIds, activeInfos, engageC)) {
    return;
  }

  let movedHandles = new Set<number>();
  const blockedHandles = new Set<number>();

  // Waypoint lookahead promotion: when approaching an intermediate waypoint's
  // snapped effective target with follow-up legs queued, hand off smoothly
  // before hitting ARRIVE_DIST.
  let waypointAdvanced = false;
  if (
    (squad.order.kind === 'advance' || squad.order.kind === 'guard') &&
    (squad.waypoints?.length ?? 0) > 0
  ) {
    const wpTarget =
      prePartition !== null
        ? effectiveGoalCenter(wpGroups, prePartition.resolvedByCls, squad.order.x, squad.order.y)
        : resolveEffectiveGoalCenter(
            deps.terrain,
            deps.pathing,
            wpGroups,
            squad.order.x,
            squad.order.y,
          );
    if (
      distance(0, 0, wpTarget.x - engageC.x, wpTarget.y - engageC.y) <= WAYPOINT_PASS_DIST ||
      allMembersHoldingAtSlots(ctx, squad, wpMembers, squad.order.x, squad.order.y)
    ) {
      waypointAdvanced = advanceToNextWaypoint(squad);
    }
  }

  const curOrder = squad.order;
  const curGoalX = curOrder.x;
  const curGoalY = curOrder.y;
  const forceResume = wasEngaging || wasReturning;

  // No hostile: advance arrives → guard; guard returns to point.
  if (curOrder.kind === 'advance') {
    // Re-check reachability per movement class in O(1) via component
    // connectivity so mixed air+ground squads never miss a walled-off ground
    // member just because an air member leads activeIds.
    const { reachableGroups, blockedGroups, resolvedByCls } =
      !waypointAdvanced && prePartition !== null
        ? prePartition
        : partitionReachableGroups(deps, classGroups, curGoalX, curGoalY);
    if (blockedGroups.length === 0) {
      const effGoal = effectiveGoalCenter(reachableGroups, resolvedByCls, curOrder.x, curOrder.y);
      if (
        distance(0, 0, effGoal.x - c.x, effGoal.y - c.y) <= ARRIVE_DIST ||
        allMembersHoldingAtSlots(ctx, squad, activeInfos, curOrder.x, curOrder.y)
      ) {
        squad.order = {
          kind: 'guard',
          x: curOrder.x,
          y: curOrder.y,
          radius: 6,
          ...(curOrder.facing !== undefined ? { facing: curOrder.facing } : {}),
        };
        squad.phase = 'holding';
        delete squad.blocked;
        releaseGuideIfActive(ctx, squad);
        return;
      }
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
        forceResume,
      );
      emitTransitGuide(ctx, deps, squad, activeInfos, c, curGoalX, curGoalY);
    } else {
      const retargetDue =
        forceResume || squad.retarget === undefined || ctx.tick - squad.retarget >= RETARGET_PERIOD;
      let next: { x: number; y: number } | null = null;
      if (retargetDue) {
        squad.retarget = ctx.tick;
        next = findBlockedRetarget(ctx, deps, squad.faction as FactionId, blockedGroups);
      } else if (squad.blocked !== true && squad.lastGoal !== undefined) {
        next = squad.lastGoal;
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
          forceResume,
        );
        emitTransitGuide(ctx, deps, squad, activeInfos, c, next.x, next.y);
      } else if (reachableGroups.length > 0) {
        const reachMembers = reachableGroups.flatMap((g) => g.members);
        const reachC = centroid(
          ctx,
          reachMembers.map((m) => m.id),
        );
        markBlockedHandles(blockedHandles, blockedGroups);
        stopAndClearBlockedGroups(ctx, blockedGroups);
        const effGoal = effectiveGoalCenter(reachableGroups, resolvedByCls, curOrder.x, curOrder.y);
        if (
          distance(0, 0, effGoal.x - reachC.x, effGoal.y - reachC.y) <= ARRIVE_DIST ||
          allMembersHoldingAtSlots(ctx, squad, reachMembers, curOrder.x, curOrder.y)
        ) {
          squad.order = {
            kind: 'guard',
            x: curOrder.x,
            y: curOrder.y,
            radius: 6,
            ...(curOrder.facing !== undefined ? { facing: curOrder.facing } : {}),
          };
          squad.phase = 'holding';
          releaseGuideIfActive(ctx, squad);
          return;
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
          forceResume,
        );
        emitTransitGuide(ctx, deps, squad, reachMembers, reachC, curGoalX, curGoalY);
      } else {
        stopAndClearBlockedGroups(ctx, blockedGroups);
        squad.phase = 'holding';
        squad.blocked = true;
        delete squad.lastGoal;
        releaseGuideIfActive(ctx, squad);
      }
    }
  } else if (curOrder.kind === 'guard') {
    delete squad.blocked;
    const { reachableGroups, blockedGroups, resolvedByCls } = partitionReachableGroups(
      deps,
      classGroups,
      curOrder.x,
      curOrder.y,
    );
    markBlockedHandles(blockedHandles, blockedGroups);
    if (blockedGroups.length > 0) {
      stopAndClearBlockedGroups(ctx, blockedGroups);
    }
    if (blockedGroups.length > 0 && reachableGroups.length === 0) {
      squad.phase = 'holding';
      releaseGuideIfActive(ctx, squad);
    } else {
      const guardGroups = blockedGroups.length > 0 ? reachableGroups : classGroups;
      const guardInfos =
        blockedGroups.length > 0 ? reachableGroups.flatMap((g) => g.members) : activeInfos;
      const guardC =
        blockedGroups.length > 0
          ? centroid(
              ctx,
              guardInfos.map((m) => m.id),
            )
          : c;
      const effGoal = effectiveGoalCenter(guardGroups, resolvedByCls, curOrder.x, curOrder.y);
      const far = guardInfos.some(
        (m) =>
          distance(0, 0, (pos.x[m.id] ?? 0) - effGoal.x, (pos.y[m.id] ?? 0) - effGoal.y) >
          curOrder.radius,
      );
      if (far || forceResume) {
        const arrivedGuard =
          distance(0, 0, effGoal.x - guardC.x, effGoal.y - guardC.y) <= ARRIVE_DIST ||
          allMembersHoldingAtSlots(ctx, squad, guardInfos, curOrder.x, curOrder.y);
        if (!arrivedGuard) {
          squad.phase = 'moving';
          movedHandles = ensureSquadSlotsAndEmitMove(
            ctx,
            deps,
            squad,
            guardInfos,
            guardC,
            curOrder.x,
            curOrder.y,
            forceResume,
          );
          emitTransitGuide(ctx, deps, squad, guardInfos, guardC, curOrder.x, curOrder.y);
        } else {
          squad.phase = 'holding';
          releaseGuideIfActive(ctx, squad);
        }
      } else {
        squad.phase = 'holding';
        releaseGuideIfActive(ctx, squad);
      }
    }
  }

  // Strays (>10 cells from the reachable centroid, e.g. reinforcements) get
  // a move to their persistent squad slot. Idle squads and blocked
  // advances with no resolved lastGoal have no recall target, so skip.
  if (curOrder.kind === 'idle') {
    squad.phase = 'holding';
    releaseGuideIfActive(ctx, squad);
    return;
  }
  const goalTarget = curOrder.kind === 'guard' ? { x: curOrder.x, y: curOrder.y } : squad.lastGoal;
  if (goalTarget === undefined) {
    return;
  }
  const recallInfos =
    blockedHandles.size > 0
      ? activeInfos.filter((m) => !blockedHandles.has(m.handle))
      : activeInfos;
  if (recallInfos.length === 0) {
    return;
  }
  const recallC =
    blockedHandles.size > 0
      ? centroid(
          ctx,
          recallInfos.map((m) => m.id),
        )
      : c;
  const slotByHandle = new Map<number, SquadSlot>();
  for (const s of squad.slots ?? []) {
    slotByHandle.set(s.handle, s);
  }
  const hasUnassignedStray = recallInfos.some(
    (m) =>
      !movedHandles.has(m.handle) &&
      distance(0, 0, m.x - recallC.x, m.y - recallC.y) > STRAY_DIST &&
      !slotByHandle.has(m.handle),
  );
  if (hasUnassignedStray) {
    const newlyMoved = ensureSquadSlotsAndEmitMove(
      ctx,
      deps,
      squad,
      recallInfos,
      recallC,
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
  const strays = recallInfos.filter((m) => {
    if (movedHandles.has(m.handle)) {
      return false;
    }
    const s = slotByHandle.get(m.handle);
    if (s !== undefined && distance(m.x, m.y, s.destX, s.destY) <= ARRIVE_DIST) {
      return false;
    }
    return distance(0, 0, m.x - recallC.x, m.y - recallC.y) > STRAY_DIST;
  });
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
