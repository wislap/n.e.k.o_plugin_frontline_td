// Purely stateless derived economic flow rates (passive CargoStore rates +
// active producers) for HUD readout. Sporadic burst drains (e.g. weapon shots)
// are emitted via LogisticsBurstConsumedEvent and smoothed client-side.
import type { EntityId } from '../../../core/index';
import { floorDiv, TICKS_PER_SECOND } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { Faction, OPERATIONAL_EXCLUDE } from '../../../kernel/index';
import { SupplyUpkeep } from '../protocol';
import { CARGO_SLOTS, CargoStore, EMPTY_CARGO } from './components';
import { sget } from './slots';

export type ProducerFlowFn = (
  ctx: SystemContext,
  faction: number,
  prodRate: number[],
  consRate: number[],
) => void;

export interface EconomicRateInput {
  cargoCount: number;
  cycleTicks: number;
  producerFlow: ProducerFlowFn;
}

export function computeEconomicRates(
  input: EconomicRateInput,
  ctx: SystemContext,
  faction: number,
): { prodRate: number[]; consRate: number[]; netRate: number[] } {
  const { cargoCount, cycleTicks, producerFlow } = input;
  const prodRate = new Array<number>(cargoCount).fill(0);
  const consRate = new Array<number>(cargoCount).fill(0);
  const netRate = new Array<number>(cargoCount).fill(0);
  if (cargoCount === 0) {
    return { prodRate, consRate, netRate };
  }

  const cycleDivisor = Math.max(1, cycleTicks);
  const store = ctx.read(CargoStore);
  const fac = ctx.read(Faction);
  for (const id of ctx.query([CargoStore, Faction], OPERATIONAL_EXCLUDE)) {
    const eid = id as EntityId;
    if ((fac.id[id] ?? 0) !== faction || ctx.isPendingDespawn(eid)) {
      continue;
    }
    for (let i = 0; i < CARGO_SLOTS; i++) {
      const cargo = sget(store, 'cargo', i, id);
      if (cargo === EMPTY_CARGO || cargo < 0 || cargo >= cargoCount) {
        continue;
      }
      const baseRate = sget(store, 'rate', i, id);
      if (baseRate > 0) {
        if (sget(store, 'amt', i, id) < sget(store, 'cap', i, id)) {
          prodRate[cargo] =
            (prodRate[cargo] ?? 0) +
            floorDiv(baseRate * TICKS_PER_SECOND * 2 + cycleDivisor, cycleDivisor * 2);
        }
      } else if (baseRate < 0) {
        const upkeep = ctx.stat(SupplyUpkeep, eid, Math.abs(baseRate));
        consRate[cargo] =
          (consRate[cargo] ?? 0) +
          floorDiv(upkeep * TICKS_PER_SECOND * 2 + cycleDivisor, cycleDivisor * 2);
      }
    }
  }

  producerFlow(ctx, faction, prodRate, consRate);

  for (let c = 0; c < cargoCount; c++) {
    netRate[c] = (prodRate[c] ?? 0) - (consRate[c] ?? 0);
  }
  return { prodRate, consRate, netRate };
}
