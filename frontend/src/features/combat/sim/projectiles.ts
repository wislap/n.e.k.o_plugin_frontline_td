// Projectile impact, armor mitigation, and elevation range helpers (ADR 0074).
// Pure deterministic math in the simulation purity zone (no Math.sin/exp/pow).
import type { EntityHandle, EntityId, FactionId } from '../../../core/index';
import { floorDiv } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { Faction, InWorld } from '../../../kernel/index';
import { Position } from '../../movement/sim/index';
import {
  CombatImpacted,
  CombatShot,
  DELIVERY_BALLISTIC,
  DELIVERY_HOMING,
  DELIVERY_INSTANT,
  DOMAIN_AIR,
  DOMAIN_GROUND,
  DamageIntent,
  type DamagePayload,
  type ShotPayload,
} from '../protocol';
import type { BucketGrid } from './buckets';
import { Health, Targetable } from './components';

export const IMPACT_EFFECT = 'frontline_td:combat.impact';

type ScheduledImpactParams = {
  faction: number;
  delivery: number;
  x1: number;
  y1: number;
  aoeRadius: number;
  targetDomains: number;
  amount: number;
  pierceBp: number;
  statusKind: number;
  statusValueBp: number;
  statusTicks: number;
  energyDrainMilli: number;
};

// Flat armor mitigation after DamageTaken curve, pierced by pierceBp (0..10000),
// with a guaranteed 10% minimum damage floor (at least 1 milli when base > 0).
export function computeArmorMitigatedDamage(
  amountMilli: number,
  armorMilli: number,
  pierceBp: number,
): number {
  if (amountMilli <= 0) {
    return 0;
  }
  if (armorMilli <= 0) {
    return amountMilli;
  }
  const clampedPierce = Math.max(0, Math.min(10000, pierceBp));
  const effectiveArmor = floorDiv(armorMilli * (10000 - clampedPierce), 10000);
  const minFloor = Math.max(1, floorDiv(amountMilli, 10));
  return Math.max(minFloor, amountMilli - effectiveArmor);
}

function buildDamagePayload(
  target: EntityHandle,
  amount: number,
  pierceBp: number,
  statusKind: number,
  statusValueBp: number,
  statusTicks: number,
  energyDrainMilli: number,
): DamagePayload {
  return {
    target: Number(target),
    amount,
    ...(pierceBp > 0 ? { pierceBp } : {}),
    ...(statusKind > 0 && statusTicks > 0 && statusValueBp > 0
      ? { statusKind, statusValueBp, statusTicks }
      : {}),
    ...(energyDrainMilli > 0 ? { energyDrainMilli } : {}),
  };
}

function collectSplashTargets(
  ctx: SystemContext,
  bucketGrid: BucketGrid,
  shooterFaction: FactionId,
  cx: number,
  cy: number,
  radius: number,
  targetDomains: number,
): EntityHandle[] {
  bucketGrid.ensurePostMovement(ctx);
  const hitIds: EntityId[] = [];
  bucketGrid.forEachHostileInRadius(ctx, shooterFaction, cx, cy, radius, targetDomains, (id) => {
    hitIds.push(id);
  });
  // Sort by entity id to match query order deterministically.
  hitIds.sort((a, b) => a - b);
  const hits: EntityHandle[] = [];
  for (const id of hitIds) {
    const h = ctx.handleOf(id);
    if (h !== null) {
      hits.push(h);
    }
  }
  return hits;
}

interface ImpactDamageSpec {
  amount: number;
  pierceBp: number;
  statusKind: number;
  statusValueBp: number;
  statusTicks: number;
  energyDrainMilli: number;
}

