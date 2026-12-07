// Immutable baked corridor rails & file lanes (ADR 0073 follow-up):
// Computes lateral file placement, 3-tap outer rail widths, and aperture smoothing
// ONCE on order commit / preview, then marching frames purely arc-clip the baked
// polylines by monotonic progress without per-frame recomputation or width drift.
//
// Mirrors movement/sim/route-chain.ts + aperture-spine.ts constants:
//   MAX_GATE_HALF_W = 4.5, GATE_CLEAR_INSET = 0.35, APERTURE_LOOKAHEAD = 4.5, APERTURE_MIN = 0.22
import { isExplored, type CorridorSample, type KnownGrid } from '../../pathing/rules/index';
import { computeApertureProfile, MAX_CORRIDOR_HALF_W } from '../../terrain/rules/index';
import { findFurthestPassableAlongRay, predictCached } from './command-order-route';
import {
  ENGAGE_COLOR,
  FOG_COLOR,
  MOVE_COLOR,
  PREVIEW_COLOR,
  UNREACHABLE_COLOR,
  bevelSamples,
  pushRibbon,
  type BakedCorridorPlan,
  type BakedFileLane,
  type BakedLanePoint,
  type CommandRibbonPolyline,
  type CommandRouteCache,
} from './command-order-types';

const LANE_LAT_FLOOR = 0.5;
const FILE_SPACING = 0.9;
const MAX_FILES = 7;
const FRONT_GAP = 0.7;
const MIN_RAIL_SPAN = 0.35;
const MIN_FILE_SPAN = 0.6;
const STREAM_HALF_W = 0.07;
const CHOKE_APERTURE_THRESHOLD = 0.64;

interface StreamFile {
  readonly lane: number;
  readonly count: number;
}

function smoothedAperture(samples: readonly CorridorSample[], clusterHalfW: number): Float64Array {
  const n = samples.length;
  const arcs = new Float64Array(n);
  const halfWidths = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    if (s === undefined) continue;
    arcs[i] = s.arc;
    halfWidths[i] = (s.leftW + s.rightW) * 0.5;
  }
  const out = new Float64Array(n);
  computeApertureProfile(arcs, halfWidths, n, clusterHalfW, out, 2);
  return out;
}

function computeStreamFiles(
  units: readonly { readonly x: number; readonly y: number }[],
  s0: CorridorSample,
): { files: StreamFile[]; clusterHalfW: number; frontFwd: number } {
  let cx = 0;
  let cy = 0;
  for (const u of units) {
    cx += u.x;
    cy += u.y;
  }
  cx /= Math.max(1, units.length);
  cy /= Math.max(1, units.length);
  const nx = -s0.ty;
  const ny = s0.tx;
  const lats: number[] = [];
  let maxAbsLat = LANE_LAT_FLOOR;
  let frontFwd = 0;
  for (const u of units) {
    const lat = (u.x - cx) * nx + (u.y - cy) * ny;
    const fwd = (u.x - cx) * s0.tx + (u.y - cy) * s0.ty;
    lats.push(lat);
    if (Math.abs(lat) > maxAbsLat) maxAbsLat = Math.abs(lat);
    if (fwd > frontFwd) frontFwd = fwd;
  }
  const k = Math.max(2, Math.min(MAX_FILES, Math.floor((2 * maxAbsLat) / FILE_SPACING) + 1));
  const counts = new Array<number>(k).fill(0);
  for (const lat of lats) {
    const t = (lat / maxAbsLat + 1) * 0.5 * (k - 1);
    const idx = Math.max(0, Math.min(k - 1, Math.round(t)));
    counts[idx] = (counts[idx] ?? 0) + 1;
  }
  const files: StreamFile[] = [];
  counts.forEach((count, i) => {
    if (count > 0) files.push({ lane: -1 + (2 * i) / (k - 1), count });
  });
  return { files, clusterHalfW: Math.min(MAX_CORRIDOR_HALF_W, maxAbsLat), frontFwd };
}

function buildRailPoint(
  samples: readonly CorridorSample[],
  ap: Float64Array,
  i: number,
  signedOffset: number,
): BakedLanePoint {
  const cur = samples[i];
  if (cur === undefined) {
    return { x: 0, y: 0, arc: 0, tx: 1, ty: 0, aperture: 1 };
  }
  const nx = -cur.ty;
  const ny = cur.tx;
  return {
    x: cur.x + nx * signedOffset,
    y: cur.y + ny * signedOffset,
    arc: cur.arc,
    tx: cur.tx,
    ty: cur.ty,
    aperture: ap[i] ?? cur.aperture,
  };
}

