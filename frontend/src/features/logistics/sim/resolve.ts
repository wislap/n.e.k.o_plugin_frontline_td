// Per-tick resolution system (extracted from module.ts to keep it under
// the file-length ratchet): consume/deposit intents first, then the site
// conversion that swaps site slots for the operational store profile
// once UnderConstruction is gone.
import type { ContentDb, ResolvedStructure } from '../../../content/index';
import type { EntityHandle, EntityId } from '../../../core/index';
import type { SimBuilder, SystemContext, WriteView } from '../../../kernel/index';
import { Faction, UnderConstruction } from '../../../kernel/index';
import { ConstructionCompleted } from '../../construction/protocol';
import {
  CargoCapacity,
  ConsumeIntent,
  DepositIntent,
  SLOT_EXPORT,
  SLOT_SPAWN_FILLED,
  UNMET_NONE,
} from '../protocol';
import {
  CARGO_SLOTS,
  CargoStore,
  EMPTY_CARGO,
  PowerOffline,
  PowerOutModifier,
  SiteStore,
} from './components';
import { syncEntityEnergyModifiers } from './cycle';
import type { LogisticsEnv } from './env';
import { advanceAllBurstLedgers, recordBurstConsumption } from './flow-rates';
import { sget, sset, type CargoView } from './slots';

function structureHasLifelineEnergy(structure: ResolvedStructure, energyIdx: number): boolean {
  if (energyIdx < 0) {
    return false;
  }
  return (structure.stores ?? []).some(
    (s) => s.cargo === energyIdx && s.cls === 0 && !s.export && s.capacityMilli > 0,
  );
}

function convertCompletedSites(
  ctx: SystemContext,
  targetEnv: LogisticsEnv,
  targetDb: ContentDb,
): void {
  const sites = ctx.query([SiteStore], [UnderConstruction]);
  if (sites.length === 0) {
    return;
  }
  const site = ctx.read(SiteStore);
  let store: CargoView | null = null;
  let siteOut: WriteView<{ kind: 'u16'; converted: 'u8' }> | null = null;
  const targetSync = ctx.modifierEpoch() + 1;
  for (const id of sites) {
    if ((site.converted[id] ?? 0) === 1 || ctx.isPendingDespawn(id as EntityId)) {
      continue;
    }
    const eid = id as EntityId;
    const structure = targetDb.structures.byIndex(site.kind[id] ?? 0);
    if (structure === undefined) {
      continue;
    }
    store ??= ctx.write(targetEnv.cargoW);
    siteOut ??= ctx.write(targetEnv.siteW);
    const profiles = structure.stores ?? [];
    for (let i = 0; i < CARGO_SLOTS; i++) {
      const p = profiles[i];
      const baseCap = p?.capacityMilli ?? 0;
      const cap = baseCap > 0 ? Math.max(1, ctx.stat(CargoCapacity, eid, baseCap)) : 0;
      sset(store, 'cargo', i, id, p === undefined ? EMPTY_CARGO : p.cargo);
      sset(store, 'baseCap', i, id, baseCap);
      sset(store, 'cap', i, id, cap);
      sset(store, 'amt', i, id, 0);
      sset(store, 'cls', i, id, p?.cls ?? 0);
      sset(store, 'flags', i, id, p?.export === true ? SLOT_EXPORT : 0);
      sset(store, 'since', i, id, p !== undefined && !p.export && cap > 0 ? ctx.tick + 1 : 0);
      sset(store, 'rate', i, id, p?.rateMilliPerCycle ?? 0);
      sset(store, 'unmet', i, id, UNMET_NONE);
    }
    store.syncedEpoch[id] = ctx.hasEntityModifier(CargoCapacity, eid) ? 0 : targetSync;
    siteOut.converted[id] = 1;
  }
}

