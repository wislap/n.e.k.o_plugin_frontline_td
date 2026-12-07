// Flow bookkeeping: cached-vs-rebuilt budget-tree equivalence, `since`
// ordering for newly spawned stores, export unmet reasons, and per-link
// utilization / saturation flags.
import { describe, expect, it } from 'vitest';
import type { EntityHandle } from '../../../core/index';
import { Faction, InWorld } from '../../../kernel/index';
import {
  CARGO_CONSTRUCTION,
  CARGO_PRODUCTION,
  CARGO_RESERVE,
  ConsumeIntent,
  DepositIntent,
  SLOT_EXPORT,
  SLOT_SITE,
  UNMET_NO_CAPACITY,
  UNMET_NOT_COVERED,
} from '../protocol';
import {
  CYCLE,
  DB,
  ENERGY,
  F1,
  buildWorld,
  consumerParts,
  makeWorld,
  nodeParts,
  run,
  storeInit,
} from './test-world';
import { CargoStore } from './components';
import { structureParts } from './parts';
import { INF, buildBudgetTree, qMax, travelCost, treePath } from './alloc';
import { buildFactionTopo } from './topology';
import type { FactionTopo, TopoNode } from './topology';

const W = 80;
const H = 40;
const FLAT = Array.from({ length: H }, () => '.'.repeat(W));

// Naive reference allocation: serves one demand over `topo`, rebuilding
// the budget tree on EVERY iteration (what the cached DirFlow must be
// equivalent to). Pure alloc.ts helpers only; returns delivered milli.
function naiveServe(opts: {
  topo: FactionTopo;
  node: number;
  lastMile: number;
  need: number;
  stock: number;
  budgets: number[];
  loadMilli: number;
  dirt: number;
}): { delivered: number; reachable: boolean } {
  const { topo, node, lastMile, loadMilli, dirt } = opts;
  let need = opts.need;
  let stock = opts.stock;
  let delivered = 0;
  while (need > 0 && stock > 0) {
    const tree = buildBudgetTree(topo, opts.budgets, false);
    if (tree.reachable[node] !== 1) {
      return { delivered, reachable: false };
    }
    const path = treePath(topo, tree, node, false);
    if (path === null) {
      return { delivered, reachable: false };
    }
    let capQ = INF;
    for (const { payer, link } of path) {
      const l = topo.links[link];
      if (l !== undefined) {
        capQ = Math.min(capQ, qMax(opts.budgets[payer] ?? 0, l.cost, loadMilli, l.m));
      }
    }
    if (lastMile > 0) {
      capQ = Math.min(capQ, qMax(opts.budgets[node] ?? 0, lastMile, loadMilli, dirt));
    }
    const q = Math.min(need, capQ, stock);
    if (q <= 0) {
      break;
    }
    for (const { payer, link } of path) {
      const l = topo.links[link];
      if (l !== undefined) {
        opts.budgets[payer] = (opts.budgets[payer] ?? 0) - travelCost(l.cost, q, loadMilli, l.m);
      }
    }
    if (lastMile > 0) {
      opts.budgets[node] = (opts.budgets[node] ?? 0) - travelCost(lastMile, q, loadMilli, dirt);
    }
    stock -= q;
    need -= q;
    delivered += q;
  }
  return { delivered, reachable: true };
}

// Saturating scenario: the 2-vehicle warehouse budget (100 cost units)
// cannot cover the wh -> relay link (~280 cost units at full demand), so
// the tree must be rebuilt mid-cycle after the payer hits zero.
const SATURATION = {
  rows: FLAT,
  entities: [
    {
      parts: nodeParts(4, 4, { connect: 600, service: 30, vehicles: 2, warehouse: true }),
    },
    { parts: nodeParts(30, 4, { connect: 400, service: 30, vehicles: 8 }) },
    {
      parts: consumerParts(
        50,
        4,
        storeInit([{ cargo: ENERGY, cap: 200000, cls: CARGO_CONSTRUCTION }]),
      ),
    },
  ],
  starts: [{ faction: F1, stock: new Map([[ENERGY, 1000]]) }],
};

