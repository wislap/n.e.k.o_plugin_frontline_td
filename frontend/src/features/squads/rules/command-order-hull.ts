// Obstacle-hugging concave cell-mask holographic squad footprint builder (ADR 0073):
// extracts passable-only cell masks and boundary contours (including inner obstacle cutouts)
// plus a curved luminous vanguard arc, soft facing feather cone, and tight front shoulder anchor.
import { knownPassable, type KnownGrid } from '../../pathing/rules/index';
import {
  HOLO_FILL_COLOR,
  MOVE_COLOR,
  PREVIEW_COLOR,
  UNREACHABLE_COLOR,
  deterministicCosSin,
  pushCircleRibbon,
  pushRibbon,
  type CommandHoloFillMesh,
  type CommandRibbonPolyline,
  type CommandRouteCache,
  type DestinationPlacement,
  type Pt2D,
} from './command-order-types';

interface BoundaryEdge {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly dx: number;
  readonly dy: number;
  used: boolean;
}

function addForwardFeatherCone(
  fills: CommandHoloFillMesh[],
  originX: number,
  originY: number,
  hx: number,
  hy: number,
  coneLen: number,
  halfAngleRad: number,
  opacity: number,
): void {
  const segs = 12;
  const hLen = Math.sqrt(hx * hx + hy * hy);
  const fx = hLen > 1e-6 ? hx / hLen : 1;
  const fy = hLen > 1e-6 ? hy / hLen : 0;
  const verts: { x: number; y: number; localX: number; localY: number; edge: number }[] = [
    { x: originX, y: originY, localX: 0, localY: 0, edge: 0 },
  ];
  const radialSteps = [0.5, 1.0];
  for (const t of radialSteps) {
    const rLen = coneLen * t;
    for (let i = 0; i <= segs; i++) {
      const u = (i / segs) * 2 - 1;
      const { cos, sin } = deterministicCosSin(u * halfAngleRad);
      const dirX = fx * cos - fy * sin;
      const dirY = fx * sin + fy * cos;
      verts.push({
        x: originX + dirX * rLen,
        y: originY + dirY * rLen,
        localX: t,
        localY: u,
        edge: t,
      });
    }
  }
  const ringStride = segs + 1;
  const indices: number[] = [];
  for (let i = 0; i < segs; i++) {
    indices.push(0, 1 + i, 1 + i + 1);
  }
  for (let i = 0; i < segs; i++) {
    const a0 = 1 + i;
    const a1 = 1 + i + 1;
    const b0 = 1 + ringStride + i;
    const b1 = 1 + ringStride + i + 1;
    indices.push(a0, b0, b1, a0, b1, a1);
  }
  fills.push({ verts, indices, color: HOLO_FILL_COLOR, opacity, mode: 1 });
}

interface CellMaskData {
  readonly minGx: number;
  readonly minGy: number;
  readonly w: number;
  readonly h: number;
  readonly mask: Uint8Array;
}

