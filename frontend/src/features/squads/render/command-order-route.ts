// Shared S1 Holographic Optics palette, route cache, terrain-tessellated hull
// builder, surgical choke rails, and split reachability helpers (ADR 0073).
// Leaf module shared by `command-order-geometry.ts` and `command-order-loose.ts`.
import type { HoverSubject } from '../../../client/inspector-store';
import type { PrimaryMode } from '../../../client/interaction-store';
import type { ContentDb, ResolvedMap } from '../../../content/index';
import { readChannel, readLayer, TICKS_PER_SECOND, type Snapshot } from '../../../core/index';
import { STATE_BLUEPRINT, STATE_WAITING, StructuresChannel } from '../../construction/protocol';
import type { PausedPlacement } from '../../construction/ui/index';
import {
  buildKnownBlockerGrid,
  knownPassable,
  predictCorridorRoute,
  type CorridorSample,
  type KnownGrid,
  type PredictedCorridorRoute,
} from '../../pathing/rules/index';
import {
  CLEARANCE_HEAVY,
  CLEARANCE_STANDARD,
  clearanceAnchorCell,
  type ClearanceTier,
} from '../../terrain/rules/index';
import { VISION_STATE_LAYER_ID, VisionMemoryChannel } from '../../vision/protocol';
import type { PausedSquadCommandPlan, PausedUnitCommandPlan } from '../ui/index';

const ROUTE_CACHE_MAX = 256;
export const MOVE_COLOR = '#5ee3ff';
export const PREVIEW_COLOR = '#d9f8ff';
export const HOLO_FILL_COLOR = '#48c8f5';
export const ENGAGE_COLOR = '#ffbe4f';
export const RESUPPLY_COLOR = '#7be8d0';
export const UNREACHABLE_COLOR = '#ff4f5e';
export const FOG_COLOR = '#8b9db0';
export const GUARD_RADIUS_DEFAULT = 6;
export const LINE_HALF_W = 0.092;

export interface CommandRibbonPolyline {
  readonly points: readonly {
    readonly x: number;
    readonly y: number;
    readonly arc: number;
    readonly tx: number;
    readonly ty: number;
  }[];
  readonly halfWidth: number;
  readonly color: string;
  readonly opacity: number;
  readonly flowSpeed: number;
  // 0 = dual-casing pulse spine, 1 = AA dash with casing, 2 = minimal-casing ghost dash, 3 = luminous vanguard accent,
  // 4 = stream lane: faint hairline + time-spaced ghost beads (arc encodes per-unit time coordinate).
  readonly dashMode: 0 | 1 | 2 | 3 | 4;
}

export interface CommandHoloFillMesh {
  readonly verts: readonly {
    readonly x: number;
    readonly y: number;
    readonly localX: number;
    readonly localY: number;
    readonly edge: number;
  }[];
  readonly indices: readonly number[];
  readonly color: string;
  readonly opacity: number;
  readonly mode: 0 | 1; // 0 = 45-deg holographic footprint, 1 = forward facing feather cone
}

export interface CommandPipMarker {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly color: string;
  readonly opacity: number;
  readonly diamond: number; // 0 circle, 1 diamond (vanguard front rank)
}

export interface CommandWorldLabel {
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly seconds?: number;
  readonly color: string;
  readonly tone: 'node' | 'eta' | 'eta_delta' | 'danger' | 'battery';
}

export interface BakedLanePoint {
  readonly x: number;
  readonly y: number;
  readonly arc: number;
  readonly tx: number;
  readonly ty: number;
  readonly aperture: number;
}

export interface BakedFileLane {
  readonly lane: number;
  readonly opacityScale: number;
  readonly points: readonly BakedLanePoint[];
}

export interface BakedCorridorPlan {
  readonly totalArc: number;
  readonly clusterHalfW: number;
  readonly bakedFrontPad: number;
  readonly leftRail: readonly BakedLanePoint[];
  readonly rightRail: readonly BakedLanePoint[];
  readonly files: readonly BakedFileLane[];
}

export interface CommandOverlayOutput {
  readonly ribbons: readonly CommandRibbonPolyline[];
  readonly fills: readonly CommandHoloFillMesh[];
  readonly pips: readonly CommandPipMarker[];
  readonly labels: readonly CommandWorldLabel[];
  readonly orderSig: string;
}

export interface CommittedRouteEntry {
  readonly goalKey: string;
  readonly cls: number;
  readonly preferredTier: ClearanceTier;
  readonly targetHalfW: number;
  readonly route: PredictedCorridorRoute;
  baked: BakedCorridorPlan | null;
  verifiedBlockerVersion: number;
  lastConsumedArc: number;
  lastSeenFrame: number;
}

