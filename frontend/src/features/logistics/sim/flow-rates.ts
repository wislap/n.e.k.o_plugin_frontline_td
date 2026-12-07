// Purely derived economic flow ledger (passive CargoStore rates + active
// producers + 5s sliding-window non-production consumption) for HUD readout.
import type { EntityId } from '../../../core/index';
import { floorDiv, TICKS_PER_SECOND } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { Faction, OPERATIONAL_EXCLUDE } from '../../../kernel/index';
import { SupplyUpkeep } from '../protocol';
import { CARGO_SLOTS, CargoStore, EMPTY_CARGO } from './components';
import { sget } from './slots';

const BURST_BUCKET_TICKS = 5;
const BURST_BUCKETS = 20;
const BURST_WINDOW_TICKS = BURST_BUCKET_TICKS * BURST_BUCKETS;

export interface BurstFlowLedger {
  cargoCount: number;
  lastBucket: number;
  buckets: Int32Array;
  totals: Int32Array;
}

export type ProducerFlowFn = (
  ctx: SystemContext,
  faction: number,
  prodRate: number[],
  consRate: number[],
) => void;

function bucketOf(tick: number): number {
  return Math.floor(tick / BURST_BUCKET_TICKS);
}

function slotOf(bucket: number): number {
  return ((bucket % BURST_BUCKETS) + BURST_BUCKETS) % BURST_BUCKETS;
}

function advanceBurstLedger(ledger: BurstFlowLedger, tick: number): void {
  const curBucket = bucketOf(tick);
  if (curBucket <= ledger.lastBucket) {
    return;
  }
  const steps = curBucket - ledger.lastBucket;
  if (steps >= BURST_BUCKETS) {
    ledger.buckets.fill(0);
    ledger.totals.fill(0);
    ledger.lastBucket = curBucket;
    return;
  }
  const { cargoCount, buckets, totals } = ledger;
  for (let b = ledger.lastBucket + 1; b <= curBucket; b++) {
    const base = slotOf(b) * cargoCount;
    for (let c = 0; c < cargoCount; c++) {
      const old = buckets[base + c] ?? 0;
      if (old !== 0) {
        totals[c] = (totals[c] ?? 0) - old;
        buckets[base + c] = 0;
      }
    }
  }
  ledger.lastBucket = curBucket;
}

export function advanceAllBurstLedgers(
  ledgers: ReadonlyMap<number, BurstFlowLedger>,
  tick: number,
): void {
  for (const ledger of ledgers.values()) {
    advanceBurstLedger(ledger, tick);
  }
}

export function recordBurstConsumption(
  ledgers: Map<number, BurstFlowLedger>,
  cargoCount: number,
  faction: number,
  tick: number,
  cargo: number,
  amountMilli: number,
): void {
  if (amountMilli <= 0 || cargo < 0 || cargo >= cargoCount) {
    return;
  }
  let ledger = ledgers.get(faction);
  if (ledger === undefined) {
    ledger = {
      cargoCount,
      lastBucket: bucketOf(tick),
      buckets: new Int32Array(BURST_BUCKETS * cargoCount),
      totals: new Int32Array(cargoCount),
    };
    ledgers.set(faction, ledger);
  } else {
    advanceBurstLedger(ledger, tick);
  }
  const idx = slotOf(bucketOf(tick)) * cargoCount + cargo;
  ledger.buckets[idx] = (ledger.buckets[idx] ?? 0) + amountMilli;
  ledger.totals[cargo] = (ledger.totals[cargo] ?? 0) + amountMilli;
}

export interface EconomicRateInput {
  cargoCount: number;
  cycleTicks: number;
  producerFlow: ProducerFlowFn;
  burstLedgers: ReadonlyMap<number, BurstFlowLedger>;
}

export function computeEconomicRates(
  input: EconomicRateInput,
  ctx: SystemContext,
  faction: number,
): { prodRate: number[]; consRate: number[]; netRate: number[] } {
  const { cargoCount, cycleTicks, producerFlow, burstLedgers } = input;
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

  const ledger = burstLedgers.get(faction);
  if (ledger !== undefined) {
    for (let c = 0; c < cargoCount; c++) {
      const burstMilli = ledger.totals[c] ?? 0;
      if (burstMilli > 0) {
        consRate[c] =
          (consRate[c] ?? 0) +
          floorDiv(burstMilli * TICKS_PER_SECOND * 2 + BURST_WINDOW_TICKS, BURST_WINDOW_TICKS * 2);
      }
    }
  }

  for (let c = 0; c < cargoCount; c++) {
    netRate[c] = (prodRate[c] ?? 0) - (consRate[c] ?? 0);
  }
  return { prodRate, consRate, netRate };
}