function finalizeTangents(raw: BakedLanePoint[]): BakedLanePoint[] {
  return raw.map((p, i) => {
    const a = raw[Math.max(0, i - 1)] ?? p;
    const b = raw[Math.min(raw.length - 1, i + 1)] ?? p;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy);
    return {
      ...p,
      tx: len > 1e-6 ? dx / len : p.tx,
      ty: len > 1e-6 ? dy / len : p.ty,
    };
  });
}

// Bakes immutable outer rails + file lanes ONCE for a route leg and initial group state.
// Multi-leg routes pass `inheritedPlan` on leg 1+ so 90-deg turns preserve file count & width.
export function bakeCorridorPlan(
  samples: readonly CorridorSample[],
  halfW: number,
  units: readonly { readonly x: number; readonly y: number }[],
  inheritedPlan?: BakedCorridorPlan | null,
): BakedCorridorPlan | null {
  const s0 = samples[0];
  const sLast = samples[samples.length - 1];
  if (s0 === undefined || sLast === undefined || samples.length < 2) {
    return null;
  }
  const validInherited =
    inheritedPlan !== undefined && inheritedPlan !== null && inheritedPlan.files.length > 0
      ? inheritedPlan
      : null;
  const isGroup = validInherited !== null || units.length >= 2;
  const fileSpecs: { lane: number; opacityScale: number }[] =
    validInherited !== null
      ? validInherited.files.map((f) => ({ lane: f.lane, opacityScale: f.opacityScale }))
      : [];
  let clusterHalfW =
    validInherited !== null ? validInherited.clusterHalfW : Math.max(LANE_LAT_FLOOR, halfW);
  let bakedFrontPad = validInherited !== null ? 0 : 0.45;
  if (validInherited === null && isGroup) {
    const streamMeta = computeStreamFiles(units, s0);
    clusterHalfW = streamMeta.clusterHalfW;
    bakedFrontPad = Math.max(0.65, Math.min(3.0, streamMeta.frontFwd + FRONT_GAP));
    for (const f of streamMeta.files) {
      fileSpecs.push({
        lane: f.lane,
        opacityScale: 0.72 + 0.28 * Math.min(1, f.count / 4),
      });
    }
  }
  const ap = smoothedAperture(samples, Math.max(LANE_LAT_FLOOR, clusterHalfW));
  const clampW = (w: number): number => Math.max(0.32, Math.min(w, halfW));

  const leftRaw: BakedLanePoint[] = [];
  const rightRaw: BakedLanePoint[] = [];
  for (let i = 0; i < samples.length; i++) {
    const p = samples[i];
    if (p === undefined) continue;
    const pPrev = samples[Math.max(0, i - 1)] ?? p;
    const pNext = samples[Math.min(samples.length - 1, i + 1)] ?? p;
    const wL = clampW(pPrev.leftW) * 0.22 + clampW(p.leftW) * 0.56 + clampW(pNext.leftW) * 0.22;
    const wR = clampW(pPrev.rightW) * 0.22 + clampW(p.rightW) * 0.56 + clampW(pNext.rightW) * 0.22;
    leftRaw.push(buildRailPoint(samples, ap, i, -wL));
    rightRaw.push(buildRailPoint(samples, ap, i, wR));
  }

  const files: BakedFileLane[] = fileSpecs.map((file) => {
    const laneRaw: BakedLanePoint[] = [];
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s === undefined) continue;
      const side = file.lane >= 0 ? s.rightW : s.leftW;
      const lat = file.lane * Math.min(clusterHalfW * (ap[i] ?? 1), side);
      laneRaw.push(buildRailPoint(samples, ap, i, lat));
    }
    return {
      lane: file.lane,
      opacityScale: file.opacityScale,
      points: finalizeTangents(laneRaw),
    };
  });

  return {
    totalArc: sLast.arc,
    clusterHalfW,
    bakedFrontPad,
    leftRail: finalizeTangents(leftRaw),
    rightRail: finalizeTangents(rightRaw),
    files,
  };
}

function interpBakedPoint(a: BakedLanePoint, b: BakedLanePoint, arc: number): BakedLanePoint {
  const f = b.arc > a.arc + 1e-6 ? Math.max(0, Math.min(1, (arc - a.arc) / (b.arc - a.arc))) : 0;
  const rawTx = a.tx + (b.tx - a.tx) * f;
  const rawTy = a.ty + (b.ty - a.ty) * f;
  const len = Math.sqrt(rawTx * rawTx + rawTy * rawTy);
  return {
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    arc,
    tx: len > 1e-6 ? rawTx / len : a.tx,
    ty: len > 1e-6 ? rawTy / len : a.ty,
    aperture: a.aperture + (b.aperture - a.aperture) * f,
  };
}

