// Per-cycle allocation (runs every cfg.cycleTicks ticks, offset 0):
// rates first, then two-pass lifeline triage + FIFO outbound demands across
// cascading candidate attaches, reserve fallback, inbound exports,
// non-export lifeline energy modifiers, and link-utilization bookkeeping.
import type { EntityId, FactionId } from '../../../core/index';
import { floorDiv } from '../../../core/index';
import type { SystemContext } from '../../../kernel/index';
import { Faction, OPERATIONAL_EXCLUDE, UnderConstruction } from '../../../kernel/index';
import { Mover, Position } from '../../movement/sim/index';
import {
  LogisticsLoad,
  SLOT_EXPORT,
  SLOT_FROM_RESERVE,
  SupplyUpkeep,
  UNMET_DISCONNECTED,
  UNMET_INTERCEPTED,
  UNMET_NONE,
  UNMET_NOT_COVERED,
  UNMET_NO_CAPACITY,
} from '../protocol';
import {
  INF,
  effectiveVehicles,
  firstBlockedPayer,
  fullTree,
  qMax,
  travelCost,
  treePath,
  type BudgetTree,
} from './alloc';
import { candidateAttaches } from './cascade';
import {
  CARGO_SLOTS,
  EMPTY_CARGO,
  EnergyEmptyModifier,
  EnergyLowModifier,
  PowerOffline,
  PowerOutModifier,
  CargoStore,
} from './components';
import {
  deliverDemandToTarget,
  finalizeDemandUnmet,
  pathAllocationCap,
  pickBetterFailure,
  type DeliveryFailure,
} from './delivery';
import type { Attach, FactionState, LogisticsEnv } from './env';
import { interceptReductions } from './intercept';
import {
  chargeLastMile,
  chargeLink,
  collectDemands,
  collectExports,
  flowTree,
  newFlow,
  rankDemands,
  utilization,
  type Demand,
  type DirFlow,
} from './flow';
import { sget, sset, type CargoView } from './slots';
import type { FactionTopo } from './topology';

function applySlotRates(ctx: SystemContext, store: CargoView, faction: number, tick: number): void {
  const fac = ctx.read(Faction);
  for (const id of ctx.query([CargoStore, Faction])) {
    if ((fac.id[id] ?? 0) !== faction || ctx.isPendingDespawn(id as EntityId)) {
      continue;
    }
    store.bottleneck[id] = 0;
    const uc = ctx.has(UnderConstruction, id as EntityId);
    for (let i = 0; i < CARGO_SLOTS; i++) {
      if (sget(store, 'cargo', i, id) === EMPTY_CARGO) {
        continue;
      }
      sset(store, 'flags', i, id, sget(store, 'flags', i, id) & ~SLOT_FROM_RESERVE);
      if (uc) {
        continue;
      }
      const cap = sget(store, 'cap', i, id);
      const amt = sget(store, 'amt', i, id);
      const baseRate = sget(store, 'rate', i, id);
      const rate =
        baseRate < 0 ? -ctx.stat(SupplyUpkeep, id as EntityId, Math.abs(baseRate)) : baseRate;
      const next = Math.min(cap, Math.max(0, amt + rate));
      sset(store, 'amt', i, id, next);
      const isExport = (sget(store, 'flags', i, id) & SLOT_EXPORT) !== 0;
      if (isExport) {
        // Export slot: since = first transition from empty to non-empty, encoded tick + 1.
        if (amt <= 0 && next > 0) {
          sset(store, 'since', i, id, tick + 1);
        } else if (next <= 0) {
          sset(store, 'since', i, id, 0);
        }
      } else {
        // Demand slot: since = first drop below full, encoded tick + 1 (0 = none).
        if (amt >= cap && next < cap) {
          sset(store, 'since', i, id, tick + 1);
        } else if (next >= cap) {
          sset(store, 'since', i, id, 0);
        }
      }
    }
  }
}

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

