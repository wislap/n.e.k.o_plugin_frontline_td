// Pure render-data compiler for CommandOrderLayer in S1 Holographic Optics style
// (ADR 0073): merges live snapshots, paused drafts, live Right-Drag facing, and
// Shift-hover preview into dual-casing ribbons, concave obstacle-hugging hulls,
// L0/L1/L2 individual-unit telemetry, choke rails, and reachability stop bars.
import { readChannel, readLayer, TICKS_PER_SECOND } from '../../../core/index';
import { SERVICE_LAYER_ID } from '../../logistics/protocol';
import { MoveOrdersChannel } from '../../movement/protocol';
import {
  projectKnownFormationSlots,
  type CorridorSample,
  type KnownFormationMember,
} from '../../pathing/rules/index';
import { CLEARANCE_HEAVY, CLEARANCE_STANDARD, type ClearanceTier } from '../../terrain/rules/index';
import { SquadsChannel } from '../protocol';
import {
  computeFormationHeading,
  computeFormationLayout,
  sortFormationMembers,
} from '../rules/index';
import type { PausedSquadCommandPlan, PausedUnitCommandPlan } from '../ui/index';
import {
  beginCommandOverlayFrame,
  pruneStaleCommitted,
  resolveOrderLeg,
  type SpineAccumulator,
  appendLegSamplesToSpine,
  flushSpineAccumulator,
} from './command-order-commit';
import {
  emitGroupCorridorAndDestination,
  pushBlockedLegRibbon,
  type BakedLegRenderItem,
} from './command-order-flow';
import { emitLiveHoverGhostPreview } from './command-order-hover';
import {
  buildUnitDenseInfoMap,
  isStrandedBlackoutUnit,
  pushEngagementSplitOverlays,
  pushJoinBranches,
  pushStrandedUnitMarkers,
  pushSupplyAndBatteryWarnings,
} from './command-order-individuals';
import { collectLooseUnitOrderOverlays } from './command-order-loose';
import {
  ENGAGE_COLOR,
  GUARD_RADIUS_DEFAULT,
  LINE_HALF_W,
  MOVE_COLOR,
  PREVIEW_COLOR,
  RESUPPLY_COLOR,
  UNREACHABLE_COLOR,
  bevelSamples,
  createCommandRouteCache,
  formatSeconds,
  getOrBuildKnownGrid,
  isStrictUnreachable,
  predictCached,
  pushCircleRibbon,
  pushRibbon,
  type CollectCommandOverlayInput,
  type CommandHoloFillMesh,
  type CommandOverlayOutput,
  type CommandPipMarker,
  type CommandRibbonPolyline,
  type CommandWorldLabel,
  type EffectiveLeg,
  type UnitDenseInfo,
} from './command-order-route';

export {
  createCommandRouteCache,
  type CommandHoloFillMesh,
  type CommandOverlayOutput,
  type CommandRibbonPolyline,
  type CommandWorldLabel,
};

const DEFAULT_UNIT_SPEED = 0.125; // cells/tick = 2.5 cells/s

