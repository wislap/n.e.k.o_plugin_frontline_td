// Combat module (ADR 0011, ADR 0074): acquire+fire in combat_intent,
// delayed projectile impacts via kernel schedule, damage + armor + status
// resolution in resolve, despawns in cleanup. Registered after movement
// and construction so their cleanup-phase death readers run first.
import type { EntityHandle, EntityId, FactionId } from '../../../core/index';
import { floorDiv } from '../../../core/index';
import type {
  ReadonlyNumberArray,
  SimModule,
  SystemContext,
  VisibilityQuery,
} from '../../../kernel/index';
import {
  Faction,
  InWorld,
  OPERATIONAL_EXCLUDE,
  SubjectTags,
  UnderConstruction,
} from '../../../kernel/index';
import { ROAD_SEGMENT_TAGS } from '../../construction/protocol';
import { ConsumeIntent, SLOT_EXPORT, SLOT_SITE } from '../../logistics/protocol';
import { CARGO_SLOTS, CargoStore, readLiveSlot, sget } from '../../logistics/sim/index';
import { Mover, Position } from '../../movement/sim/index';
import {
  AttackDamage,
  COMBAT_INSPECTOR_ID,
  CombatDied,
  CombatImpacted,
  CombatShot,
  DOMAIN_AIR,
  DOMAIN_GROUND,
  DOMAIN_MASK_BOTH,
  DOMAIN_MASK_GROUND,
  DamageIntent,
  DamageTaken,
  HealIntent,
  MaxHealth,
  WeaponRange,
  WeaponShotCost,
} from '../protocol';
import type { DamagePayload, HealPayload } from '../protocol';
import { createBucketGrid, elevationRangeBonus, isTargetVisible } from './buckets';
import { FREE_COST_CARGO, FireRate, Health, StatusTimers, Targetable, Weapon } from './components';
import { inspectCombatEntity } from './inspect';
import {
  IMPACT_EFFECT,
  computeArmorMitigatedDamage,
  dispatchWeaponShot,
  handleImpactEffect,
} from './projectiles';
import {
  STATUS_EXPIRE_EFFECT,
  StatusArmorShredModifier,
  StatusSlowModifier,
  applyDeferredHitEffects,
  createResolveStatusScratch,
  expireHitStatus,
  type DeferredHitEffect,
} from './status';

export interface CombatOptions {
  // Optional terrain height lookup at (x, y) for high-ground range bonus.
  heightAt?: (x: number, y: number) => number;
  // Optional energy cargo index so energyDrain weapons emit ConsumeIntent.
  energyCargo?: number;
  // Optional observer visibility gate (vision wires it in app); default all-visible.
  visible?: VisibilityQuery;
}

// The single ordered damage pipeline: base damage -> hp.
function applyDamage(hp: number, amount: number): number {
  return hp - amount;
}

// hp fraction in basis points; entities without Health read as full.
export function healthFraction(ctx: SystemContext, id: number): number {
  if (!ctx.has(Health, id as EntityId)) {
    return 10000;
  }
  const h = ctx.read(Health);
  const max = Math.max(1, h.max[id] ?? 1);
  return floorDiv(Math.max(0, h.hp[id] ?? 0) * 10000, max);
}

// Centre distance minus the target's hit radius.
function shotDistance(
  pos: { x: ReadonlyNumberArray; y: ReadonlyNumberArray },
  from: number,
  to: number,
  radius: number,
): number {
  const dx = (pos.x[from] ?? 0) - (pos.x[to] ?? 0);
  const dy = (pos.y[from] ?? 0) - (pos.y[to] ?? 0);
  return Math.sqrt(dx * dx + dy * dy) - radius;
}

