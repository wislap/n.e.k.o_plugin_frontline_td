// Uniform spatial bucket grid for combat target acquisition (ADR 0045, ADR 0074).
// Lazily rebuilt on the first pre-movement query each tick and unconditionally
// refreshed after movement in combat_intent so target queries never read stale
// positions or leaked state across Simulation instances.
import type { EntityId, FactionId } from '../../../core/index';
import type { SystemContext, VisibilityQuery } from '../../../kernel/index';
import { Faction, InWorld } from '../../../kernel/index';
import { Position } from '../../movement/sim/index';
import { DOMAIN_GROUND } from '../protocol';
import { Health, Targetable } from './components';

const BUCKET = 4;

// High-ground range bonus for ground attackers targeting ground units/structures:
// +0.5 cells per height step above target, capped at +2.0 cells (air attackers
// and air targets receive 0 since airborne units do not inherit terrain elevation).
const MAX_ELEVATION_RANGE_BONUS = 2;
const ELEVATION_RANGE_STEP = 0.5;

export function elevationRangeBonus(
  attackerH: number,
  targetH: number,
  attackerDomain: number,
  targetDomain: number = DOMAIN_GROUND,
): number {
  if (attackerDomain !== DOMAIN_GROUND || targetDomain !== DOMAIN_GROUND) {
    return 0;
  }
  const delta = attackerH - targetH;
  return delta > 0 ? Math.min(MAX_ELEVATION_RANGE_BONUS, delta * ELEVATION_RANGE_STEP) : 0;
}

// Visibility gate for combat targeting (P1-16): units (radius < 1) check their
// position cell (matching DenseUnitsChannel); multi-cell structures (radius >= 1)
// check their center first and fall back to any visible footprint cell (matching
// StructuresChannel) so visible edge-of-fog buildings stay targetable.
export function isTargetVisible(
  ctx: SystemContext,
  visible: VisibilityQuery,
  observer: FactionId,
  tx: number,
  ty: number,
  radius: number,
): boolean {
  if (visible(ctx, observer, tx, ty)) {
    return true;
  }
  if (radius < 1) {
    return false;
  }
  const x0 = Math.floor(tx - radius);
  const x1 = Math.ceil(tx + radius) - 1;
  const y0 = Math.floor(ty - radius);
  const y1 = Math.ceil(ty + radius) - 1;
  for (let cy = y0; cy <= y1; cy++) {
    for (let cx = x0; cx <= x1; cx++) {
      if (visible(ctx, observer, cx, cy)) {
        return true;
      }
    }
  }
  return false;
}

export interface BucketGrid {
  ensureFresh(ctx: SystemContext): void;
  ensurePostMovement(ctx: SystemContext): void;
  rebuild(ctx: SystemContext, afterMovement?: boolean): void;
  findNearest(
    ctx: SystemContext,
    faction: FactionId,
    x: number,
    y: number,
    baseRange: number,
    minRange: number,
    mask: number,
    attackerDomain: number,
    applyElevation: boolean,
    excludeId: number,
    filter?: (id: EntityId) => boolean,
  ): EntityId | null;
  // Physical-radius hostile scan without FoW gating (for projectile impacts).
  forEachHostileInRadius(
    ctx: SystemContext,
    faction: FactionId,
    cx: number,
    cy: number,
    radius: number,
    targetDomains: number,
    visit: (id: EntityId, dist: number) => void,
  ): void;
}

interface BucketEntry {
  gx: number;
  gy: number;
  list: number[];
}

interface BucketState {
  buckets: Map<number, BucketEntry>;
  nonEmptyBuckets: BucketEntry[];
  builtTick: number;
  builtAfterMovement: boolean;
  minBucketX: number;
  maxBucketX: number;
  minBucketY: number;
  maxBucketY: number;
  maxTargetRadius: number;
  bucketCount: number;
}

