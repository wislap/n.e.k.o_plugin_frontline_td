// Loose-unit (non-squad) group command trajectory collector in S1 style (ADR 0073):
// groups co-ordered units by shared MoveOrdersChannel goalId, splits spatially
// separated clusters, renders unified S1 concave holograms & L0-L2 pips for 2+ units
// while keeping lone-unit trajectories minimal.
import { TICKS_PER_SECOND } from '../../../core/index';
import type { UnitMoveOrderView } from '../../movement/protocol';
import type { CorridorSample, KnownFormationMember, KnownGrid } from '../../pathing/rules/index';
import { collectKnownSpiralSlots } from '../../pathing/rules/index';
import { CLEARANCE_HEAVY, CLEARANCE_STANDARD, type ClearanceTier } from '../../terrain/rules/index';
import {
  computeFormationHeading,
  computeFormationLayout,
  sortFormationMembers,
} from '../rules/index';
import type { PausedUnitCommandPlan } from '../ui/index';
import {
  appendLegSamplesToSpine,
  flushSpineAccumulator,
  reconcileCommittedLooseGroup,
  resolveOrderLeg,
  type SpineAccumulator,
} from './command-order-commit';
import {
  emitGroupCorridorAndDestination,
  pushBlockedLegRibbon,
  type BakedLegRenderItem,
} from './command-order-flow';
import {
  clusterHandlesSpatially,
  emitIdleLooseHoverClusters,
  emitLiveHoverGhostPreview,
} from './command-order-hover';
import { pushUnreachableCross } from './command-order-hull';
import {
  isStrandedBlackoutUnit,
  pushJoinBranches,
  pushStrandedUnitMarkers,
  pushSupplyAndBatteryWarnings,
} from './command-order-individuals';
import {
  LINE_HALF_W,
  MOVE_COLOR,
  PREVIEW_COLOR,
  UNREACHABLE_COLOR,
  formatSeconds,
  isStrictUnreachable,
  pushCircleRibbon,
  type CommandHoloFillMesh,
  type CommandPipMarker,
  type CommandRibbonPolyline,
  type CommandRouteCache,
  type CommandWorldLabel,
  type EffectiveLeg,
  type FacingDragInput,
  type Pt2D,
  type UnitDenseInfo,
} from './command-order-route';

export interface CollectLooseUnitOrderInput {
  readonly grid: KnownGrid;
  readonly serviceLayer: ArrayLike<number> | null;
  readonly cache: CommandRouteCache;
  readonly moveOrders: readonly UnitMoveOrderView[];
  readonly squaddedHandles: ReadonlySet<number>;
  readonly pausedUnitMap: ReadonlyMap<number, PausedUnitCommandPlan>;
  readonly unitInfoByHandle: ReadonlyMap<number, UnitDenseInfo>;
  readonly selected: ReadonlySet<number>;
  readonly hoveredHandle: number | null;
  readonly shiftHeld: boolean;
  readonly hoverPreviewAllowed: boolean;
  readonly facingDrag: FacingDragInput | null;
  readonly cursorGround: { readonly x: number; readonly y: number } | null;
  readonly lowThresholdBp: number;
  readonly lockProgress01: number;
  readonly ribbons: CommandRibbonPolyline[];
  readonly fills: CommandHoloFillMesh[];
  readonly pips: CommandPipMarker[];
  readonly labels: CommandWorldLabel[];
  readonly sigParts: string[];
}

