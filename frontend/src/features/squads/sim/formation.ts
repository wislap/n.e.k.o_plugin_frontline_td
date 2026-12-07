// Squad formation layout, slot projection, and 1D Eikonal geodesic
// trimmed-median cruise speed synchronization (ADR 0054 / ADR 0057).
// Pure deterministic math only (ADR 0006 purity zone).
import type { EntityId } from '../../../core/index';
import type { PathingApi } from '../../pathing/sim/index';
import {
  clearanceAnchorCell,
  clearanceAnchorCenter,
  clearanceFootprintSize,
  spiralOffsets,
  type ClearanceTier,
} from '../../terrain/rules/index';
import type { TerrainApi } from '../../terrain/sim/index';

import { computeFormationLayout, FORMATION_PAD, sortFormationMembers } from '../rules/index';

export { FORMATION_PAD, computeFormationLayout };

const PROJECT_SPIRAL_RING = 10;
// Slot projection acceptance: geodesic distance may exceed the euclidean
// detour by this factor plus a flat bias.
const MAX_GEODESIC_FACTOR = 2.5;
const MAX_GEODESIC_BIAS = 2.5;

export interface FormationMemberInfo {
  handle: number;
  id: EntityId;
  x: number;
  y: number;
  radius: number;
  speed: number;
  cls: number;
  tier: ClearanceTier;
  range: number;
}

export function markFootprintCells(
  occupied: Set<number>,
  width: number,
  height: number,
  x: number,
  y: number,
  tier: ClearanceTier,
): void {
  const ax = clearanceAnchorCell(x, tier);
  const ay = clearanceAnchorCell(y, tier);
  const size = clearanceFootprintSize(tier);
  for (let dy = 0; dy < size; dy++) {
    const cy = ay + dy;
    if (cy < 0 || cy >= height) {
      continue;
    }
    for (let dx = 0; dx < size; dx++) {
      const cx = ax + dx;
      if (cx < 0 || cx >= width) {
        continue;
      }
      occupied.add(cy * width + cx);
    }
  }
}

export function isFootprintFree(
  occupied: ReadonlySet<number>,
  width: number,
  x: number,
  y: number,
  tier: ClearanceTier,
): boolean {
  const ax = clearanceAnchorCell(x, tier);
  const ay = clearanceAnchorCell(y, tier);
  const size = clearanceFootprintSize(tier);
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      if (occupied.has((ay + dy) * width + (ax + dx))) {
        return false;
      }
    }
  }
  return true;
}

