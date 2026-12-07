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
import { elevationRangeBonus, MAX_ELEVATION_RANGE_BONUS } from './projectiles';

const BUCKET = 4;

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
  rebuild(ctx: SystemContext): void;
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
}

interface BucketState {
  buckets: Map<number, number[]>;
  builtTick: number;
  minBucketX: number;
  maxBucketX: number;
  minBucketY: number;
  maxBucketY: number;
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
        buckets: new Map<number, number[]>(),
        builtTick: -1,
        minBucketX: 0,
        maxBucketX: -1,
        minBucketY: 0,
        maxBucketY: -1,
        bucketCount: 0,
      };
      states.set(ctx, st);
    }
    return st;
  }

  function rebuild(ctx: SystemContext): void {
    const st = stateOf(ctx);
    const pos = ctx.read(Position);
    for (const list of st.buckets.values()) {
      list.length = 0;
    }
    st.minBucketX = Infinity;
    st.maxBucketX = -Infinity;
    st.minBucketY = Infinity;
    st.maxBucketY = -Infinity;
    st.bucketCount = 0;
    const targets = ctx.query([Health, Targetable, Position, InWorld, Faction]);
    for (const id of targets) {
      if (ctx.isPendingDespawn(id as EntityId)) {
        continue;
      }
      const gx = Math.floor((pos.x[id] ?? 0) / BUCKET);
      const gy = Math.floor((pos.y[id] ?? 0) / BUCKET);
      if (gx < st.minBucketX) st.minBucketX = gx;
      if (gx > st.maxBucketX) st.maxBucketX = gx;
      if (gy < st.minBucketY) st.minBucketY = gy;
      if (gy > st.maxBucketY) st.maxBucketY = gy;
      st.bucketCount += 1;
      const key = gy * 65536 + gx;
      const list = st.buckets.get(key);
      if (list === undefined) {
        st.buckets.set(key, [id]);
      } else {
        list.push(id);
      }
    }
    st.builtTick = ctx.tick;
  }

  return {
    ensureFresh(ctx) {
      if (stateOf(ctx).builtTick !== ctx.tick) {
        rebuild(ctx);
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
        applyElevation && heightAt !== undefined && attackerDomain === DOMAIN_GROUND;
      const attackerH = useElevation ? heightAt(x, y) : 0;
      const maxSearchRadius = baseRange + (useElevation ? MAX_ELEVATION_RANGE_BONUS : 0);
      const bx = Math.floor(x / BUCKET);
      const by = Math.floor(y / BUCKET);
      const reach = Math.ceil(maxSearchRadius / BUCKET) + 1;
      const gy0 = Math.max(st.minBucketY, by - reach);
      const gy1 = Math.min(st.maxBucketY, by + reach);
      const gx0 = Math.max(st.minBucketX, bx - reach);
      const gx1 = Math.min(st.maxBucketX, bx + reach);
      let best: EntityId | null = null;
      let bestD = Infinity;
      for (let gy = gy0; gy <= gy1; gy++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          for (const t of st.buckets.get(gy * 65536 + gx) ?? []) {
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
              continue;
            }
            if (!ctx.isHostile(faction, (fac.id[t] ?? 0) as FactionId)) {
              continue;
            }
            const targetDomain = tar.domain[t] ?? DOMAIN_GROUND;
            if ((mask & (1 << targetDomain)) === 0) {
              continue;
            }
            if (filter !== undefined && !filter(tid)) {
              continue;
            }
            const tx = pos.x[t] ?? 0;
            const ty = pos.y[t] ?? 0;
            const radius = tar.radius[t] ?? 0;
            if (visible !== undefined && !isTargetVisible(ctx, visible, faction, tx, ty, radius)) {
              continue;
            }
            const dx = tx - x;
            const dy = ty - y;
            const d = Math.sqrt(dx * dx + dy * dy) - radius;
            if (minRange > 0 && d < minRange) {
              continue;
            }
            const effMax =
              baseRange +
              (useElevation ? elevationRangeBonus(attackerH, heightAt(tx, ty), attackerDomain) : 0);
            if (d <= effMax && (d < bestD || (d === bestD && (best === null || t < best)))) {
              bestD = d;
              best = tid;
            }
          }
        }
      }
      return best;
    },
  };
}