function clipBakedPolyline(
  pts: readonly BakedLanePoint[],
  startArc: number,
  endArc: number,
  minSpan: number,
): BakedLanePoint[] {
  if (pts.length < 2 || endArc - startArc < minSpan) {
    return [];
  }
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (first === undefined || last === undefined) {
    return [];
  }
  const sArc = Math.max(first.arc, startArc);
  const eArc = Math.min(last.arc, endArc);
  if (eArc - sArc < minSpan) {
    return [];
  }

  let sIdx = 0;
  while (sIdx < pts.length - 2 && (pts[sIdx + 1]?.arc ?? eArc) <= sArc) {
    sIdx += 1;
  }
  const a0 = pts[sIdx] ?? first;
  const b0 = pts[sIdx + 1] ?? a0;
  const out: BakedLanePoint[] = [interpBakedPoint(a0, b0, sArc)];

  for (let i = sIdx + 1; i < pts.length; i++) {
    const p = pts[i];
    if (p === undefined) continue;
    if (p.arc <= sArc + 1e-4) continue;
    if (p.arc >= eArc - 1e-4) break;
    out.push(p);
  }

  let eIdx = pts.length - 2;
  while (eIdx > 0 && (pts[eIdx]?.arc ?? sArc) >= eArc) {
    eIdx -= 1;
  }
  const a1 = pts[eIdx] ?? first;
  const b1 = pts[eIdx + 1] ?? last;
  out.push(interpBakedPoint(a1, b1, eArc));
  return out;
}

// Emits constant-world-width outer corridor rails from an immutable baked plan,
// sharing transition vertices across fog/choke runs so there are zero seams or width drops.
export function emitBakedCorridorRails(
  ribbons: CommandRibbonPolyline[],
  grid: KnownGrid,
  plan: BakedCorridorPlan,
  clipStartArc: number,
  clipEndArc: number,
  baseColor: string,
  opacity: number,
  isPreview: boolean,
): void {
  for (const rail of [plan.leftRail, plan.rightRail]) {
    const clipped = clipBakedPolyline(rail, clipStartArc, clipEndArc, MIN_RAIL_SPAN);
    if (clipped.length < 2) continue;

    type Bucket = 0 | 1 | 2; // 0 = fog, 1 = choke, 2 = open
    const bucketOf = (p: BakedLanePoint): Bucket => {
      const gx = Math.max(0, Math.min(grid.width - 1, Math.floor(p.x)));
      const gy = Math.max(0, Math.min(grid.height - 1, Math.floor(p.y)));
      if (!isExplored(grid, gx, gy)) return 0;
      if (!isPreview && p.aperture < CHOKE_APERTURE_THRESHOLD) return 1;
      return 2;
    };

    let runPts: BakedLanePoint[] = [];
    let runBucket: Bucket | null = null;
    const flushRun = (): void => {
      if (runPts.length < 2 || runBucket === null) return;
      const inFog = runBucket === 0;
      const isChoke = runBucket === 1;
      const color = inFog
        ? FOG_COLOR
        : isPreview
          ? PREVIEW_COLOR
          : isChoke
            ? ENGAGE_COLOR
            : baseColor;
      const halfWidth = isPreview ? 0.042 : 0.046;
      const runOpacity =
        opacity * (inFog ? (isPreview ? 0.42 : 0.56) : isPreview ? 0.56 : isChoke ? 0.88 : 0.72);
      const dashMode: 0 | 1 = inFog || isPreview ? 1 : 0;
      ribbons.push({
        points: runPts.map((p) => ({ x: p.x, y: p.y, arc: p.arc, tx: p.tx, ty: p.ty })),
        halfWidth,
        color,
        opacity: runOpacity,
        flowSpeed: 0,
        dashMode,
      });
    };

    for (const p of clipped) {
      const b = bucketOf(p);
      if (runBucket === null) {
        runBucket = b;
        runPts = [p];
      } else if (b === runBucket) {
        runPts.push(p);
      } else {
        // Share the transition point so adjacent fog/choke runs meet seamlessly without gaps.
        runPts.push(p);
        flushRun();
        runBucket = b;
        runPts = [p];
      }
    }
    flushRun();
  }
}