export function registerResolve(builder: SimBuilder, env: LogisticsEnv, db: ContentDb): void {
  let lastSyncedTarget = -1;
  let lastStructuralRev = -1;

  function syncCargoCapacities(ctx: SystemContext, targetEnv: LogisticsEnv): void {
    const targetSync = ctx.modifierEpoch() + 1;
    const structRev = ctx.structuralRevision();
    const hasAnyEntityMod = ctx.entityModifierCount(CargoCapacity) > 0;
    if (!hasAnyEntityMod && lastSyncedTarget === targetSync && lastStructuralRev === structRev) {
      return;
    }
    const store = ctx.write(targetEnv.cargoW);
    for (const id of ctx.query([CargoStore])) {
      const eid = id as EntityId;
      if (ctx.isPendingDespawn(eid)) {
        continue;
      }
      const hasEntityMod = hasAnyEntityMod && ctx.hasEntityModifier(CargoCapacity, eid);
      if ((store.syncedEpoch[id] ?? 0) === targetSync && !hasEntityMod) {
        continue;
      }
      for (let i = 0; i < CARGO_SLOTS; i++) {
        const baseCap = sget(store, 'baseCap', i, id);
        if (baseCap <= 0) {
          continue;
        }
        const flags = sget(store, 'flags', i, id);
        const spawnFilled = (flags & SLOT_SPAWN_FILLED) !== 0;
        if (spawnFilled) {
          sset(store, 'flags', i, id, flags & ~SLOT_SPAWN_FILLED);
        }
        const newCap = Math.max(1, ctx.stat(CargoCapacity, eid, baseCap));
        const oldCap = sget(store, 'cap', i, id);
        if (newCap === oldCap) {
          continue;
        }
        const isExport = (flags & SLOT_EXPORT) !== 0;
        sset(store, 'cap', i, id, newCap);
        if (spawnFilled) {
          sset(store, 'amt', i, id, newCap);
          sset(store, 'since', i, id, 0);
          sset(store, 'unmet', i, id, UNMET_NONE);
        } else {
          const amt = Math.min(sget(store, 'amt', i, id), newCap);
          const since = sget(store, 'since', i, id);
          sset(store, 'amt', i, id, amt);
          if (!isExport) {
            if (amt < newCap && since === 0) {
              sset(store, 'since', i, id, ctx.tick + 1);
            } else if (amt >= newCap) {
              sset(store, 'since', i, id, 0);
              sset(store, 'unmet', i, id, UNMET_NONE);
            }
          }
        }
      }
      store.syncedEpoch[id] = hasEntityMod ? 0 : targetSync;
    }
    lastSyncedTarget = targetSync;
    lastStructuralRev = structRev;
  }

  builder.onAfterStructural((ctx) => {
    convertCompletedSites(ctx, env, db);
    syncCargoCapacities(ctx, env);
  });

  builder.system({
    id: 'frontline_td:logistics.resolve',
    phase: 'logistics',
    reads: [ConsumeIntent, DepositIntent],
    run(ctx) {
      advanceAllBurstLedgers(env.burstLedgers, ctx.tick);
      convertCompletedSites(ctx, env, db);
      syncCargoCapacities(ctx, env);
      env.syncServiceLayer(ctx);
      const store = ctx.write(env.cargoW);
      const fac = ctx.read(Faction);
      const cargoCount = db.cargos.list.length;
      const energyTouched = new Set<EntityId>();
      for (const p of ctx.read(ConsumeIntent)) {
        const id = ctx.resolve(p.handle as EntityHandle);
        if (id === null || ctx.isPendingDespawn(id) || !ctx.has(CargoStore, id)) {
          continue;
        }
        for (let i = 0; i < CARGO_SLOTS; i++) {
          const prevAmt = sget(store, 'amt', i, id);
          if (sget(store, 'cargo', i, id) === p.cargo && prevAmt > 0) {
            const nextAmt = Math.max(0, prevAmt - p.amount);
            sset(store, 'amt', i, id, nextAmt);
            const consumed = prevAmt - nextAmt;
            if (consumed > 0 && p.source !== 'production' && ctx.has(Faction, id)) {
              recordBurstConsumption(
                env.burstLedgers,
                cargoCount,
                fac.id[id] ?? 0,
                ctx.tick,
                p.cargo,
                consumed,
              );
            }
            const flags = sget(store, 'flags', i, id);
            const cap = sget(store, 'cap', i, id);
            if ((flags & SLOT_EXPORT) === 0 && nextAmt < cap && sget(store, 'since', i, id) === 0) {
              sset(store, 'since', i, id, ctx.tick + 1);
            }
            if (p.cargo === env.energyIdx && (flags & SLOT_EXPORT) === 0) {
              energyTouched.add(id);
            }
            break;
          }
        }
      }
      // On non-cycle ticks, sync blackout/low energy modifiers immediately on
      // ConsumeIntent depletion (ADR 0068 hard-stop); cycle ticks run full
      // syncEnergyModifiers right after allocation in the same phase.
      if (energyTouched.size > 0 && ctx.tick % env.cfg.cycleTicks !== 0) {
        const sorted = [...energyTouched].sort((a, b) => a - b);
        for (const eid of sorted) {
          syncEntityEnergyModifiers(env, ctx, store, eid);
        }
      }
      for (const p of ctx.read(DepositIntent)) {
        const id = ctx.resolve(p.handle as EntityHandle);
        if (id === null || ctx.isPendingDespawn(id) || !ctx.has(CargoStore, id)) {
          continue;
        }
        for (let i = 0; i < CARGO_SLOTS; i++) {
          if (
            sget(store, 'cargo', i, id) === p.cargo &&
            (sget(store, 'flags', i, id) & SLOT_EXPORT) !== 0
          ) {
            sset(
              store,
              'amt',
              i,
              id,
              Math.min(sget(store, 'cap', i, id), sget(store, 'amt', i, id) + p.amount),
            );
            break;
          }
        }
      }
      // Remove SiteStore marker once UnderConstruction is gone and operational slots are live.
      // Sync energy modifiers immediately as a safety net for sites that bypassed
      // ConstructionCompleted (e.g. direct component removal in tests).
      for (const id of ctx.query([SiteStore], [UnderConstruction])) {
        const eid = id as EntityId;
        if (ctx.isPendingDespawn(eid)) {
          continue;
        }
        syncEntityEnergyModifiers(env, ctx, store, eid);
        const handle = ctx.handleOf(eid);
        if (handle !== null) {
          ctx.removeComponent(env.siteW, handle);
        }
      }
    },
  });

  // Immediately tag newly completed 0-power structures as PowerOffline (and
  // armed ones with PowerOutModifier) in capture_fog on their completion tick
  // so the tags land atomically with UnderConstruction removal at tick end.
  builder.system({
    id: 'frontline_td:logistics.sync_completed_power',
    phase: 'capture_fog',
    reads: [ConstructionCompleted],
    run(ctx) {
      for (const ev of ctx.read(ConstructionCompleted)) {
        const structure = db.structures.byIndex(ev.kind);
        if (structure === undefined || !structureHasLifelineEnergy(structure, env.energyIdx)) {
          continue;
        }
        const handle = ev.handle as EntityHandle;
        const eid = ctx.resolve(handle);
        if (eid === null || ctx.isPendingDespawn(eid)) {
          continue;
        }
        if (!ctx.has(PowerOffline, eid)) {
          ctx.addComponent(env.powerOfflineW, handle);
        }
        if (env.hasWeapon(ctx, eid) && !ctx.has(PowerOutModifier, eid)) {
          ctx.addComponent(env.powerOutW, handle, { value: -10000 });
        }
      }
    },
  });
}