export function projectFormationSlots(
  terrain: TerrainApi,
  pathing: PathingApi | null,
  goalId: number | ReadonlyMap<number, number> | null,
  centerX: number,
  centerY: number,
  hx: number,
  hy: number,
  members: readonly FormationMemberInfo[],
  offsets: ReadonlyMap<number, { fwd: number; right: number }>,
  reservedCells?: ReadonlySet<number>,
  centerByCls?: ReadonlyMap<number, { x: number; y: number }>,
): Map<number, { x: number; y: number }> {
  const result = new Map<number, { x: number; y: number }>();
  const usedCells = new Set<number>(reservedCells);
  const rx = -hy;
  const ry = hx;
  const ordered = sortFormationMembers(members);

  for (const m of ordered) {
    const off = offsets.get(m.handle) ?? { fwd: 0, right: 0 };
    const clsCenter = centerByCls?.get(m.cls);
    const baseCx = clsCenter?.x ?? centerX;
    const baseCy = clsCenter?.y ?? centerY;
    const px = baseCx + hx * off.fwd + rx * off.right;
    const py = baseCy + hy * off.fwd + ry * off.right;
    const baseAx = Math.min(Math.max(0, clearanceAnchorCell(px, m.tier)), terrain.width - 1);
    const baseAy = Math.min(Math.max(0, clearanceAnchorCell(py, m.tier)), terrain.height - 1);

    let chosen: { x: number; y: number } | null = null;
    let farChosen: { x: number; y: number } | null = null;
    let fallback: { x: number; y: number } | null = null;
    const memberGoalId =
      goalId === null ? null : typeof goalId === 'number' ? goalId : (goalId.get(m.cls) ?? null);
    const checkNear = memberGoalId !== null && pathing !== null;

    for (const [dx, dy] of spiralOffsets(baseAx, baseAy, terrain.width, terrain.height)) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) > PROJECT_SPIRAL_RING) {
        break;
      }
      const ax = baseAx + dx;
      const ay = baseAy + dy;
      if (!terrain.passable(ax, ay, m.cls, m.tier)) {
        continue;
      }
      if (checkNear && pathing.directionAt(memberGoalId, ax, ay) === null) {
        continue;
      }
      const cx = clearanceAnchorCenter(ax, m.tier);
      const cy = clearanceAnchorCenter(ay, m.tier);
      if (fallback === null) {
        fallback = { x: cx, y: cy };
      }
      if (!isFootprintFree(usedCells, terrain.width, cx, cy, m.tier)) {
        continue;
      }
      if (checkNear) {
        const gd = pathing.distanceAt(memberGoalId, cx, cy);
        const euclidSq = (cx - baseCx) * (cx - baseCx) + (cy - baseCy) * (cy - baseCy);
        const maxGeodesic = Math.sqrt(euclidSq) * MAX_GEODESIC_FACTOR + MAX_GEODESIC_BIAS;
        if (gd !== null && gd <= maxGeodesic) {
          chosen = { x: cx, y: cy };
          break;
        }
        if (farChosen === null) {
          farChosen = { x: cx, y: cy };
        }
      } else {
        chosen = { x: cx, y: cy };
        break;
      }
    }

    const slot = chosen ??
      farChosen ??
      fallback ?? {
        x: Math.min(Math.max(0.5, baseCx), terrain.width - 0.5),
        y: Math.min(Math.max(0.5, baseCy), terrain.height - 0.5),
      };
    markFootprintCells(usedCells, terrain.width, terrain.height, slot.x, slot.y, m.tier);
    result.set(m.handle, slot);
  }

  return result;
}

const SURROUND_ARC_FAN: readonly (readonly [number, number])[] = [
  [1, 0],
  [0.9612616959383189, 0.27563735581699916],
  [0.9612616959383189, -0.27563735581699916],
  [0.848048096156426, 0.5299192642332049],
  [0.848048096156426, -0.5299192642332049],
  [0.6691306063588582, 0.7431448254773942],
  [0.6691306063588582, -0.7431448254773942],
  [0.4383711467890774, 0.898794046299167],
  [0.4383711467890774, -0.898794046299167],
  [0.17364817766693033, 0.984807753012208],
  [0.17364817766693033, -0.984807753012208],
  [-0.10452846326765346, 0.9945218953682733],
  [-0.10452846326765346, -0.9945218953682733],
  [-0.374606593415912, 0.9271838545667874],
  [-0.374606593415912, -0.9271838545667874],
];