export function collectCommandOverlay(input: CollectCommandOverlayInput): CommandOverlayOutput {
  const {
    db,
    map,
    snapshot,
    unitPositions,
    observer,
    mode,
    selected,
    hovered,
    pausedSquadPlans,
    pausedUnitPlans,
    pausedBuildPlacements,
    shiftHeld,
    cursorGround,
    facingDrag = null,
    cache,
    lockProgress01 = 1,
    hoverPreviewAllowed = false,
  } = input;

  if (mode !== 'command' || snapshot === null) {
    return { ribbons: [], fills: [], pips: [], labels: [], orderSig: '' };
  }
  beginCommandOverlayFrame(cache);

  const grid = getOrBuildKnownGrid(db, map, snapshot, observer, pausedBuildPlacements, cache);
  const serviceLayer = readLayer(snapshot, `${SERVICE_LAYER_ID}#${observer}`);
  const squads = readChannel(snapshot, SquadsChannel)?.squads ?? [];
  const moveOrders = readChannel(snapshot, MoveOrdersChannel)?.orders ?? [];
  const unitInfoByHandle = buildUnitDenseInfoMap(db, snapshot, unitPositions, observer);

  const pausedSquadMap = new Map<number, PausedSquadCommandPlan>();
  for (const p of pausedSquadPlans) {
    if (!p.flushed) {
      pausedSquadMap.set(p.squad, p);
    }
  }
  const pausedUnitMap = new Map<number, PausedUnitCommandPlan>();
  for (const p of pausedUnitPlans) {
    if (!p.flushed) {
      pausedUnitMap.set(p.handle, p);
    }
  }

  const hoveredHandle =
    hovered !== null && (hovered.kind === 'own_unit' || hovered.kind === 'hostile_unit')
      ? hovered.handle
      : null;

  const ribbons: CommandRibbonPolyline[] = [];
  const fills: CommandHoloFillMesh[] = [];
  const pips: CommandPipMarker[] = [];
  const labels: CommandWorldLabel[] = [];
  const squaddedHandles = new Set<number>();
  const sigParts: string[] = [];

  for (const sq of squads) {
    if (sq.faction !== observer) {
      continue;
    }
    const members = sq.members ?? [];
    for (const h of members) {
      squaddedHandles.add(h);
    }

    const pausedPlan = pausedSquadMap.get(sq.id);
    const isSelected = members.some((h) => selected.has(h));
    const isHovered = !isSelected && hoveredHandle !== null && members.includes(hoveredHandle);
    const isDim = !isSelected && !isHovered;

    const legs: EffectiveLeg[] = [];
    const useDragReplace = isSelected && facingDrag !== null && !facingDrag.append;
    if (isSelected && facingDrag !== null && !facingDrag.append) {
      legs.push({
        kind: facingDrag.guard ? 'guard' : 'advance',
        x: facingDrag.anchorX,
        y: facingDrag.anchorY,
        radius: facingDrag.guard ? GUARD_RADIUS_DEFAULT : 0,
        isPausedDraft: false,
        isPreview: true,
        facing: { hx: facingDrag.hx, hy: facingDrag.hy },
      });
    } else if (pausedPlan?.mode === 'replace') {
      for (const wp of pausedPlan.waypoints) {
        legs.push({
          kind: wp.kind,
          x: wp.x,
          y: wp.y,
          radius: wp.radius ?? GUARD_RADIUS_DEFAULT,
          isPausedDraft: true,
          isPreview: false,
          ...(wp.facing !== undefined ? { facing: wp.facing } : {}),
        });
      }
    } else {
      const activeIsHoldAtSpot = sq.order.kind === 'guard' && sq.phase === 'holding';
      if (sq.order.kind !== 'idle' && !activeIsHoldAtSpot) {
        legs.push({
          kind: sq.order.kind === 'guard' ? 'guard' : 'advance',
          x: sq.order.x,
          y: sq.order.y,
          radius: sq.order.radius > 0 ? sq.order.radius : GUARD_RADIUS_DEFAULT,
          isPausedDraft: false,
          isPreview: false,
          ...(sq.order.facing !== undefined ? { facing: sq.order.facing } : {}),
        });
      }
      for (const wp of sq.waypoints ?? []) {
        legs.push({
          kind: wp.kind,
          x: wp.x,
          y: wp.y,
          radius: wp.radius ?? GUARD_RADIUS_DEFAULT,
          isPausedDraft: false,
          isPreview: false,
          ...(wp.facing !== undefined ? { facing: wp.facing } : {}),
        });
      }
      if (pausedPlan?.mode === 'append') {
        for (const wp of pausedPlan.waypoints) {
          legs.push({
            kind: wp.kind,
            x: wp.x,
            y: wp.y,
            radius: wp.radius ?? GUARD_RADIUS_DEFAULT,
            isPausedDraft: true,
            isPreview: false,
            ...(wp.facing !== undefined ? { facing: wp.facing } : {}),
          });
        }
      }
    }

    if (isSelected && facingDrag !== null && facingDrag.append) {
      legs.push({
        kind: facingDrag.guard ? 'guard' : 'advance',
        x: facingDrag.anchorX,
        y: facingDrag.anchorY,
        radius: facingDrag.guard ? GUARD_RADIUS_DEFAULT : 0,
        isPausedDraft: false,
        isPreview: true,
        facing: { hx: facingDrag.hx, hy: facingDrag.hy },
      });
    } else if (isSelected && facingDrag === null && shiftHeld && cursorGround !== null) {
      const gx = Math.floor(cursorGround.x);
      const gy = Math.floor(cursorGround.y);
      if (gx >= 0 && gy >= 0 && gx < grid.width && gy < grid.height) {
        legs.push({
          kind: 'advance',
          x: gx + 0.5,
          y: gy + 0.5,
          radius: 0,
          isPausedDraft: false,
          isPreview: true,
        });
      }
    }

    const liveHoverCursor =
      isSelected && hoverPreviewAllowed && !shiftHeld && facingDrag === null ? cursorGround : null;
    if (legs.length === 0 && liveHoverCursor === null) {
      continue;
    }

    if (legs.length > 0) {
      sigParts.push(
        `sq:${sq.id}:${legs
          .filter((l) => !l.isPreview)
          .map(
            (l) =>
              `${Math.round(l.x)},${Math.round(l.y)},${l.kind}${l.facing !== undefined ? `:${l.facing.hx.toFixed(1)},${l.facing.hy.toFixed(1)}` : ''}`,
          )
          .join(';')}`,
      );
    }

    const allInfos: UnitDenseInfo[] = [];
    const mobileInfos: UnitDenseInfo[] = [];
    const strandedInfos: UnitDenseInfo[] = [];
    for (const h of members) {
      const info = unitInfoByHandle.get(h);
      if (info === undefined) continue;
      allInfos.push(info);
      if (isStrandedBlackoutUnit(info, serviceLayer, grid.width, grid.height)) {
        strandedInfos.push(info);
      } else {
        mobileInfos.push(info);
      }
    }
    const activeInfos = mobileInfos.length > 0 ? mobileInfos : allInfos;

    let cx = 0;
    let cy = 0;
    let cls = 0;
    let squadTier: ClearanceTier = CLEARANCE_STANDARD;
    const memberInfos: (KnownFormationMember & { readonly x: number; readonly y: number })[] = [];
    for (const info of activeInfos) {
      cx += info.x;
      cy += info.y;
      cls = info.cls;
      if (info.tier === CLEARANCE_HEAVY) {
        squadTier = CLEARANCE_HEAVY;
      }
      memberInfos.push({
        handle: info.handle,
        x: info.x,
        y: info.y,
        radius: info.radius,
        range: info.range,
        cls: info.cls,
        tier: info.tier,
      });
    }
    if (activeInfos.length > 0) {
      cx /= activeInfos.length;
      cy /= activeInfos.length;
    } else {
      cx = sq.centroid.x;
      cy = sq.centroid.y;
    }
    if (memberInfos.length === 0) {
      memberInfos.push({
        handle: 0,
        x: cx,
        y: cy,
        radius: 0.35,
        range: 4,
        cls,
        tier: squadTier,
      });
    }

    const orderedMembers = sortFormationMembers(memberInfos);
    const layout = computeFormationLayout(orderedMembers);
    const halfW = Math.max(0.75, layout.halfWidth);
    const cruiseSpeed = sq.cruiseSpeed ?? DEFAULT_UNIT_SPEED;

    if (
      sq.phase === 'resupplying' &&
      sq.resupplyTarget !== undefined &&
      pausedPlan?.mode !== 'replace' &&
      !useDragReplace
    ) {
      const detour = predictCached(
        cache,
        grid,
        cx,
        cy,
        sq.resupplyTarget.x,
        sq.resupplyTarget.y,
        cls,
        squadTier,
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

    const baseOpacity = isDim ? 0.22 : isSelected ? 0.94 : 0.62;
    const spineOpacity = isDim ? baseOpacity * 1.4 : baseOpacity * 0.22;
    const marchCellsPerSec = Math.max(0.5, cruiseSpeed * TICKS_PER_SECOND);
    const flowSpeed = Math.max(0.75, cruiseSpeed * 8);
    const spine: SpineAccumulator = { pts: [], arcOffset: 0 };
    const goalOcc = new Map<string, number>();
    const legSamplesList: (readonly CorridorSample[])[] = [];
    const bakedLegs: BakedLegRenderItem[] = [];

    for (let li = 0; li < legs.length; li++) {
      const leg = legs[li];
      if (leg === undefined) continue;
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
        `sq:${sq.id}`,
        curX,
        curY,
        leg.x,
        leg.y,
        cls,
        squadTier,
        halfW,
        leg.isPreview,
        li === 0,
        activeInfos,
        inheritedPlan,
      );
      const blocked =
        (sq.blocked === true && li === 0 && !leg.isPausedDraft && !leg.isPreview) ||
        isStrictUnreachable(grid, leg.x, leg.y, predicted, cls);

      const globalBearing = computeFormationHeading(curX, curY, predicted.goalX, predicted.goalY);
      lastApproachHeading = terminalHeading ?? globalBearing;
      if (leg.facing !== undefined) {
        lastHeading = leg.facing;
      } else if (li === 0 && !leg.isPausedDraft && !leg.isPreview && sq.heading !== undefined) {
        lastHeading = sq.heading;
      } else {
        lastHeading = globalBearing;
      }

      if (blocked) {
        flushSpineAccumulator(ribbons, spine, LINE_HALF_W, spineOpacity, flowSpeed);
        pushBlockedLegRibbon(
          ribbons,
          legSamplesList,
          grid,
          cache,
          curX,
          curY,
          leg.x,
          leg.y,
          cls,
          squadTier,
          halfW,
          flowSpeed,
          LINE_HALF_W,
          spineOpacity,
          leg.isPreview,
          !isDim && activeInfos.length >= 2,
        );
        terminalX = leg.x;
        terminalY = leg.y;
        terminalReachable = false;
        curX = leg.x;
        curY = leg.y;
        continue;
      }

      legSamplesList.push(predicted.samples);
      const isEngaging =
        sq.phase === 'engaging' && li === 0 && !leg.isPausedDraft && !leg.isPreview;
      const legColor = leg.isPreview ? PREVIEW_COLOR : isEngaging ? ENGAGE_COLOR : MOVE_COLOR;
      const isSolidStyle = !leg.isPausedDraft && !leg.isPreview && !isEngaging;
      const isTerminal = li === legs.length - 1;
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
        isSolidStyle,
        legColor,
        spineOpacity,
        leg.isPreview ? 0.85 : spineOpacity,
        LINE_HALF_W,
        leg.isPreview ? LINE_HALF_W * 0.88 : LINE_HALF_W,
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
      if (!isDim) {
        if (!isTerminal) {
          const wpAngle = Math.atan2(-lastHeading.hx, lastHeading.hy);
          const offX = predicted.goalX + Math.cos(wpAngle) * 0.72;
          const offY = predicted.goalY + Math.sin(wpAngle) * 0.72;
          pushCircleRibbon(
            ribbons,
            predicted.goalX,
            predicted.goalY,
            0.22,
            4,
            0.052,
            legColor,
            0.92,
            0,
          );
          if (legs.length > 1) {
            labels.push({
              key: `sq:${sq.id}:wp:${li + 1}`,
              x: offX,
              y: offY,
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

    flushSpineAccumulator(ribbons, spine, LINE_HALF_W, spineOpacity, flowSpeed);

    if (legs.length > 0) {
      const isLastPreview = legs[legs.length - 1]?.isPreview === true;
      const isLastDraft = legs[legs.length - 1]?.isPausedDraft === true;
      const hasDraftOrPreview =
        pausedPlan !== undefined || legs.some((l) => l.isPreview) || legs.length > 1;
      const ghostSlots = terminalReachable
        ? !hasDraftOrPreview && sq.slots !== undefined && sq.slots.length > 0
          ? sq.slots
          : projectKnownFormationSlots(
              grid,
              terminalX,
              terminalY,
              lastHeading.hx,
              lastHeading.hy,
              orderedMembers,
              layout.offsets,
            )
        : [];
      const focusedHandle =
        !isDim && hoveredHandle !== null && members.includes(hoveredHandle)
          ? hoveredHandle
          : !isDim && selected.size === 1 && members.length > 1
            ? ([...selected].find((h) => members.includes(h)) ?? null)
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
        approachHeading: lastApproachHeading,
        ghostSlots,
        bakedLegs,
        orderedMembers,
        unitInfoByHandle,
        lowThresholdBp: db.logistics.lowThresholdBp,
        focusedHandle,
        hoveredHandle,
        hullTier: isLastPreview || isLastDraft ? 'preview' : 'committed',
        pipColor: isLastPreview || isLastDraft ? PREVIEW_COLOR : MOVE_COLOR,
        marchCellsPerSec,
        lockProgress01,
      });

      if (!isDim) {
        pushStrandedUnitMarkers(ribbons, strandedInfos);
        if (!terminalReachable) {
          labels.push({
            key: `sq:${sq.id}:blocked`,
            x: terminalX + 0.68,
            y: terminalY + 0.68,
            text: '×',
            color: UNREACHABLE_COLOR,
            tone: 'danger',
          });
        } else if (anchor !== null && (isHovered || isLastPreview || isLastDraft)) {
          const sec = isLastPreview
            ? formatSeconds(previewArc, cruiseSpeed)
            : formatSeconds(totalCommittedArc, cruiseSpeed);
          labels.push({
            key: `sq:${sq.id}:eta`,
            x: anchor.labelX,
            y: anchor.labelY,
            text: isLastPreview ? `+${sec}s` : `${sec}s`,
            seconds: sec,
            color: isLastPreview ? PREVIEW_COLOR : MOVE_COLOR,
            tone: isLastPreview ? 'eta_delta' : 'eta',
          });
        }

        pushJoinBranches(ribbons, cache, grid, activeInfos, cx, cy, ghostSlots, baseOpacity);
        pushSupplyAndBatteryWarnings(
          ribbons,
          labels,
          `sq:${sq.id}`,
          serviceLayer,
          grid.width,
          grid.height,
          legSamplesList,
          activeInfos,
          cruiseSpeed,
        );
        pushEngagementSplitOverlays(ribbons, sq, activeInfos);
      }
    }

    if (liveHoverCursor !== null) {
      emitLiveHoverGhostPreview({
        grid,
        serviceLayer,
        cache,
        ribbons,
        fills,
        pips,
        labels,
        ownerKey: `sq:${sq.id}`,
        startX: cx,
        startY: cy,
        targetX: liveHoverCursor.x,
        targetY: liveHoverCursor.y,
        cls,
        tier: squadTier,
        halfW,
        avgSpeed: cruiseSpeed,
        activeInfos,
        orderedMembers,
        offsets: layout.offsets,
        infoByHandle: unitInfoByHandle,
        lowThresholdBp: db.logistics.lowThresholdBp,
        hoveredHandle: null,
        isGroup: activeInfos.length >= 2,
        destinationKind: 'squad',
      });
    }
  }

  collectLooseUnitOrderOverlays({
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
    lowThresholdBp: db.logistics.lowThresholdBp,
    lockProgress01,
    ribbons,
    fills,
    pips,
    labels,
    sigParts,
  });

  pruneStaleCommitted(cache);

  return {
    ribbons,
    fills,
    pips,
    labels,
    orderSig: sigParts.join('|'),
  };
}
