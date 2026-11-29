// Per-tick resolution system (extracted from module.ts to keep it under
// the file-length ratchet): consume/deposit intents first, then the site
// conversion that swaps site slots for the operational store profile
// once UnderConstruction is gone.
import type { ContentDb } from '../../../content/index';
import type { EntityHandle, EntityId } from '../../../core/index';
import type { SimBuilder, SystemContext } from '../../../kernel/index';
import { UnderConstruction } from '../../../kernel/index';
import {
  CargoCapacity,
  ConsumeIntent,
  DepositIntent,
  SLOT_EXPORT,
  SLOT_SPAWN_FILLED,
  UNMET_NONE,
} from '../protocol';
import { CARGO_SLOTS, CargoStore, EMPTY_CARGO, SiteStore } from './components';
import type { LogisticsEnv } from './env';
import { sget, sset } from './slots';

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
    syncCargoCapacities(ctx, env);
  });

  builder.system({
    id: 'frontline_td:logistics.resolve',
    phase: 'logistics',
    reads: [ConsumeIntent, DepositIntent],
    run(ctx) {
      syncCargoCapacities(ctx, env);
      const store = ctx.write(env.cargoW);
      const targetSync = ctx.modifierEpoch() + 1;
      for (const p of ctx.read(ConsumeIntent)) {
        const id = ctx.resolve(p.handle as EntityHandle);
        if (id === null || !ctx.has(CargoStore, id)) {
          continue;
        }
        for (let i = 0; i < CARGO_SLOTS; i++) {
          if (sget(store, 'cargo', i, id) === p.cargo && sget(store, 'amt', i, id) > 0) {
            sset(store, 'amt', i, id, Math.max(0, sget(store, 'amt', i, id) - p.amount));
            break;
          }
        }
      }
      for (const p of ctx.read(DepositIntent)) {
        const id = ctx.resolve(p.handle as EntityHandle);
        if (id === null || !ctx.has(CargoStore, id)) {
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
      // Site conversion: once UnderConstruction is gone the site slots
      // become the structure's operational store profile.
      const site = ctx.read(SiteStore);
      for (const id of ctx.query([SiteStore], [UnderConstruction])) {
        const structure = db.structures.byIndex(site.kind[id] ?? 0);
        const handle = ctx.handleOf(id as EntityId);
        if (structure === undefined || handle === null) {
          continue;
        }
        const profiles = structure.stores ?? [];
        for (let i = 0; i < CARGO_SLOTS; i++) {
          const p = profiles[i];
          const baseCap = p?.capacityMilli ?? 0;
          const cap =
            baseCap > 0 ? Math.max(1, ctx.stat(CargoCapacity, id as EntityId, baseCap)) : 0;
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
        store.syncedEpoch[id] = ctx.hasEntityModifier(CargoCapacity, id as EntityId)
          ? 0
          : targetSync;
        ctx.removeComponent(env.siteW, handle);
      }
    },
  });
}
