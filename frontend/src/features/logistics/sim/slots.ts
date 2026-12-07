// Slot-array helpers: a CargoStore carries 4 slots exposed as per-slot
// field groups (cargo0..3, cap0..3, ...). sget/sset index them by slot.
import type { ResolvedStructure } from '../../../content/index';
import type { EntityId, StatDef } from '../../../core/index';
import type {
  ComponentWriter,
  ReadonlyNumberArray,
  SystemContext,
  WriteView,
} from '../../../kernel/index';
import { CargoCapacity, SLOT_EXPORT, SLOT_SITE } from '../protocol';
import { CARGO_SLOTS, CargoStore, PowerOffline } from './components';

export type CargoFields = (typeof CargoStore)['fields'];
export type CargoView = WriteView<CargoFields>;
export type CargoRead = { [K in keyof CargoFields]: ReadonlyNumberArray };
export type ModWriter = ComponentWriter<{ value: 'i32' }>;
export type TagWriter = ComponentWriter<Record<string, never>>;

const SLOT_FIELDS = {
  cargo: ['cargo0', 'cargo1', 'cargo2', 'cargo3'],
  baseCap: ['baseCap0', 'baseCap1', 'baseCap2', 'baseCap3'],
  cap: ['cap0', 'cap1', 'cap2', 'cap3'],
  amt: ['amt0', 'amt1', 'amt2', 'amt3'],
  cls: ['cls0', 'cls1', 'cls2', 'cls3'],
  flags: ['flags0', 'flags1', 'flags2', 'flags3'],
  since: ['since0', 'since1', 'since2', 'since3'],
  rate: ['rate0', 'rate1', 'rate2', 'rate3'],
  unmet: ['unmet0', 'unmet1', 'unmet2', 'unmet3'],
} as const;
export type SlotGroup = keyof typeof SLOT_FIELDS;

export function sget(store: CargoRead, group: SlotGroup, i: number, id: number): number {
  const key = SLOT_FIELDS[group][i];
  return key === undefined ? 0 : (store[key][id] ?? 0);
}

export function sset(store: CargoView, group: SlotGroup, i: number, id: number, v: number): void {
  const key = SLOT_FIELDS[group][i];
  if (key !== undefined) {
    (store[key] as Int32Array)[id] = v;
  }
}

// Read live slot capacity and clamped amount from a CargoStore without waiting
// for Logistics' Phase-7 epoch sync (ADR 0067 / Phase 1-6 callers).
export function readLiveSlot(
  ctx: { stat(def: StatDef, id: EntityId, base: number): number },
  store: CargoRead,
  slot: number,
  id: EntityId,
): { readonly cap: number; readonly amt: number } {
  const baseCap = sget(store, 'baseCap', slot, id);
  const rawAmt = sget(store, 'amt', slot, id);
  if (baseCap <= 0) {
    const rawCap = sget(store, 'cap', slot, id);
    return { cap: rawCap, amt: rawCap > 0 ? Math.min(rawAmt, rawCap) : rawAmt };
  }
  const cap = Math.max(1, ctx.stat(CargoCapacity, id, baseCap));
  return { cap, amt: Math.min(rawAmt, cap) };
}

// True when a structure definition declares a non-export lifeline energy slot.
// Shared by logistics completion power sync and construction faction grants.
export function structureHasLifelineEnergy(
  structure: ResolvedStructure,
  energyIdx: number,
): boolean {
  if (energyIdx < 0) {
    return false;
  }
  return (structure.stores ?? []).some(
    (s) => s.cargo === energyIdx && s.cls === 0 && !s.export && s.capacityMilli > 0,
  );
}

// Live lifeline-energy offline predicate shared by logistics, vision, and
// construction grants: reads the live non-export lifeline energy slot amount
// when present (so same-tick allocation/depletion takes effect immediately
// before tick-end applyStructural), falling back to the PowerOffline tag.
export function isEntityPowerOffline(ctx: SystemContext, id: EntityId, energyIdx: number): boolean {
  if (energyIdx >= 0 && ctx.has(CargoStore, id)) {
    const store = ctx.read(CargoStore);
    for (let i = 0; i < CARGO_SLOTS; i++) {
      if (
        sget(store, 'cargo', i, id) === energyIdx &&
        sget(store, 'cls', i, id) === 0 &&
        (sget(store, 'flags', i, id) & (SLOT_EXPORT | SLOT_SITE)) === 0 &&
        sget(store, 'cap', i, id) > 0
      ) {
        return sget(store, 'amt', i, id) === 0;
      }
    }
  }
  return ctx.has(PowerOffline, id);
}
