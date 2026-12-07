// Unified S1 command-order trajectory, corridor, destination hologram, and live
// hover ghost emitter shared by squads and loose-unit clusters (ADR 0073).
import { TICKS_PER_SECOND } from '../../../core/index';
import {
  collectKnownSpiralSlots,
  projectKnownFormationSlots,
  type CorridorSample,
  type KnownFormationMember,
  type KnownGrid,
} from '../../pathing/rules/index';
import type { SquadView } from '../protocol';
import { computeFormationHeading } from '../rules/index';
import {
  appendLegSamplesToSpine,
  flushSpineAccumulator,
  resolveOrderLeg,
  type SpineAccumulator,
} from './command-order-commit';
import {
  pushS1DestinationHologram,
  pushUnreachableCross,
  type DestinationHullTier,
} from './command-order-hull';
import {
  pushEngagementSplitOverlays,
  pushFocusedIndividualOverlay,
  pushIndividualSlotPips,
  pushJoinBranches,
  pushStrandedUnitMarkers,
  pushSupplyAndBatteryWarnings,
} from './command-order-individuals';
import { formatSeconds, isStrictUnreachable, predictCached } from './command-order-route';
import {
  computeHullBackoffFromSlots,
  emitBakedCorridorRails,
  emitBakedFileLanes,
  pushBlockedLegRibbon,
} from './command-order-stream';
import {
  ENGAGE_COLOR,
  LINE_HALF_W,
  MOVE_COLOR,
  PREVIEW_COLOR,
  RESUPPLY_COLOR,
  UNREACHABLE_COLOR,
  bevelSamples,
  pushCircleRibbon,
  pushRibbon,
  type BakedCorridorPlan,
  type CommandHoloFillMesh,
  type CommandPipMarker,
  type CommandRibbonPolyline,
  type CommandRouteCache,
  type CommandWorldLabel,
  type EffectiveLeg,
  type Pt2D,
  type UnitDenseInfo,
} from './command-order-types';

const HOVER_MIN_DIST_SQ = 1.8 * 1.8;

interface BakedLegRenderItem {
  readonly baked: BakedCorridorPlan;
  readonly consumedArc: number;
  readonly isFirst: boolean;
  readonly isTerminal: boolean;
  readonly legColor: string;
  readonly isPreviewOrDraft: boolean;
}

export interface OverlayEmitContext {
  readonly grid: KnownGrid;
  readonly serviceLayer: ArrayLike<number> | null;
  readonly cache: CommandRouteCache;
  readonly unitInfoByHandle: ReadonlyMap<number, UnitDenseInfo>;
  readonly selected: ReadonlySet<number>;
  readonly hoveredHandle: number | null;
  readonly lowThresholdBp: number;
  readonly lockProgress01: number;
  readonly ribbons: CommandRibbonPolyline[];
  readonly fills: CommandHoloFillMesh[];
  readonly pips: CommandPipMarker[];
  readonly labels: CommandWorldLabel[];
  readonly sigParts: string[];
}

export interface UnitGroupSummary {
  readonly activeInfos: readonly UnitDenseInfo[];
  readonly orderedMembers: readonly KnownFormationMember[];
  readonly offsets: ReadonlyMap<number, { readonly fwd: number; readonly right: number }>;
  readonly cls: number;
  readonly cx: number;
  readonly cy: number;
  readonly avgSpeed: number;
  readonly halfW: number;
}

// Normalized render-time command subject shared by squads, loose-unit clusters,
// and live hover previews.
export interface CommandGroupSubject {
  readonly ownerKey: string;
  readonly destinationKind: 'squad' | 'loose';
  readonly memberHandles: readonly number[];
  readonly legs: readonly EffectiveLeg[];
  readonly summary: UnitGroupSummary;
  readonly strandedInfos: readonly UnitDenseInfo[];
  readonly speed: number;
  readonly isSelected: boolean;
  readonly isHovered: boolean;
  readonly renderAsGroup: boolean;
  readonly emitBlockedRails: boolean;
  readonly isLiveHover?: boolean;
  readonly leg0TargetOverride?: Pt2D | null;
  readonly leg0BlockedOverride?: boolean;
  readonly leg0Engaging?: boolean;
  readonly leg0HeadingOverride?: { readonly hx: number; readonly hy: number };
  readonly resupplyDetour?: Pt2D | null;
  readonly engagingSquad?: SquadView;
  readonly resolveDestinationSlots: (
    terminalX: number,
    terminalY: number,
    heading: { readonly hx: number; readonly hy: number },
  ) => readonly { readonly handle: number; readonly x: number; readonly y: number }[];
  readonly orderSigLine: string | null;
}