export interface CommittedLooseGroup {
  readonly groupKey: string;
  readonly goalId: number;
  readonly lockedGoalX: number;
  readonly lockedGoalY: number;
  readonly lockedSlots: readonly {
    readonly handle: number;
    readonly x: number;
    readonly y: number;
  }[];
  lastSeenFrame: number;
}

export interface CommandRouteCache {
  gridKey: string;
  heightsRef: ArrayLike<number> | null;
  blockerVersion: number;
  grid: KnownGrid | null;
  routes: Map<string, PredictedCorridorRoute>;
  committed: Map<string, CommittedRouteEntry>;
  looseGroups: Map<string, CommittedLooseGroup>;
  frameSeq: number;
}

export function createCommandRouteCache(): CommandRouteCache {
  return {
    gridKey: '',
    heightsRef: null,
    blockerVersion: 0,
    grid: null,
    routes: new Map(),
    committed: new Map(),
    looseGroups: new Map(),
    frameSeq: 0,
  };
}

export interface FacingDragInput {
  readonly anchorX: number;
  readonly anchorY: number;
  readonly hx: number;
  readonly hy: number;
  readonly guard: boolean;
  readonly append: boolean;
}

export interface CollectCommandOverlayInput {
  readonly db: ContentDb;
  readonly map: ResolvedMap;
  readonly snapshot: Snapshot | null;
  readonly unitPositions: ReadonlyMap<number, { readonly x: number; readonly y: number }>;
  readonly observer: number;
  readonly mode: PrimaryMode;
  readonly selected: ReadonlySet<number>;
  readonly hovered: HoverSubject | null;
  readonly pausedSquadPlans: readonly PausedSquadCommandPlan[];
  readonly pausedUnitPlans: readonly PausedUnitCommandPlan[];
  readonly pausedBuildPlacements: readonly PausedPlacement[];
  readonly shiftHeld: boolean;
  readonly cursorGround: { readonly x: number; readonly y: number } | null;
  readonly facingDrag?: FacingDragInput | null;
  readonly cache: CommandRouteCache;
  readonly lockProgress01?: number;
  readonly hoverPreviewAllowed?: boolean;
}

export interface EffectiveLeg {
  readonly kind: 'advance' | 'guard';
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly isPausedDraft: boolean;
  readonly isPreview: boolean;
  readonly facing?: { readonly hx: number; readonly hy: number };
}

export interface UnitDenseInfo {
  readonly handle: number;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly range: number;
  readonly cls: number;
  readonly tier: ClearanceTier;
  readonly speed: number;
  readonly hpBp: number;
  readonly energyBp: number;
  readonly moving: number;
  readonly drainBpPerTick: number;
}

export interface Pt2D {
  readonly x: number;
  readonly y: number;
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
  activeDrafts: readonly PausedPlacement[],
): string {
  const draftSig = activeDrafts.map((p) => `${p.id}:${p.x},${p.y},${p.w},${p.h}`).join(';');
  const structures = snapshot !== null ? readChannel(snapshot, StructuresChannel) : null;
  const memory = snapshot !== null ? readChannel(snapshot, VisionMemoryChannel) : null;
  let hash = 2166136261;
  hash = hashBlockerTable(hash, structures);
  hash = hashBlockerTable(hash, memory);
  return `${map.id}:${map.grid.width}x${map.grid.height}:${observer}:${hash}:${draftSig}`;
}