describe('budget tree caching', () => {
  it('cached trees match an always-rebuilt naive allocator under saturation', () => {
    const w = makeWorld(SATURATION);
    run(w.sim, CYCLE);
    // Reference: the same topology/budgets served by the naive
    // rebuild-every-iteration allocator.
    const node = (
      id: number,
      x: number,
      y: number,
      v: TopoNode['vehicles'],
      conn: number,
      wh: boolean,
    ): TopoNode => ({
      id,
      x,
      y,
      connect: conn,
      service: 30,
      vehicles: v,
      warehouse: wh,
      w: 1,
      h: 1,
    });
    const topo = buildFactionTopo(
      [node(1, 4.5, 4.5, 2, 600, true), node(2, 30.5, 4.5, 8, 400, false)],
      w.terrain,
      DB.movementClasses.byId('frontline_td:ground')?.index ?? 0,
      new Uint8Array(w.terrain.width * w.terrain.height),
      [DB.logistics.roadLevels[0]?.multiplierBp ?? 10000],
      0,
    );
    const cell = 4 * w.terrain.width + 50;
    const attached = topo.attach[cell] ?? -1;
    expect(attached).toBe(1);
    const travel = DB.logistics.vehicleTravelPerCycle;
    const naive = naiveServe({
      topo,
      node: attached,
      lastMile: topo.attachCost[cell] ?? 0,
      need: 200000,
      stock: 1_000_000,
      budgets: [2 * travel, 8 * travel],
      loadMilli: DB.logistics.vehicleLoadMilli,
      dirt: DB.logistics.roadLevels[0]?.multiplierBp ?? 10000,
    });
    expect(w.inspect(2)?.slots[0]?.amount).toBe(naive.delivered);
    expect(naive.reachable).toBe(false); // wh saturated -> unreachable
    expect(w.inspect(2)?.slots[0]?.unmet).toBe('no_capacity');
  });
});

describe('link utilization and saturation', () => {
  it('saturated outbound link flags the upstream payer', () => {
    const w = makeWorld(SATURATION);
    run(w.sim, CYCLE);
    const net = w.network();
    expect(net.links.a.length).toBe(1);
    // The warehouse pays outbound; its 100 budget is exhausted exactly.
    expect(net.links.outBp[0]).toBe(10000);
    expect(net.links.outSat[0]).toBe(1);
    expect(net.links.inBp[0]).toBe(0);
    expect(net.links.inSat[0]).toBe(0);
    // Consumer gets a partial delivery; the warehouse is the bottleneck.
    expect(w.inspect(2)?.slots[0]?.unmet).toBe('no_capacity');
    expect(w.inspect(2)?.bottleneck).toBe(Number(w.handles[0]));
  });

  it('inbound saturation pays the far end and counts unmetExport', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [
        {
          parts: nodeParts(4, 4, { connect: 600, service: 30, vehicles: 8, warehouse: true }),
        },
        {
          parts: nodeParts(
            30,
            4,
            { connect: 400, service: 30, vehicles: 2 },
            storeInit([
              { cargo: ENERGY, cap: 200000, amt: 200000, cls: CARGO_RESERVE, flags: SLOT_EXPORT },
            ]),
          ),
        },
      ],
    });
    run(w.sim, CYCLE);
    const net = w.network();
    expect(net.links.inBp[0]).toBe(10000);
    expect(net.links.inSat[0]).toBe(1);
    expect(net.links.outSat[0]).toBe(0);
    // The export slot reports no_capacity with the relay as bottleneck,
    // counted in unmetExport (not unmet).
    expect(w.inspect(1)?.slots[0]?.unmet).toBe('no_capacity');
    expect(w.inspect(1)?.bottleneck).toBe(Number(w.handles[1]));
    expect(net.unmetExport[UNMET_NO_CAPACITY]).toBe(1);
    expect(net.unmet.every((n) => n === 0)).toBe(true);
  });
});

