// Shared S1 Holographic Optics palette, geometry IR types, cache structs, and
// deterministic ribbon/polyline builders (ADR 0073). Pure leaf module inside
// `features/squads/rules/` with zero Three.js, client-store, or UI imports.
import type { ContentDb, ResolvedMap } from '../../../content/index';
import type { Snapshot } from '../../../core/index';
import type { KnownGrid, PredictedCorridorRoute } from '../../pathing/rules/index';

export const MOVE_COLOR = '#5ee3ff';
export const PREVIEW_COLOR = '#d9f8ff';
export const HOLO_FILL_COLOR = '#48c8f5';
export const ENGAGE_COLOR = '#ffbe4f';
export const RESUPPLY_COLOR = '#7be8d0';
export const UNREACHABLE_COLOR = '#ff4f5e';
export const FOG_COLOR = '#8b9db0';
export const GUARD_RADIUS_DEFAULT = 6;
export const LINE_HALF_W = 0.092;

type CommandOverlayHoverSubject =
  | { readonly kind: 'own_unit' | 'hostile_unit'; readonly handle: number }
  | { readonly kind: string };

export interface CommandDraftPlacementLike {
  readonly id: number;
  readonly kindId?: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly blueprint: boolean;
  readonly activate?: boolean;
  readonly queuedAtTick?: number;
  readonly flushedAtTick?: number | null;
  readonly flushed: boolean;
}

export interface CommandSquadDraftLike {
  readonly squad: number;
  readonly mode: 'replace' | 'append';
  readonly waypoints: readonly {
    readonly kind: 'advance' | 'guard';
    readonly x: number;
    readonly y: number;
    readonly radius?: number;
    readonly facing?: { readonly hx: number; readonly hy: number };
  }[];
  readonly queuedAtTick?: number;
  readonly flushedAtTick?: number | null;
  readonly flushed: boolean;
}

export interface CommandUnitDraftLike {
  readonly handle: number;
  readonly mode: 'replace' | 'append';
  readonly waypoints: readonly { readonly x: number; readonly y: number }[];
  readonly queuedAtTick?: number;
  readonly flushedAtTick?: number | null;
  readonly flushed: boolean;
}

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
  readonly targetHalfW: number;
  readonly route: PredictedCorridorRoute;
  baked: BakedCorridorPlan | null;
  bakedInheritedSig: string;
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

export interface DestinationPlacement {
  readonly cls: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly hx: number;
  readonly hy: number;
  readonly slots: readonly Pt2D[];
}

interface DestinationHologram {
  readonly blocked: KnownGrid['blocked'];
  readonly placement: DestinationPlacement;
  readonly ribbons: readonly CommandRibbonPolyline[];
  readonly fills: readonly CommandHoloFillMesh[];
  readonly label: { readonly labelX: number; readonly labelY: number };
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
  destinations: Map<string, DestinationHologram>;
  loosePreview: {
    readonly blocked: KnownGrid['blocked'];
    readonly x: number;
    readonly y: number;
    readonly cls: number;
    readonly slots: readonly { readonly handle: number; readonly x: number; readonly y: number }[];
  } | null;
  frameSeq: number;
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
  readonly mode: string;
  readonly selected: ReadonlySet<number>;
  readonly hovered: CommandOverlayHoverSubject | null;
  readonly pausedSquadPlans: readonly CommandSquadDraftLike[];
  readonly pausedUnitPlans: readonly CommandUnitDraftLike[];
  readonly pausedBuildPlacements: readonly CommandDraftPlacementLike[];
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

// Deterministic IEEE-754 polynomial sin/cos on [-pi/2, pi/2] after exact
// quadrant folding (max error < 2.5e-8, ADR 0006 purity-zone compliant).
export function deterministicCosSin(rad: number): { readonly cos: number; readonly sin: number } {
  const twoPi = Math.PI * 2;
  const halfPi = Math.PI * 0.5;
  let a = rad - Math.floor((rad + Math.PI) / twoPi) * twoPi;
  let cosSign = 1;
  if (a > halfPi) {
    a = Math.PI - a;
    cosSign = -1;
  } else if (a < -halfPi) {
    a = -Math.PI - a;
    cosSign = -1;
  }
  const x2 = a * a;
  const sin =
    a * (1 - (x2 / 6) * (1 - (x2 / 20) * (1 - (x2 / 42) * (1 - (x2 / 72) * (1 - x2 / 110)))));
  const cos =
    cosSign * (1 - (x2 / 2) * (1 - (x2 / 12) * (1 - (x2 / 30) * (1 - (x2 / 56) * (1 - x2 / 90)))));
  return { cos, sin };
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
    const { cos, sin } = deterministicCosSin((i / segments) * Math.PI * 2);
    pts.push({ x: cx + cos * radius, y: cy + sin * radius });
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