// Per-link, per-endpoint-payer intercepted volume caps:
// capBySide[i * 2 + 0] = cap when link.a pays, capBySide[i * 2 + 1] = cap when link.b pays.
// Computing both directions from each active endpoint's budget/load prevents
// dynamic reverse-traversal failovers from being throttled by the static fullTree payer.
function linkSideCaps(
  topo: FactionTopo,
  fullB: readonly number[],
  red: readonly number[],
  nodeLoads: readonly number[],
): number[] {
  const out = new Array<number>(topo.links.length * 2).fill(0);
  for (let i = 0; i < topo.links.length; i++) {
    const l = topo.links[i];
    if (l === undefined) {
      continue;
    }
    const factor = BigInt(Math.max(0, 10000 - (red[i] ?? 0)));
    const capA =
      (BigInt(qMax(fullB[l.a] ?? 0, l.cost, nodeLoads[l.a] ?? 1, l.m)) * factor) / 10000n;
    const capB =
      (BigInt(qMax(fullB[l.b] ?? 0, l.cost, nodeLoads[l.b] ?? 1, l.m)) * factor) / 10000n;
    out[i * 2] = capA > MAX_SAFE_BIG ? Number.MAX_SAFE_INTEGER : Number(capA);
    out[i * 2 + 1] = capB > MAX_SAFE_BIG ? Number.MAX_SAFE_INTEGER : Number(capB);
  }
  return out;
}

// Per-link reported snapshot quota matching the active traversal payer(s),
// falling back to the fullTree nominal payer when the link was idle.
function reportedLinkQuotas(
  topo: FactionTopo,
  full: BudgetTree,
  flow: DirFlow,
  capBySide: readonly number[],
  inbound: boolean,
): number[] {
  return topo.links.map((l, i) => {
    const usedA = (flow.sideFlows[i * 2] ?? 0) > 0;
    const usedB = (flow.sideFlows[i * 2 + 1] ?? 0) > 0;
    if (usedA && usedB) {
      return (capBySide[i * 2] ?? 0) + (capBySide[i * 2 + 1] ?? 0);
    }
    if (usedA) {
      return capBySide[i * 2] ?? 0;
    }
    if (usedB) {
      return capBySide[i * 2 + 1] ?? 0;
    }
    const nearerIsA = (full.dist[l.a] ?? INF) <= (full.dist[l.b] ?? INF);
    const payerSide = inbound ? (nearerIsA ? 1 : 0) : nearerIsA ? 0 : 1;
    return capBySide[i * 2 + payerSide] ?? 0;
  });
}

function fillBpOf(store: CargoView, d: Demand): number {
  const cap = Math.max(1, sget(store, 'cap', d.slot, d.id));
  return floorDiv(sget(store, 'amt', d.slot, d.id) * 10000, cap);
}

