// Deterministic LookDev validation scenario (P2): composes a comprehensive
// multi-element scene on proto_01 covering main base, industrial cluster,
// ore miner, connected roads (across plateau + ramp + lowland to river ford),
// active units, hostile outpost/vanguard, and live combat tracers.
import type { Snapshot } from '../core/index';
import { contentId, toFactionId } from '../core/index';
import type { SimClient } from '../client/sim-client';
import type { MatchSetup } from '../protocol/index';
import {
  CombatShot,
  DELIVERY_BALLISTIC,
  DELIVERY_HOMING,
  DELIVERY_INSTANT,
} from '../features/combat/protocol';
import { ROAD_LAYER_ID } from '../features/logistics/protocol';
import { defaultSetup } from '../modes/assault/index';

export function buildLookDevSetup(seed: number): MatchSetup {
  const base = defaultSetup(seed);
  const f1 = base.factions.find((f) => f.id === toFactionId(1));
  const f2 = base.factions.find((f) => f.id === toFactionId(2));

  const lookdevFactions: MatchSetup['factions'] = base.factions.map((f) => {
    if (f.id === f1?.id) {
      return {
        ...f,
        start: {
          ...f.start,
          structures: [
            { structure: contentId('frontline_td:main_base'), x: 10, y: 52 },
            { structure: contentId('frontline_td:miner'), x: 6, y: 46 },
            { structure: contentId('frontline_td:power_plant'), x: 15, y: 47 },
            { structure: contentId('frontline_td:refinery'), x: 15, y: 51 },
            { structure: contentId('frontline_td:supply_depot'), x: 19, y: 48 },
            { structure: contentId('frontline_td:tactical_radar'), x: 6, y: 56 },
            { structure: contentId('frontline_td:station'), x: 28, y: 49 },
            { structure: contentId('frontline_td:turret'), x: 22, y: 50 },
            { structure: contentId('frontline_td:turret'), x: 22, y: 54 },
            { structure: contentId('frontline_td:turret'), x: 28, y: 54 },
            { structure: contentId('frontline_td:turret'), x: 35, y: 51 },
            { structure: contentId('frontline_td:turret'), x: 42, y: 46 },
          ],
          units: [
            { unit: contentId('frontline_td:robot'), x: 26, y: 51, count: 8 },
            { unit: contentId('frontline_td:robot'), x: 34, y: 51, count: 6 },
            { unit: contentId('frontline_td:vanguard_mech'), x: 33, y: 53, count: 3 },
            { unit: contentId('frontline_td:interceptor_drone'), x: 31, y: 50, count: 3 },
          ],
        },
      };
    }
    if (f.id === f2?.id) {
      return {
        ...f,
        start: {
          ...f.start,
          units: [
            ...(f.start?.units ?? []),
            { unit: contentId('frontline_td:crawler'), x: 37, y: 52, count: 5 },
            { unit: contentId('frontline_td:spitter'), x: 38, y: 50, count: 3 },
            { unit: contentId('frontline_td:raider'), x: 36, y: 54, count: 3 },
          ],
        },
      };
    }
    return f;
  });

  return {
    ...base,
    factions: lookdevFactions,
  };
}

function paintRoadCell(
  layer: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
): void {
  if (x >= 0 && x < width && y >= 0 && y < height) {
    layer[y * width + x] = 1;
  }
}

function paintRoadSpan(
  layer: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): void {
  const dx = Math.sign(x1 - x0);
  const dy = Math.sign(y1 - y0);
  let cx = x0;
  let cy = y0;
  paintRoadCell(layer, width, height, cx, cy);
  while (cx !== x1 || cy !== y1) {
    if (cx !== x1) cx += dx;
    else if (cy !== y1) cy += dy;
    paintRoadCell(layer, width, height, cx, cy);
  }
}

function injectLookDevRoads(
  snapshot: Snapshot | null,
  width: number,
  height: number,
): Snapshot | null {
  if (snapshot === null) {
    return null;
  }
  const existing = snapshot.layers[ROAD_LAYER_ID];
  const road = new Uint8Array(width * height);
  if (existing !== undefined) {
    for (let i = 0; i < road.length && i < existing.length; i++) {
      road[i] = existing[i] ?? 0;
    }
  }
  // Plateau industrial spine + east ramp descent + river ford bridgehead.
  paintRoadSpan(road, width, height, 14, 53, 14, 48);
  paintRoadSpan(road, width, height, 14, 48, 19, 48);
  paintRoadSpan(road, width, height, 14, 52, 25, 52);
  paintRoadSpan(road, width, height, 25, 52, 37, 52);
  paintRoadSpan(road, width, height, 27, 52, 27, 48);
  paintRoadSpan(road, width, height, 27, 48, 49, 48);
  return {
    ...snapshot,
    layers: {
      ...snapshot.layers,
      [ROAD_LAYER_ID]: road,
    },
  };
}

const LOOKDEV_SHOT_EVENTS = [
  {
    seq: 1,
    type: CombatShot.type,
    payload: {
      from: 1,
      to: 2,
      x0: 35.5,
      y0: 51.5,
      x1: 37.3,
      y1: 52.2,
      delivery: DELIVERY_INSTANT,
    },
  },
  {
    seq: 2,
    type: CombatShot.type,
    payload: {
      from: 3,
      to: 4,
      x0: 28.5,
      y0: 54.5,
      x1: 31.5,
      y1: 56.2,
      delivery: DELIVERY_BALLISTIC,
      flightTicks: 14,
      aoeRadius: 1.8,
    },
  },
  {
    seq: 3,
    type: CombatShot.type,
    payload: {
      from: 5,
      to: 6,
      x0: 31.2,
      y0: 50.2,
      x1: 38.2,
      y1: 50.4,
      delivery: DELIVERY_HOMING,
      flightTicks: 10,
      srcAir: true,
    },
  },
];

export function wrapLookDevClient(
  client: SimClient,
  mapWidth: number,
  mapHeight: number,
): SimClient {
  let cachedIn: Snapshot | null = null;
  let cachedOut: Snapshot | null = null;
  return {
    ...client,
    snapshots() {
      const pair = client.snapshots();
      if (pair.latest === null) {
        return pair;
      }
      if (pair.latest !== cachedIn) {
        cachedIn = pair.latest;
        cachedOut = injectLookDevRoads(pair.latest, mapWidth, mapHeight);
      }
      return {
        ...pair,
        previous: cachedOut,
        latest: cachedOut,
      };
    },
    eventsSince(cursor: number) {
      if (cursor === Number.MAX_SAFE_INTEGER) {
        return { events: [], cursor: 0 };
      }
      if (cursor === 0) {
        return { events: LOOKDEV_SHOT_EVENTS, cursor: LOOKDEV_SHOT_EVENTS.length };
      }
      return { events: [], cursor: LOOKDEV_SHOT_EVENTS.length };
    },
  };
}
