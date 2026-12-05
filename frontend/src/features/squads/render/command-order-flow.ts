// Blocked-leg split ribbon builder and dynamic hull-backoff helper (ADR 0073).
// Immutable corridor baking/rail emission live in command-order-stream.ts;
// live hover preview lives in command-order-hover.ts.
import type { CorridorSample, KnownFormationMember, KnownGrid } from '../../pathing/rules/index';
import type { ClearanceTier } from '../../terrain/rules/index';
import {
  pushS1DestinationHologram,
  pushUnreachableCross,
  type DestinationHullTier,
} from './command-order-hull';
import { pushFocusedIndividualOverlay, pushIndividualSlotPips } from './command-order-individuals';
import {
  MOVE_COLOR,
  PREVIEW_COLOR,
  UNREACHABLE_COLOR,
  bevelSamples,
  findFurthestPassableAlongRay,
  predictCached,
  pushRibbon,
  type BakedCorridorPlan,
  type CommandHoloFillMesh,
  type CommandPipMarker,
  type CommandRibbonPolyline,
  type CommandRouteCache,
  type UnitDenseInfo,
} from './command-order-route';
import {
  bakeCorridorPlan,
  emitBakedCorridorRails,
  emitBakedFileLanes,
} from './command-order-stream';

export interface BakedLegRenderItem {
  readonly baked: BakedCorridorPlan;
  readonly consumedArc: number;
  readonly isFirst: boolean;
  readonly isTerminal: boolean;
  readonly legColor: string;
  readonly isPreviewOrDraft: boolean;
}

export function pushBlockedLegRibbon(
  ribbons: CommandRibbonPolyline[],
  legSamplesList: (readonly CorridorSample[])[],
  grid: KnownGrid,
  cache: CommandRouteCache,
  startX: number,
  startY: number,
  goalX: number,
  goalY: number,
  cls: number,
  tier: ClearanceTier,
  halfW: number,
  flowSpeed: number,
  lineHalfW: number,
  baseOpacity: number,
  isPreview: boolean,
  emitRails: boolean,
): void {
  const splitPt = findFurthestPassableAlongRay(grid, startX, startY, goalX, goalY, cls, tier);
  const goodSeg = predictCached(
    cache,
    grid,
    startX,
    startY,
    splitPt.x,
    splitPt.y,
    cls,
    tier,
    halfW,
  );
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

// Exact backoff from the destination center to the rear rim of the projected destination hull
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

export interface GroupCorridorDestinationOptions {
  readonly grid: KnownGrid;
  readonly cache: CommandRouteCache;
  readonly ribbons: CommandRibbonPolyline[];
  readonly fills: CommandHoloFillMesh[];
  readonly pips: CommandPipMarker[];
  readonly cls: number;
  readonly halfW: number;
  readonly isDim: boolean;
  readonly terminalReachable: boolean;
  readonly terminalX: number;
  readonly terminalY: number;
  readonly hullHeading: { readonly hx: number; readonly hy: number };
  readonly approachHeading: { readonly hx: number; readonly hy: number };
  readonly ghostSlots: readonly {
    readonly handle: number;
    readonly x: number;
    readonly y: number;
  }[];
  readonly bakedLegs: readonly BakedLegRenderItem[];
  readonly orderedMembers: readonly KnownFormationMember[];
  readonly unitInfoByHandle: ReadonlyMap<number, UnitDenseInfo>;
  readonly lowThresholdBp: number;
  readonly focusedHandle: number | null;
  readonly hoveredHandle: number | null;
  readonly hullTier: Exclude<DestinationHullTier, 'ambient'>;
  readonly pipColor: string;
  readonly marchCellsPerSec: number;
  readonly lockProgress01: number;
}

// Shared multi-unit (squad & loose cluster) corridor + destination collector: handles ambient
// endpoint preservation, per-leg baked rails/lanes with incoming-tangent hull docking, and pips.
export function emitGroupCorridorAndDestination(
  opts: GroupCorridorDestinationOptions,
): { labelX: number; labelY: number } | null {
  const {
    grid,
    cache,
    ribbons,
    fills,
    pips,
    cls,
    halfW,
    isDim,
    terminalReachable,
    terminalX,
    terminalY,
    hullHeading,
    approachHeading,
    ghostSlots,
    bakedLegs,
    orderedMembers,
    unitInfoByHandle,
    lowThresholdBp,
    focusedHandle,
    hoveredHandle,
    hullTier,
    pipColor,
    marchCellsPerSec,
    lockProgress01,
  } = opts;

  if (isDim) {
    if (!terminalReachable) {
      pushUnreachableCross(ribbons, terminalX, terminalY, 0.28, 0.052, 0.48);
    } else {
      pushS1DestinationHologram(
        grid,
        cls,
        ribbons,
        fills,
        terminalX,
        terminalY,
        hullHeading.hx,
        hullHeading.hy,
        ghostSlots,
        'ambient',
        1,
      );
    }
    return null;
  }

  if (!terminalReachable) {
    pushUnreachableCross(ribbons, terminalX, terminalY, 0.36, 0.068, 0.96);
    return null;
  }

  const hullBackoff = computeHullBackoffFromSlots(
    ghostSlots,
    terminalX,
    terminalY,
    approachHeading.hx,
    approachHeading.hy,
    halfW,
  );
  for (const bl of bakedLegs) {
    const clipStart = bl.isFirst ? bl.consumedArc : 0;
    const clipEnd = bl.isTerminal
      ? Math.max(clipStart, bl.baked.totalArc - hullBackoff)
      : bl.baked.totalArc;
    emitBakedCorridorRails(
      ribbons,
      grid,
      bl.baked,
      clipStart,
      clipEnd,
      bl.legColor,
      0.92,
      bl.isPreviewOrDraft,
    );
    emitBakedFileLanes(
      ribbons,
      bl.baked,
      bl.isFirst ? Math.min(clipEnd, bl.consumedArc + bl.baked.bakedFrontPad) : 0,
      clipEnd,
      bl.isPreviewOrDraft ? PREVIEW_COLOR : bl.legColor,
      0.85,
      marchCellsPerSec,
    );
  }

  const anchor = pushS1DestinationHologram(
    grid,
    cls,
    ribbons,
    fills,
    terminalX,
    terminalY,
    hullHeading.hx,
    hullHeading.hy,
    ghostSlots,
    hullTier,
    lockProgress01,
  );
  pushIndividualSlotPips(
    pips,
    orderedMembers,
    ghostSlots,
    unitInfoByHandle,
    pipColor,
    lowThresholdBp,
    focusedHandle,
    terminalX,
    terminalY,
    lockProgress01,
  );
  if (focusedHandle !== null) {
    const focusedInfo = unitInfoByHandle.get(focusedHandle);
    if (focusedInfo !== undefined) {
      const focusedSlot = ghostSlots.find((s) => s.handle === focusedHandle) ?? {
        x: terminalX,
        y: terminalY,
      };
      pushFocusedIndividualOverlay(
        ribbons,
        cache,
        grid,
        focusedInfo,
        focusedSlot,
        hoveredHandle === focusedHandle,
      );
    }
  }
  return anchor;
}