// Why Not merge outbound & inbound:
// Outbound demands and inbound exports differ structurally beyond direction:
// 1. Outbound is gated by warehouse stock (`state.stock`), runs two-pass
//    lifeline triage, falls back across covering nodes' `CARGO_RESERVE` slots
//    via last-mile delivery, and tracks shortages in `state.unmet` /
//    `SLOT_FROM_RESERVE`.
// 2. Inbound ships unbounded into warehouse stock (`state.stock += q`), uses
//    reversed payer direction (`inbound = true`), has no reserve fallback,
//    and tallies failures in `state.unmetExport`.
// Keeping two dedicated loops avoids boolean-flag tangles while sharing
// `pathAllocationCap` and `candidateAttaches` for the genuinely isomorphic math.
function allocateOutbound(
  env: LogisticsEnv,
  ctx: SystemContext,
  store: CargoView,
  topo: FactionTopo,
  state: FactionState,
  full: BudgetTree,
  outF: DirFlow,
  capBySide: readonly number[],
  red: readonly number[],
  nodeLoads: readonly number[],
  faction: number,
): void {
  const pos = ctx.read(Position);
  const demands = collectDemands(ctx, store, faction, ctx.tick);
  const attachCache = new Map<number, Attach[]>();
  const attachesFor = (id: number): Attach[] => {
    let list = attachCache.get(id);
    if (list === undefined) {
      list = candidateAttaches(env, ctx, topo, id, pos.x[id] ?? 0, pos.y[id] ?? 0);
      attachCache.set(id, list);
    }
    return list;
  };

  const lifeline: Demand[] = [];
  const rest: Demand[] = [];
  for (const d of demands) {
    if (d.cls === 0) {
      lifeline.push(d);
    } else {
      rest.push(d);
    }
  }

  const sortLifeline = (): void => {
    lifeline.sort(
      (a, b) =>
        fillBpOf(store, a) - fillBpOf(store, b) ||
        a.since - b.since ||
        a.id - b.id ||
        a.slot - b.slot,
    );
  };

  // Pass 1 (lifeline emergency floor): wake critically depleted slots to
  // lowThresholdBp (30%) before any lifeline slot tops up to 100%.
  sortLifeline();
  for (const d of lifeline) {
    const cap = sget(store, 'cap', d.slot, d.id);
    const floorAmt = floorDiv(cap * env.cfg.lowThresholdBp, 10000);
    if (sget(store, 'amt', d.slot, d.id) >= floorAmt) {
      continue;
    }
    const attaches = attachesFor(d.id);
    if (attaches.length === 0) {
      continue;
    }
    deliverDemandToTarget(
      env,
      ctx,
      store,
      topo,
      state,
      full,
      outF,
      capBySide,
      red,
      nodeLoads,
      d,
      attaches,
      floorAmt,
    );
  }

  // Pass 2 (lifeline top-up to 100%) and final unmet accounting.
  sortLifeline();
  for (const d of lifeline) {
    const attaches = attachesFor(d.id);
    if (attaches.length === 0) {
      sset(store, 'unmet', d.slot, d.id, UNMET_NOT_COVERED);
      state.unmet[UNMET_NOT_COVERED] = (state.unmet[UNMET_NOT_COVERED] ?? 0) + 1;
      continue;
    }
    const cap = sget(store, 'cap', d.slot, d.id);
    const failure = deliverDemandToTarget(
      env,
      ctx,
      store,
      topo,
      state,
      full,
      outF,
      capBySide,
      red,
      nodeLoads,
      d,
      attaches,
      cap,
    );
    finalizeDemandUnmet(ctx, store, state, d, failure);
  }

  // Non-lifeline classes (construction, production, reserve, surplus) keep FIFO order.
  rankDemands(rest, state.priorities);
  for (const d of rest) {
    const attaches = attachesFor(d.id);
    if (attaches.length === 0) {
      sset(store, 'unmet', d.slot, d.id, UNMET_NOT_COVERED);
      state.unmet[UNMET_NOT_COVERED] = (state.unmet[UNMET_NOT_COVERED] ?? 0) + 1;
      continue;
    }
    const cap = sget(store, 'cap', d.slot, d.id);
    const failure = deliverDemandToTarget(
      env,
      ctx,
      store,
      topo,
      state,
      full,
      outF,
      capBySide,
      red,
      nodeLoads,
      d,
      attaches,
      cap,
    );
    finalizeDemandUnmet(ctx, store, state, d, failure);
  }
}