function buildPassableSlotCellMask(
  grid: KnownGrid,
  cls: number,
  scaledSlots: readonly Pt2D[],
): CellMaskData | null {
  if (scaledSlots.length === 0 || grid.width <= 0 || grid.height <= 0) {
    return null;
  }
  let minGx = grid.width - 1;
  let minGy = grid.height - 1;
  let maxGx = 0;
  let maxGy = 0;
  for (const s of scaledSlots) {
    const gx = Math.floor(s.x);
    const gy = Math.floor(s.y);
    if (gx - 1 < minGx) minGx = gx - 1;
    if (gy - 1 < minGy) minGy = gy - 1;
    if (gx + 1 > maxGx) maxGx = gx + 1;
    if (gy + 1 > maxGy) maxGy = gy + 1;
  }
  minGx = Math.max(0, minGx);
  minGy = Math.max(0, minGy);
  maxGx = Math.min(grid.width - 1, maxGx);
  maxGy = Math.min(grid.height - 1, maxGy);
  const w = maxGx - minGx + 1;
  const h = maxGy - minGy + 1;
  if (w <= 0 || h <= 0) {
    return null;
  }

  const mask = new Uint8Array(w * h);
  let marked = 0;
  const maxDistSq = 1.18 * 1.18;
  for (const s of scaledSlots) {
    const gx0 = Math.max(minGx, Math.floor(s.x) - 1);
    const gx1 = Math.min(maxGx, Math.floor(s.x) + 1);
    const gy0 = Math.max(minGy, Math.floor(s.y) - 1);
    const gy1 = Math.min(maxGy, Math.floor(s.y) + 1);
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        if (!knownPassable(grid, gx, gy, cls)) {
          continue;
        }
        const dx = gx + 0.5 - s.x;
        const dy = gy + 0.5 - s.y;
        if (dx * dx + dy * dy <= maxDistSq) {
          const idx = (gy - minGy) * w + (gx - minGx);
          if (mask[idx] === 0) {
            mask[idx] = 1;
            marked += 1;
          }
        }
      }
    }
  }

  // Single-pass passable morphological closing so spaced formation slots fuse into
  // one cohesive concave silhouette without ever encroaching on blocked obstacles.
  if (marked > 0) {
    const snapshot = new Uint8Array(mask);
    const isSet = (lx: number, ly: number): boolean =>
      lx >= 0 && ly >= 0 && lx < w && ly < h && snapshot[ly * w + lx] === 1;
    for (let ly = 0; ly < h; ly++) {
      for (let lx = 0; lx < w; lx++) {
        const idx = ly * w + lx;
        if (snapshot[idx] === 1 || !knownPassable(grid, minGx + lx, minGy + ly, cls)) {
          continue;
        }
        const n = isSet(lx, ly - 1) ? 1 : 0;
        const s = isSet(lx, ly + 1) ? 1 : 0;
        const e = isSet(lx + 1, ly) ? 1 : 0;
        const west = isSet(lx - 1, ly) ? 1 : 0;
        if (n + s + e + west >= 3 || (n === 1 && s === 1) || (e === 1 && west === 1)) {
          mask[idx] = 1;
          marked += 1;
        }
      }
    }
  }

  // Fallback only if zero passable cells landed near any slot (e.g. completely blocked target).
  if (marked === 0) {
    for (const s of scaledSlots) {
      const gx = Math.max(minGx, Math.min(maxGx, Math.floor(s.x)));
      const gy = Math.max(minGy, Math.min(maxGy, Math.floor(s.y)));
      if (knownPassable(grid, gx, gy, cls)) {
        mask[(gy - minGy) * w + (gx - minGx)] = 1;
        marked += 1;
      }
    }
  }
  return marked > 0 ? { minGx, minGy, w, h, mask } : null;
}

