// Cycle plumbing: demand/export collection, and the per-direction flow
// ledger that tracks remaining payer budgets, per-link utilization shares
// and the cached budget tree (rebuilt only after a payer hits zero — the
// tree edges depend solely on payer budget > 0, so this is identical to
// rebuilding on every use).
import { floorDiv } from '../../../core/index';
import type { EntityId } from '../../../core/index';
import { Faction, InWorld, OPERATIONAL_EXCLUDE, UnderConstruction } from '../../../kernel/index';
import type { SystemContext } from '../../../kernel/index';
import { Position } from '../../movement/sim/index';
import { CARGO_RESERVE, CARGO_SURPLUS, SLOT_EXPORT, SLOT_SITE } from '../protocol';
import type { CargoView } from './slots';
import { sget, sset } from './slots';
import { buildBudgetTree } from './alloc';
import type { BudgetTree } from './alloc';
import type { FactionTopo } from './topology';
import { CargoStore, CARGO_SLOTS, EMPTY_CARGO } from './components';

export interface Demand {
  id: number;
  slot: number;
  cls: number;
  since: number;
  cargo: number;
}

export interface ExportSlot {
  id: number;
  slot: number;
  since: number;
  cargo: number;
}

// Open demand slots of a faction, oldest first within each priority class.
// An open demand with since = 0 (spawned before the encoding or filled
// then drained below cap without a rate tick) starts now: stamp tick + 1.
export function collectDemands(
  ctx: SystemContext,
  store: CargoView,
  faction: number,
  tick: number,
): Demand[] {
  const fac = ctx.read(Faction);
  const demands: Demand[] = [];
  const ids = ctx.query([CargoStore, Position, Faction, InWorld]);
  for (const id of ids) {
    if ((fac.id[id] ?? 0) !== faction || ctx.isPendingDespawn(id as EntityId)) {
      continue;
    }
    const uc = ctx.has(UnderConstruction, id as EntityId);
    for (let i = 0; i < CARGO_SLOTS; i++) {
      const cargo = sget(store, 'cargo', i, id);
      if (cargo === EMPTY_CARGO) {
        continue;
      }
      const flags = sget(store, 'flags', i, id);
      if ((flags & SLOT_EXPORT) !== 0) {
        continue;
      }
      if (uc && (flags & SLOT_SITE) === 0) {
        continue; // under-construction entities only demand site slots
      }
      if (sget(store, 'amt', i, id) >= sget(store, 'cap', i, id)) {
        continue;
      }
      let since = sget(store, 'since', i, id);
      if (since === 0) {
        since = tick + 1;
        sset(store, 'since', i, id, since);
      }
      demands.push({ id, slot: i, cls: sget(store, 'cls', i, id), since, cargo });
    }
  }
  return demands;
}

// Demand order: class rank (lifeline < adjustable order < reserve < surplus),
// then oldest first, then entity id, then slot.
export function rankDemands(demands: Demand[], order: readonly number[]): void {
  const rankOf = (cls: number): number => {
    if (cls === 0) {
      return 0;
    }
    if (cls === CARGO_RESERVE) {
      return order.length + 1;
    }
    if (cls === CARGO_SURPLUS) {
      return order.length + 2;
    }
    const idx = order.indexOf(cls);
    return idx < 0 ? order.length + 2 : 1 + idx;
  };
  demands.sort(
    (a, b) => rankOf(a.cls) - rankOf(b.cls) || a.since - b.since || a.id - b.id || a.slot - b.slot,
  );
}

// Export slots with cargo on hand, oldest first. Stamps `since = tick + 1`
// on any live export with `since === 0` so FIFO fairness holds uniformly.
export function collectExports(
  ctx: SystemContext,
  store: CargoView,
  faction: number,
  tick: number,
): ExportSlot[] {
  const fac = ctx.read(Faction);
  const out: ExportSlot[] = [];
  for (const id of ctx.query([CargoStore, Faction, InWorld], OPERATIONAL_EXCLUDE)) {
    if ((fac.id[id] ?? 0) !== faction || ctx.isPendingDespawn(id as EntityId)) {
      continue;
    }
    for (let i = 0; i < CARGO_SLOTS; i++) {
      const cargo = sget(store, 'cargo', i, id);
      if (cargo === EMPTY_CARGO || (sget(store, 'flags', i, id) & SLOT_EXPORT) === 0) {
        continue;
      }
      if (sget(store, 'amt', i, id) <= 0) {
        continue;
      }
      let since = sget(store, 'since', i, id);
      if (since === 0) {
        since = tick + 1;
        sset(store, 'since', i, id, since);
      }
      out.push({ id, slot: i, since, cargo });
    }
  }
  out.sort((a, b) => a.since - b.since || a.id - b.id || a.slot - b.slot);
  return out;
}