function emitGroupCorridorAndDestination(
  ctx: OverlayEmitContext,
  opts: {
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
    readonly focusedHandle: number | null;
    readonly hullTier: Exclude<DestinationHullTier, 'ambient'>;
    readonly pipColor: string;
    readonly marchCellsPerSec: number;
    readonly railOpacity?: number;
    readonly laneOpacity?: number;
    readonly lockProgress01?: number;
  },
): { labelX: number; labelY: number } | null {
  const { grid, cache, ribbons, fills, pips, unitInfoByHandle, lowThresholdBp, hoveredHandle } =
    ctx;
  const {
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
    focusedHandle,
    hullTier,
    pipColor,
    marchCellsPerSec,
    railOpacity = 0.92,
    laneOpacity = 0.85,
    lockProgress01 = ctx.lockProgress01,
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
      railOpacity,
      bl.isPreviewOrDraft,
    );
    emitBakedFileLanes(
      ribbons,
      bl.baked,
      bl.isFirst ? Math.min(clipEnd, bl.consumedArc + bl.baked.bakedFrontPad) : 0,
      clipEnd,
      bl.isPreviewOrDraft ? PREVIEW_COLOR : bl.legColor,
      laneOpacity,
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

// Unified multi-leg trajectory, corridor, destination, and L0/L1/L2 telemetry compiler
// executed identically for squads, loose-unit clusters, and live hover previews.
export function emitCommandSubject(ctx: OverlayEmitContext, subject: CommandGroupSubject): void {
  const { grid, serviceLayer, cache, ribbons, labels, unitInfoByHandle, selected, hoveredHandle } =
    ctx;
  if (subject.orderSigLine !== null) {
    ctx.sigParts.push(subject.orderSigLine);
  }
  if (subject.legs.length === 0) {
    return;
  }

  const isHover = subject.isLiveHover === true;
  const isDim = !subject.isSelected && !subject.isHovered;
  const { cx, cy, cls, halfW, activeInfos, orderedMembers } = subject.summary;
  const lineHalfW = subject.renderAsGroup ? LINE_HALF_W : LINE_HALF_W * 0.76;
  const baseOpacity = isDim
    ? 0.22
    : subject.isSelected
      ? subject.renderAsGroup
        ? 0.94
        : 0.9
      : 0.62;
  const spineOpacity = !subject.renderAsGroup
    ? baseOpacity
    : isDim
      ? baseOpacity * 1.4
      : baseOpacity * 0.22;
  const marchCellsPerSec = Math.max(0.5, subject.speed * TICKS_PER_SECOND);
  const flowSpeed = Math.max(0.75, subject.speed * 8);

  if (subject.resupplyDetour !== undefined && subject.resupplyDetour !== null) {
    const detour = predictCached(
      cache,
      grid,
      cx,
      cy,
      subject.resupplyDetour.x,
      subject.resupplyDetour.y,
      cls,
      halfW,
    );
    pushRibbon(
      ribbons,
      bevelSamples(detour.samples, 0.45),
      LINE_HALF_W * 0.85,
      RESUPPLY_COLOR,
      isDim ? 0.25 : 0.78,
      1,
      1.1,
    );
  }

  let curX = cx;
  let curY = cy;
  let totalCommittedArc = 0;
  let previewArc = 0;
  let terminalX = cx;
  let terminalY = cy;
  let terminalReachable = true;
  let lastHeading = { hx: 1, hy: 0 };
  let lastApproachHeading = { hx: 1, hy: 0 };

  const spine: SpineAccumulator = { pts: [], arcOffset: 0 };
  const goalOcc = new Map<string, number>();
  const legSamplesList: (readonly CorridorSample[])[] = [];
  const bakedLegs: BakedLegRenderItem[] = [];
  const leg0Override = subject.leg0TargetOverride ?? null;

  for (let li = 0; li < subject.legs.length; li++) {
    const leg = subject.legs[li];
    if (leg === undefined) continue;
    const targetX = li === 0 && leg0Override !== null ? leg0Override.x : leg.x;
    const targetY = li === 0 && leg0Override !== null ? leg0Override.y : leg.y;
    const inheritedPlan = li > 0 ? (bakedLegs[bakedLegs.length - 1]?.baked ?? null) : null;
    const {
      predicted,
      arcOffset: legArcOffset,
      consumedArc,
      terminalHeading,
      baked,
    } = resolveOrderLeg({
      cache,
      grid,
      goalOcc,
      ownerKeyPrefix: subject.ownerKey,
      startX: curX,
      startY: curY,
      targetX,
      targetY,
      cls,
      targetHalfW: halfW,
      isPreview: leg.isPreview,
      consumePrefix: li === 0 && !isHover,
      needBaked: subject.renderAsGroup && !isDim,
      initialUnits: activeInfos,
      inheritedPlan,
    });

    const blocked =
      (subject.leg0BlockedOverride === true && li === 0 && !leg.isPausedDraft && !leg.isPreview) ||
      isStrictUnreachable(grid, targetX, targetY, predicted, cls);

    const globalBearing = computeFormationHeading(curX, curY, predicted.goalX, predicted.goalY);
    lastApproachHeading = terminalHeading ?? globalBearing;
    if (subject.destinationKind === 'squad') {
      if (leg.facing !== undefined) {
        lastHeading = leg.facing;
      } else if (
        li === 0 &&
        !leg.isPausedDraft &&
        !leg.isPreview &&
        subject.leg0HeadingOverride !== undefined
      ) {
        lastHeading = subject.leg0HeadingOverride;
      } else {
        lastHeading = globalBearing;
      }
    } else {
      lastHeading = lastApproachHeading;
    }

    if (blocked) {
      flushSpineAccumulator(ribbons, spine, lineHalfW, spineOpacity, flowSpeed);
      pushBlockedLegRibbon({
        grid,
        cache,
        ribbons,
        legSamplesList,
        startX: curX,
        startY: curY,
        goalX: targetX,
        goalY: targetY,
        cls,
        halfW,
        flowSpeed,
        lineHalfW: isHover ? LINE_HALF_W : lineHalfW,
        baseOpacity: isHover ? 0.85 : spineOpacity,
        isPreview: leg.isPreview,
        emitRails: !isDim && subject.emitBlockedRails,
      });
      if (isHover) {
        labels.push({
          key: `${subject.ownerKey}:hover:blocked`,
          x: targetX + 0.58,
          y: targetY + 0.58,
          text: '×',
          color: UNREACHABLE_COLOR,
          tone: 'danger',
        });
        return;
      }
      terminalX = targetX;
      terminalY = targetY;
      terminalReachable = false;
      curX = targetX;
      curY = targetY;
      continue;
    }

    legSamplesList.push(predicted.samples);
    const isEngagingLeg =
      subject.leg0Engaging === true && li === 0 && !leg.isPausedDraft && !leg.isPreview;
    const legColor = leg.isPreview ? PREVIEW_COLOR : isEngagingLeg ? ENGAGE_COLOR : MOVE_COLOR;
    const isSolidStyle = !leg.isPausedDraft && !leg.isPreview && !isEngagingLeg;
    const isTerminal = li === subject.legs.length - 1;
    if (baked !== null) {
      bakedLegs.push({
        baked,
        consumedArc,
        isFirst: li === 0,
        isTerminal,
        legColor,
        isPreviewOrDraft: leg.isPreview || leg.isPausedDraft,
      });
    }

    const isSquad = subject.destinationKind === 'squad';
    const dashedOpacity = isHover
      ? subject.renderAsGroup
        ? 0.14
        : 0.46
      : leg.isPreview
        ? isSquad
          ? 0.85
          : 0.84
        : spineOpacity;
    const dashedHalfW = isHover
      ? LINE_HALF_W * 0.74
      : leg.isPreview && isSquad
        ? lineHalfW * 0.88
        : lineHalfW;
    appendLegSamplesToSpine(
      ribbons,
      spine,
      predicted.samples,
      isSolidStyle,
      legColor,
      spineOpacity,
      dashedOpacity,
      lineHalfW,
      dashedHalfW,
      flowSpeed,
      legArcOffset,
    );

    if (leg.isPreview) {
      previewArc = predicted.arcLength;
    } else {
      totalCommittedArc += predicted.arcLength;
    }

    terminalX = predicted.goalX;
    terminalY = predicted.goalY;
    terminalReachable = true;
    if (!isDim && !isHover) {
      if (!isTerminal) {
        const wpAngle = Math.atan2(-lastHeading.hx, lastHeading.hy);
        pushCircleRibbon(
          ribbons,
          predicted.goalX,
          predicted.goalY,
          subject.renderAsGroup ? 0.22 : 0.16,
          subject.renderAsGroup ? 4 : 12,
          isSquad ? 0.052 : 0.048,
          legColor,
          isSquad ? 0.92 : 0.88,
          0,
        );
        if (subject.legs.length > 1) {
          labels.push({
            key: `${subject.ownerKey}:wp:${li + 1}`,
            x: isSquad ? predicted.goalX + Math.cos(wpAngle) * 0.72 : predicted.goalX + 0.55,
            y: isSquad ? predicted.goalY + Math.sin(wpAngle) * 0.72 : predicted.goalY - 0.35,
            text: String(li + 1),
            color: legColor,
            tone: 'node',
          });
        }
      } else if (leg.kind === 'guard' && leg.radius > 0) {
        pushCircleRibbon(ribbons, terminalX, terminalY, leg.radius, 64, 0.046, legColor, 0.26, 1);
      }
    }

    curX = predicted.goalX;
    curY = predicted.goalY;
  }

  flushSpineAccumulator(ribbons, spine, lineHalfW, spineOpacity, flowSpeed);

  const lastLeg = subject.legs[subject.legs.length - 1];
  const isLastPreview = lastLeg?.isPreview === true;
  const isLastDraftOrPreview = isLastPreview || lastLeg?.isPausedDraft === true;
  const lastColor = isLastPreview ? PREVIEW_COLOR : MOVE_COLOR;
  const keyPrefix = isHover ? `${subject.ownerKey}:hover` : subject.ownerKey;
  const etaArc = isLastPreview ? previewArc : totalCommittedArc;

  if (subject.renderAsGroup) {
    const ghostSlots = terminalReachable
      ? subject.resolveDestinationSlots(terminalX, terminalY, lastHeading)
      : [];
    const focusedHandle =
      !isDim && !isHover && hoveredHandle !== null && subject.memberHandles.includes(hoveredHandle)
        ? hoveredHandle
        : !isDim && !isHover && selected.size === 1 && subject.memberHandles.length > 1
          ? (subject.memberHandles.find((h) => selected.has(h)) ?? null)
          : null;

    const anchor = emitGroupCorridorAndDestination(ctx, {
      cls,
      halfW,
      isDim,
      terminalReachable,
      terminalX,
      terminalY,
      hullHeading: lastHeading,
      approachHeading: lastApproachHeading,
      ghostSlots,
      bakedLegs,
      orderedMembers,
      focusedHandle,
      hullTier: isLastDraftOrPreview ? 'preview' : 'committed',
      pipColor: isLastDraftOrPreview ? PREVIEW_COLOR : MOVE_COLOR,
      marchCellsPerSec,
      ...(isHover ? { railOpacity: 0.85, laneOpacity: 0.62, lockProgress01: 1 } : {}),
    });

    if (!isDim) {
      if (!isHover && subject.strandedInfos.length > 0) {
        pushStrandedUnitMarkers(ribbons, subject.strandedInfos);
      }
      if (!terminalReachable) {
        labels.push({
          key: `${keyPrefix}:blocked`,
          x: terminalX + 0.68,
          y: terminalY + 0.68,
          text: '×',
          color: UNREACHABLE_COLOR,
          tone: 'danger',
        });
      } else if (anchor !== null && (isHover || subject.isHovered || isLastDraftOrPreview)) {
        const sec = formatSeconds(etaArc, subject.speed);
        const isDelta = !isHover && isLastPreview;
        labels.push({
          key: `${keyPrefix}:eta`,
          x: anchor.labelX,
          y: anchor.labelY,
          text: isDelta ? `+${sec}s` : `${sec}s`,
          seconds: sec,
          color: lastColor,
          tone: isDelta ? 'eta_delta' : 'eta',
        });
      }
      if (!isHover) {
        pushJoinBranches(ribbons, cache, grid, activeInfos, cx, cy, ghostSlots, baseOpacity);
      }
      pushSupplyAndBatteryWarnings(
        ribbons,
        labels,
        keyPrefix,
        serviceLayer,
        grid.width,
        grid.height,
        legSamplesList,
        activeInfos,
        subject.speed,
      );
      if (!isHover && subject.engagingSquad !== undefined) {
        pushEngagementSplitOverlays(ribbons, subject.engagingSquad, activeInfos);
      }
    }
    return;
  }

  // Lone loose unit keeps minimal circle / unreachable cross without group hull or pips.
  if (isDim) {
    if (!terminalReachable) {
      pushUnreachableCross(ribbons, terminalX, terminalY, 0.26, 0.048, 0.48);
    } else {
      pushCircleRibbon(ribbons, terminalX, terminalY, 0.2, 16, 0.04, MOVE_COLOR, 0.44, 0);
    }
    return;
  }

  if (!terminalReachable) {
    pushUnreachableCross(ribbons, terminalX, terminalY, 0.34, 0.064, 0.94);
    labels.push({
      key: `${keyPrefix}:blocked`,
      x: terminalX + 0.55,
      y: terminalY + 0.55,
      text: '×',
      color: UNREACHABLE_COLOR,
      tone: 'danger',
    });
    return;
  }

  pushCircleRibbon(
    ribbons,
    terminalX,
    terminalY,
    0.24,
    16,
    isHover ? 0.044 : 0.048,
    lastColor,
    isHover ? 0.72 : 0.88,
    isLastDraftOrPreview ? 1 : 0,
  );
  if (!isHover && hoveredHandle !== null && subject.memberHandles.includes(hoveredHandle)) {
    const hoveredInfo = unitInfoByHandle.get(hoveredHandle);
    if (hoveredInfo !== undefined && hoveredInfo.range > 0) {
      pushCircleRibbon(
        ribbons,
        terminalX,
        terminalY,
        hoveredInfo.range,
        48,
        0.036,
        PREVIEW_COLOR,
        0.22,
        2,
      );
    }
  }
  if (isHover || subject.isHovered || isLastDraftOrPreview) {
    const sec = formatSeconds(etaArc, subject.speed);
    const isDelta = !isHover && isLastPreview;
    labels.push({
      key: `${keyPrefix}:eta`,
      x: terminalX + 0.55,
      y: terminalY + 0.55,
      text: isDelta ? `+${sec}s` : `${sec}s`,
      seconds: sec,
      color: lastColor,
      tone: isDelta ? 'eta_delta' : 'eta',
    });
  }
}

export function emitLiveHoverGhostPreview(
  ctx: OverlayEmitContext,
  opts: {
    readonly ownerKey: string;
    readonly summary: UnitGroupSummary;
    readonly avgSpeed: number;
    readonly targetX: number;
    readonly targetY: number;
    readonly isGroup: boolean;
    readonly destinationKind: 'squad' | 'loose';
  },
): void {
  const { grid } = ctx;
  const { ownerKey, summary, avgSpeed, targetX, targetY, isGroup, destinationKind } = opts;
  const gx = Math.floor(targetX);
  const gy = Math.floor(targetY);
  if (gx < 0 || gy < 0 || gx >= grid.width || gy >= grid.height) {
    return;
  }
  const goalX = gx + 0.5;
  const goalY = gy + 0.5;
  if ((goalX - summary.cx) ** 2 + (goalY - summary.cy) ** 2 < HOVER_MIN_DIST_SQ) {
    return;
  }

  emitCommandSubject(ctx, {
    ownerKey,
    destinationKind,
    memberHandles: summary.activeInfos.map((u) => u.handle),
    legs: [
      {
        kind: 'advance',
        x: goalX,
        y: goalY,
        radius: 0,
        isPausedDraft: false,
        isPreview: true,
      },
    ],
    summary,
    strandedInfos: [],
    speed: avgSpeed,
    isSelected: true,
    isHovered: false,
    renderAsGroup: isGroup,
    emitBlockedRails: isGroup,
    isLiveHover: true,
    resolveDestinationSlots: (terminalX, terminalY, heading) =>
      destinationKind === 'loose'
        ? collectKnownSpiralSlots(
            grid,
            terminalX,
            terminalY,
            summary.cls,
            summary.orderedMembers.map((m) => m.handle),
          )
        : projectKnownFormationSlots(
            grid,
            terminalX,
            terminalY,
            heading.hx,
            heading.hy,
            summary.orderedMembers,
            summary.offsets,
          ),
    orderSigLine: null,
  });
}
