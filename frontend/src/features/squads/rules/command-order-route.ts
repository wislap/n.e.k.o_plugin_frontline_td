// Fog-safe KnownGrid & predicted route LRU cache plus reachability/fog query helpers (ADR 0073).
import type { ContentDb, ResolvedMap } from '../../../content/index';
import { readChannel, readLayer, TICKS_PER_SECOND, type Snapshot } from '../../../core/index';
import { STATE_BLUEPRINT, STATE_WAITING, StructuresChannel } from '../../construction/protocol';
import {
  buildKnownBlockerGrid,
  collectKnownSpiralSlots,
  knownPassable,
  predictCorridorRoute,
  type CorridorSample,
  type KnownGrid,
  type PredictedCorridorRoute,
} from '../../pathing/rules/index';
import { clearanceAnchorCell } from '../../terrain/rules/index';
import { VISION_STATE_LAYER_ID, VisionMemoryChannel } from '../../vision/protocol';
import type {
  CommandDraftPlacementLike,
  CommandRouteCache,
  Pt2D,
  UnitDenseInfo,
} from './command-order-types';

const ROUTE_CACHE_MAX = 256;

export function createCommandRouteCache(): CommandRouteCache {
  return {
    gridKey: '',
    heightsRef: null,
    blockerVersion: 0,
    grid: null,
    routes: new Map(),
    committed: new Map(),
    looseGroups: new Map(),
    destinations: new Map(),
    loosePreview: null,
    frameSeq: 0,
  };
}

function fnvMix(hash: number, value: number): number {
  const h = hash ^ (value >>> 0);
  return Math.imul(h, 16777619) >>> 0;
}

function hashBlockerTable(
  hash: number,
  table: {
    handles: ArrayLike<number>;
    kind: ArrayLike<number>;
    x: ArrayLike<number>;
    y: ArrayLike<number>;
    state: ArrayLike<number>;
  } | null,
): number {
  if (table === null) {
    return fnvMix(hash, 0);
  }
  let h = fnvMix(hash, 1);
  let activeCount = 0;
  for (let i = 0; i < table.handles.length; i++) {
    const state = table.state[i] ?? 0;
    if (state === STATE_BLUEPRINT || state === STATE_WAITING) {
      continue;
    }
    activeCount += 1;
    h = fnvMix(h, Math.trunc(table.handles[i] ?? 0));
    h = fnvMix(h, table.kind[i] ?? 0);
    h = fnvMix(h, table.x[i] ?? 0);
    h = fnvMix(h, table.y[i] ?? 0);
  }
  return fnvMix(h, activeCount);
}

function buildBlockerSignature(
  map: ResolvedMap,
  snapshot: Snapshot | null,
  observer: number,
  activeDrafts: readonly CommandDraftPlacementLike[],
): string {
  const draftSig = activeDrafts.map((p) => `${p.id}:${p.x},${p.y},${p.w},${p.h}`).join(';');
  const structures = snapshot !== null ? readChannel(snapshot, StructuresChannel) : null;
  const memory = snapshot !== null ? readChannel(snapshot, VisionMemoryChannel) : null;
  let hash = 2166136261;
  hash = hashBlockerTable(hash, structures);
  hash = hashBlockerTable(hash, memory);
  return `${map.id}:${map.grid.width}x${map.grid.height}:${observer}:${hash}:${draftSig}`;
}

// Snapshot layers are immutable on the client. Prediction reads only
// isExplored(), so changes between remembered and visible keep the route.
function explorationChanged(before: KnownGrid['fogLayer'], after: KnownGrid['fogLayer']): boolean {
  if (before === null || after === null) return true;
  for (let i = 0; i < before.length; i++) {
    if ((before[i] === 0) !== (after[i] === 0)) return true;
  }
  return false;
}

export function getOrBuildKnownGrid(
  db: ContentDb,
  map: ResolvedMap,
  snapshot: Snapshot | null,
  observer: number,
  pausedBuildPlacements: readonly CommandDraftPlacementLike[],
  cache: CommandRouteCache,
): KnownGrid {
  const activeDrafts = pausedBuildPlacements.filter((p) => !p.flushed && !p.blueprint);
  const sig = buildBlockerSignature(map, snapshot, observer, activeDrafts);
  const fogLayer =
    snapshot === null ? null : readLayer(snapshot, `${VISION_STATE_LAYER_ID}#${observer}`);
  if (cache.grid !== null && cache.gridKey === sig && cache.heightsRef === map.grid.heights) {
    if (cache.grid.fogLayer !== fogLayer) {
      if (cache.routes.size > 0 && explorationChanged(cache.grid.fogLayer, fogLayer)) {
        cache.routes.clear();
      }
      cache.grid = { ...cache.grid, fogLayer };
    }
    return cache.grid;
  }
  const grid = buildKnownBlockerGrid(db, map, snapshot, observer, activeDrafts);
  cache.gridKey = sig;
  cache.heightsRef = map.grid.heights;
  cache.blockerVersion += 1;
  cache.grid = grid;
  cache.routes.clear();
  return grid;
}