// Project engaging non-shooting members onto a curved firing arc around a
// hostile at (hx, hy) outside already-occupied front-rank cells, then uncross
// same-tier pairs via 2-opt so flanks glide smoothly to the nearest wing.
export function projectSurroundArcSlots(
  terrain: TerrainApi,
  pathing: PathingApi | null,
  goalId: number | ReadonlyMap<number, number> | null,
  hx: number,
  hy: number,
  centroidX: number,
  centroidY: number,
  members: readonly FormationMemberInfo[],
  offsets: ReadonlyMap<number, { fwd: number; right: number }>,
  reservedCells?: ReadonlySet<number>,
): Map<number, { x: number; y: number }> {
  if (members.length === 0) {
    return new Map();
  }
  const dx = centroidX - hx;
  const dy = centroidY - hy;
  const d = Math.sqrt(dx * dx + dy * dy);
  const ux = d > 1e-6 ? dx / d : -1;
  const uy = d > 1e-6 ? dy / d : 0;
  const rx = -uy;
  const ry = ux;

  const ordered = sortFormationMembers(members);
  const usedCells = new Set<number>(reservedCells);
  const fallbackMap = projectFormationSlots(
    terrain,
    pathing,
    goalId,
    hx,
    hy,
    -ux,
    -uy,
    ordered,
    offsets,
    reservedCells,
  );
  const slots: { x: number; y: number }[] = [];

  for (const m of ordered) {
    const memberGoalId =
      goalId === null ? null : typeof goalId === 'number' ? goalId : (goalId.get(m.cls) ?? null);
    const checkNear = memberGoalId !== null && pathing !== null;
    const rBase = m.range <= 1.2 ? 0.85 : Math.max(1.6, m.range - 0.35);
    const radii =
      m.range <= 1.2
        ? [0.85, 1.45, 2.1, 2.8]
        : [rBase, Math.max(1.4, rBase - 0.9), rBase + 0.9, Math.max(1.4, rBase - 1.8), rBase + 1.8];
    let picked: { x: number; y: number } | null = null;
    for (const rad of radii) {
      if (picked !== null) {
        break;
      }
      for (const [cAng, sAng] of SURROUND_ARC_FAN) {
        const wx = hx + rad * (ux * cAng + rx * sAng);
        const wy = hy + rad * (uy * cAng + ry * sAng);
        const ax = clearanceAnchorCell(wx, m.tier);
        const ay = clearanceAnchorCell(wy, m.tier);
        if (!terrain.inBounds(ax, ay) || !terrain.passable(ax, ay, m.cls, m.tier)) {
          continue;
        }
        if (checkNear && pathing.directionAt(memberGoalId, ax, ay) === null) {
          continue;
        }
        const cx = clearanceAnchorCenter(ax, m.tier);
        const cy = clearanceAnchorCenter(ay, m.tier);
        if (!isFootprintFree(usedCells, terrain.width, cx, cy, m.tier)) {
          continue;
        }
        if (checkNear) {
          const gd = pathing.distanceAt(memberGoalId, cx, cy);
          const euclidSq = (cx - hx) * (cx - hx) + (cy - hy) * (cy - hy);
          if (gd !== null && gd <= Math.sqrt(euclidSq) * 2.5 + 3.0) {
            picked = { x: cx, y: cy };
            break;
          }
        } else {
          picked = { x: cx, y: cy };
          break;
        }
      }
    }
    const chosen = picked ?? fallbackMap.get(m.handle) ?? { x: hx, y: hy };
    markFootprintCells(usedCells, terrain.width, terrain.height, chosen.x, chosen.y, m.tier);
    slots.push(chosen);
  }

  let swapped = true;
  while (swapped) {
    swapped = false;
    for (let i = 0; i < ordered.length; i++) {
      const mi = ordered[i];
      const si = slots[i];
      if (mi === undefined || si === undefined) {
        continue;
      }
      for (let j = i + 1; j < ordered.length; j++) {
        const mj = ordered[j];
        const sj = slots[j];
        if (
          mj === undefined ||
          sj === undefined ||
          mi.tier !== mj.tier ||
          mi.cls !== mj.cls ||
          Math.abs(mi.range - mj.range) > 1.5
        ) {
          continue;
        }
        const curCost =
          (si.x - mi.x) * (si.x - mi.x) +
          (si.y - mi.y) * (si.y - mi.y) +
          (sj.x - mj.x) * (sj.x - mj.x) +
          (sj.y - mj.y) * (sj.y - mj.y);
        const altCost =
          (sj.x - mi.x) * (sj.x - mi.x) +
          (sj.y - mi.y) * (sj.y - mi.y) +
          (si.x - mj.x) * (si.x - mj.x) +
          (si.y - mj.y) * (si.y - mj.y);
        if (altCost + 1e-6 < curCost) {
          slots[i] = sj;
          slots[j] = si;
          swapped = true;
        }
      }
    }
  }

  const result = new Map<number, { x: number; y: number }>();
  for (let i = 0; i < ordered.length; i++) {
    const m = ordered[i];
    const s = slots[i];
    if (m !== undefined && s !== undefined) {
      result.set(m.handle, s);
    }
  }
  return result;
}

