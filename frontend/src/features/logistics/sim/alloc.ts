// Pure allocation math for the logistics cycle (ADR 0025): vehicle-time
// budgets, the T(q) travel cost and qMax(R) inversion, effective-vehicle
// health bands and the budgeted shortest-path trees. All quantities are
// integer cost-units / milli; geometry enters only as last-mile lengths
// that callers pass in already floored.
import { floorDiv } from '../../../core/index';
import { UNREACHABLE, dijkstra } from '../../pathing/sim/index';
import type { FactionTopo } from './topology';

export const INF = 1 << 30;
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

function clampSafeBig(v: bigint): number {
  if (v <= 0n) {
    return 0;
  }
  return v > MAX_SAFE_BIG ? Number.MAX_SAFE_INTEGER : Number(v);
}

function ceilTravelBig(L: bigint, q: bigint, load: bigint, m: bigint): bigint {
  if (q <= 0n || L <= 0n) {
    return 0n;
  }
  const num = 2n * L * q * 10000n;
  const den = load * m;
  return (num + den - 1n) / den;
}

// T(q) = ceil(2·L·q·10000 / (load·m)): the vehicle travel cost of moving
// q milli over length L (cost units) with multiplier m (bp).
// Uses BigInt intermediates so schema-valid large inputs never throw RangeError.
export function travelCost(L: number, q: number, load: number, m: number): number {
  if (q <= 0 || L <= 0) {
    return 0;
  }
  const den = BigInt(Math.trunc(load)) * BigInt(Math.trunc(m));
  if (den <= 0n) {
    return INF;
  }
  return clampSafeBig(
    ceilTravelBig(
      BigInt(Math.trunc(L)),
      BigInt(Math.trunc(q)),
      BigInt(Math.trunc(load)),
      BigInt(Math.trunc(m)),
    ),
  );
}

// qMax(R): how many milli a remaining budget R can move over length L.
export function qMax(R: number, L: number, load: number, m: number): number {
  if (L <= 0) {
    return INF;
  }
  if (R <= 0 || load <= 0 || m <= 0) {
    return 0;
  }
  const num = BigInt(Math.trunc(R)) * BigInt(Math.trunc(load)) * BigInt(Math.trunc(m));
  const den = 2n * BigInt(Math.trunc(L)) * 10000n;
  return clampSafeBig(num / den);
}

// Exact largest integer q >= 0 such that:
//   travelCost(L1, q, load, m1) + travelCost(L2, q, load, m2) <= R.
// Used when inbound path[0].payer === attach.node and attach.lastMile > 0 so
// the shared payer is never double-charged past zero budget.
export function qMaxCombined(
  R: number,
  L1: number,
  m1: number,
  L2: number,
  m2: number,
  load: number,
): number {
  if (L1 <= 0) {
    return qMax(R, L2, load, m2);
  }
  if (L2 <= 0) {
    return qMax(R, L1, load, m1);
  }
  if (R <= 0 || load <= 0 || m1 <= 0 || m2 <= 0) {
    return 0;
  }
  const rBig = BigInt(Math.trunc(R));
  const l1Big = BigInt(Math.trunc(L1));
  const m1Big = BigInt(Math.trunc(m1));
  const l2Big = BigInt(Math.trunc(L2));
  const m2Big = BigInt(Math.trunc(m2));
  const loadBig = BigInt(Math.trunc(load));

  // Continuous upper bound: q * 2 * 10000 * (L1*m2 + L2*m1) / (load*m1*m2) <= R.
  const den = 20000n * (l1Big * m2Big + l2Big * m1Big);
  const q0 = (rBig * loadBig * m1Big * m2Big) / den;
  const t1 = ceilTravelBig(l1Big, q0, loadBig, m1Big);
  const t2 = ceilTravelBig(l2Big, q0, loadBig, m2Big);
  if (t1 + t2 <= rBig) {
    return clampSafeBig(q0);
  }
  // Because each ceil adds < 1, t1 + t2 === R + 1. Dropping either term by 1
  // attains <= R, and taking the larger of the two exact inverses is optimal.
  const q1 = t1 > 0n ? ((t1 - 1n) * loadBig * m1Big) / (20000n * l1Big) : -1n;
  const q2 = t2 > 0n ? ((t2 - 1n) * loadBig * m2Big) / (20000n * l2Big) : -1n;
  const best = q1 >= q2 ? q1 : q2;
  return clampSafeBig(best);
}

// effectiveVehicles = vehicles × band factor for the node's health.
export function effectiveVehicles(
  vehicles: number,
  healthBp: number,
  bands: readonly { aboveBp: number; factorBp: number }[],
): number {
  let factor = 10000;
  for (const band of bands) {
    if (healthBp < band.aboveBp) {
      factor = band.factorBp;
      break;
    }
  }
  return floorDiv(vehicles * factor, 10000);
}

// Tree over links where each edge is traversable only when its paying node
// still has budget. For outbound the paying node is the upstream one
// (nearer the warehouse); for inbound it is the far node. Returns the
// distance (edge cost = L·10000/m), parent node and parent link per node.
export interface BudgetTree {
  dist: Int32Array;
  parent: Int32Array;
  parentLink: Int32Array;
  reachable: Uint8Array;
}