export function getOrBuildKnownGrid(
  db: ContentDb,
  map: ResolvedMap,
  snapshot: Snapshot | null,
  observer: number,
  pausedBuildPlacements: readonly PausedPlacement[],
  cache: CommandRouteCache,
): KnownGrid {
  const activeDrafts = pausedBuildPlacements.filter((p) => !p.flushed && !p.blueprint);
  const sig = buildBlockerSignature(map, snapshot, observer, activeDrafts);
  const fogChanged =
    snapshot?.changedLayers.includes(`${VISION_STATE_LAYER_ID}#${observer}`) === true;
  const fogLayer =
    snapshot === null ? null : readLayer(snapshot, `${VISION_STATE_LAYER_ID}#${observer}`);
  if (cache.grid !== null && cache.gridKey === sig && cache.heightsRef === map.grid.heights) {
    if (fogChanged || cache.grid.fogLayer !== fogLayer) {
      cache.grid = { ...cache.grid, fogLayer };
      cache.routes.clear();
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
  tier: ClearanceTier,
  targetHalfW: number,
): PredictedCorridorRoute {
  const sxKey = Math.round(startX * 2);
  const syKey = Math.round(startY * 2);
  const gxKey = Math.floor(goalX);
  const gyKey = Math.floor(goalY);
  const key = `${sxKey},${syKey}->${gxKey},${gyKey}|${cls}|${tier}|${Math.round(targetHalfW * 4)}`;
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
    preferredTier: tier,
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

function buildRibbonPts(
  raw: readonly Pt2D[],
  closed = false,
  arcOffset = 0,
): CommandRibbonPolyline['points'] {
  const first = raw[0];
  if (raw.length < 2 || first === undefined) {
    return [];
  }
  const src = closed ? [...raw, first] : [...raw];
  const out: { x: number; y: number; arc: number; tx: number; ty: number }[] = [];
  let arc = arcOffset;
  for (let i = 0; i < src.length; i++) {
    const p = src[i];
    if (p === undefined) continue;
    const prev = i > 0 ? src[i - 1] : undefined;
    const next = i < src.length - 1 ? src[i + 1] : undefined;
    if (prev !== undefined) {
      const sdx = p.x - prev.x;
      const sdy = p.y - prev.y;
      arc += Math.sqrt(sdx * sdx + sdy * sdy);
    }
    const a = prev ?? p;
    const b = next ?? p;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    out.push({
      x: p.x,
      y: p.y,
      arc,
      tx: len > 1e-6 ? dx / len : 1,
      ty: len > 1e-6 ? dy / len : 0,
    });
  }
  return out;
}

export function pushRibbon(
  ribbons: CommandRibbonPolyline[],
  pts: readonly Pt2D[],
  halfWidth: number,
  color: string,
  opacity: number,
  dashMode: 0 | 1 | 2 | 3,
  flowSpeed = 1.6,
  closed = false,
  arcOffset = 0,
): void {
  const built = buildRibbonPts(pts, closed, arcOffset);
  if (built.length >= 2) {
    ribbons.push({ points: built, halfWidth, color, opacity, flowSpeed, dashMode });
  }
}

export function pushCircleRibbon(
  ribbons: CommandRibbonPolyline[],
  cx: number,
  cy: number,
  radius: number,
  segments: number,
  halfWidth: number,
  color: string,
  opacity: number,
  dashMode: 0 | 1 | 2 | 3,
): void {
  const pts: Pt2D[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
  }
  pushRibbon(ribbons, pts, halfWidth, color, opacity, dashMode, 0.55, true);
}

export function bevelSamples(samples: readonly Pt2D[], cornerRadius = 0.65): Pt2D[] {
  const pts: Pt2D[] = [];
  for (let i = 0; i < samples.length; i++) {
    const cur = samples[i];
    if (cur === undefined) continue;
    const prev = i > 0 ? samples[i - 1] : undefined;
    const next = i < samples.length - 1 ? samples[i + 1] : undefined;
    if (prev !== undefined && next !== undefined) {
      const d1x = cur.x - prev.x;
      const d1y = cur.y - prev.y;
      const l1 = Math.sqrt(d1x * d1x + d1y * d1y);
      const d2x = next.x - cur.x;
      const d2y = next.y - cur.y;
      const l2 = Math.sqrt(d2x * d2x + d2y * d2y);
      if (l1 > 1e-4 && l2 > 1e-4) {
        const dot = (d1x * d2x + d1y * d2y) / (l1 * l2);
        if (dot < 0.88) {
          const trim = Math.min(cornerRadius, l1 * 0.36, l2 * 0.36);
          pts.push({ x: cur.x - (d1x / l1) * trim, y: cur.y - (d1y / l1) * trim });
          pts.push({ x: cur.x + (d2x / l2) * trim, y: cur.y + (d2y / l2) * trim });
          continue;
        }
      }
    }
    pts.push({ x: cur.x, y: cur.y });
  }
  return pts;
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
  if (knownPassable(grid, cx, cy, cls, CLEARANCE_STANDARD)) {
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
  tier: ClearanceTier,
): Pt2D {
  const steps = 18;
  let lastGood: Pt2D = { x: sx, y: sy };
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const px = sx + (gx - sx) * t;
    const py = sy + (gy - sy) * t;
    const ax = clearanceAnchorCell(px, tier, grid.width);
    const ay = clearanceAnchorCell(py, tier, grid.height);
    if (knownPassable(grid, ax, ay, cls, tier)) {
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
): { cls: number; tier: ClearanceTier } {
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
    return { cls: fallbackCls, tier: CLEARANCE_STANDARD };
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
  let tier: ClearanceTier = CLEARANCE_STANDARD;
  for (const info of infos) {
    if (info.cls === cls && info.tier === CLEARANCE_HEAVY) {
      tier = CLEARANCE_HEAVY;
      break;
    }
  }
  return { cls, tier };
}

export function selectionKey(selected: ReadonlySet<number>): string {
  if (selected.size === 0) {
    return '0';
  }
  let xor = 0;
  let sum = 0;
  let mix = 0;
  for (const h of selected) {
    xor ^= h;
    sum = (sum + h) | 0;
    mix ^= Math.imul((h + 1) | 0, 2654435761);
  }
  return `${selected.size}:${xor}:${sum}:${mix}`;
}