export function createBucketGrid(
  heightAt?: (x: number, y: number) => number,
  visible?: VisibilityQuery,
): BucketGrid {
  const states = new WeakMap<SystemContext, BucketState>();

  function stateOf(ctx: SystemContext): BucketState {
    let st = states.get(ctx);
    if (st === undefined) {
      st = {
        buckets: new Map<number, BucketEntry>(),
        nonEmptyBuckets: [],
        builtTick: -1,
        builtAfterMovement: false,
        minBucketX: 0,
        maxBucketX: -1,
        minBucketY: 0,
        maxBucketY: -1,
        maxTargetRadius: 0,
        bucketCount: 0,
      };
      states.set(ctx, st);
    }
    return st;
  }

  function rebuild(ctx: SystemContext, afterMovement = true): void {
    const st = stateOf(ctx);
    const pos = ctx.read(Position);
    const tar = ctx.read(Targetable);
    for (const entry of st.nonEmptyBuckets) {
      entry.list.length = 0;
    }
    st.nonEmptyBuckets.length = 0;
    st.minBucketX = Infinity;
    st.maxBucketX = -Infinity;
    st.minBucketY = Infinity;
    st.maxBucketY = -Infinity;
    st.maxTargetRadius = 0;
    st.bucketCount = 0;
    const targets = ctx.query([Health, Targetable, Position, InWorld, Faction]);
    for (const id of targets) {
      if (ctx.isPendingDespawn(id as EntityId)) {
        continue;
      }
      const r = tar.radius[id] ?? 0;
      if (r > st.maxTargetRadius) {
        st.maxTargetRadius = r;
      }
      const gx = Math.floor((pos.x[id] ?? 0) / BUCKET);
      const gy = Math.floor((pos.y[id] ?? 0) / BUCKET);
      if (gx < st.minBucketX) st.minBucketX = gx;
      if (gx > st.maxBucketX) st.maxBucketX = gx;
      if (gy < st.minBucketY) st.minBucketY = gy;
      if (gy > st.maxBucketY) st.maxBucketY = gy;
      st.bucketCount += 1;
      const key = gy * 65536 + gx;
      let entry = st.buckets.get(key);
      if (entry === undefined) {
        entry = { gx, gy, list: [id] };
        st.buckets.set(key, entry);
        st.nonEmptyBuckets.push(entry);
      } else {
        if (entry.list.length === 0) {
          st.nonEmptyBuckets.push(entry);
        }
        entry.list.push(id);
      }
    }
    st.builtTick = ctx.tick;
    st.builtAfterMovement = afterMovement;
  }

  function forEachCandidate(
    st: BucketState,
    x: number,
    y: number,
    searchRadius: number,
    visit: (id: number) => void,
  ): void {
    if (st.bucketCount === 0) {
      return;
    }
    const maxD = Math.max(0, searchRadius) + st.maxTargetRadius;
    const gx0 = Math.max(st.minBucketX, Math.floor((x - maxD) / BUCKET));
    const gx1 = Math.min(st.maxBucketX, Math.floor((x + maxD) / BUCKET));
    const gy0 = Math.max(st.minBucketY, Math.floor((y - maxD) / BUCKET));
    const gy1 = Math.min(st.maxBucketY, Math.floor((y + maxD) / BUCKET));
    if (gx0 > gx1 || gy0 > gy1) {
      return;
    }
    const windowBuckets = (gx1 - gx0 + 1) * (gy1 - gy0 + 1);
    if (windowBuckets > st.nonEmptyBuckets.length) {
      for (const entry of st.nonEmptyBuckets) {
        if (entry.gx < gx0 || entry.gx > gx1 || entry.gy < gy0 || entry.gy > gy1) {
          continue;
        }
        for (const t of entry.list) {
          visit(t);
        }
      }
      return;
    }
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        const entry = st.buckets.get(gy * 65536 + gx);
        if (entry === undefined) {
          continue;
        }
        for (const t of entry.list) {
          visit(t);
        }
      }
    }
  }

  return {
    ensureFresh(ctx) {
      if (stateOf(ctx).builtTick !== ctx.tick) {
        rebuild(ctx, false);
      }
    },
    ensurePostMovement(ctx) {
      const st = stateOf(ctx);
      if (st.builtTick !== ctx.tick || !st.builtAfterMovement) {
        rebuild(ctx, true);
      }
    },
    rebuild,
    findNearest(
      ctx,
      faction,
      x,
      y,
      baseRange,
      minRange,
      mask,
      attackerDomain,
      applyElevation,
      excludeId,
      filter,
    ) {
      const st = stateOf(ctx);
      if (st.bucketCount === 0) {
        return null;
      }
      const pos = ctx.read(Position);
      const fac = ctx.read(Faction);
      const tar = ctx.read(Targetable);
      const useElevation =
        applyElevation &&
        heightAt !== undefined &&
        attackerDomain === DOMAIN_GROUND &&
        (mask & (1 << DOMAIN_GROUND)) !== 0;
      const attackerH = useElevation ? heightAt(x, y) : 0;
      const maxSearchRadius = baseRange + (useElevation ? MAX_ELEVATION_RANGE_BONUS : 0);
      let best: EntityId | null = null;
      let bestD = Infinity;
      forEachCandidate(st, x, y, maxSearchRadius, (t) => {
        const tid = t as EntityId;
        // Re-validate component membership before touching fields (ADR 0040):
        // entities may be modified or despawned between phase rebuilds.
        if (
          t === excludeId ||
          ctx.isPendingDespawn(tid) ||
          !ctx.has(Health, tid) ||
          !ctx.has(Targetable, tid) ||
          !ctx.has(InWorld, tid) ||
          !ctx.has(Faction, tid)
        ) {
          return;
        }
        if (!ctx.isHostile(faction, (fac.id[t] ?? 0) as FactionId)) {
          return;
        }
        const targetDomain = tar.domain[t] ?? DOMAIN_GROUND;
        if ((mask & (1 << targetDomain)) === 0) {
          return;
        }
        if (filter !== undefined && !filter(tid)) {
          return;
        }
        const tx = pos.x[t] ?? 0;
        const ty = pos.y[t] ?? 0;
        const radius = tar.radius[t] ?? 0;
        if (visible !== undefined && !isTargetVisible(ctx, visible, faction, tx, ty, radius)) {
          return;
        }
        const dx = tx - x;
        const dy = ty - y;
        const d = Math.sqrt(dx * dx + dy * dy) - radius;
        if (minRange > 0 && d < minRange) {
          return;
        }
        const effMax =
          baseRange +
          (useElevation && targetDomain === DOMAIN_GROUND
            ? elevationRangeBonus(attackerH, heightAt(tx, ty), attackerDomain, targetDomain)
            : 0);
        if (d <= effMax && (d < bestD || (d === bestD && (best === null || t < best)))) {
          bestD = d;
          best = tid;
        }
      });
      return best;
    },
    forEachHostileInRadius(ctx, faction, cx, cy, radius, targetDomains, visit) {
      const st = stateOf(ctx);
      if (st.bucketCount === 0) {
        return;
      }
      const pos = ctx.read(Position);
      const fac = ctx.read(Faction);
      const tar = ctx.read(Targetable);
      forEachCandidate(st, cx, cy, radius, (t) => {
        const tid = t as EntityId;
        if (
          ctx.isPendingDespawn(tid) ||
          !ctx.has(Health, tid) ||
          !ctx.has(Targetable, tid) ||
          !ctx.has(InWorld, tid) ||
          !ctx.has(Faction, tid)
        ) {
          return;
        }
        if (!ctx.isHostile(faction, (fac.id[t] ?? 0) as FactionId)) {
          return;
        }
        const targetDomain = tar.domain[t] ?? DOMAIN_GROUND;
        if ((targetDomains & (1 << targetDomain)) === 0) {
          return;
        }
        const dx = (pos.x[t] ?? 0) - cx;
        const dy = (pos.y[t] ?? 0) - cy;
        const dist = Math.sqrt(dx * dx + dy * dy) - (tar.radius[t] ?? 0);
        if (dist <= radius) {
          visit(tid, dist);
        }
      });
    },
  };
}