// Unified primary-target + splash damage emission: aoeRadius === 0 hits only
// primaryTarget (if present); aoeRadius > 0 splashes exact aoeRadius around
// (cx, cy) and deduplicates primaryTarget so it is never double-hit.
function emitImpactDamage(
  ctx: SystemContext,
  bucketGrid: BucketGrid,
  shooterFaction: FactionId,
  cx: number,
  cy: number,
  aoeRadius: number,
  targetDomains: number,
  primaryTarget: EntityHandle | null,
  spec: ImpactDamageSpec,
): void {
  const emitOne = (h: EntityHandle): void => {
    ctx.emit(
      DamageIntent,
      buildDamagePayload(
        h,
        spec.amount,
        spec.pierceBp,
        spec.statusKind,
        spec.statusValueBp,
        spec.statusTicks,
        spec.energyDrainMilli,
      ),
    );
  };
  if (aoeRadius <= 0) {
    if (primaryTarget !== null) {
      emitOne(primaryTarget);
    }
    return;
  }
  const hits = collectSplashTargets(
    ctx,
    bucketGrid,
    shooterFaction,
    cx,
    cy,
    aoeRadius,
    targetDomains,
  );
  const emitted = new Set<number>();
  for (const h of hits) {
    emitted.add(Number(h));
    emitOne(h);
  }
  if (primaryTarget !== null && !emitted.has(Number(primaryTarget))) {
    emitOne(primaryTarget);
  }
}

// Strict single-target hit resolution for zero-AoE ballistic shells: hits at
// most one hostile whose hitbox covers the impact point (dist <= 0), preferring
// the originally targeted handle when it is still at the impact point.
function findBallisticDirectHit(
  ctx: SystemContext,
  bucketGrid: BucketGrid,
  shooterFaction: FactionId,
  cx: number,
  cy: number,
  targetDomains: number,
  preferred: EntityHandle | undefined,
): EntityHandle | null {
  const pos = ctx.read(Position);
  const fac = ctx.read(Faction);
  const tar = ctx.read(Targetable);
  if (preferred !== undefined) {
    const pid = ctx.resolve(preferred);
    if (
      pid !== null &&
      !ctx.isPendingDespawn(pid) &&
      ctx.has(Health, pid) &&
      ctx.has(Targetable, pid) &&
      ctx.has(Position, pid) &&
      ctx.has(InWorld, pid) &&
      ctx.has(Faction, pid) &&
      ctx.isHostile(shooterFaction, (fac.id[pid] ?? 0) as FactionId) &&
      (targetDomains & (1 << (tar.domain[pid] ?? DOMAIN_GROUND))) !== 0
    ) {
      const dx = (pos.x[pid] ?? 0) - cx;
      const dy = (pos.y[pid] ?? 0) - cy;
      if (Math.sqrt(dx * dx + dy * dy) - (tar.radius[pid] ?? 0) <= 0) {
        return preferred;
      }
    }
  }
  bucketGrid.ensurePostMovement(ctx);
  let bestHandle: EntityHandle | null = null;
  let bestId = Infinity;
  let bestDist = Infinity;
  bucketGrid.forEachHostileInRadius(ctx, shooterFaction, cx, cy, 0, targetDomains, (id, dist) => {
    if (dist < bestDist || (dist === bestDist && id < bestId)) {
      const h = ctx.handleOf(id);
      if (h !== null) {
        bestDist = dist;
        bestId = id;
        bestHandle = h;
      }
    }
  });
  return bestHandle;
}

export function handleImpactEffect(
  ctx: SystemContext,
  bucketGrid: BucketGrid,
  params: unknown,
  handles: readonly EntityHandle[],
): void {
  const p = params as ScheduledImpactParams | null;
  if (p === null) {
    return;
  }
  const shooterFaction = p.faction as FactionId;
  const spec: ImpactDamageSpec = {
    amount: p.amount,
    pierceBp: p.pierceBp,
    statusKind: p.statusKind,
    statusValueBp: p.statusValueBp,
    statusTicks: p.statusTicks,
    energyDrainMilli: p.energyDrainMilli,
  };
  if (p.delivery === DELIVERY_HOMING) {
    const targetHandle = handles[0];
    if (targetHandle === undefined) {
      return;
    }
    const tid = ctx.resolve(targetHandle);
    if (
      tid === null ||
      ctx.isPendingDespawn(tid) ||
      !ctx.has(Health, tid) ||
      !ctx.has(Targetable, tid) ||
      !ctx.has(InWorld, tid) ||
      !ctx.has(Position, tid)
    ) {
      return;
    }
    const pos = ctx.read(Position);
    const tar = ctx.read(Targetable);
    const ix = pos.x[tid] ?? p.x1;
    const iy = pos.y[tid] ?? p.y1;
    emitImpactDamage(
      ctx,
      bucketGrid,
      shooterFaction,
      ix,
      iy,
      p.aoeRadius,
      p.targetDomains,
      targetHandle,
      spec,
    );
    ctx.emit(CombatImpacted, {
      x: ix,
      y: iy,
      delivery: p.delivery,
      ...(p.aoeRadius > 0 ? { aoeRadius: p.aoeRadius } : {}),
      ...(p.statusKind > 0 ? { statusKind: p.statusKind } : {}),
      ...((tar.domain[tid] ?? DOMAIN_GROUND) === DOMAIN_AIR ? { dstAir: true } : {}),
    });
    return;
  }

  if (p.delivery === DELIVERY_BALLISTIC) {
    const primaryTarget =
      p.aoeRadius <= 0
        ? findBallisticDirectHit(
            ctx,
            bucketGrid,
            shooterFaction,
            p.x1,
            p.y1,
            p.targetDomains,
            handles[0],
          )
        : null;
    emitImpactDamage(
      ctx,
      bucketGrid,
      shooterFaction,
      p.x1,
      p.y1,
      p.aoeRadius,
      p.targetDomains,
      primaryTarget,
      spec,
    );
    if (p.aoeRadius > 0 || primaryTarget !== null) {
      ctx.emit(CombatImpacted, {
        x: p.x1,
        y: p.y1,
        delivery: p.delivery,
        ...(p.aoeRadius > 0 ? { aoeRadius: p.aoeRadius } : {}),
        ...(p.statusKind > 0 ? { statusKind: p.statusKind } : {}),
      });
    }
  }
}