describe('export unmet reasons', () => {
  it('not_covered: export slot outside every service radius', () => {
    const w = makeWorld({
      rows: FLAT,
      entities: [
        {
          parts: nodeParts(4, 4, { connect: 600, service: 10, vehicles: 8, warehouse: true }),
        },
        {
          parts: consumerParts(
            60,
            30,
            storeInit([
              { cargo: ENERGY, cap: 10000, amt: 5000, cls: CARGO_RESERVE, flags: SLOT_EXPORT },
            ]),
          ),
        },
      ],
    });
    run(w.sim, CYCLE);
    expect(w.inspect(1)?.slots[0]?.unmet).toBe('not_covered');
    expect(w.inspect(1)?.slots[0]?.amount).toBe(5000);
    expect(w.network().unmetExport[UNMET_NOT_COVERED]).toBe(1);
  });
});

describe('demand ordering by since', () => {
  it('an older open demand beats a store spawned mid-cycle, same class', () => {
    // Site slot spawned at tick 0 (since = 1); a reserve slot of the same
    // class spawns at tick 10 and is stamped tick + 1 at collection, so
    // the site wins the only unit of stock.
    const w = makeWorld({
      rows: FLAT,
      entities: [
        {
          parts: nodeParts(4, 4, { connect: 600, service: 30, vehicles: 8, warehouse: true }),
        },
        {
          parts: consumerParts(
            10,
            4,
            storeInit([
              { cargo: ENERGY, cap: 1000, cls: CARGO_RESERVE, flags: SLOT_SITE, since: 1 },
            ]),
          ),
        },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 1]]) }],
      onTick: (ctx, handles) => {
        if (ctx.tick === 10) {
          (handles as EntityHandle[]).push(
            ctx.spawn([
              [Faction, { id: 1 }],
              [InWorld],
              ...consumerParts(
                12,
                4,
                storeInit([{ cargo: ENERGY, cap: 1000, cls: CARGO_RESERVE }]),
              ),
            ]),
          );
        }
      },
    });
    run(w.sim, CYCLE + 1);
    expect(w.inspect(1)?.slots[0]?.amount).toBe(1000);
    expect(w.inspect(2)?.slots[0]?.amount).toBe(0);
    expect(w.inspect(2)?.slots[0]?.unmet).toBe('no_stock');
  });

  it('spawned non-full store gets since = tick + 1 (parts encoding)', () => {
    const depot = DB.structures.byId('frontline_td:supply_depot');
    if (depot === undefined) {
      throw new Error('supply_depot structure missing from base pack');
    }
    const init = structureParts(depot, 10, 10, 'complete', 5);
    const store = init.find(([ref]) => ref.id === CargoStore.id);
    const values = store?.[1] as Record<string, number>;
    // Complete-phase empty reserve slot: an open demand stamped tick + 1.
    expect(values['since0']).toBe(6);
    expect(values['amt0']).toBe(0);
  });

  it('stamps since on mid-cycle ConsumeIntent so rate=0 consumers preserve FIFO order (P1-03)', () => {
    const w = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, { connect: 600, service: 30, vehicles: 8, warehouse: true }) },
        // Lower entity id consumes LATER (tick 7); higher entity id consumes EARLIER (tick 3).
        {
          parts: consumerParts(
            10,
            4,
            storeInit([{ cargo: ENERGY, cap: 5000, amt: 5000, cls: CARGO_PRODUCTION }]),
          ),
        },
        {
          parts: consumerParts(
            12,
            4,
            storeInit([{ cargo: ENERGY, cap: 5000, amt: 5000, cls: CARGO_PRODUCTION }]),
          ),
        },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 2]]) }],
    });
    w.modules.push({
      id: 'frontline_td:test.consume_fifo',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.consume_fifo.sys',
          phase: 'resolve',
          emits: [ConsumeIntent],
          run(ctx) {
            if (ctx.tick === 3) {
              ctx.emit(ConsumeIntent, {
                handle: Number(w.handles[2] ?? 0),
                cargo: ENERGY,
                amount: 2000,
              });
            } else if (ctx.tick === 7) {
              ctx.emit(ConsumeIntent, {
                handle: Number(w.handles[1] ?? 0),
                cargo: ENERGY,
                amount: 2000,
              });
            }
          },
        });
      },
    });
    w.open();
    run(w.sim, CYCLE + 1);
    // Entity 2 consumed first (tick 3) so it must win the 2u stock over lower-id entity 1 (tick 7).
    expect(w.inspect(2)?.slots[0]?.amount).toBe(5000);
    expect(w.inspect(1)?.slots[0]?.amount).toBe(3000);
  });

  it('clears since when a rate=0 slot refills to cap so older consumers do not hold permanent FIFO priority', () => {
    const w = buildWorld({
      rows: FLAT,
      entities: [
        { parts: nodeParts(4, 4, { connect: 600, service: 30, vehicles: 8, warehouse: true }) },
        // Entity 1 starts below cap (since=1); entity 2 starts full (since=0).
        {
          parts: consumerParts(
            10,
            4,
            storeInit([{ cargo: ENERGY, cap: 5000, amt: 3000, cls: CARGO_PRODUCTION, since: 1 }]),
          ),
        },
        {
          parts: consumerParts(
            12,
            4,
            storeInit([{ cargo: ENERGY, cap: 5000, amt: 5000, cls: CARGO_PRODUCTION }]),
          ),
        },
      ],
      // Enough stock (4u) to refill entity 1 in cycle 0 (uses 2u -> leaves 2u for cycle 1).
      starts: [{ faction: F1, stock: new Map([[ENERGY, 4]]) }],
    });
    w.modules.push({
      id: 'frontline_td:test.fifo_reset',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.fifo_reset.sys',
          phase: 'resolve',
          emits: [ConsumeIntent],
          run(ctx) {
            // Cycle 0 (tick 0) refilled entity 1 to 5000 and must have cleared its since to 0.
            // Now in cycle 1: entity 2 consumes FIRST (tick 3), entity 1 consumes SECOND (tick 7).
            if (ctx.tick === 3) {
              ctx.emit(ConsumeIntent, {
                handle: Number(w.handles[2] ?? 0),
                cargo: ENERGY,
                amount: 2000,
              });
            } else if (ctx.tick === 7) {
              ctx.emit(ConsumeIntent, {
                handle: Number(w.handles[1] ?? 0),
                cargo: ENERGY,
                amount: 2000,
              });
            }
          },
        });
      },
    });
    w.open();
    run(w.sim, CYCLE + 1);
    // Entity 2 must win the remaining 2u stock over entity 1 (proving entity 1's old since=1 was cleared).
    expect(w.inspect(2)?.slots[0]?.amount).toBe(5000);
    expect(w.inspect(1)?.slots[0]?.amount).toBe(3000);
  });

  it('stamps export since on DepositIntent and clears on drain for fair inbound FIFO', () => {
    const w = buildWorld({
      rows: FLAT,
      entities: [
        // Warehouse with 1 vehicle (budget = 50); 200-cost lastMile at (24,4) -> qMax(50, 200) = 625 milli/cycle.
        { parts: nodeParts(4, 4, { connect: 600, service: 30, vehicles: 1, warehouse: true }) },
        {
          parts: consumerParts(
            24,
            4,
            storeInit([
              { cargo: ENERGY, cap: 10_000, amt: 0, cls: CARGO_PRODUCTION, flags: SLOT_EXPORT },
            ]),
          ),
        },
        {
          parts: consumerParts(
            24,
            4,
            storeInit([
              { cargo: ENERGY, cap: 10_000, amt: 0, cls: CARGO_PRODUCTION, flags: SLOT_EXPORT },
            ]),
          ),
        },
      ],
    });
    w.modules.push({
      id: 'frontline_td:test.export_fifo',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.export_fifo.sys',
          phase: 'construction',
          emits: [DepositIntent],
          run(ctx) {
            // Higher-id entity 2 deposits EARLIER (tick 2); lower-id entity 1 deposits LATER (tick 6).
            if (ctx.tick === 2) {
              ctx.emit(DepositIntent, {
                handle: Number(w.handles[2] ?? 0),
                cargo: ENERGY,
                amount: 600,
              });
            } else if (ctx.tick === 6) {
              ctx.emit(DepositIntent, {
                handle: Number(w.handles[1] ?? 0),
                cargo: ENERGY,
                amount: 600,
              });
            }
          },
        });
      },
    });
    w.open();
    run(w.sim, CYCLE + 1);
    // Entity 2 deposited first, so its 600 milli ships completely before entity 1 gets the leftover 25 milli.
    expect(w.inspect(2)?.slots[0]?.amount).toBe(0);
    expect(w.inspect(1)?.slots[0]?.amount).toBe(575);
  });
});