export interface GeodesicSample {
  handle: number;
  dist: number;
  fwd: number;
  speed: number;
}

export interface GeodesicPacing {
  sRef: number;
  vCruise: number;
  vMax: number;
  sMed: number;
}

// Compute outlier-proof 1D geodesic station reference and target cruise speed
// from Eikonal remaining distances `d_i` and role depth offsets `fwd_i`
// (s_i = d_i + fwd_i). Rejects strays > strayDist from the median and trims
// 20% tails on >= 5 valid samples (ADR 0057).
export function computeGeodesicPacing(
  samples: readonly GeodesicSample[],
  strayDist: number,
): GeodesicPacing | null {
  if (samples.length === 0) {
    return null;
  }
  let vMax = 0;
  const entries: { handle: number; station: number; speed: number }[] = [];
  for (const s of samples) {
    if (s.speed > vMax) {
      vMax = s.speed;
    }
    entries.push({ handle: s.handle, station: s.dist + s.fwd, speed: s.speed });
  }
  if (vMax <= 0) {
    return null;
  }
  entries.sort((a, b) => a.station - b.station || a.handle - b.handle);
  const n = entries.length;
  const mid = n >> 1;
  const sMed =
    n % 2 === 1
      ? (entries[mid]?.station ?? 0)
      : ((entries[mid - 1]?.station ?? 0) + (entries[mid]?.station ?? 0)) * 0.5;

  const filtered = entries.filter((e) => Math.abs(e.station - sMed) <= strayDist);
  const inBand = filtered.length > 0 ? filtered : entries;

  const trim = inBand.length >= 5 ? Math.floor(inBand.length * 0.2) : 0;
  const start = trim;
  const end = inBand.length - trim;
  let sum = 0;
  for (let i = start; i < end; i++) {
    sum += inBand[i]?.station ?? 0;
  }
  const sRef = sum / Math.max(1, end - start);

  let vSlow = Infinity;
  for (const e of inBand) {
    if (e.speed > 0 && e.speed < vSlow) {
      vSlow = e.speed;
    }
  }
  if (!Number.isFinite(vSlow)) {
    vSlow = vMax;
  }
  return {
    sRef,
    vCruise: Math.max(vSlow, vMax * 0.5),
    vMax,
    sMed,
  };
}

// Compute scalar cruise speed cap for a squad member during transit; returns 0
// when uncapped (null distance, stray outlier, lagging behind sRef, or already
// aligned within vCruise).
export function computeGeodesicCruiseCap(
  memberSpeed: number,
  memberDist: number | null,
  fwd: number,
  pacing: GeodesicPacing,
  strayDist: number,
): number {
  if (memberDist === null || memberSpeed <= 0) {
    return 0;
  }
  const station = memberDist + fwd;
  if (Math.abs(station - pacing.sMed) > strayDist) {
    return 0;
  }
  const ahead = pacing.sRef - station;
  if (ahead < -0.75) {
    return 0;
  }
  if (memberSpeed > pacing.vCruise * 1.02 || ahead > 0.65) {
    const base = Math.min(memberSpeed, pacing.vCruise);
    const scale = ahead > 0.65 ? Math.max(0.55, 1 - (ahead - 0.65) * 0.15) : 1;
    const cap = base * scale;
    return cap < memberSpeed * 0.985 ? cap : 0;
  }
  return 0;
}
