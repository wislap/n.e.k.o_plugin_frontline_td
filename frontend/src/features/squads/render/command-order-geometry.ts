// Pure render-data compiler for CommandOrderLayer in S1 Holographic Optics style
// (ADR 0073): normalizes both SquadsChannel and MoveOrdersChannel into a unified
// CommandGroupSubject model, merges paused drafts, Right-Drag facing, and live
// hover previews, and dispatches every subject through emitCommandSubject.
import { readChannel, readLayer } from '../../../core/index';
import { SERVICE_LAYER_ID } from '../../logistics/protocol';
import { MoveOrdersChannel, type UnitMoveOrderView } from '../../movement/protocol';
import {
  collectKnownSpiralSlots,
  projectKnownFormationSlots,
  type KnownFormationMember,
  type KnownGrid,
} from '../../pathing/rules/index';
import { SquadsChannel } from '../protocol';
import { computeFormationLayout, sortFormationMembers } from '../rules/index';
import type { PausedSquadCommandPlan, PausedUnitCommandPlan } from '../ui/index';
import {
  beginCommandOverlayFrame,
  pruneStaleCommitted,
  reconcileCommittedLooseGroup,
} from './command-order-commit';
import {
  emitCommandSubject,
  emitLiveHoverGhostPreview,
  type CommandGroupSubject,
  type OverlayEmitContext,
  type UnitGroupSummary,
} from './command-order-emit';
import {
  buildUnitDenseInfoMap,
  isStrandedBlackoutUnit,
  pushStrandedUnitMarkers,
} from './command-order-individuals';
import {
  createCommandRouteCache,
  getOrBuildKnownGrid,
  selectRepresentativePreviewClass,
} from './command-order-route';
import {
  GUARD_RADIUS_DEFAULT,
  type CollectCommandOverlayInput,
  type CommandHoloFillMesh,
  type CommandOverlayOutput,
  type CommandPipMarker,
  type CommandRibbonPolyline,
  type CommandWorldLabel,
  type EffectiveLeg,
  type FacingDragInput,
  type Pt2D,
  type UnitDenseInfo,
} from './command-order-types';

export { createCommandRouteCache, type CommandOverlayOutput, type CommandWorldLabel };

const DEFAULT_UNIT_SPEED = 0.125; // cells/tick = 2.5 cells/s
const LOOSE_CLUSTER_DIST_SQ = 11 * 11;

// Normalize integer grid cell coordinates (from submitMoveOrder / SquadsOrder /
// paused plans) to cell centers while staying idempotent on already-centered .5 coords.
function normalizeCellCenter(v: number): number {
  return Math.floor(v) + 0.5;
}

