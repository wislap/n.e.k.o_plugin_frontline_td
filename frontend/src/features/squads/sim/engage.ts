// Squad target acquisition, guard retention, and engage-split movement
// (extracted from orders.ts). Filters hostiles by the union of active
// members' weapon targetDomains and probes mixed movement classes separately.
import { distance } from '../../../core/index';
import type { EntityHandle, EntityId, FactionId } from '../../../core/index';
import type { VisibilityQuery } from '../../../kernel/index';
import type { SystemContext } from '../../../kernel/index';
import { Faction } from '../../../kernel/index';
import { DOMAIN_GROUND, DOMAIN_MASK_GROUND } from '../../combat/protocol';
import { Targetable, Weapon } from '../../combat/sim/index';
import { MoveIntent, StopIntent } from '../../movement/protocol';
import { MoveTarget, Position } from '../../movement/sim/index';
import { clearanceAnchorCenter } from '../../terrain/rules/index';
import type { SquadsDeps } from './deps';
import {
  computeFormationLayout,
  markFootprintCells,
  projectSurroundArcSlots,
  type FormationMemberInfo,
} from './formation';
import type { Squad } from './state';
import {
  ARRIVE_DIST,
  acquireClassProbes,
  acquireProbeWithFallback,
  groupByMoveClass,
  pickPassableRef,
  releaseClassProbes,
  releaseGuideIfActive,
} from './transit';

const ENGAGE_RADIUS = 8;
const REGOAL_DRIFT = 2;
const LEASH_EXTRA = 4;

// Union of weapon targetDomains masks across active armed members so
// ground-only squads never acquire air hostiles.
function squadTargetDomainsMask(ctx: SystemContext, ids: readonly EntityId[]): number {
  const wp = ctx.read(Weapon);
  let mask = 0;
  for (const id of ids) {
    if (ctx.has(Weapon, id)) {
      mask |= (wp.targetDomains[id] ?? 0) || DOMAIN_MASK_GROUND;
    }
  }
  return mask;
}

// Move-intent dedupe for engaging fallback moves.
function needsMove(ctx: SystemContext, ids: readonly number[], px: number, py: number): boolean {
  const pos = ctx.read(Position);
  const tgt = ctx.read(MoveTarget);
  for (const id of ids) {
    if (
      (tgt.active[id] ?? 0) === 0 &&
      distance(0, 0, (pos.x[id] ?? 0) - px, (pos.y[id] ?? 0) - py) > ARRIVE_DIST
    ) {
      return true;
    }
  }
  return false;
}

// Match combat/sim multi-cell visibility semantics: check center cell plus
// footprint corner cells when Targetable.radius >= 1 so partially-visible
// multi-cell structures are retained consistently with combat.nearestHostile.
function isTargetVisible(
  ctx: SystemContext,
  visible: VisibilityQuery,
  observer: FactionId,
  id: EntityId,
): boolean {
  const pos = ctx.read(Position);
  const x = pos.x[id] ?? 0;
  const y = pos.y[id] ?? 0;
  if (visible(ctx, observer, x, y)) {
    return true;
  }
  if (!ctx.has(Targetable, id)) {
    return false;
  }
  const r = ctx.read(Targetable).radius[id] ?? 0;
  if (r < 1) {
    return false;
  }
  const inset = Math.max(0.25, r - 0.25);
  return (
    visible(ctx, observer, x - inset, y - inset) ||
    visible(ctx, observer, x + inset, y - inset) ||
    visible(ctx, observer, x - inset, y + inset) ||
    visible(ctx, observer, x + inset, y + inset)
  );
}