export interface CombatModule extends SimModule {
  // Nearest hostile (relation table) Health + Targetable + InWorld + Faction
  // entity id within `radius` of (x, y), ties by entity id. Lazily rebuilds the
  // bucket grid on the first pre-movement query each tick, and combat_intent
  // unconditionally refreshes it after movement, eliminating cross-tick staleness.
  nearestHostile(
    ctx: SystemContext,
    faction: FactionId,
    x: number,
    y: number,
    radius: number,
    filter?: (id: EntityId) => boolean,
    targetDomainsMask?: number,
  ): EntityId | null;
  // The weapon's effective range (0 without a Weapon component).
  weaponRange(ctx: SystemContext, id: EntityId): number;
  // True when a hostile targetable is in fire range of the entity's
  // weapon — the same test the fire system uses (weapon range minus
  // the target's hit radius). Shares phase-fresh bucket rebuilding with
  // nearestHostile.
  inWeaponReach(ctx: SystemContext, id: EntityId): boolean;
}

// Resolve effective weapon range via WeaponRange stat when baseRange > 0.
function effectiveWeaponRange(ctx: SystemContext, id: EntityId, baseRange: number): number {
  return baseRange <= 0 ? 0 : ctx.stat(WeaponRange, id, baseRange);
}

// Create the combat simulation module (fire, impact, resolve, despawn, inspector).
export function createCombatModule(options: CombatOptions = {}): CombatModule {
  const heightAt = options.heightAt;
  const energyCargo = options.energyCargo;
  const visible = options.visible;
  const bucketGrid = createBucketGrid(heightAt, visible);

  return {
    id: 'frontline_td:combat',

    nearestHostile(ctx, faction, x, y, radius, filter, targetDomainsMask = DOMAIN_MASK_BOTH) {
      bucketGrid.ensureFresh(ctx);
      return bucketGrid.findNearest(
        ctx,
        faction,
        x,
        y,
        radius,
        0,
        targetDomainsMask,
        DOMAIN_GROUND,
        false,
        -1,
        filter,
      );
    },

    weaponRange(ctx, id) {
      if (!ctx.has(Weapon, id)) {
        return 0;
      }
      return effectiveWeaponRange(ctx, id, ctx.read(Weapon).range[id] ?? 0);
    },

    // Why not gate on FireRate > 0 or ammo: inWeaponReach is intentionally geometric so
    // low-ammo or blacked-out units hold standoff range instead of advancing into melee
    // (ADR 0068). Why not guard ctx.has(Faction/Position, id): kernel/combat invariants
    // guarantee every Weapon entity holds Faction and Position.
    inWeaponReach(ctx, id) {
      if (!ctx.has(Weapon, id)) {
        return false;
      }
      const wp = ctx.read(Weapon);
      const range = effectiveWeaponRange(ctx, id, wp.range[id] ?? 0);
      if (range <= 0) {
        return false;
      }
      bucketGrid.ensureFresh(ctx);
      const pos = ctx.read(Position);
      const fac = ctx.read(Faction);
      const tar = ctx.read(Targetable);
      const mask = (wp.targetDomains[id] ?? 0) || DOMAIN_MASK_GROUND;
      const attackerDomain = ctx.has(Targetable, id)
        ? (tar.domain[id] ?? DOMAIN_GROUND)
        : DOMAIN_GROUND;
      return (
        bucketGrid.findNearest(
          ctx,
          (fac.id[id] ?? 0) as FactionId,
          pos.x[id] ?? 0,
          pos.y[id] ?? 0,
          range,
          wp.minRange[id] ?? 0,
          mask,
          attackerDomain,
          true,
          id,
        ) !== null
      );
    },

    install(builder) {
      const healthW = builder.claimWriter(Health);
      const weaponW = builder.claimWriter(Weapon);
      const timersW = builder.claimWriter(StatusTimers);
      const slowW = builder.claimWriter(StatusSlowModifier);
      const shredW = builder.claimWriter(StatusArmorShredModifier);
      // Targetable is spawn-only metadata (hit shape/domain/armor from content).
      builder.ownComponent(Targetable);

      const statusWriters = { timers: timersW, slow: slowW, shred: shredW };
      const statusScratch = createResolveStatusScratch();

      builder.effect(
        IMPACT_EFFECT,
        'combat_intent',
        (ctx, params, handles) => {
          handleImpactEffect(ctx, bucketGrid, params, handles);
        },
        { emits: [DamageIntent, CombatImpacted] },
      );

      builder.effect(STATUS_EXPIRE_EFFECT, 'resolve', (ctx, params, handles) => {
        expireHitStatus(ctx, statusWriters, statusScratch, params, handles);
      });

      const isOperationalWeapon = (ctx: SystemContext, id: EntityId): boolean =>
        ctx.has(Weapon, id) && !ctx.has(UnderConstruction, id);
      builder.bindStat(FireRate, isOperationalWeapon);
      builder.bindStat(AttackDamage, isOperationalWeapon);
      builder.bindStat(WeaponRange, isOperationalWeapon);
      builder.bindStat(
        WeaponShotCost,
        (ctx, id) => isOperationalWeapon(ctx, id) && (ctx.read(Weapon).costAmount[id] ?? 0) > 0,
      );
      builder.bindStat(MaxHealth, (ctx, id) => ctx.has(Health, id));
      builder.bindStat(DamageTaken, (ctx, id) => ctx.has(Health, id));

      let lastSyncedTarget = -1;
      let lastStructuralRev = -1;

      function syncMaxHealth(ctx: SystemContext): void {
        const targetSync = ctx.modifierEpoch() + 1;
        const structRev = ctx.structuralRevision();
        const hasAnyEntityMod = ctx.entityModifierCount(MaxHealth) > 0;
        if (
          !hasAnyEntityMod &&
          lastSyncedTarget === targetSync &&
          lastStructuralRev === structRev
        ) {
          return;
        }
        const hR = ctx.read(Health);
        const hW = ctx.write(healthW);
        for (const id of ctx.query([Health])) {
          const eid = id as EntityId;
          const hasEntityMod = hasAnyEntityMod && ctx.hasEntityModifier(MaxHealth, eid);
          if ((hR.syncedEpoch[id] ?? 0) === targetSync && !hasEntityMod) {
            continue;
          }
          const rawBaseMax = hR.baseMax[id] ?? 0;
          const oldMax = hR.max[id] ?? 0;
          const baseMax = rawBaseMax > 0 ? rawBaseMax : oldMax;
          if (baseMax <= 0) {
            hW.syncedEpoch[id] = hasEntityMod ? 0 : targetSync;
            continue;
          }
          if (rawBaseMax <= 0) {
            hW.baseMax[id] = baseMax;
          }
          const newMax = Math.max(1, ctx.stat(MaxHealth, eid, baseMax));
          if (newMax !== oldMax) {
            const oldHp = hR.hp[id] ?? 0;
            const newHp =
              oldHp <= 0
                ? oldHp
                : oldMax > 0
                  ? Math.max(
                      1,
                      Math.min(newMax, Number((BigInt(oldHp) * BigInt(newMax)) / BigInt(oldMax))),
                    )
                  : newMax;
            hW.max[id] = newMax;
            hW.hp[id] = newHp;
          }
          hW.syncedEpoch[id] = hasEntityMod ? 0 : targetSync;
        }
        lastSyncedTarget = targetSync;
        lastStructuralRev = structRev;
      }

      builder.onAfterStructural(syncMaxHealth);

      // Acquire + fire: uniform bucket grid over hostile targetables,
      // rebuilt every tick. Keeps the current target while it stays
      // valid and in range; otherwise picks the nearest (ties by id).
      builder.system({
        id: 'frontline_td:combat.fire',
        phase: 'combat_intent',
        emits: [DamageIntent, ConsumeIntent, CombatShot],
        run(ctx) {
          syncMaxHealth(ctx);
          // Refresh once after movement (shared with IMPACT_EFFECT in combat_intent).
          bucketGrid.ensurePostMovement(ctx);
          const pos = ctx.read(Position);
          const fac = ctx.read(Faction);
          const tar = ctx.read(Targetable);
          const store = ctx.read(CargoStore);
          const weapons = ctx.write(weaponW);
          const wp = ctx.read(Weapon);
          for (const id of ctx.query([Weapon, Position, Faction, InWorld], OPERATIONAL_EXCLUDE)) {
            if (ctx.isPendingDespawn(id as EntityId) || (wp.readyAt[id] ?? 0) > ctx.tick) {
              continue;
            }
            const fireRateBp = Math.floor(ctx.stat(FireRate, id as EntityId, 10000));
            if (fireRateBp <= 0) {
              weapons.target[id] = 0;
              continue;
            }
            const shooterFaction = (fac.id[id] ?? 0) as FactionId;
            const range = effectiveWeaponRange(ctx, id as EntityId, wp.range[id] ?? 0);
            if (range <= 0) {
              weapons.target[id] = 0;
              continue;
            }
            const minRange = wp.minRange[id] ?? 0;
            const mask = (wp.targetDomains[id] ?? 0) || DOMAIN_MASK_GROUND;
            const attackerDomain = ctx.has(Targetable, id as EntityId)
              ? (tar.domain[id] ?? DOMAIN_GROUND)
              : DOMAIN_GROUND;
            const useElevation =
              heightAt !== undefined &&
              attackerDomain === DOMAIN_GROUND &&
              (mask & (1 << DOMAIN_GROUND)) !== 0;
            const sx = pos.x[id] ?? 0;
            const sy = pos.y[id] ?? 0;
            const attackerH = useElevation ? heightAt(sx, sy) : 0;
            const inRange = (t: number): boolean => {
              const d = shotDistance(pos, id, t, tar.radius[t] ?? 0);
              if (minRange > 0 && d < minRange) {
                return false;
              }
              const targetDomain = tar.domain[t] ?? DOMAIN_GROUND;
              const effMax =
                range +
                (useElevation && targetDomain === DOMAIN_GROUND
                  ? elevationRangeBonus(
                      attackerH,
                      heightAt(pos.x[t] ?? 0, pos.y[t] ?? 0),
                      attackerDomain,
                      targetDomain,
                    )
                  : 0);
              return d <= effMax;
            };
            // Keep the current target while it stays valid.
            let target: EntityId | null = ctx.resolve((wp.target[id] ?? 0) as EntityHandle);
            // Why not check ctx.has(Faction/Position, target): Faction is kernel-mandatory on
            // living entities and every Targetable+InWorld entity carries Position.
            if (
              target !== null &&
              (ctx.isPendingDespawn(target) ||
                !ctx.has(Health, target) ||
                !ctx.has(Targetable, target) ||
                !ctx.has(InWorld, target) ||
                !ctx.isHostile(shooterFaction, (fac.id[target] ?? 0) as FactionId) ||
                (mask & (1 << (tar.domain[target] ?? DOMAIN_GROUND))) === 0 ||
                (visible !== undefined &&
                  !isTargetVisible(
                    ctx,
                    visible,
                    shooterFaction,
                    pos.x[target] ?? 0,
                    pos.y[target] ?? 0,
                    tar.radius[target] ?? 0,
                  )) ||
                !inRange(target))
            ) {
              target = null;
            }
            if (target === null) {
              target = bucketGrid.findNearest(
                ctx,
                shooterFaction,
                sx,
                sy,
                range,
                minRange,
                mask,
                attackerDomain,
                true,
                id,
              );
            }
            weapons.target[id] = target === null ? 0 : Number(ctx.handleOf(target));
            if (target === null) {
              continue;
            }
            // Cost gating: one slot must hold the full shot cost.
            const costCargo = wp.costCargo[id] ?? 0;
            const baseCostAmount = wp.costAmount[id] ?? 0;
            const costAmount =
              costCargo !== FREE_COST_CARGO && baseCostAmount > 0
                ? Math.max(0, ctx.stat(WeaponShotCost, id as EntityId, baseCostAmount))
                : 0;
            if (costCargo !== FREE_COST_CARGO && costAmount > 0) {
              if (!ctx.has(CargoStore, id as EntityId)) {
                continue;
              }
              let affordable = false;
              for (let i = 0; i < CARGO_SLOTS; i++) {
                if (
                  sget(store, 'cargo', i, id) === costCargo &&
                  (sget(store, 'flags', i, id) & (SLOT_SITE | SLOT_EXPORT)) === 0
                ) {
                  const { amt: liveAmt } = readLiveSlot(ctx, store, i, id as EntityId);
                  if (liveAmt >= costAmount) {
                    affordable = true;
                    break;
                  }
                }
              }
              if (!affordable) {
                continue;
              }
            }
            const self = ctx.handleOf(id as EntityId);
            const to = ctx.handleOf(target);
            if (self === null || to === null) {
              continue;
            }
            const shotDamage = ctx.stat(AttackDamage, id as EntityId, wp.damage[id] ?? 0);
            if (costCargo !== FREE_COST_CARGO && costAmount > 0) {
              ctx.emit(ConsumeIntent, {
                handle: Number(self),
                cargo: costCargo,
                amount: costAmount,
                burst: true,
              });
            }
            dispatchWeaponShot({
              ctx,
              bucketGrid,
              shooterFaction,
              self,
              to,
              x0: sx,
              y0: sy,
              x1: pos.x[target] ?? 0,
              y1: pos.y[target] ?? 0,
              distToTarget: Math.max(0, shotDistance(pos, id, target, 0)),
              shotDamage,
              delivery: wp.delivery[id] ?? 0,
              projSpeed: wp.projSpeed[id] ?? 0,
              aoeRadius: wp.aoeRadius[id] ?? 0,
              targetDomains: mask,
              pierceBp: wp.armorPierceBp[id] ?? 0,
              statusKind: wp.statusKind[id] ?? 0,
              statusValueBp: wp.statusValueBp[id] ?? 0,
              statusTicks: wp.statusTicks[id] ?? 0,
              energyDrainMilli: wp.energyDrainMilli[id] ?? 0,
              ...(attackerDomain === DOMAIN_AIR ? { srcAir: true } : {}),
              ...((tar.domain[target] ?? DOMAIN_GROUND) === DOMAIN_AIR ? { dstAir: true } : {}),
            });
            const baseCd = wp.cooldown[id] ?? 1;
            const effectiveCd =
              baseCd <= 0 ? 0 : Math.max(1, -floorDiv(-(baseCd * 10000), fireRateBp));
            weapons.readyAt[id] = Math.min(0xffffffff, ctx.tick + effectiveCd);
          }
        },
      });

      // Resolve: apply damage in (target id, intent order); DamageTaken ->
      // flat armor mitigation -> hp; surviving hits apply status / energy drain;
      // hp <= 0 emits combat.died once.
      builder.system({
        id: 'frontline_td:combat.resolve',
        phase: 'resolve',
        reads: [DamageIntent],
        emits: [CombatDied, ConsumeIntent],
        run(ctx) {
          const intents = ctx.read(DamageIntent);
          if (intents.length === 0) {
            statusScratch.removedSlow.clear();
            statusScratch.removedShred.clear();
            statusScratch.pendingTimers.clear();
            statusScratch.pendingSlow.clear();
            statusScratch.pendingShred.clear();
            return;
          }
          const ordered = intents
            .map((p, order) => ({ id: ctx.resolve(p.target as EntityHandle), p, order }))
            .filter((e): e is { id: EntityId; p: DamagePayload; order: number } => e.id !== null)
            .sort((a, b) => a.id - b.id || a.order - b.order);
          const hp = ctx.write(healthW);
          const hpR = ctx.read(Health);
          const tarR = ctx.read(Targetable);
          const fac = ctx.read(Faction);
          const posR = ctx.read(Position);
          const died = new Set<number>();
          const deferredEffects: DeferredHitEffect[] = [];
          for (const e of ordered) {
            if (ctx.isPendingDespawn(e.id) || !ctx.has(Health, e.id)) {
              continue;
            }
            const before = hpR.hp[e.id] ?? 0;
            if (before <= 0) {
              continue;
            }
            const baseAmount = e.p.amount;
            const effectiveAmount = baseAmount <= 0 ? 0 : ctx.stat(DamageTaken, e.id, baseAmount);
            const armor = ctx.has(Targetable, e.id) ? (tarR.armor[e.id] ?? 0) : 0;
            const mitigated = computeArmorMitigatedDamage(
              effectiveAmount,
              armor,
              e.p.pierceBp ?? 0,
            );
            const after = Math.max(0, applyDamage(before, mitigated));
            hp.hp[e.id] = after;
            const handle = ctx.handleOf(e.id);
            if (after <= 0 && !died.has(e.id)) {
              died.add(e.id);
              const hasPos = ctx.has(Position, e.id);
              // Why not guard ctx.has(Faction, e.id): Faction is kernel-mandatory on all living
              // combat entities.
              ctx.emit(CombatDied, {
                handle: Number(handle ?? 0),
                faction: fac.id[e.id] ?? 0,
                x: hasPos ? (posR.x[e.id] ?? 0) : 0,
                y: hasPos ? (posR.y[e.id] ?? 0) : 0,
                domain: ctx.has(Targetable, e.id)
                  ? (tarR.domain[e.id] ?? DOMAIN_GROUND)
                  : DOMAIN_GROUND,
                maxHp: hpR.max[e.id] ?? before,
                isStructure:
                  !ctx.has(Mover, e.id) &&
                  !(ctx.has(SubjectTags, e.id) && ctx.tagsOf(e.id).includes(ROAD_SEGMENT_TAGS[0])),
              });
            } else if (
              after > 0 &&
              handle !== null &&
              ((e.p.statusKind ?? 0) > 0 || (e.p.energyDrainMilli ?? 0) > 0)
            ) {
              deferredEffects.push({ id: e.id, handle, p: e.p });
            }
          }
          applyDeferredHitEffects(
            ctx,
            statusWriters,
            statusScratch,
            deferredEffects,
            died,
            energyCargo,
          );
          statusScratch.removedSlow.clear();
          statusScratch.removedShred.clear();
          statusScratch.pendingTimers.clear();
          statusScratch.pendingSlow.clear();
          statusScratch.pendingShred.clear();
        },
      });

      // Despawn the dead — combat's module registers last so this runs
      // after the other cleanup-phase combat.died readers; the queued
      // despawn order is observable through entity-id reuse.
      builder.system({
        id: 'frontline_td:combat.despawn',
        phase: 'cleanup',
        reads: [CombatDied],
        run(ctx) {
          for (const p of ctx.read(CombatDied)) {
            if (ctx.isValid(p.handle as EntityHandle)) {
              ctx.despawn(p.handle as EntityHandle);
            }
          }
        },
      });

      // Bounded progress-HP gain (runs in capture_fog, strictly after construction).
      builder.system({
        id: 'frontline_td:combat.heal',
        phase: 'capture_fog',
        reads: [HealIntent],
        run(ctx) {
          const intents = ctx.read(HealIntent);
          if (intents.length === 0) {
            return;
          }
          syncMaxHealth(ctx);
          const ordered = intents
            .map((p, order) => ({ id: ctx.resolve(p.target as EntityHandle), p, order }))
            .filter((e): e is { id: EntityId; p: HealPayload; order: number } => e.id !== null)
            .sort((a, b) => a.id - b.id || a.order - b.order);
          const hp = ctx.write(healthW);
          const hpR = ctx.read(Health);
          for (const e of ordered) {
            if (ctx.isPendingDespawn(e.id) || !ctx.has(Health, e.id)) {
              continue;
            }
            const before = hpR.hp[e.id] ?? 0;
            const max = hpR.max[e.id] ?? 0;
            if (before <= 0 || max <= 0 || before >= max) {
              continue;
            }
            const fromBp = Math.max(0, Math.min(10000, Math.floor(e.p.fromBp)));
            const toBp = Math.max(fromBp, Math.min(10000, Math.floor(e.p.toBp)));
            if (toBp <= fromBp) {
              continue;
            }
            const maxBig = BigInt(max);
            const gain =
              Number((maxBig * BigInt(toBp)) / 10000n) - Number((maxBig * BigInt(fromBp)) / 10000n);
            if (gain > 0) {
              hp.hp[e.id] = Math.min(max, before + gain);
            }
          }
        },
      });

      // Inspector: hp, weapon ready/target, cost cargo stock.
      builder.inspector(COMBAT_INSPECTOR_ID, inspectCombatEntity);
    },
  };
}