export interface DispatchShotArgs {
  ctx: SystemContext;
  bucketGrid: BucketGrid;
  shooterFaction: FactionId;
  self: EntityHandle;
  to: EntityHandle;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  distToTarget: number;
  shotDamage: number;
  delivery: number;
  projSpeed: number;
  aoeRadius: number;
  targetDomains: number;
  pierceBp: number;
  statusKind: number;
  statusValueBp: number;
  statusTicks: number;
  energyDrainMilli: number;
  srcAir?: boolean;
  dstAir?: boolean;
}

export function dispatchWeaponShot(a: DispatchShotArgs): void {
  const { ctx, bucketGrid, shooterFaction, self, to, x0, y0, x1, y1, shotDamage } = a;
  if (a.delivery === DELIVERY_INSTANT) {
    emitImpactDamage(ctx, bucketGrid, shooterFaction, x1, y1, a.aoeRadius, a.targetDomains, to, {
      amount: shotDamage,
      pierceBp: a.pierceBp,
      statusKind: a.statusKind,
      statusValueBp: a.statusValueBp,
      statusTicks: a.statusTicks,
      energyDrainMilli: a.energyDrainMilli,
    });
    const shot: ShotPayload = {
      from: Number(self),
      to: Number(to),
      x0,
      y0,
      x1,
      y1,
      ...(a.aoeRadius > 0 ? { aoeRadius: a.aoeRadius } : {}),
      ...(a.statusKind > 0 ? { statusKind: a.statusKind } : {}),
      ...(a.srcAir === true ? { srcAir: true } : {}),
      ...(a.dstAir === true ? { dstAir: true } : {}),
    };
    ctx.emit(CombatShot, shot);
    return;
  }

  const speed = Math.max(0.01, a.projSpeed);
  const flightTicks = Math.max(1, Math.round(a.distToTarget / speed));
  const params: ScheduledImpactParams = {
    faction: Number(shooterFaction),
    delivery: a.delivery,
    x1,
    y1,
    aoeRadius: a.aoeRadius,
    targetDomains: a.targetDomains,
    amount: shotDamage,
    pierceBp: a.pierceBp,
    statusKind: a.statusKind,
    statusValueBp: a.statusValueBp,
    statusTicks: a.statusTicks,
    energyDrainMilli: a.energyDrainMilli,
  };
  ctx.schedule(IMPACT_EFFECT, flightTicks, params, [to]);
  const shot: ShotPayload = {
    from: Number(self),
    to: Number(to),
    x0,
    y0,
    x1,
    y1,
    delivery: a.delivery,
    flightTicks,
    ...(a.aoeRadius > 0 ? { aoeRadius: a.aoeRadius } : {}),
    ...(a.statusKind > 0 ? { statusKind: a.statusKind } : {}),
    ...(a.srcAir === true ? { srcAir: true } : {}),
    ...(a.dstAir === true ? { dstAir: true } : {}),
  };
  ctx.emit(CombatShot, shot);
}