export function buildBudgetTree(
  topo: FactionTopo,
  budget: readonly number[],
  inbound: boolean,
  capBySide?: readonly number[],
  sideVol?: readonly number[],
): BudgetTree {
  const n = topo.nodes.length;
  const wh = topo.warehouse;
  const dist = new Int32Array(n).fill(UNREACHABLE);
  const parent = new Int32Array(n).fill(-1);
  const parentLink = new Int32Array(n).fill(-1);
  const reachable = new Uint8Array(n);
  if (wh < 0) {
    return { dist, parent, parentLink, reachable };
  }
  const edgeOpen = (li: number, a: number, payer: number): boolean => {
    if ((budget[payer] ?? 0) <= 0) {
      return false;
    }
    if (capBySide !== undefined && sideVol !== undefined) {
      const side: 0 | 1 = payer === a ? 0 : 1;
      const slot = li * 2 + side;
      if ((capBySide[slot] ?? 0) - (sideVol[slot] ?? 0) <= 0) {
        return false;
      }
    }
    return true;
  };
  // An edge i->j is open when the paying node has remaining budget and the
  // link still has remaining intercepted volume quota. The dijkstra callback
  // respects direction: for outbound the payer is the node we expand from;
  // for inbound the node we expand to.
  const neighbors = (node: number, visit: (to: number, cost: number) => void): void => {
    for (const li of topo.adj[node] ?? []) {
      const link = topo.links[li];
      if (link === undefined) {
        continue;
      }
      const other = link.a === node ? link.b : link.a;
      const payer = inbound ? other : node;
      if (!edgeOpen(li, link.a, payer)) {
        continue;
      }
      const edge = floorDiv(link.cost * 10000, link.m);
      visit(other, edge);
    }
  };
  const d = dijkstra(n, [[wh, 0]], neighbors);
  dist.set(d);
  for (let i = 0; i < n; i++) {
    if (i === wh || dist[i] === undefined || dist[i] === UNREACHABLE) {
      continue;
    }
    // Reconstruct the parent: first neighbour (in adjacency order) that
    // attains dist[i] over an open edge.
    let best: { node: number; link: number } | null = null;
    for (const li of topo.adj[i] ?? []) {
      const link = topo.links[li];
      if (link === undefined) {
        continue;
      }
      const other = link.a === i ? link.b : link.a;
      const payer = inbound ? i : other;
      if (!edgeOpen(li, link.a, payer)) {
        continue;
      }
      const edge = floorDiv(link.cost * 10000, link.m);
      if ((dist[other] ?? UNREACHABLE) + edge !== dist[i]) {
        continue;
      }
      if (best === null || other < best.node || (other === best.node && li < best.link)) {
        best = { node: other, link: li };
      }
    }
    if (best !== null) {
      parent[i] = best.node;
      parentLink[i] = best.link;
      reachable[i] = 1;
    }
  }
  reachable[wh] = 1;
  return { dist, parent, parentLink, reachable };
}

// Links on the tree path from `node` up to the warehouse, paying node per
// link (upstream for outbound, far node for inbound).
export function treePath(
  topo: FactionTopo,
  tree: BudgetTree,
  node: number,
  inbound: boolean,
): { payer: number; link: number }[] | null {
  const out: { payer: number; link: number }[] = [];
  let cur = node;
  while (cur !== topo.warehouse) {
    const p = tree.parent[cur];
    const l = tree.parentLink[cur];
    if (p === undefined || p < 0 || l === undefined || l < 0) {
      return null;
    }
    out.push({ payer: inbound ? cur : p, link: l });
    cur = p;
  }
  return out;
}

// Full-graph shortest tree from the warehouse ignoring budgets (every
// payer treated as funded). Reused for reachability checks, bottleneck
// paths and link-payer direction (the nearer end pays outbound).
export function fullTree(topo: FactionTopo): BudgetTree {
  return buildBudgetTree(
    topo,
    topo.nodes.map(() => 1),
    false,
  );
}

// Bottleneck for an unreachable demand: walk the full-graph path from
// the warehouse outward and report the first edge that is either
// budget-exhausted or interception-capped. Returns payer -1 when no edge
// on the path is blocked (the caller then attributes to the attached node).
export function firstBlockedPayer(
  topo: FactionTopo,
  tree: BudgetTree,
  node: number,
  inbound: boolean,
  budgets: readonly number[],
  capBySide: readonly number[],
  sideVol: readonly number[],
  red: readonly number[],
): { payer: number; intercepted: boolean } {
  const path = treePath(topo, tree, node, inbound);
  if (path === null) {
    return { payer: -1, intercepted: false };
  }
  // path is attach->warehouse; walk in reverse (warehouse->attach) to find
  // the first blocked edge.
  for (let k = path.length - 1; k >= 0; k--) {
    const step = path[k];
    if (step === undefined) {
      continue;
    }
    const { payer, link } = step;
    if ((budgets[payer] ?? 0) <= 0) {
      return { payer, intercepted: false };
    }
    const l = topo.links[link];
    if (l !== undefined) {
      const side: 0 | 1 = payer === l.a ? 0 : 1;
      const slot = link * 2 + side;
      if ((capBySide[slot] ?? 0) - (sideVol[slot] ?? 0) <= 0) {
        return { payer, intercepted: (red[link] ?? 0) > 0 };
      }
    }
  }
  return { payer: -1, intercepted: false };
}
