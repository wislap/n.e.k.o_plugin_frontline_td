// Snapshot-aware road route extension helper over smoothed client link flow (M3 E3).
import { linkFlow } from '../../../client/link-flow';
import type { ContentDb } from '../../../content/index';
import { readChannel, type Snapshot } from '../../../core/index';
import { StructuresChannel } from '../../construction/protocol';
import { LogisticsNetworkChannel, type RoadLinkKey } from '../protocol';
import { extendRoute, linkKey, type RoadLinkInfo } from '../rules/index';

// Extends a clicked link into a route over the current snapshot, using
// smoothed link flow and stopping at warehouse or leaf nodes, then maps
// the selected link indices back to stable handle-pair keys.
export function extendRoadSelection(
  db: ContentDb,
  snapshot: Snapshot | null,
  clickedLink: number,
): RoadLinkKey[] {
  if (snapshot === null) {
    return [];
  }
  const net = readChannel(snapshot, LogisticsNetworkChannel) ?? undefined;
  if (net === undefined || clickedLink < 0 || clickedLink >= net.links.a.length) {
    return [];
  }
  const structures = readChannel(snapshot, StructuresChannel) ?? undefined;
  const warehouses = new Set<number>();
  if (structures !== undefined) {
    for (let i = 0; i < structures.handles.length; i++) {
      const kind = db.structures.byIndex(structures.kind[i] ?? 0);
      if (kind?.node?.warehouse === true) {
        warehouses.add(structures.handles[i] ?? 0);
      }
    }
  }
  const warehouseNodes = new Set<number>();
  for (let i = 0; i < net.nodes.handles.length; i++) {
    if (warehouses.has(net.nodes.handles[i] ?? 0)) {
      warehouseNodes.add(i);
    }
  }
  const vol = linkFlow(snapshot, net).vol;
  const links: RoadLinkInfo[] = [];
  for (let i = 0; i < net.links.a.length; i++) {
    links.push({
      a: net.links.a[i] ?? 0,
      b: net.links.b[i] ?? 0,
      flow: vol[i] ?? 0,
    });
  }
  const route = extendRoute(links, clickedLink, warehouseNodes);
  const selected = route.includes(clickedLink) ? route : [clickedLink];
  return selected.map((i) => linkKey(net, i)).filter((k): k is RoadLinkKey => k !== null);
}