function addConcaveCellMaskFill(
  fills: CommandHoloFillMesh[],
  cellMask: CellMaskData,
  centerX: number,
  centerY: number,
  hx: number,
  hy: number,
  fSpan: number,
  rSpan: number,
  opacity: number,
): void {
  const { minGx, minGy, w, h, mask } = cellMask;
  const rx = -hy;
  const ry = hx;
  const vW = w + 1;
  const vH = h + 1;
  const vertIndex = new Int32Array(vW * vH).fill(-1);
  const verts: { x: number; y: number; localX: number; localY: number; edge: number }[] = [];
  const indices: number[] = [];

  const cellAt = (lx: number, ly: number): number =>
    lx >= 0 && ly >= 0 && lx < w && ly < h ? (mask[ly * w + lx] ?? 0) : 0;

  const ensureVertex = (vx: number, vy: number): number => {
    const vIdx = vy * vW + vx;
    const existing = vertIndex[vIdx] ?? -1;
    if (existing >= 0) {
      return existing;
    }
    const wx = minGx + vx;
    const wy = minGy + vy;
    const all4 =
      cellAt(vx - 1, vy - 1) === 1 &&
      cellAt(vx, vy - 1) === 1 &&
      cellAt(vx - 1, vy) === 1 &&
      cellAt(vx, vy) === 1;
    const f = ((wx - centerX) * hx + (wy - centerY) * hy) / fSpan;
    const r = ((wx - centerX) * rx + (wy - centerY) * ry) / rSpan;
    const id = verts.length;
    verts.push({
      x: wx,
      y: wy,
      localX: Math.max(-1, Math.min(1, f)),
      localY: Math.max(-1, Math.min(1, r)),
      edge: all4 ? 0 : 1,
    });
    vertIndex[vIdx] = id;
    return id;
  };

  for (let ly = 0; ly < h; ly++) {
    for (let lx = 0; lx < w; lx++) {
      if (mask[ly * w + lx] !== 1) {
        continue;
      }
      const tl = ensureVertex(lx, ly);
      const tr = ensureVertex(lx + 1, ly);
      const br = ensureVertex(lx + 1, ly + 1);
      const bl = ensureVertex(lx, ly + 1);
      indices.push(tl, bl, br, tl, br, tr);
    }
  }
  if (indices.length > 0) {
    fills.push({ verts, indices, color: HOLO_FILL_COLOR, opacity, mode: 0 });
  }
}