describe('reverse-traversal failover capacity and utilization (P2-03)', () => {
  it('computes active-payer cap and unified utilization on reverse failover links', () => {
    // 5-link ring without shortcuts:
    //   WH (4,10) --60--> R1 (12,10, 0 veh) --60--> A (20,10, 0 veh, self-attached demand)
    //   WH (4,10) --80--> R2 (4,20, 8 veh) --140--> B (20,20, 8 veh) --80--> A
    // On fullTree: dist[A] = 120 < dist[B] = 220, so static fullTree assigns A (0 veh) as outbound payer
    // on link A-B! Because R1 has 0 vehicles, live outbound flow must failover WH -> R2 -> B -> A,
    // traversing link (A,B) in reverse with B (8 veh) as the active payer.
    const w2 = makeWorld({
      rows: FLAT,
      entities: [
        // 0: WH at (4, 10)
        { parts: nodeParts(4, 10, { connect: 100, service: 2, vehicles: 8, warehouse: true }) },
        // 1: R1 at (12, 10) — 0 vehicles, bridges WH<->A on fullTree (dist 60+60=120)
        { parts: nodeParts(12, 10, { connect: 100, service: 2, vehicles: 0 }) },
        // 2: A at (20, 10) — 0 vehicles, self-attached demand (lastMile=0); full.dist[A] = 120
        {
          parts: nodeParts(
            20,
            10,
            { connect: 100, service: 2, vehicles: 0 },
            storeInit([{ cargo: ENERGY, cap: 5000, cls: CARGO_CONSTRUCTION }]),
          ),
        },
        // 3: R2 at (4, 20) — 8 vehicles, connects to WH (80) and B (140)
        { parts: nodeParts(4, 20, { connect: 150, service: 2, vehicles: 8 }) },
        // 4: B at (20, 20) — 8 vehicles; full.dist[B] = 220 > full.dist[A]=120, connects to A (80)
        { parts: nodeParts(20, 20, { connect: 150, service: 2, vehicles: 8 }) },
      ],
      starts: [{ faction: F1, stock: new Map([[ENERGY, 50]]) }],
    });
    run(w2.sim, CYCLE);
    // Static fullTree cap would have used A's 0 vehicles -> capOut=0, blocking delivery!
    // Active-payer cap uses B's 8 vehicles, delivering the full 5000 milli cleanly.
    expect(w2.inspect(2)?.slots[0]?.amount).toBe(5000);
    const net = w2.network();
    // Find link between A (node 2) and B (node 4) and verify unified utilization & quota:
    const linkIdx = [...net.links.a].findIndex(
      (a, i) => (a === 2 && net.links.b[i] === 4) || (a === 4 && net.links.b[i] === 2),
    );
    expect(linkIdx).toBeGreaterThanOrEqual(0);
    expect(net.links.volOut[linkIdx] ?? 0).toBe(5000);
    expect(net.links.quotaOut[linkIdx] ?? 0).toBeGreaterThanOrEqual(5000);
    expect(net.links.outBp[linkIdx] ?? 0).toBeGreaterThan(0);
    // Active payer B (8 vehicles) is NOT saturated by 5000 milli, whereas static A (0 vehicles) would mislead.
    expect(net.links.outSat[linkIdx]).toBe(0);
  });
});