function buildEffectiveLegs(opts: {
  readonly grid: KnownGrid;
  readonly canPreview: boolean;
  readonly facingDrag: FacingDragInput | null;
  readonly shiftHeld: boolean;
  readonly cursorGround: Pt2D | null;
  readonly includeDragFacing: boolean;
  readonly buildBaseLegs: () => EffectiveLeg[];
}): { legs: EffectiveLeg[]; useDragReplace: boolean } {
  const {
    grid,
    canPreview,
    facingDrag,
    shiftHeld,
    cursorGround,
    includeDragFacing,
    buildBaseLegs,
  } = opts;
  const makeDragLeg = (drag: FacingDragInput): EffectiveLeg => ({
    kind: drag.guard ? 'guard' : 'advance',
    x: drag.anchorX,
    y: drag.anchorY,
    radius: includeDragFacing && drag.guard ? GUARD_RADIUS_DEFAULT : 0,
    isPausedDraft: false,
    isPreview: true,
    ...(includeDragFacing ? { facing: { hx: drag.hx, hy: drag.hy } } : {}),
  });

  const dragReplace = canPreview && facingDrag !== null && !facingDrag.append ? facingDrag : null;
  const useDragReplace = dragReplace !== null;
  const legs: EffectiveLeg[] = dragReplace !== null ? [makeDragLeg(dragReplace)] : buildBaseLegs();

  if (canPreview && facingDrag !== null && facingDrag.append) {
    legs.push(makeDragLeg(facingDrag));
  } else if (canPreview && facingDrag === null && shiftHeld && cursorGround !== null) {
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
  return { legs, useDragReplace };
}

function summarizeUnitGroup(
  grid: KnownGrid,
  activeInfos: readonly UnitDenseInfo[],
  useGroupHalfW: boolean,
  fallbackCentroid?: Pt2D,
): UnitGroupSummary {
  const { cls } = selectRepresentativePreviewClass(grid, activeInfos);
  const memberInfos: KnownFormationMember[] = [];
  let cx = 0;
  let cy = 0;
  let speedSum = 0;
  let maxRadius = 0.35;
  for (const info of activeInfos) {
    cx += info.x;
    cy += info.y;
    speedSum += info.speed;
    if (info.radius > maxRadius) {
      maxRadius = info.radius;
    }
    memberInfos.push({
      handle: info.handle,
      radius: info.radius,
      range: info.range,
      cls: info.cls,
    });
  }
  if (activeInfos.length > 0) {
    cx /= activeInfos.length;
    cy /= activeInfos.length;
  } else if (fallbackCentroid !== undefined) {
    cx = fallbackCentroid.x;
    cy = fallbackCentroid.y;
  }
  if (memberInfos.length === 0) {
    memberInfos.push({ handle: 0, radius: 0.35, range: 4, cls });
  }
  const orderedMembers = sortFormationMembers(memberInfos);
  const layout = computeFormationLayout(orderedMembers);
  const halfW = useGroupHalfW
    ? Math.max(0.75, layout.halfWidth)
    : Math.max(0.55, Math.min(2.2, maxRadius * 1.1));
  return {
    activeInfos,
    orderedMembers,
    offsets: layout.offsets,
    cls,
    cx,
    cy,
    avgSpeed: activeInfos.length > 0 ? speedSum / activeInfos.length : DEFAULT_UNIT_SPEED,
    halfW,
  };
}

function clusterHandlesSpatially(
  handles: readonly number[],
  unitInfoByHandle: ReadonlyMap<number, UnitDenseInfo>,
): number[][] {
  const visited = new Set<number>();
  const clusters: number[][] = [];
  for (const seed of handles) {
    if (visited.has(seed)) continue;
    visited.add(seed);
    const cluster: number[] = [seed];
    const queue: number[] = [seed];
    while (queue.length > 0) {
      const curH = queue.shift();
      if (curH === undefined) continue;
      const curInfo = unitInfoByHandle.get(curH);
      if (curInfo === undefined) continue;
      for (const other of handles) {
        if (visited.has(other)) continue;
        const oInfo = unitInfoByHandle.get(other);
        if (oInfo === undefined) continue;
        const dx = curInfo.x - oInfo.x;
        const dy = curInfo.y - oInfo.y;
        if (dx * dx + dy * dy <= LOOSE_CLUSTER_DIST_SQ) {
          visited.add(other);
          cluster.push(other);
          queue.push(other);
        }
      }
    }
    clusters.push(cluster);
  }
  clusters.sort((a, b) => Math.min(...a) - Math.min(...b));
  return clusters;
}

function looseGroupSig(legs: readonly EffectiveLeg[], sharedGoalId: number | null): string {
  return legs
    .map((l, idx) => {
      if (idx === 0 && sharedGoalId !== null) {
        return `g:${sharedGoalId}`;
      }
      const flags = `${l.isPausedDraft ? 1 : 0}${l.isPreview ? 1 : 0}`;
      return `${Math.round(l.x * 2)},${Math.round(l.y * 2)}:${flags}`;
    })
    .join('|');
}

function collectLooseOrderSubjects(opts: {
  readonly ctx: OverlayEmitContext;
  readonly moveOrders: readonly UnitMoveOrderView[];
  readonly squaddedHandles: ReadonlySet<number>;
  readonly pausedUnitMap: ReadonlyMap<number, PausedUnitCommandPlan>;
  readonly shiftHeld: boolean;
  readonly facingDrag: FacingDragInput | null;
  readonly cursorGround: Pt2D | null;
  readonly liveHoverCursor: Pt2D | null;
}): void {
  const {
    ctx,
    moveOrders,
    squaddedHandles,
    pausedUnitMap,
    shiftHeld,
    facingDrag,
    cursorGround,
    liveHoverCursor,
  } = opts;
  const { grid, serviceLayer, cache, unitInfoByHandle, selected, hoveredHandle, ribbons } = ctx;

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
  for (const h of selected) {
    if (squaddedHandles.has(h) || !unitInfoByHandle.has(h)) {
      continue;
    }
    if ((shiftHeld && cursorGround !== null) || facingDrag !== null) {
      looseHandles.add(h);
    }
  }

  const realSlotByHandle = new Map<number, Pt2D>();
  const looseGroups = new Map<
    string,
    { handles: number[]; legs: EffectiveLeg[]; hasSharedGoalLeg0: boolean }
  >();

  for (const h of looseHandles) {
    if (!unitInfoByHandle.has(h)) continue;
    const order = unitOrderByHandle.get(h);
    if (order !== undefined) {
      realSlotByHandle.set(h, { x: order.targetX, y: order.targetY });
    }
    const pausedPlan = pausedUnitMap.get(h);
    const { legs, useDragReplace } = buildEffectiveLegs({
      grid,
      canPreview: selected.has(h),
      facingDrag,
      shiftHeld,
      cursorGround,
      includeDragFacing: false,
      buildBaseLegs: () => {
        const out: EffectiveLeg[] = [];
        if (pausedPlan?.mode === 'replace') {
          for (const wp of pausedPlan.waypoints) {
            out.push({
              kind: 'advance',
              x: normalizeCellCenter(wp.x),
              y: normalizeCellCenter(wp.y),
              radius: 0,
              isPausedDraft: true,
              isPreview: false,
            });
          }
          return out;
        }
        if (order !== undefined) {
          out.push({
            kind: 'advance',
            x: order.targetX,
            y: order.targetY,
            radius: 0,
            isPausedDraft: false,
            isPreview: false,
          });
          for (const wp of order.waypoints) {
            out.push({
              kind: 'advance',
              x: normalizeCellCenter(wp.x),
              y: normalizeCellCenter(wp.y),
              radius: 0,
              isPausedDraft: false,
              isPreview: false,
            });
          }
        }
        if (pausedPlan?.mode === 'append') {
          for (const wp of pausedPlan.waypoints) {
            out.push({
              kind: 'advance',
              x: normalizeCellCenter(wp.x),
              y: normalizeCellCenter(wp.y),
              radius: 0,
              isPausedDraft: true,
              isPreview: false,
            });
          }
        }
        return out;
      },
    });

    if (legs.length === 0) continue;
    const sharedGoalId =
      !useDragReplace &&
      pausedPlan?.mode !== 'replace' &&
      order !== undefined &&
      order.goalId !== undefined &&
      order.goalId >= 0
        ? order.goalId
        : null;
    const sig = looseGroupSig(legs, sharedGoalId);
    let group = looseGroups.get(sig);
    if (group === undefined) {
      group = { handles: [], legs, hasSharedGoalLeg0: sharedGoalId !== null };
      looseGroups.set(sig, group);
    }
    group.handles.push(h);
  }

  const claimedLooseGroupKeys = new Set<string>();
  // Reconcile committed (non-preview) loose groups before preview-augmented
  // subsets so partial Shift/hover selection never steals or splits sibling cache entries.
  const orderedLooseGroups = [...looseGroups.values()].sort((a, b) => {
    const aPrev = a.legs.some((l) => l.isPreview) ? 1 : 0;
    const bPrev = b.legs.some((l) => l.isPreview) ? 1 : 0;
    return aPrev - bPrev;
  });
  for (const group of orderedLooseGroups) {
    const isEphemeralPreview = group.legs.some((l) => l.isPreview);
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
              claimedLooseGroupKeys,
              isEphemeralPreview,
            )
          : null;

      const effectiveHandles = reconciled !== null ? reconciled.centroidHandles : clusterHandles;
      const lockedSlots = reconciled !== null ? reconciled.activeSlots : null;
      const ownerKey =
        reconciled !== null ? reconciled.groupKey : `lu:h:${Math.min(...clusterHandles)}`;
      const n =
        lockedSlots !== null
          ? Math.max(clusterHandles.length, lockedSlots.length)
          : clusterHandles.length;

      const clusterInfos: UnitDenseInfo[] = [];
      for (const h of effectiveHandles) {
        const info = unitInfoByHandle.get(h);
        if (info !== undefined) {
          clusterInfos.push(info);
        }
      }
      if (clusterInfos.length === 0) continue;

      const summary = summarizeUnitGroup(grid, clusterInfos, n >= 2);
      const clusterGoal0: Pt2D | null =
        reconciled !== null && n >= 2
          ? { x: reconciled.lockedGoalX, y: reconciled.lockedGoalY }
          : null;
      const isSelected = effectiveHandles.some((h) => selected.has(h));
      const isHovered =
        !isSelected && hoveredHandle !== null && effectiveHandles.includes(hoveredHandle);
      const lastLeg = group.legs[group.legs.length - 1];
      const isLastDraftOrPreview = lastLeg?.isPausedDraft === true || lastLeg?.isPreview === true;

      const subject: CommandGroupSubject = {
        ownerKey,
        destinationKind: 'loose',
        memberHandles: effectiveHandles,
        legs: group.legs,
        summary,
        strandedInfos: [],
        speed: summary.avgSpeed,
        isSelected,
        isHovered,
        renderAsGroup: n >= 2,
        emitBlockedRails: n >= 2,
        leg0TargetOverride: clusterGoal0,
        resolveDestinationSlots: (terminalX, terminalY) => {
          const useLockedSlots =
            group.legs.length === 1 &&
            !isLastDraftOrPreview &&
            lockedSlots !== null &&
            lockedSlots.length > 0;
          if (useLockedSlots) {
            return [...lockedSlots];
          }
          const useExactLiveSlots =
            group.legs.length === 1 &&
            !isLastDraftOrPreview &&
            clusterHandles.every((h) => realSlotByHandle.has(h));
          if (useExactLiveSlots) {
            return clusterHandles.map((h) => {
              const s = realSlotByHandle.get(h);
              return { handle: h, x: s?.x ?? terminalX, y: s?.y ?? terminalY };
            });
          }
          return collectKnownSpiralSlots(
            grid,
            terminalX,
            terminalY,
            summary.cls,
            summary.orderedMembers.map((m) => m.handle),
          );
        },
        orderSigLine: `${ownerKey}:${group.legs
          .filter((l) => !l.isPreview)
          .map((l, idx) => {
            const tx = idx === 0 && clusterGoal0 !== null ? clusterGoal0.x : l.x;
            const ty = idx === 0 && clusterGoal0 !== null ? clusterGoal0.y : l.y;
            return `${Math.round(tx)},${Math.round(ty)}`;
          })
          .join(';')}`,
      };
      emitCommandSubject(ctx, subject);
    }
  }

  // Live hover ghost preview for loose units reflects strictly the currently selected
  // mobile non-squad units (matching routeMoveSelection), never unselected peers in a
  // shared-goalId cluster, and covers idle + moving loose units in one unified pass.
  if (liveHoverCursor !== null) {
    const hoverLooseHandles: number[] = [];
    for (const h of selected) {
      if (squaddedHandles.has(h)) continue;
      const info = unitInfoByHandle.get(h);
      if (
        info !== undefined &&
        !isStrandedBlackoutUnit(info, serviceLayer, grid.width, grid.height)
      ) {
        hoverLooseHandles.push(h);
      }
    }
    for (const cluster of clusterHandlesSpatially(hoverLooseHandles, unitInfoByHandle)) {
      if (cluster.length === 0) continue;
      const infos: UnitDenseInfo[] = [];
      for (const h of cluster) {
        const info = unitInfoByHandle.get(h);
        if (info !== undefined) {
          infos.push(info);
        }
      }
      if (infos.length === 0) continue;
      const summary = summarizeUnitGroup(grid, infos, infos.length >= 2);
      emitLiveHoverGhostPreview(ctx, {
        ownerKey: `lu:h:${Math.min(...cluster)}`,
        summary,
        avgSpeed: summary.avgSpeed,
        targetX: liveHoverCursor.x,
        targetY: liveHoverCursor.y,
        isGroup: infos.length >= 2,
        destinationKind: 'loose',
      });
    }
  }
}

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
  const sigParts: string[] = [];
  const squaddedHandles = new Set<number>();

  const ctx: OverlayEmitContext = {
    grid,
    serviceLayer,
    cache,
    unitInfoByHandle,
    selected,
    hoveredHandle,
    lowThresholdBp: db.logistics.lowThresholdBp,
    lockProgress01,
    ribbons,
    fills,
    pips,
    labels,
    sigParts,
  };

  const liveHoverCursor =
    hoverPreviewAllowed && !shiftHeld && facingDrag === null ? cursorGround : null;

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

    const { legs, useDragReplace } = buildEffectiveLegs({
      grid,
      canPreview: isSelected,
      facingDrag,
      shiftHeld,
      cursorGround,
      includeDragFacing: true,
      buildBaseLegs: () => {
        const out: EffectiveLeg[] = [];
        if (pausedPlan?.mode === 'replace') {
          for (const wp of pausedPlan.waypoints) {
            out.push({
              kind: wp.kind,
              x: normalizeCellCenter(wp.x),
              y: normalizeCellCenter(wp.y),
              radius: wp.radius ?? GUARD_RADIUS_DEFAULT,
              isPausedDraft: true,
              isPreview: false,
              ...(wp.facing !== undefined ? { facing: wp.facing } : {}),
            });
          }
          return out;
        }
        const activeIsHoldAtSpot = sq.order.kind === 'guard' && sq.phase === 'holding';
        if (sq.order.kind !== 'idle' && !activeIsHoldAtSpot) {
          out.push({
            kind: sq.order.kind === 'guard' ? 'guard' : 'advance',
            x: normalizeCellCenter(sq.order.x),
            y: normalizeCellCenter(sq.order.y),
            radius: sq.order.radius > 0 ? sq.order.radius : GUARD_RADIUS_DEFAULT,
            isPausedDraft: false,
            isPreview: false,
            ...(sq.order.facing !== undefined ? { facing: sq.order.facing } : {}),
          });
        }
        for (const wp of sq.waypoints ?? []) {
          out.push({
            kind: wp.kind,
            x: normalizeCellCenter(wp.x),
            y: normalizeCellCenter(wp.y),
            radius: wp.radius ?? GUARD_RADIUS_DEFAULT,
            isPausedDraft: false,
            isPreview: false,
            ...(wp.facing !== undefined ? { facing: wp.facing } : {}),
          });
        }
        if (pausedPlan?.mode === 'append') {
          for (const wp of pausedPlan.waypoints) {
            out.push({
              kind: wp.kind,
              x: normalizeCellCenter(wp.x),
              y: normalizeCellCenter(wp.y),
              radius: wp.radius ?? GUARD_RADIUS_DEFAULT,
              isPausedDraft: true,
              isPreview: false,
              ...(wp.facing !== undefined ? { facing: wp.facing } : {}),
            });
          }
        }
        return out;
      },
    });

    const squadLiveHover = isSelected ? liveHoverCursor : null;
    if (legs.length === 0 && squadLiveHover === null) {
      continue;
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
    const summary = summarizeUnitGroup(grid, activeInfos, true, sq.centroid);
    const cruiseSpeed = sq.cruiseSpeed ?? DEFAULT_UNIT_SPEED;

    const hasDraftOrPreview =
      pausedPlan !== undefined || legs.some((l) => l.isPreview) || legs.length > 1;
    const resupplyDetour =
      sq.phase === 'resupplying' &&
      sq.resupplyTarget !== undefined &&
      pausedPlan?.mode !== 'replace' &&
      !useDragReplace
        ? {
            x: normalizeCellCenter(sq.resupplyTarget.x),
            y: normalizeCellCenter(sq.resupplyTarget.y),
          }
        : null;

    const subject: CommandGroupSubject = {
      ownerKey: `sq:${sq.id}`,
      destinationKind: 'squad',
      memberHandles: members,
      legs,
      summary,
      strandedInfos,
      speed: cruiseSpeed,
      isSelected,
      isHovered,
      renderAsGroup: true,
      emitBlockedRails: activeInfos.length >= 2,
      leg0BlockedOverride: sq.blocked === true,
      leg0Engaging: sq.phase === 'engaging',
      ...(sq.heading !== undefined ? { leg0HeadingOverride: sq.heading } : {}),
      resupplyDetour,
      engagingSquad: sq,
      resolveDestinationSlots: (terminalX, terminalY, heading) =>
        !hasDraftOrPreview && sq.slots !== undefined && sq.slots.length > 0
          ? sq.slots
          : projectKnownFormationSlots(
              grid,
              terminalX,
              terminalY,
              heading.hx,
              heading.hy,
              summary.orderedMembers,
              summary.offsets,
            ),
      orderSigLine:
        legs.length > 0
          ? `sq:${sq.id}:${legs
              .filter((l) => !l.isPreview)
              .map(
                (l) =>
                  `${Math.round(l.x)},${Math.round(l.y)},${l.kind}${l.facing !== undefined ? `:${l.facing.hx.toFixed(1)},${l.facing.hy.toFixed(1)}` : ''}`,
              )
              .join(';')}`
          : null,
    };

    emitCommandSubject(ctx, subject);

    if (squadLiveHover !== null) {
      emitLiveHoverGhostPreview(ctx, {
        ownerKey: `sq:${sq.id}`,
        summary,
        avgSpeed: cruiseSpeed,
        targetX: squadLiveHover.x,
        targetY: squadLiveHover.y,
        isGroup: activeInfos.length >= 2,
        destinationKind: 'squad',
      });
    }
  }

  collectLooseOrderSubjects({
    ctx,
    moveOrders,
    squaddedHandles,
    pausedUnitMap,
    shiftHeld,
    facingDrag,
    cursorGround,
    liveHoverCursor,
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