function extractConcaveBoundaryLoops(cellMask: CellMaskData): Pt2D[][] {
  const { minGx, minGy, w, h, mask } = cellMask;
  const cellAt = (lx: number, ly: number): number =>
    lx >= 0 && ly >= 0 && lx < w && ly < h ? (mask[ly * w + lx] ?? 0) : 0;

  const edges: BoundaryEdge[] = [];
  const outgoing = new Map<string, BoundaryEdge[]>();
  const addEdge = (x0: number, y0: number, x1: number, y1: number): void => {
    const e: BoundaryEdge = { x0, y0, x1, y1, dx: x1 - x0, dy: y1 - y0, used: false };
    edges.push(e);
    const key = `${x0},${y0}`;
    const list = outgoing.get(key);
    if (list !== undefined) {
      list.push(e);
    } else {
      outgoing.set(key, [e]);
    }
  };

  // Clockwise per occupied cell (x east, y south) keeps occupied interior on right: (-dy, dx).
  for (let ly = 0; ly < h; ly++) {
    for (let lx = 0; lx < w; lx++) {
      if (mask[ly * w + lx] !== 1) continue;
      if (cellAt(lx, ly - 1) === 0) addEdge(lx, ly, lx + 1, ly);
      if (cellAt(lx + 1, ly) === 0) addEdge(lx + 1, ly, lx + 1, ly + 1);
      if (cellAt(lx, ly + 1) === 0) addEdge(lx + 1, ly + 1, lx, ly + 1);
      if (cellAt(lx - 1, ly) === 0) addEdge(lx, ly + 1, lx, ly);
    }
  }

  const loops: Pt2D[][] = [];
  const maxSteps = edges.length + 4;
  for (const startEdge of edges) {
    if (startEdge.used) continue;
    startEdge.used = true;
    const raw: BoundaryEdge[] = [startEdge];
    let cur = startEdge;
    for (let step = 0; step < maxSteps; step++) {
      if (cur.x1 === startEdge.x0 && cur.y1 === startEdge.y0) {
        break;
      }
      const candidates = outgoing.get(`${cur.x1},${cur.y1}`);
      if (candidates === undefined) break;
      // Right turn direction in (x east, y south) hugs the occupied interior without crossing saddles.
      const rx = -cur.dy;
      const ry = cur.dx;
      let nextEdge: BoundaryEdge | undefined;
      for (const c of candidates) {
        if (!c.used && c.dx === rx && c.dy === ry) {
          nextEdge = c;
          break;
        }
      }
      if (nextEdge === undefined) {
        for (const c of candidates) {
          if (!c.used && c.dx === cur.dx && c.dy === cur.dy) {
            nextEdge = c;
            break;
          }
        }
      }
      if (nextEdge === undefined) {
        nextEdge = candidates.find((c) => !c.used);
      }
      if (nextEdge === undefined) break;
      nextEdge.used = true;
      raw.push(nextEdge);
      cur = nextEdge;
    }
    if (raw.length < 4 || cur.x1 !== startEdge.x0 || cur.y1 !== startEdge.y0) {
      continue;
    }

    // Simplify collinear runs, slightly inset corners toward passable interior, then clamp-Chaikin.
    const corners: { x: number; y: number; inX: number; inY: number }[] = [];
    for (let i = 0; i < raw.length; i++) {
      const prev = raw[(i - 1 + raw.length) % raw.length];
      const next = raw[i];
      if (prev === undefined || next === undefined) continue;
      if (prev.dx === next.dx && prev.dy === next.dy) continue;
      const n1x = -prev.dy;
      const n1y = prev.dx;
      const n2x = -next.dy;
      const n2y = next.dx;
      corners.push({
        x: minGx + next.x0,
        y: minGy + next.y0,
        inX: (n1x + n2x) * 0.5,
        inY: (n1y + n2y) * 0.5,
      });
    }
    if (corners.length < 3) continue;

    const inset = 0.06;
    const insetPts: Pt2D[] = corners.map((c) => ({
      x: c.x + c.inX * inset,
      y: c.y + c.inY * inset,
    }));
    const smooth: Pt2D[] = [];
    for (let i = 0; i < insetPts.length; i++) {
      const a = insetPts[i];
      const b = insetPts[(i + 1) % insetPts.length];
      if (a === undefined || b === undefined) continue;
      const pA = { x: a.x * 0.76 + b.x * 0.24, y: a.y * 0.76 + b.y * 0.24 };
      const pB = { x: a.x * 0.24 + b.x * 0.76, y: a.y * 0.24 + b.y * 0.76 };
      const pAOk = cellAt(Math.floor(pA.x) - minGx, Math.floor(pA.y) - minGy) === 1;
      const pBOk = cellAt(Math.floor(pB.x) - minGx, Math.floor(pB.y) - minGy) === 1;
      if (pAOk && pBOk) {
        smooth.push(pA, pB);
      } else {
        smooth.push(a);
      }
    }
    if (smooth.length >= 3) {
      loops.push(smooth);
    }
  }
  return loops;
}

export type DestinationHullTier = 'committed' | 'preview' | 'ambient';

function samePlacement(a: DestinationPlacement, b: DestinationPlacement): boolean {
  return (
    a.cls === b.cls &&
    a.centerX === b.centerX &&
    a.centerY === b.centerY &&
    a.hx === b.hx &&
    a.hy === b.hy &&
    a.slots.length === b.slots.length &&
    a.slots.every((point, i) => {
      const other = b.slots[i];
      return other !== undefined && point.x === other.x && point.y === other.y;
    })
  );
}

// A moving column continuously changes the leading route and joining lines.
// Its settled destination depends on the ordered slots and passability only.
// Keep hover, ambient and committed geometry independent even for one owner.
export function pushS1DestinationHologram(
  output: {
    readonly grid: KnownGrid;
    readonly cache: CommandRouteCache;
    readonly ribbons: CommandRibbonPolyline[];
    readonly fills: CommandHoloFillMesh[];
  },
  ownerKey: string,
  placement: DestinationPlacement,
  hullTier: DestinationHullTier,
  lockProgress01: number,
) {
  const { grid, cache, ribbons, fills } = output;
  const key = `${ownerKey}:${hullTier}`;
  const settled = lockProgress01 >= 1;
  const hit = cache.destinations.get(key);
  if (settled && hit && hit.blocked === grid.blocked && samePlacement(hit.placement, placement)) {
    hit.lastSeenFrame = cache.frameSeq;
    ribbons.push(...hit.ribbons);
    fills.push(...hit.fills);
    return hit.label;
  }
  const ribbonStart = ribbons.length;
  const fillStart = fills.length;
  const label = drawDestination(grid, ribbons, fills, placement, hullTier, lockProgress01);
  if (settled) {
    cache.destinations.set(key, {
      blocked: grid.blocked,
      placement,
      ribbons: ribbons.slice(ribbonStart),
      fills: fills.slice(fillStart),
      label,
      lastSeenFrame: cache.frameSeq,
    });
  }
  return label;
}