function allocateInbound(
  env: LogisticsEnv,
  ctx: SystemContext,
  store: CargoView,
  topo: FactionTopo,
  state: FactionState,
  full: BudgetTree,
  inF: DirFlow,
  capBySide: readonly number[],
  red: readonly number[],
  nodeLoads: readonly number[],
  faction: number,
): void {
  const { dirt } = env;
  const pos = ctx.read(Position);
  for (const e of collectExports(ctx, store, faction, ctx.tick)) {
    const attaches = ctx.has(Position, e.id as EntityId)
      ? candidateAttaches(env, ctx, topo, e.id, pos.x[e.id] ?? 0, pos.y[e.id] ?? 0)
      : (() => {
          const single = env.attachOf(ctx, topo, e.id, 0, 0);
          return single === null ? [] : [single];
        })();
    if (attaches.length === 0) {
      sset(store, 'unmet', e.slot, e.id, UNMET_NOT_COVERED);
      state.unmetExport[UNMET_NOT_COVERED] = (state.unmetExport[UNMET_NOT_COVERED] ?? 0) + 1;
      continue;
    }

    let failure: DeliveryFailure = { unmet: UNMET_NONE, bottleneckId: 0 };
    for (const attach of attaches) {
      if (sget(store, 'amt', e.slot, e.id) <= 0) {
        break;
      }
      while (sget(store, 'amt', e.slot, e.id) > 0) {
        const tree = flowTree(inF, topo, true, capBySide);
        if (tree.reachable[attach.node] !== 1) {
          if (full.reachable[attach.node] === 1) {
            const blocked = firstBlockedPayer(
              topo,
              full,
              attach.node,
              true,
              inF.budgets,
              capBySide,
              inF.sideVol,
              red,
            );
            failure = pickBetterFailure(
              failure,
              blocked.intercepted ? UNMET_INTERCEPTED : UNMET_NO_CAPACITY,
              topo.nodes[blocked.payer < 0 ? attach.node : blocked.payer]?.id ?? 0,
            );
          } else {
            failure = pickBetterFailure(
              failure,
              UNMET_DISCONNECTED,
              topo.nodes[attach.node]?.id ?? 0,
            );
          }
          break;
        }
        const path = treePath(topo, tree, attach.node, true);
        if (path === null) {
          failure = pickBetterFailure(
            failure,
            UNMET_DISCONNECTED,
            topo.nodes[attach.node]?.id ?? 0,
          );
          break;
        }
        const { capQ, bneck, intercepted } = pathAllocationCap(
          topo,
          inF,
          capBySide,
          red,
          path,
          attach,
          nodeLoads,
          dirt,
        );
        const q = Math.min(sget(store, 'amt', e.slot, e.id), capQ);
        if (q <= 0) {
          failure = pickBetterFailure(
            failure,
            intercepted ? UNMET_INTERCEPTED : UNMET_NO_CAPACITY,
            topo.nodes[bneck]?.id ?? 0,
          );
          break;
        }
        sset(store, 'amt', e.slot, e.id, sget(store, 'amt', e.slot, e.id) - q);
        state.stock[e.cargo] = (state.stock[e.cargo] ?? 0) + q;
        for (const { payer, link } of path) {
          const l = topo.links[link];
          if (l === undefined) {
            continue;
          }
          const side: 0 | 1 = payer === l.a ? 0 : 1;
          chargeLink(
            inF,
            payer,
            link,
            side,
            travelCost(l.cost, q, nodeLoads[payer] ?? 1, l.m),
            q,
            capBySide,
          );
        }
        if (attach.lastMile > 0) {
          chargeLastMile(
            inF,
            attach.node,
            travelCost(attach.lastMile, q, nodeLoads[attach.node] ?? 1, dirt),
          );
        }
      }
    }

    if (sget(store, 'amt', e.slot, e.id) <= 0) {
      sset(store, 'unmet', e.slot, e.id, UNMET_NONE);
      sset(store, 'since', e.slot, e.id, 0);
    } else {
      const unmet = failure.unmet === UNMET_NONE ? UNMET_NO_CAPACITY : failure.unmet;
      sset(store, 'unmet', e.slot, e.id, unmet);
      state.unmetExport[unmet] = (state.unmetExport[unmet] ?? 0) + 1;
      if ((store.bottleneck[e.id] ?? 0) === 0 && failure.bottleneckId > 0) {
        const bh = ctx.handleOf(failure.bottleneckId as EntityId);
        store.bottleneck[e.id] = bh === null ? 0 : Number(bh);
      }
    }
  }
}

export function syncEntityEnergyModifiers(
  env: LogisticsEnv,
  ctx: SystemContext,
  store: CargoView,
  eid: EntityId,
): void {
  const { cfg, energyIdx, lowW, emptyW, powerOutW, powerOfflineW } = env;
  if (
    energyIdx < 0 ||
    ctx.isPendingDespawn(eid) ||
    ctx.has(UnderConstruction, eid) ||
    !ctx.has(CargoStore, eid)
  ) {
    return;
  }
  const id = Number(eid);
  // Scope to non-export lifeline energy slots only so depots, power plants,
  // factories and mines never catch MoveSpeed, PowerOut, or PowerOffline penalties.
  let eSlot = -1;
  for (let i = 0; i < CARGO_SLOTS; i++) {
    if (
      sget(store, 'cargo', i, id) === energyIdx &&
      sget(store, 'cls', i, id) === 0 &&
      (sget(store, 'flags', i, id) & SLOT_EXPORT) === 0 &&
      sget(store, 'cap', i, id) > 0
    ) {
      eSlot = i;
      break;
    }
  }
  if (eSlot < 0) {
    return;
  }
  const handle = ctx.handleOf(eid);
  if (handle === null) {
    return;
  }
  const amt = sget(store, 'amt', eSlot, id);
  const cap = sget(store, 'cap', eSlot, id);
  const empty = amt === 0;
  const low = !empty && amt < floorDiv(cap * cfg.lowThresholdBp, 10000);

  if (empty && !ctx.has(PowerOffline, eid)) {
    ctx.addComponent(powerOfflineW, handle);
  } else if (!empty && ctx.has(PowerOffline, eid)) {
    ctx.removeComponent(powerOfflineW, handle);
  }

  if (ctx.has(Mover, eid)) {
    if (empty) {
      if (!ctx.has(EnergyEmptyModifier, eid)) {
        ctx.addComponent(emptyW, handle, { value: cfg.emptySpeedBp });
      } else if ((ctx.read(EnergyEmptyModifier).value[id] ?? 0) !== cfg.emptySpeedBp) {
        ctx.write(emptyW).value[id] = cfg.emptySpeedBp;
      }
    } else if (ctx.has(EnergyEmptyModifier, eid)) {
      ctx.removeComponent(emptyW, handle);
    }
    if (low && !ctx.has(EnergyLowModifier, eid)) {
      ctx.addComponent(lowW, handle, { value: cfg.lowSpeedBp });
    } else if (!low && ctx.has(EnergyLowModifier, eid)) {
      ctx.removeComponent(lowW, handle);
    }
  }

  // Armed entities catch PowerOutModifier (FireRate -10000 mult_bp) when their
  // lifeline energy empties; weaponless facilities use PowerOffline exclusively
  // so their inspector never reports bogus combat FireRate penalties.
  if (env.hasWeapon(ctx, eid)) {
    if (empty && !ctx.has(PowerOutModifier, eid)) {
      ctx.addComponent(powerOutW, handle, { value: -10000 });
    } else if (!empty && ctx.has(PowerOutModifier, eid)) {
      ctx.removeComponent(powerOutW, handle);
    }
  }
}