// Acquire/retain a hostile target for `squad`, emitting StopIntent / MoveIntent
// for the engage split when a target is active. Returns true when engaged.
export function tryEngageHostile(
  ctx: SystemContext,
  deps: SquadsDeps,
  squad: Squad,
  activeIds: readonly EntityId[],
  activeInfos: readonly FormationMemberInfo[],
  c: { x: number; y: number },
): boolean {
  const pos = ctx.read(Position);
  const order = squad.order;
  const engageRadius = order.kind === 'guard' ? order.radius : ENGAGE_RADIUS;
  const ax = order.kind === 'guard' ? order.x : c.x;
  const ay = order.kind === 'guard' ? order.y : c.y;
  const engageMask = squadTargetDomainsMask(ctx, activeIds);

  // Guard retention: keep chasing the engaged target while it stays inside the
  // leash (radius + LEASH_EXTRA), remains visible, and remains targetable.
  const visible = deps.visible;
  let hostile: EntityId | null = null;
  if (order.kind === 'guard' && squad.engage !== undefined) {
    const id = ctx.resolve(squad.engage as EntityHandle);
    const fac = ctx.read(Faction);
    const tar = ctx.read(Targetable);
    const targetDomain =
      id !== null && ctx.has(Targetable, id) ? (tar.domain[id] ?? DOMAIN_GROUND) : DOMAIN_GROUND;
    if (
      id !== null &&
      ctx.has(Faction, id) &&
      ctx.isHostile(squad.faction as FactionId, (fac.id[id] ?? 0) as FactionId) &&
      (engageMask & (1 << targetDomain)) !== 0 &&
      (visible === undefined || isTargetVisible(ctx, visible, squad.faction as FactionId, id)) &&
      distance(0, 0, (pos.x[id] ?? 0) - order.x, (pos.y[id] ?? 0) - order.y) <=
        order.radius + LEASH_EXTRA
    ) {
      hostile = id;
    } else {
      delete squad.engage;
      squad.phase = 'returning';
    }
  }
  if (hostile === null && engageMask !== 0) {
    const visFilter =
      visible !== undefined
        ? (id: EntityId) => isTargetVisible(ctx, visible, squad.faction as FactionId, id)
        : undefined;
    hostile = deps.combat.nearestHostile(
      ctx,
      squad.faction as FactionId,
      ax,
      ay,
      engageRadius,
      visFilter,
      engageMask,
    );
    if (hostile !== null && order.kind === 'guard') {
      squad.engage = Number(ctx.handleOf(hostile));
    }
  }
  if (hostile === null) {
    return false;
  }

  releaseGuideIfActive(ctx, squad);
  delete squad.heading;
  const hx = pos.x[hostile] ?? 0;
  const hy = pos.y[hostile] ?? 0;
  squad.phase = 'engaging';
  const infoById = new Map<EntityId, FormationMemberInfo>();
  for (const m of activeInfos) {
    infoById.set(m.id, m);
  }
  // Engage split: members in weapon reach stop to fire; members whose weapon
  // cannot hit this hostile's domain hold position instead of chasing it.
  const tar = ctx.read(Targetable);
  const wp = ctx.read(Weapon);
  const hostileDomain = ctx.has(Targetable, hostile)
    ? (tar.domain[hostile] ?? DOMAIN_GROUND)
    : DOMAIN_GROUND;
  const hostileDomainBit = 1 << hostileDomain;
  const stop: EntityId[] = [];
  const move: EntityId[] = [];
  for (const id of activeIds) {
    const canHitHostile =
      ctx.has(Weapon, id) &&
      (((wp.targetDomains[id] ?? 0) || DOMAIN_MASK_GROUND) & hostileDomainBit) !== 0;
    // Same reach test combat fires with (range minus target radius).
    (deps.combat.inWeaponReach(ctx, id) || !canHitHostile ? stop : move).push(id);
  }
  // Stop only members that still hold a goal — re-stopping an idle
  // member is a no-op intent that churns nothing but the event list.
  const moving = ctx.read(MoveTarget);
  const needStop = stop.filter((id) => (moving.active[id] ?? 0) !== 0);
  if (needStop.length > 0) {
    ctx.emit(StopIntent, {
      units: needStop.map((id) => Number(ctx.handleOf(id))),
    });
  }
  if (
    move.length > 0 &&
    (squad.lastGoal === undefined ||
      distance(0, 0, hx - squad.lastGoal.x, hy - squad.lastGoal.y) >= REGOAL_DRIFT ||
      needsMove(ctx, move, hx, hy))
  ) {
    const reservedCells = new Set<number>();
    for (const id of stop) {
      const m = infoById.get(id);
      if (m !== undefined) {
        markFootprintCells(
          reservedCells,
          deps.terrain.width,
          deps.terrain.height,
          m.x,
          m.y,
          m.tier,
        );
      }
    }
    const moveInfos = move
      .map((id) => infoById.get(id))
      .filter((m): m is FormationMemberInfo => m !== undefined);
    const layout = computeFormationLayout(moveInfos);
    const moveGroups = groupByMoveClass(moveInfos);
    const moveSingleCls = moveGroups.length <= 1;
    const singleGroup = moveSingleCls ? moveGroups[0] : undefined;
    const singleRef =
      singleGroup !== undefined
        ? pickPassableRef(
            deps.terrain,
            singleGroup.members,
            singleGroup.cls,
            singleGroup.tier,
            singleGroup.c,
          )
        : c;
    const singleProbe =
      singleGroup !== undefined
        ? acquireProbeWithFallback(
            deps.terrain,
            deps.pathing,
            singleGroup.cls,
            singleGroup.tier,
            hx,
            hy,
            singleRef.x,
            singleRef.y,
          )
        : null;
    const multiProbes = moveSingleCls
      ? null
      : acquireClassProbes(deps.terrain, deps.pathing, moveGroups, hx, hy);
    try {
      const goalArg: number | ReadonlyMap<number, number> | null = moveSingleCls
        ? (singleProbe?.goalId ?? null)
        : multiProbes !== null && multiProbes.size > 0
          ? new Map([...multiProbes.entries()].map(([k, p]) => [k, p.goalId]))
          : null;
      const slotsMap = projectSurroundArcSlots(
        deps.terrain,
        deps.pathing,
        goalArg,
        hx,
        hy,
        c.x,
        c.y,
        moveInfos,
        layout.offsets,
        reservedCells,
      );
      if (moveSingleCls) {
        const projX =
          singleProbe !== null ? clearanceAnchorCenter(singleProbe.gx, singleProbe.tier) : hx;
        const projY =
          singleProbe !== null ? clearanceAnchorCenter(singleProbe.gy, singleProbe.tier) : hy;
        ctx.emit(MoveIntent, {
          units: moveInfos.map((m) => m.handle),
          x: singleProbe !== null ? singleProbe.gx : hx,
          y: singleProbe !== null ? singleProbe.gy : hy,
          slots: moveInfos.map((m) => slotsMap.get(m.handle) ?? { x: projX, y: projY }),
        });
      } else {
        for (const g of moveGroups) {
          const p = multiProbes?.get(g.cls) ?? null;
          const projX = p !== null ? clearanceAnchorCenter(p.gx, p.tier) : hx;
          const projY = p !== null ? clearanceAnchorCenter(p.gy, p.tier) : hy;
          ctx.emit(MoveIntent, {
            units: g.members.map((m) => m.handle),
            x: p !== null ? p.gx : hx,
            y: p !== null ? p.gy : hy,
            slots: g.members.map((m) => slotsMap.get(m.handle) ?? { x: projX, y: projY }),
          });
        }
      }
      squad.lastGoal = { x: hx, y: hy };
    } finally {
      if (singleProbe !== null) {
        deps.pathing.releaseGoal(singleProbe.goalId);
      }
      if (multiProbes !== null) {
        releaseClassProbes(deps.pathing, multiProbes);
      }
    }
  }
  return true;
}