// One direction's flow bookkeeping: remaining budgets, per-link & per-side
// (link.a vs link.b payer) cost/volume totals, and the cached budget tree
// (null = rebuild).
export interface DirFlow {
  budgets: number[];
  flows: number[];
  // Per-endpoint payer travel cost: index = link * 2 + (payer === link.a ? 0 : 1).
  sideFlows: number[];
  // Cargo milli carried over each link this cycle (snapshot volume).
  vol: number[];
  // Per-endpoint payer volume: index = link * 2 + (payer === link.a ? 0 : 1).
  sideVol: number[];
  tree: BudgetTree | null;
}

export function newFlow(fullBudgets: readonly number[], linkCount: number): DirFlow {
  return {
    budgets: [...fullBudgets],
    flows: new Array<number>(linkCount).fill(0),
    sideFlows: new Array<number>(linkCount * 2).fill(0),
    vol: new Array<number>(linkCount).fill(0),
    sideVol: new Array<number>(linkCount * 2).fill(0),
    tree: null,
  };
}

export function flowTree(
  f: DirFlow,
  topo: FactionTopo,
  inbound: boolean,
  capBySide?: readonly number[],
): BudgetTree {
  return (f.tree ??= buildBudgetTree(topo, f.budgets, inbound, capBySide, f.sideVol));
}

function afterCharge(f: DirFlow, payer: number): void {
  if ((f.budgets[payer] ?? 0) <= 0) {
    f.tree = null;
  }
}

// Charge a link traversal to the active paying endpoint (`side = 0` for
// `link.a`, `1` for `link.b`) so dynamic reverse-traversal failovers keep
// independent per-payer volume caps and unified utilization accounting.
export function chargeLink(
  f: DirFlow,
  payer: number,
  link: number,
  side: 0 | 1,
  t: number,
  q: number,
  capBySide?: readonly number[],
): void {
  f.budgets[payer] = (f.budgets[payer] ?? 0) - t;
  f.flows[link] = (f.flows[link] ?? 0) + t;
  f.vol[link] = (f.vol[link] ?? 0) + q;
  const slot = link * 2 + side;
  f.sideFlows[slot] = (f.sideFlows[slot] ?? 0) + t;
  f.sideVol[slot] = (f.sideVol[slot] ?? 0) + q;
  if (
    (f.budgets[payer] ?? 0) <= 0 ||
    (capBySide !== undefined && (f.sideVol[slot] ?? 0) >= (capBySide[slot] ?? 0))
  ) {
    f.tree = null;
  }
}

// Last-mile charge: no link, but the payer can still saturate.
export function chargeLastMile(f: DirFlow, node: number, t: number): void {
  f.budgets[node] = (f.budgets[node] ?? 0) - t;
  afterCharge(f, node);
}

// Per-link bp shares plus saturation flags computed against the same active
// traversal payer(s) and unified full-budget denominator: a link direction
// is saturated when its active payer(s) ended within 1% of full budget.
export function utilization(
  f: DirFlow,
  topo: FactionTopo,
  fullBudgets: readonly number[],
): { bp: number[]; sat: number[] } {
  const bp = new Array<number>(topo.links.length).fill(0);
  const sat = new Array<number>(topo.links.length).fill(0);
  for (let i = 0; i < topo.links.length; i++) {
    const l = topo.links[i];
    if (l === undefined) {
      continue;
    }
    const tA = f.sideFlows[i * 2] ?? 0;
    const tB = f.sideFlows[i * 2 + 1] ?? 0;
    const totalT = tA + tB;
    if (totalT <= 0) {
      continue;
    }
    const fullA = tA > 0 ? (fullBudgets[l.a] ?? 0) : 0;
    const fullB = tB > 0 ? (fullBudgets[l.b] ?? 0) : 0;
    const den = fullA + fullB;
    if (den <= 0) {
      continue;
    }
    bp[i] = Math.min(10000, floorDiv(totalT * 10000, den));
    const remA = tA > 0 ? Math.max(0, f.budgets[l.a] ?? 0) : 0;
    const remB = tB > 0 ? Math.max(0, f.budgets[l.b] ?? 0) : 0;
    sat[i] = (remA + remB) * 100 <= den ? 1 : 0;
  }
  return { bp, sat };
}