export function emitBakedFileLanes(
  ribbons: CommandRibbonPolyline[],
  plan: BakedCorridorPlan,
  clipStartArc: number,
  clipEndArc: number,
  color: string,
  opacity: number,
  cellsPerSec: number,
): void {
  for (const file of plan.files) {
    const pts = clipBakedPolyline(file.points, clipStartArc, clipEndArc, MIN_FILE_SPAN);
    if (pts.length < 2) continue;
    ribbons.push({
      points: pts.map((p) => ({ x: p.x, y: p.y, arc: p.arc, tx: p.tx, ty: p.ty })),
      halfWidth: STREAM_HALF_W,
      color,
      opacity: opacity * file.opacityScale,
      flowSpeed: cellsPerSec,
      dashMode: 4,
    });
  }
}

export function pushBlockedLegRibbon(opts: {
  readonly grid: KnownGrid;
  readonly cache: CommandRouteCache;
  readonly ribbons: CommandRibbonPolyline[];
  readonly legSamplesList: (readonly CorridorSample[])[];
  readonly startX: number;
  readonly startY: number;
  readonly goalX: number;
  readonly goalY: number;
  readonly cls: number;
  readonly halfW: number;
  readonly flowSpeed: number;
  readonly lineHalfW: number;
  readonly baseOpacity: number;
  readonly isPreview: boolean;
  readonly emitRails: boolean;
}): void {
  const {
    grid,
    cache,
    ribbons,
    legSamplesList,
    startX,
    startY,
    goalX,
    goalY,
    cls,
    halfW,
    flowSpeed,
    lineHalfW,
    baseOpacity,
    isPreview,
    emitRails,
  } = opts;
  const splitPt = findFurthestPassableAlongRay(grid, startX, startY, goalX, goalY, cls);
  const goodSeg = predictCached(cache, grid, startX, startY, splitPt.x, splitPt.y, cls, halfW);
  if (goodSeg.reachable && goodSeg.samples.length >= 2) {
    if (emitRails) {
      const plan = bakeCorridorPlan(goodSeg.samples, halfW, []);
      if (plan !== null) {
        emitBakedCorridorRails(
          ribbons,
          grid,
          plan,
          0,
          plan.totalArc,
          isPreview ? PREVIEW_COLOR : MOVE_COLOR,
          isPreview ? 0.58 : baseOpacity * 0.9,
          isPreview,
        );
      }
    }
    pushRibbon(
      ribbons,
      bevelSamples(goodSeg.samples),
      isPreview ? lineHalfW * 0.72 : lineHalfW,
      isPreview ? PREVIEW_COLOR : MOVE_COLOR,
      isPreview ? 0.48 : baseOpacity * 0.88,
      isPreview ? 1 : 0,
      flowSpeed,
    );
    legSamplesList.push(goodSeg.samples);
  }
  const stopX = goodSeg.reachable ? goodSeg.goalX : splitPt.x;
  const stopY = goodSeg.reachable ? goodSeg.goalY : splitPt.y;
  const rdx = goalX - stopX;
  const rdy = goalY - stopY;
  const rlen = Math.max(0.01, Math.sqrt(rdx * rdx + rdy * rdy));
  const nx = -rdy / rlen;
  const ny = rdx / rlen;
  pushRibbon(
    ribbons,
    [
      { x: stopX - nx * 0.4, y: stopY - ny * 0.4 },
      { x: stopX + nx * 0.4, y: stopY + ny * 0.4 },
    ],
    0.062,
    UNREACHABLE_COLOR,
    isPreview ? 0.82 : 0.95,
    0,
    0,
  );
  pushRibbon(
    ribbons,
    [
      { x: stopX, y: stopY },
      { x: goalX, y: goalY },
    ],
    lineHalfW * 0.88,
    UNREACHABLE_COLOR,
    isPreview ? 0.74 : 0.88,
    1,
    0.8,
  );
}

// Exact backoff from destination center to the rear rim of the projected destination hull
// along approach tangent (tx, ty) so corridor rails & file lanes dock cleanly without overlapping slots.
export function computeHullBackoffFromSlots(
  slots: readonly { readonly x: number; readonly y: number }[],
  centerX: number,
  centerY: number,
  tx: number,
  ty: number,
  fallbackHalfW: number,
): number {
  if (slots.length === 0) {
    return Math.max(0.85, Math.min(2.6, fallbackHalfW * 1.05 + 0.5));
  }
  let minProj = 0;
  for (const s of slots) {
    const proj = (s.x - centerX) * tx + (s.y - centerY) * ty;
    if (proj < minProj) {
      minProj = proj;
    }
  }
  return Math.max(0.85, Math.min(3.6, -minProj + 0.62));
}