export function collectLooseUnitOrderOverlays(input: CollectLooseUnitOrderInput): void {
  const {
    grid,
    serviceLayer,
    cache,
    moveOrders,
    squaddedHandles,
    pausedUnitMap,
    unitInfoByHandle,
    selected,
    hoveredHandle,
    shiftHeld,
    hoverPreviewAllowed,
    facingDrag,
    cursorGround,
    lowThresholdBp,
    lockProgress01,
    ribbons,
    fills,
    pips,
    labels,
    sigParts,
  } = input;

  const liveHoverCursor =
    hoverPreviewAllowed && !shiftHeld && facingDrag === null ? cursorGround : null;

  const unitOrderByHandle = new Map<number, UnitMoveOrderView>();
  for (const o of moveOrders) {
    if (!squaddedHandles.has(o.handle)) {
      unitOrderByHandle.set(o.handle, o);
    }
  }
  const looseHandles = new Set<number>([
    ...unitOrderByHandle.keys(),
    ...[...pausedUnitMap.keys()].filter((h) => !squaddedHandles.has(h)),
  ]);
  const idleHoverHandles: number[] = [];
  for (const h of selected) {
    if (squaddedHandles.has(h) || !unitInfoByHandle.has(h)) {
      continue;
    }
    if ((shiftHeld && cursorGround !== null) || facingDrag !== null) {
      looseHandles.add(h);
    } else if (liveHoverCursor !== null && !looseHandles.has(h)) {
      idleHoverHandles.push(h);
    }
  }

  const realSlotByHandle = new Map<number, Pt2D>();
  const looseGroups = new Map<
    string,
    { handles: number[]; legs: EffectiveLeg[]; hasSharedGoalLeg0: boolean }
  >();

  for (const h of looseHandles) {
    const info = unitInfoByHandle.get(h);
    if (info === undefined) continue;
    const order = unitOrderByHandle.get(h);
    if (order !== undefined) {
      realSlotByHandle.set(h, { x: order.targetX, y: order.targetY });
    }
    const pausedPlan = pausedUnitMap.get(h);
    const legs: EffectiveLeg[] = [];
    const sigLegs: string[] = [];
    let hasSharedGoalLeg0 = false;

    if (selected.has(h) && facingDrag !== null && !facingDrag.append) {
      const leg: EffectiveLeg = {
        kind: facingDrag.guard ? 'guard' : 'advance',
        x: facingDrag.anchorX,
        y: facingDrag.anchorY,
        radius: 0,
        isPausedDraft: false,
        isPreview: true,
      };
      legs.push(leg);
      sigLegs.push(`${Math.round(leg.x * 2)},${Math.round(leg.y * 2)}:01`);
    } else if (pausedPlan?.mode === 'replace') {
      for (const wp of pausedPlan.waypoints) {
        const leg: EffectiveLeg = {
          kind: 'advance',
          x: wp.x + 0.5,
          y: wp.y + 0.5,
          radius: 0,
          isPausedDraft: true,
          isPreview: false,
        };
        legs.push(leg);
        sigLegs.push(`${Math.round(leg.x * 2)},${Math.round(leg.y * 2)}:10`);
      }
    } else {
      if (order !== undefined) {
        legs.push({
          kind: 'advance',
          x: order.targetX,
          y: order.targetY,
          radius: 0,
          isPausedDraft: false,
          isPreview: false,
        });
        if (order.goalId !== undefined && order.goalId >= 0) {
          sigLegs.push(`g:${order.goalId}`);
          hasSharedGoalLeg0 = true;
        } else {
          sigLegs.push(`${Math.round(order.targetX * 2)},${Math.round(order.targetY * 2)}:00`);
        }
        for (const wp of order.waypoints) {
          const leg: EffectiveLeg = {
            kind: 'advance',
            x: wp.x + 0.5,
            y: wp.y + 0.5,
            radius: 0,
            isPausedDraft: false,
            isPreview: false,
          };
          legs.push(leg);
          sigLegs.push(`${Math.round(leg.x * 2)},${Math.round(leg.y * 2)}:00`);
        }
      }
      if (pausedPlan?.mode === 'append') {
        for (const wp of pausedPlan.waypoints) {
          const leg: EffectiveLeg = {
            kind: 'advance',
            x: wp.x + 0.5,
            y: wp.y + 0.5,
            radius: 0,
            isPausedDraft: true,
            isPreview: false,
          };
          legs.push(leg);
          sigLegs.push(`${Math.round(leg.x * 2)},${Math.round(leg.y * 2)}:10`);
        }
      }
    }

    if (selected.has(h) && facingDrag !== null && facingDrag.append) {
      const leg: EffectiveLeg = {
        kind: facingDrag.guard ? 'guard' : 'advance',
        x: facingDrag.anchorX,
        y: facingDrag.anchorY,
        radius: 0,
        isPausedDraft: false,
        isPreview: true,
      };
      legs.push(leg);
      sigLegs.push(`${Math.round(leg.x * 2)},${Math.round(leg.y * 2)}:01`);
    } else if (selected.has(h) && shiftHeld && cursorGround !== null) {
      const gx = Math.floor(cursorGround.x);
      const gy = Math.floor(cursorGround.y);
      if (gx >= 0 && gy >= 0 && gx < grid.width && gy < grid.height) {
        const leg: EffectiveLeg = {
          kind: 'advance',
          x: gx + 0.5,
          y: gy + 0.5,
          radius: 0,
          isPausedDraft: false,
          isPreview: true,
        };
        legs.push(leg);
        sigLegs.push(`${Math.round(leg.x * 2)},${Math.round(leg.y * 2)}:01`);
      }
    }

    if (legs.length === 0) continue;
    const sig = sigLegs.join('|');
    let group = looseGroups.get(sig);
    if (group === undefined) {
      group = { handles: [], legs, hasSharedGoalLeg0 };
      looseGroups.set(sig, group);
    }
    group.handles.push(h);
  }

  for (const group of looseGroups.values()) {
    const mobileHandles: number[] = [];
    const strandedInfos: UnitDenseInfo[] = [];
    for (const h of group.handles) {
      const info = unitInfoByHandle.get(h);
      if (info === undefined) continue;
      if (isStrandedBlackoutUnit(info, serviceLayer, grid.width, grid.height)) {
        strandedInfos.push(info);
      } else {
        mobileHandles.push(h);
      }
    }

    if (
      strandedInfos.length > 0 &&
      strandedInfos.some((m) => selected.has(m.handle) || hoveredHandle === m.handle)
    ) {
      pushStrandedUnitMarkers(ribbons, strandedInfos);
    }

    const clusters = clusterHandlesSpatially(mobileHandles, unitInfoByHandle);
    for (const clusterHandles of clusters) {
      if (clusterHandles.length === 0) continue;

      const firstOrder = unitOrderByHandle.get(clusterHandles[0] ?? 0);
      const sharedGoalId = group.hasSharedGoalLeg0 ? (firstOrder?.goalId ?? -1) : -1;
      const reconciled =
        sharedGoalId >= 0
          ? reconcileCommittedLooseGroup(
              cache,
              sharedGoalId,
              clusterHandles,
              realSlotByHandle,
              unitInfoByHandle,
              unitOrderByHandle,
              pausedUnitMap,
            )
          : null;

      const effectiveHandles = reconciled !== null ? reconciled.centroidHandles : clusterHandles;
      const lockedSlots = reconciled !== null ? reconciled.activeSlots : null;
      const minClusterHandle = Math.min(...clusterHandles);
      const ownerKey = reconciled !== null ? reconciled.groupKey : `lu:h:${minClusterHandle}`;
      const n =
        lockedSlots !== null
          ? Math.max(clusterHandles.length, lockedSlots.length)
          : clusterHandles.length;

      const isSelected = effectiveHandles.some((h) => selected.has(h));
      const isHovered =
        !isSelected && hoveredHandle !== null && effectiveHandles.includes(hoveredHandle);
      const isDim = !isSelected && !isHovered;

      const clusterInfos: UnitDenseInfo[] = [];
      const memberInfos: KnownFormationMember[] = [];
      let cx = 0;
      let cy = 0;
      let speedSum = 0;
      let maxRadius = 0.35;
      let cls = 0;
      let tier: ClearanceTier = CLEARANCE_STANDARD;

      for (const h of effectiveHandles) {
        const info = unitInfoByHandle.get(h);
        if (info === undefined) continue;
        clusterInfos.push(info);
        memberInfos.push({
          handle: info.handle,
          radius: info.radius,
          range: info.range,
          cls: info.cls,
          tier: info.tier,
        });
        cx += info.x;
        cy += info.y;
        speedSum += info.speed;
        if (info.radius > maxRadius) maxRadius = info.radius;
        if (info.tier === CLEARANCE_HEAVY) tier = CLEARANCE_HEAVY;
        cls = info.cls;
      }
      if (clusterInfos.length === 0) continue;
      cx /= clusterInfos.length;
      cy /= clusterInfos.length;

      const clusterGoal0: Pt2D | null =
        reconciled !== null && n >= 2
          ? { x: reconciled.lockedGoalX, y: reconciled.lockedGoalY }
          : null;

      sigParts.push(
        `${ownerKey}:${group.legs
          .filter((l) => !l.isPreview)
          .map((l, idx) => {
            const tx = idx === 0 && clusterGoal0 !== null ? clusterGoal0.x : l.x;
            const ty = idx === 0 && clusterGoal0 !== null ? clusterGoal0.y : l.y;
            return `${Math.round(tx)},${Math.round(ty)}`;
          })
          .join(';')}`,
      );

      const orderedMembers = sortFormationMembers(memberInfos);
      const layout = computeFormationLayout(orderedMembers);
      const avgSpeed = speedSum / clusterInfos.length;
      const halfW =
        n >= 2 ? Math.max(0.75, layout.halfWidth) : Math.max(0.55, Math.min(2.2, maxRadius * 1.1));
      const lineHalfW = n >= 2 ? LINE_HALF_W : LINE_HALF_W * 0.76;
      const baseOpacity = isDim ? 0.22 : isSelected ? (n >= 2 ? 0.94 : 0.9) : 0.62;
      const spineOpacity = n < 2 ? baseOpacity : isDim ? baseOpacity * 1.4 : baseOpacity * 0.22;
      const marchCellsPerSec = Math.max(0.5, avgSpeed * TICKS_PER_SECOND);
      const flowSpeed = Math.max(0.75, avgSpeed * 8);

      let curX = cx;
      let curY = cy;
      let totalArc = 0;
      let previewArc = 0;
      let terminalX = cx;
      let terminalY = cy;
      let terminalReachable = true;
      let lastHeading = { hx: 1, hy: 0 };
      const spine: SpineAccumulator = { pts: [], arcOffset: 0 };
      const goalOcc = new Map<string, number>();
      const legSamplesList: (readonly CorridorSample[])[] = [];
      const bakedLegs: BakedLegRenderItem[] = [];

      for (let li = 0; li < group.legs.length; li++) {
        const leg = group.legs[li];
        if (leg === undefined) continue;
        const targetX = li === 0 && clusterGoal0 !== null ? clusterGoal0.x : leg.x;
        const targetY = li === 0 && clusterGoal0 !== null ? clusterGoal0.y : leg.y;
        const inheritedPlan = li > 0 ? (bakedLegs[bakedLegs.length - 1]?.baked ?? null) : null;
        const {
          predicted,
          arcOffset: legArcOffset,
          consumedArc,
          terminalHeading,
          baked,
        } = resolveOrderLeg(
          cache,
          grid,
          goalOcc,
          ownerKey,
          curX,
          curY,
          targetX,
          targetY,
          cls,
          tier,
          halfW,
          leg.isPreview,
          li === 0,
          clusterInfos,
          inheritedPlan,
        );
        const blocked = isStrictUnreachable(grid, targetX, targetY, predicted, cls);

        if (terminalHeading !== null) {
          lastHeading = terminalHeading;
        } else {
          lastHeading = computeFormationHeading(curX, curY, predicted.goalX, predicted.goalY);
        }

        if (blocked) {
          flushSpineAccumulator(ribbons, spine, lineHalfW, spineOpacity, flowSpeed);
          pushBlockedLegRibbon(
            ribbons,
            legSamplesList,
            grid,
            cache,
            curX,
            curY,
            targetX,
            targetY,
            cls,
            tier,
            halfW,
            flowSpeed,
            lineHalfW,
            spineOpacity,
            leg.isPreview,
            !isDim && n >= 2,
          );
          if (!isDim && li === group.legs.length - 1) {
            labels.push({
              key: `${ownerKey}:eta`,
              x: targetX + 0.55,
              y: targetY + 0.55,
              text: '×',
              color: UNREACHABLE_COLOR,
              tone: 'danger',
            });
          }
          terminalX = targetX;
          terminalY = targetY;
          terminalReachable = false;
          curX = targetX;
          curY = targetY;
          continue;
        }

        legSamplesList.push(predicted.samples);
        const legColor = leg.isPreview ? PREVIEW_COLOR : MOVE_COLOR;
        const isSolid = !leg.isPausedDraft && !leg.isPreview;
        const isTerminal = li === group.legs.length - 1;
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

        appendLegSamplesToSpine(
          ribbons,
          spine,
          predicted.samples,
          isSolid,
          legColor,
          spineOpacity,
          leg.isPreview ? 0.84 : spineOpacity,
          lineHalfW,
          lineHalfW,
          flowSpeed,
          legArcOffset,
        );

        if (leg.isPreview) previewArc = predicted.arcLength;
        else totalArc += predicted.arcLength;

        terminalX = predicted.goalX;
        terminalY = predicted.goalY;
        terminalReachable = true;
        if (!isDim && !isTerminal) {
          pushCircleRibbon(
            ribbons,
            predicted.goalX,
            predicted.goalY,
            n >= 2 ? 0.22 : 0.16,
            n >= 2 ? 4 : 12,
            0.048,
            legColor,
            0.88,
            0,
          );
          labels.push({
            key: `${ownerKey}:wp:${li + 1}`,
            x: predicted.goalX + 0.55,
            y: predicted.goalY - 0.35,
            text: String(li + 1),
            color: legColor,
            tone: 'node',
          });
        }
        curX = predicted.goalX;
        curY = predicted.goalY;
      }

      flushSpineAccumulator(ribbons, spine, lineHalfW, spineOpacity, flowSpeed);

      const lastLeg = group.legs[group.legs.length - 1];
      const isLastDraftOrPreview = lastLeg?.isPausedDraft === true || lastLeg?.isPreview === true;
      const lastColor = lastLeg?.isPreview === true ? PREVIEW_COLOR : MOVE_COLOR;
      let ghostSlots: { handle: number; x: number; y: number }[] = [];

      if (terminalReachable && n >= 2) {
        const useLockedSlots =
          group.legs.length === 1 &&
          !isLastDraftOrPreview &&
          lockedSlots !== null &&
          lockedSlots.length > 0;
        const useExactLiveSlots =
          group.legs.length === 1 &&
          !isLastDraftOrPreview &&
          clusterHandles.every((h) => realSlotByHandle.has(h));
        ghostSlots = useLockedSlots
          ? [...lockedSlots]
          : useExactLiveSlots
            ? clusterHandles.map((h) => {
                const s = realSlotByHandle.get(h);
                return { handle: h, x: s?.x ?? terminalX, y: s?.y ?? terminalY };
              })
            : collectKnownSpiralSlots(
                grid,
                terminalX,
                terminalY,
                cls,
                tier,
                orderedMembers.map((m) => m.handle),
              );
      }

      if (n >= 2) {
        const focusedHandle =
          !isDim && hoveredHandle !== null && effectiveHandles.includes(hoveredHandle)
            ? hoveredHandle
            : !isDim && selected.size === 1
              ? (effectiveHandles.find((h) => selected.has(h)) ?? null)
              : null;
        const anchor = emitGroupCorridorAndDestination({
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
          hullHeading: lastHeading,
          approachHeading: lastHeading,
          ghostSlots,
          bakedLegs,
          orderedMembers,
          unitInfoByHandle,
          lowThresholdBp,
          focusedHandle,
          hoveredHandle,
          hullTier: isLastDraftOrPreview ? 'preview' : 'committed',
          pipColor: lastColor,
          marchCellsPerSec,
          lockProgress01,
        });
        if (!isDim && terminalReachable && anchor !== null && (isHovered || isLastDraftOrPreview)) {
          const isPreview = lastLeg?.isPreview === true;
          const sec = isPreview
            ? formatSeconds(previewArc, avgSpeed)
            : formatSeconds(totalArc, avgSpeed);
          labels.push({
            key: `${ownerKey}:eta`,
            x: anchor.labelX,
            y: anchor.labelY,
            text: isPreview ? `+${sec}s` : `${sec}s`,
            seconds: sec,
            color: lastColor,
            tone: isPreview ? 'eta_delta' : 'eta',
          });
        }
        if (!isDim) {
          pushJoinBranches(ribbons, cache, grid, clusterInfos, cx, cy, ghostSlots, baseOpacity);
          pushSupplyAndBatteryWarnings(
            ribbons,
            labels,
            ownerKey,
            serviceLayer,
            grid.width,
            grid.height,
            legSamplesList,
            clusterInfos,
            avgSpeed,
          );
        }
      } else if (isDim) {
        if (!terminalReachable) {
          pushUnreachableCross(ribbons, terminalX, terminalY, 0.26, 0.048, 0.48);
        } else {
          pushCircleRibbon(ribbons, terminalX, terminalY, 0.2, 16, 0.04, MOVE_COLOR, 0.44, 0);
        }
      } else {
        if (!terminalReachable) {
          pushUnreachableCross(ribbons, terminalX, terminalY, 0.34, 0.064, 0.94);
        } else {
          pushCircleRibbon(
            ribbons,
            terminalX,
            terminalY,
            0.24,
            16,
            0.048,
            lastColor,
            0.88,
            isLastDraftOrPreview ? 1 : 0,
          );
          if (hoveredHandle !== null && effectiveHandles.includes(hoveredHandle)) {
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
          if (isHovered || isLastDraftOrPreview) {
            const isPreview = lastLeg?.isPreview === true;
            const sec = isPreview
              ? formatSeconds(previewArc, avgSpeed)
              : formatSeconds(totalArc, avgSpeed);
            labels.push({
              key: `${ownerKey}:eta`,
              x: terminalX + 0.55,
              y: terminalY + 0.55,
              text: isPreview ? `+${sec}s` : `${sec}s`,
              seconds: sec,
              color: lastColor,
              tone: isPreview ? 'eta_delta' : 'eta',
            });
          }
        }
      }

      if (isSelected && liveHoverCursor !== null) {
        emitLiveHoverGhostPreview({
          grid,
          serviceLayer,
          cache,
          ribbons,
          fills,
          pips,
          labels,
          ownerKey,
          startX: cx,
          startY: cy,
          targetX: liveHoverCursor.x,
          targetY: liveHoverCursor.y,
          cls,
          tier,
          halfW,
          avgSpeed,
          activeInfos: clusterInfos,
          orderedMembers,
          offsets: layout.offsets,
          infoByHandle: unitInfoByHandle,
          lowThresholdBp,
          hoveredHandle: null,
          isGroup: n >= 2,
          destinationKind: 'loose',
        });
      }
    }
  }

  if (idleHoverHandles.length > 0 && liveHoverCursor !== null) {
    emitIdleLooseHoverClusters({
      idleHoverHandles,
      unitInfoByHandle,
      serviceLayer,
      grid,
      cache,
      ribbons,
      fills,
      pips,
      labels,
      targetX: liveHoverCursor.x,
      targetY: liveHoverCursor.y,
      lowThresholdBp,
    });
  }
}
