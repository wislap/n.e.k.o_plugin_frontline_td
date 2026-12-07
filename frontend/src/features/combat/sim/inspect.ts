// Inspector builder for combat entities (health + weapon ready/target/stock).
import type { EntityId } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { UnderConstruction } from '../../../kernel/index';
import { SLOT_EXPORT, SLOT_SITE } from '../../logistics/protocol';
import { CARGO_SLOTS, CargoStore, readLiveSlot, sget } from '../../logistics/sim/index';
import type { CombatInspection } from '../protocol';
import { FREE_COST_CARGO, Health, Weapon } from './components';

export function inspectCombatEntity(ctx: SystemContext, id: EntityId): CombatInspection | null {
  const hasHealth = ctx.has(Health, id);
  const hasWeapon = ctx.has(Weapon, id) && !ctx.has(UnderConstruction, id);
  if (!hasHealth && !hasWeapon) {
    return null;
  }
  const h = ctx.read(Health);
  const wp = ctx.read(Weapon);
  const store = ctx.read(CargoStore);
  const base = hasHealth
    ? {
        hp: h.hp[id] ?? 0,
        max: h.max[id] ?? 0,
      }
    : {
        hp: 0,
        max: 0,
      };
  if (hasWeapon) {
    const costCargo = wp.costCargo[id] ?? FREE_COST_CARGO;
    let costStock = 0;
    if (costCargo !== FREE_COST_CARGO && ctx.has(CargoStore, id)) {
      for (let i = 0; i < CARGO_SLOTS; i++) {
        if (
          sget(store, 'cargo', i, id) === costCargo &&
          (sget(store, 'flags', i, id) & (SLOT_SITE | SLOT_EXPORT)) === 0
        ) {
          const { amt: liveAmt } = readLiveSlot(ctx, store, i, id);
          costStock += liveAmt;
        }
      }
    }
    return {
      ...base,
      readyIn: Math.max(0, (wp.readyAt[id] ?? 0) - ctx.tick),
      target: wp.target[id] ?? 0,
      costCargo: costCargo === FREE_COST_CARGO ? -1 : costCargo,
      costStock,
    } satisfies CombatInspection;
  }
  return base satisfies CombatInspection;
}