function drawDestination(
  grid: KnownGrid,
  ribbons: CommandRibbonPolyline[],
  fills: CommandHoloFillMesh[],
  { cls, centerX, centerY, hx, hy, slots }: DestinationPlacement,
  hullTier: DestinationHullTier,
  lockProgress01: number,
) {
  const rx = -hy;
  const ry = hx;
  const isPreview = hullTier === 'preview';
  const isAmbient = hullTier === 'ambient';
  const lineColor = isPreview ? PREVIEW_COLOR : MOVE_COLOR;
  const dash: 0 | 1 = isPreview ? 1 : 0;

  const clampedLock = Math.max(0, Math.min(1, lockProgress01));
  const invLock = 1 - clampedLock;
  const ease = 1 - invLock * invLock * invLock;
  const scale = 1 + 0.13 * (1 - ease);

  const scaledSlots: { x: number; y: number; f: number; r: number }[] = [];
  let minF = Infinity;
  let maxF = -Infinity;
  let minR = Infinity;
  let maxR = -Infinity;
  for (const s of slots) {
    const sx = centerX + (s.x - centerX) * scale;
    const sy = centerY + (s.y - centerY) * scale;
    const dx = sx - centerX;
    const dy = sy - centerY;
    const f = dx * hx + dy * hy;
    const r = dx * rx + dy * ry;
    if (f < minF) minF = f;
    if (f > maxF) maxF = f;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    scaledSlots.push({ x: sx, y: sy, f, r });
  }
  if (!Number.isFinite(minF)) {
    minF = -0.8;
    maxF = 0.8;
    minR = -1.1;
    maxR = 1.1;
  }

  const fSpan = Math.max(0.8, (maxF - minF) * 0.5 + 0.6);
  const rSpan = Math.max(0.8, (maxR - minR) * 0.5 + 0.6);
  const toWorld = (f: number, r: number): Pt2D => ({
    x: centerX + hx * f + rx * r,
    y: centerY + hy * f + ry * r,
  });

  if (!isAmbient && clampedLock < 0.99) {
    const ringR = (Math.max(fSpan, rSpan) + 0.2) * (0.88 + 0.52 * ease);
    pushCircleRibbon(ribbons, centerX, centerY, ringR, 48, 0.055, lineColor, (1 - ease) * 0.72, 3);
  }

  // Concave passable-cell hologram hugging obstacles instead of convex-cut bases.
  // Hierarchy: committed gets full fill + crisp outline; preview gets dashed outline only;
  // ambient (unselected) keeps a quiet outline + target diamond + muted front chevron.
  const cellMask = buildPassableSlotCellMask(grid, cls, scaledSlots);
  if (cellMask !== null) {
    if (hullTier === 'committed') {
      addConcaveCellMaskFill(fills, cellMask, centerX, centerY, hx, hy, fSpan, rSpan, 0.11);
    }
    const hullHalfW = isAmbient ? 0.044 : 0.056;
    const hullOpacity = isAmbient ? 0.36 : isPreview ? 0.62 : 0.72;
    const hullFlow = isAmbient ? 0 : 0.8;
    for (const loop of extractConcaveBoundaryLoops(cellMask)) {
      pushRibbon(ribbons, loop, hullHalfW, lineColor, hullOpacity, dash, hullFlow, true);
    }
  }

  // Frontmost-slot cluster anchor so vanguard arc + label hug actual units, never bbox corners.
  const byFront = [...scaledSlots].sort((a, b) => b.f - a.f);
  const frontCount = Math.max(1, Math.ceil(byFront.length * 0.35));
  const frontSlice = byFront.slice(0, frontCount);
  let frontMaxF = -Infinity;
  let frontRSum = 0;
  let frontMinR = Infinity;
  let frontMaxR = -Infinity;
  for (const s of frontSlice) {
    if (s.f > frontMaxF) frontMaxF = s.f;
    if (s.r < frontMinR) frontMinR = s.r;
    if (s.r > frontMaxR) frontMaxR = s.r;
    frontRSum += s.r;
  }
  const frontCenterF = Number.isFinite(frontMaxF) ? frontMaxF : maxF;
  const frontCenterR = frontSlice.length > 0 ? frontRSum / frontSlice.length : 0;
  const halfFrontArcR =
    frontSlice.length > 0
      ? Math.min(2.6, Math.max(0.85, (frontMaxR - frontMinR) * 0.38 + 0.35))
      : 0.95;

  if (!isAmbient) {
    const vanguardArcPts: Pt2D[] = [];
    for (let i = 0; i < 5; i++) {
      const u = (i / 4) * 2 - 1;
      const bow = deterministicCosSin(u * Math.PI * 0.5).cos * 0.16;
      vanguardArcPts.push(toWorld(frontCenterF + 0.36 + bow, frontCenterR + u * halfFrontArcR));
    }
    pushRibbon(ribbons, vanguardArcPts, 0.056, lineColor, 0.66, 3, 0);

    if (hullTier === 'committed') {
      const coneOrigin = toWorld(frontCenterF + 0.44, frontCenterR);
      addForwardFeatherCone(fills, coneOrigin.x, coneOrigin.y, hx, hy, 1.65, Math.PI * 0.22, 0.2);
    }
  } else {
    const diamondR = 0.22;
    pushRibbon(
      ribbons,
      [
        { x: centerX, y: centerY - diamondR },
        { x: centerX + diamondR, y: centerY },
        { x: centerX, y: centerY + diamondR },
        { x: centerX - diamondR, y: centerY },
      ],
      0.04,
      lineColor,
      0.46,
      0,
      0,
      true,
    );
  }

  const tip = toWorld(frontCenterF + 0.72, frontCenterR);
  pushRibbon(
    ribbons,
    [
      toWorld(frontCenterF + 0.34, frontCenterR - 0.32),
      tip,
      toWorld(frontCenterF + 0.34, frontCenterR + 0.32),
    ],
    isAmbient ? 0.046 : 0.06,
    lineColor,
    isAmbient ? 0.46 : 0.94,
    0,
    0,
  );

  const shoulderR = Math.max(frontCenterR + halfFrontArcR + 0.55, frontMaxR + 0.72);
  const labelPt = toWorld(frontCenterF + 0.52, shoulderR);
  return { labelX: labelPt.x, labelY: labelPt.y };
}

export function pushUnreachableCross(
  ribbons: CommandRibbonPolyline[],
  x: number,
  y: number,
  size: number,
  halfWidth: number,
  opacity: number,
): void {
  pushRibbon(
    ribbons,
    [
      { x: x - size, y: y - size },
      { x: x + size, y: y + size },
    ],
    halfWidth,
    UNREACHABLE_COLOR,
    opacity,
    0,
    0,
  );
  pushRibbon(
    ribbons,
    [
      { x: x - size, y: y + size },
      { x: x + size, y: y - size },
    ],
    halfWidth,
    UNREACHABLE_COLOR,
    opacity,
    0,
    0,
  );
}