export function predictCached(
  cache: CommandRouteCache,
  grid: KnownGrid,
  startX: number,
  startY: number,
  goalX: number,
  goalY: number,
  cls: number,
  targetHalfW: number,
): PredictedCorridorRoute {
  const sxKey = Math.round(startX * 2);
  const syKey = Math.round(startY * 2);
  const gxKey = Math.floor(goalX);
  const gyKey = Math.floor(goalY);
  const key = `${sxKey},${syKey}->${gxKey},${gyKey}|${cls}|${Math.round(targetHalfW * 4)}`;
  const hit = cache.routes.get(key);
  if (hit !== undefined) {
    return hit;
  }
  const res = predictCorridorRoute({
    grid,
    startX,
    startY,
    goalX,
    goalY,
    cls,
    targetHalfW,
  });
  if (cache.routes.size >= ROUTE_CACHE_MAX) {
    const oldest = cache.routes.keys().next().value;
    if (oldest !== undefined) {
      cache.routes.delete(oldest);
    }
  }
  cache.routes.set(key, res);
  return res;
}

export function splitSegmentsByFog(
  samples: readonly CorridorSample[],
): { fog: boolean; pts: readonly CorridorSample[] }[] {
  const first = samples[0];
  if (first === undefined || samples.length < 2) {
    return [];
  }
  const groups: { fog: boolean; pts: CorridorSample[] }[] = [];
  let curFog = first.inFog;
  let cur: CorridorSample[] = [first];
  for (let i = 1; i < samples.length; i++) {
    const s = samples[i];
    if (s === undefined) {
      continue;
    }
    if (s.inFog !== curFog) {
      cur.push(s);
      groups.push({ fog: curFog, pts: cur });
      curFog = s.inFog;
      cur = [s];
    } else {
      cur.push(s);
    }
  }
  if (cur.length >= 2) {
    groups.push({ fog: curFog, pts: cur });
  }
  return groups;
}

export function formatSeconds(arcCells: number, cellsPerTick: number): number {
  const speedPerSec = Math.max(0.2, cellsPerTick * TICKS_PER_SECOND);
  return Math.max(1, Math.round(arcCells / speedPerSec));
}

export function isStrictUnreachable(
  grid: KnownGrid,
  legX: number,
  legY: number,
  predicted: PredictedCorridorRoute,
  cls: number,
): boolean {
  if (!predicted.reachable) {
    return true;
  }
  const cx = Math.floor(legX);
  const cy = Math.floor(legY);
  if (knownPassable(grid, cx, cy, cls)) {
    return false;
  }
  const dx = predicted.goalX - legX;
  const dy = predicted.goalY - legY;
  return Math.sqrt(dx * dx + dy * dy) > 2.0;
}

export function findFurthestPassableAlongRay(
  grid: KnownGrid,
  sx: number,
  sy: number,
  gx: number,
  gy: number,
  cls: number,
): Pt2D {
  const steps = 18;
  let lastGood: Pt2D = { x: sx, y: sy };
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const px = sx + (gx - sx) * t;
    const py = sy + (gy - sy) * t;
    const ax = clearanceAnchorCell(px, grid.width);
    const ay = clearanceAnchorCell(py, grid.height);
    if (knownPassable(grid, ax, ay, cls)) {
      lastGood = { x: px, y: py };
    } else {
      break;
    }
  }
  return lastGood;
}

export function selectRepresentativePreviewClass(
  grid: KnownGrid,
  infos: readonly UnitDenseInfo[],
): { cls: number } {
  const classes = grid.movementClasses;
  const ignoresBlockers = (c: number): boolean => classes?.[c]?.ignoresBlockers === true;
  if (infos.length === 0) {
    let fallbackCls = 0;
    if (classes !== undefined) {
      const groundIdx = classes.findIndex((c) => !c.ignoresBlockers);
      if (groundIdx >= 0) {
        fallbackCls = groundIdx;
      }
    }
    return { cls: fallbackCls };
  }
  // Prefer the most constrained (non-flying) movement class present so mixed
  // air+ground previews respect terrain obstacles instead of flying over walls.
  let cls = infos[0]?.cls ?? 0;
  if (ignoresBlockers(cls)) {
    for (const info of infos) {
      if (!ignoresBlockers(info.cls)) {
        cls = info.cls;
        break;
      }
    }
  }
  return { cls };
}

// Live loose-unit slots depend on target, movement class, passability and
// member order. The blocker grid is replaced on map, observer, or obstacle
// changes. Tint and interpolation never alter passability on their own.
// Keep one preview, never the full history of cursor positions.
export function previewLooseSlots(
  cache: CommandRouteCache,
  grid: KnownGrid,
  targetX: number,
  targetY: number,
  cls: number,
  members: readonly { readonly handle: number }[],
) {
  const x = clearanceAnchorCell(targetX, grid.width);
  const y = clearanceAnchorCell(targetY, grid.height);
  const previous = cache.loosePreview;
  if (
    previous !== null &&
    previous.blocked === grid.blocked &&
    previous.x === x &&
    previous.y === y &&
    previous.cls === cls &&
    previous.slots.length === members.length &&
    previous.slots.every((slot, i) => slot.handle === members[i]?.handle)
  ) {
    return previous.slots;
  }
  const slots = collectKnownSpiralSlots(
    grid,
    targetX,
    targetY,
    cls,
    members.map((m) => m.handle),
  );
  cache.loosePreview = { blocked: grid.blocked, x, y, cls, slots };
  return slots;
}