function syncEnergyModifiers(
  env: LogisticsEnv,
  ctx: SystemContext,
  store: CargoView,
  faction: number,
): void {
  if (env.energyIdx < 0) {
    return;
  }
  const fac = ctx.read(Faction);
  for (const id of ctx.query([CargoStore, Faction], OPERATIONAL_EXCLUDE)) {
    if ((fac.id[id] ?? 0) !== faction) {
      continue;
    }
    syncEntityEnergyModifiers(env, ctx, store, id as EntityId);
  }
}

export function runCycle(env: LogisticsEnv, ctx: SystemContext, faction: number): void {
  const { cfg, healthBp, cargoW } = env;
  const topo = env.cycleTopo(faction);
  const state = env.stateOf(faction);
  state.unmet.fill(0);
  state.unmetExport.fill(0);
  if (topo === undefined) {
    return;
  }
  const store = ctx.write(cargoW);
  applySlotRates(ctx, store, faction, ctx.tick);

  // Per-node budgets (outbound and inbound are independent).
  const eff = topo.nodes.map((n) =>
    effectiveVehicles(n.vehicles, healthBp(ctx, n.id as EntityId), cfg.hpBandsBp),
  );
  const fullB = eff.map((v) => v * cfg.vehicleTravelPerCycle);
  const outF = newFlow(fullB, topo.links.length);
  const inF = newFlow(fullB, topo.links.length);
  // Full-graph tree: reachability, bottleneck paths, link-payer direction.
  const full = fullTree(topo);
  // Corridor interception: per-link quota reduction in bp this cycle.
  const red = interceptReductions(env, ctx, topo, faction as FactionId);
  const nodeLoads = topo.nodes.map((n) =>
    Math.max(1, ctx.stat(LogisticsLoad, n.id as EntityId, cfg.vehicleLoadMilli)),
  );
  const capBySide = linkSideCaps(topo, fullB, red, nodeLoads);

  allocateOutbound(env, ctx, store, topo, state, full, outF, capBySide, red, nodeLoads, faction);
  allocateInbound(env, ctx, store, topo, state, full, inF, capBySide, red, nodeLoads, faction);
  syncEnergyModifiers(env, ctx, store, faction);

  // Link utilization bookkeeping (active traversal payers + unified denominators).
  const outU = utilization(outF, topo, fullB);
  const inU = utilization(inF, topo, fullB);
  state.outBp = outU.bp;
  state.outSat = outU.sat;
  state.inBp = inU.bp;
  state.inSat = inU.sat;
  // Per-link quota (full-budget capacity, interception applied) and the
  // volume actually carried this cycle, per direction.
  state.quotaOut = reportedLinkQuotas(topo, full, outF, capBySide, false);
  state.quotaIn = reportedLinkQuotas(topo, full, inF, capBySide, true);
  state.volOut = outF.vol;
  state.volIn = inF.vol;
  state.intercept = red;
}
