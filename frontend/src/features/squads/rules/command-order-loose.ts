// Loose-unit cluster grouping, arrival slot reconciliation, and command-subject
// normalization shared with squad orders (ADR 0073).
import type { Snapshot } from '../../../core/index';
import type { UnitMoveOrderView } from '../../movement/protocol';
import {
  collectKnownSpiralSlots,
  type KnownFormationMember,
  type KnownGrid,
} from '../../pathing/rules/index';
import {
  emitCommandSubject,
  emitLiveHoverGhostPreview,
  type CommandGroupSubject,
  type OverlayEmitContext,
  type UnitGroupSummary,
} from './command-order-emit';
import { isStrandedBlackoutUnit, pushStrandedUnitMarkers } from './command-order-individuals';
import { selectRepresentativePreviewClass } from './command-order-route';
import {
  GUARD_RADIUS_DEFAULT,
  type CommandRouteCache,
  type CommandUnitDraftLike,
  type CommittedLooseGroup,
  type EffectiveLeg,
  type FacingDragInput,
  type Pt2D,
  type UnitDenseInfo,
} from './command-order-types';
import { computeFormationLayout, sortFormationMembers } from './formation-layout';

export const DEFAULT_UNIT_SPEED = 0.125; // cells/tick = 2.5 cells/s
const CLUSTER_RADIUS = 11;
const LOOSE_CLUSTER_DIST_SQ = CLUSTER_RADIUS * CLUSTER_RADIUS;
const ARRIVED_SLOT_HOLD_DIST_SQ = 3.0 * 3.0;

interface ReconciledLooseGroup {
  readonly groupKey: string;
  readonly lockedGoalX: number;
  readonly lockedGoalY: number;
  readonly activeSlots: readonly {
    readonly handle: number;
    readonly x: number;
    readonly y: number;
  }[];
  readonly centroidHandles: readonly number[];
}

// Normalize integer grid cell coordinates (from submitMoveOrder / SquadsOrder /
// paused plans) to cell centers while staying idempotent on already-centered .5 coords.
export function normalizeCellCenter(v: number): number {
  return Math.floor(v) + 0.5;
}

export function buildEffectiveLegs(opts: {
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

export function summarizeUnitGroup(
  grid: KnownGrid,
  activeInfos: readonly UnitDenseInfo[],
  useGroupHalfW: boolean,
  fallbackCentroid?: Pt2D,
): UnitGroupSummary {
  const { cls } = selectRepresentativePreviewClass(grid, activeInfos);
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
  }
  if (activeInfos.length > 0) {
    cx /= activeInfos.length;
    cy /= activeInfos.length;
  } else if (fallbackCentroid !== undefined) {
    cx = fallbackCentroid.x;
    cy = fallbackCentroid.y;
  }
  const orderedMembers = sortFormationMembers<KnownFormationMember>(
    activeInfos.length ? activeInfos : [{ handle: 0, radius: 0.35, range: 4, cls }],
  );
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

interface ClusterPoint {
  readonly handle: number;
  readonly position: Pt2D;
  readonly index: number;
  readonly cellX: number;
  readonly cellY: number;
  visited: boolean;
}

// Cells are one connection radius wide, so a breadth-first step only needs
// the surrounding 3x3 cells. Restore input order across cells: the first
// member determines the shared goal, and downstream slot order is observable.
export function clusterHandlesSpatially(
  handles: readonly number[],
  unitInfoByHandle: ReadonlyMap<number, Pt2D>,
): number[][] {
  const rows = new Map<number, Map<number, ClusterPoint[]>>();
  const points: ClusterPoint[] = [];
  const clusters: number[][] = [];
  for (const handle of new Set(handles)) {
    const position = unitInfoByHandle.get(handle);
    if (!position) {
      clusters.push([handle]);
      continue;
    }
    const cellX = Math.floor(position.x / CLUSTER_RADIUS);
    const cellY = Math.floor(position.y / CLUSTER_RADIUS);
    let row = rows.get(cellY);
    if (!row) {
      row = new Map();
      rows.set(cellY, row);
    }
    let cell = row.get(cellX);
    if (!cell) {
      cell = [];
      row.set(cellX, cell);
    }
    const point = { handle, position, index: points.length, cellX, cellY, visited: false };
    cell.push(point);
    points.push(point);
  }

  let remaining = points.length;
  const found: ClusterPoint[] = [];
  for (const seed of points) {
    if (seed.visited) continue;
    seed.visited = true;
    const queue = [seed];
    for (const current of queue) {
      if (!remaining) break;
      found.length = 0;
      for (let y = current.cellY - 1; y <= current.cellY + 1; y++) {
        const row = rows.get(y);
        if (!row) continue;
        for (let x = current.cellX - 1; x <= current.cellX + 1; x++) {
          const cell = row.get(x);
          if (!cell?.length) continue;
          // Compact each bucket in place so no later step rescans discovered members.
          let kept = 0;
          for (const candidate of cell) {
            if (candidate.visited) continue;
            const dx = current.position.x - candidate.position.x;
            const dy = current.position.y - candidate.position.y;
            if (dx * dx + dy * dy <= LOOSE_CLUSTER_DIST_SQ) {
              candidate.visited = true;
              found.push(candidate);
            } else {
              cell[kept++] = candidate;
            }
          }
          remaining -= cell.length - kept;
          cell.length = kept;
        }
      }
      if (found.length > 0) queue.push(...found.sort((a, b) => a.index - b.index));
    }
    clusters.push(queue.map((point) => point.handle));
  }
  clusters.sort((a, b) => Math.min(...a) - Math.min(...b));
  return clusters;
}

function reconcileCommittedLooseGroup(
  cache: CommandRouteCache,
  goalId: number,
  clusterHandles: readonly number[],
  realSlotByHandle: ReadonlyMap<number, Pt2D>,
  unitInfoByHandle: ReadonlyMap<number, UnitDenseInfo>,
  unitOrderByHandle: ReadonlyMap<number, UnitMoveOrderView>,
  pausedUnitMap: ReadonlyMap<number, CommandUnitDraftLike>,
  claimedGroupKeys: Set<string>,
  isEphemeralPreview = false,
): ReconciledLooseGroup {
  const clusterSet = new Set(clusterHandles);
  let matched: CommittedLooseGroup | undefined;
  let bestOverlap = 0;
  for (const entry of cache.looseGroups.values()) {
    if (entry.goalId !== goalId || claimedGroupKeys.has(entry.groupKey)) {
      continue;
    }
    let overlap = 0;
    for (const s of entry.lockedSlots) {
      if (clusterSet.has(s.handle)) {
        overlap += 1;
      }
    }
    if (
      overlap > bestOverlap ||
      (overlap > 0 &&
        overlap === bestOverlap &&
        matched !== undefined &&
        entry.lockedSlots.length < matched.lockedSlots.length)
    ) {
      bestOverlap = overlap;
      matched = entry;
    }
  }

  if (matched !== undefined) {
    if (!isEphemeralPreview) {
      claimedGroupKeys.add(matched.groupKey);
    }
    matched.lastSeenFrame = cache.frameSeq;
    const seen = new Set<number>();
    const activeSlots: { handle: number; x: number; y: number }[] = [];
    const centroidHandles: number[] = [...clusterHandles];

    for (const s of matched.lockedSlots) {
      if (clusterSet.has(s.handle)) {
        activeSlots.push(s);
        seen.add(s.handle);
        continue;
      }
      const info = unitInfoByHandle.get(s.handle);
      if (info !== undefined && !unitOrderByHandle.has(s.handle) && !pausedUnitMap.has(s.handle)) {
        const dx = info.x - s.x;
        const dy = info.y - s.y;
        if (dx * dx + dy * dy <= ARRIVED_SLOT_HOLD_DIST_SQ) {
          activeSlots.push(s);
          seen.add(s.handle);
          centroidHandles.push(s.handle);
        }
      }
    }
    for (const h of clusterHandles) {
      if (!seen.has(h)) {
        const slot = realSlotByHandle.get(h);
        if (slot !== undefined) {
          activeSlots.push({ handle: h, x: slot.x, y: slot.y });
          seen.add(h);
        }
      }
    }
    return {
      groupKey: matched.groupKey,
      lockedGoalX: matched.lockedGoalX,
      lockedGoalY: matched.lockedGoalY,
      activeSlots,
      centroidHandles,
    };
  }

  const sortedHandles = [...clusterHandles].sort((a, b) => a - b);
  const minH = sortedHandles[0] ?? 0;
  const baseKey = `lu:g:${goalId}`;
  const lockedSlots: { handle: number; x: number; y: number }[] = [];
  let sumX = 0;
  let sumY = 0;
  for (const h of sortedHandles) {
    const s = realSlotByHandle.get(h);
    if (s !== undefined) {
      lockedSlots.push({ handle: h, x: s.x, y: s.y });
      sumX += s.x;
      sumY += s.y;
    }
  }
  const nSlots = Math.max(1, lockedSlots.length);
  const lockedGoalX = sumX / nSlots;
  const lockedGoalY = sumY / nSlots;

  // Ephemeral Shift/hover preview must NEVER strip siblings or mutate cache.looseGroups.
  if (isEphemeralPreview) {
    return {
      groupKey: `${baseKey}:prev:${minH}`,
      lockedGoalX,
      lockedGoalY,
      activeSlots: lockedSlots,
      centroidHandles: [...clusterHandles],
    };
  }

  const splitHandleSet = new Set(sortedHandles);
  // Detach split handles from sibling lockedSlots while keeping sibling.lockedGoalX/Y stable.
  for (const [k, sibling] of cache.looseGroups) {
    if (sibling.goalId !== goalId) continue;
    const remaining = sibling.lockedSlots.filter((s) => !splitHandleSet.has(s.handle));
    if (remaining.length !== sibling.lockedSlots.length && remaining.length > 0) {
      cache.looseGroups.set(k, { ...sibling, lockedSlots: remaining });
    }
  }

  let groupKey =
    !cache.looseGroups.has(baseKey) && !claimedGroupKeys.has(baseKey)
      ? baseKey
      : `${baseKey}:c${minH}`;
  let suffix = 1;
  while (cache.looseGroups.has(groupKey) || claimedGroupKeys.has(groupKey)) {
    groupKey = `${baseKey}:c${minH}:${suffix}`;
    suffix += 1;
  }
  claimedGroupKeys.add(groupKey);
  cache.looseGroups.set(groupKey, {
    groupKey,
    goalId,
    lockedGoalX,
    lockedGoalY,
    lockedSlots,
    lastSeenFrame: cache.frameSeq,
  });
  return {
    groupKey,
    lockedGoalX,
    lockedGoalY,
    activeSlots: lockedSlots,
    centroidHandles: [...clusterHandles],
  };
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

interface LooseOrderInput {
  readonly snapshot: Snapshot;
  readonly observer: number;
  readonly ctx: OverlayEmitContext;
  readonly moveOrders: readonly UnitMoveOrderView[];
  readonly squaddedHandles: ReadonlySet<number>;
  readonly pausedUnitMap: ReadonlyMap<number, CommandUnitDraftLike>;
  readonly shiftHeld: boolean;
  readonly facingDrag: FacingDragInput | null;
  readonly cursorGround: Pt2D | null;
  readonly liveHoverCursor: Pt2D | null;
}

function groupLooseOrders(opts: LooseOrderInput) {
  const { ctx, moveOrders, squaddedHandles, pausedUnitMap, shiftHeld, facingDrag, cursorGround } =
    opts;
  const { grid, unitInfoByHandle, selected } = ctx;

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
  if ((shiftHeld && cursorGround !== null) || facingDrag !== null) {
    for (const h of selected) {
      if (!squaddedHandles.has(h) && unitInfoByHandle.has(h)) looseHandles.add(h);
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

  // Reconcile committed (non-preview) loose groups before preview-augmented
  // subsets so partial Shift/hover selection never steals or splits sibling cache entries.
  const orderedLooseGroups = [...looseGroups.values()].sort((a, b) => {
    const aPrev = a.legs.some((l) => l.isPreview) ? 1 : 0;
    const bPrev = b.legs.some((l) => l.isPreview) ? 1 : 0;
    return aPrev - bPrev;
  });
  return { observer: opts.observer, unitOrderByHandle, realSlotByHandle, orderedLooseGroups };
}

// Without drafts or appended previews, membership and orders are fixed by the
// observer snapshot. Interpolated positions, battery status, selection and
// hover are evaluated below on every frame, never retained by this index.
const ordersBySnapshot = new WeakMap<Snapshot, ReturnType<typeof groupLooseOrders>>();

function resolveLooseOrders(opts: LooseOrderInput) {
  if (opts.pausedUnitMap.size || opts.shiftHeld || opts.facingDrag) return groupLooseOrders(opts);
  const previous = ordersBySnapshot.get(opts.snapshot);
  if (previous?.observer === opts.observer) return previous;
  const orders = groupLooseOrders(opts);
  ordersBySnapshot.set(opts.snapshot, orders);
  return orders;
}

function summarizeCluster(ctx: OverlayEmitContext, handles: readonly number[], asGroup: boolean) {
  const infos: UnitDenseInfo[] = [];
  for (const handle of handles) {
    const info = ctx.unitInfoByHandle.get(handle);
    if (info) infos.push(info);
  }
  return summarizeUnitGroup(ctx.grid, infos, asGroup);
}

export function collectLooseOrderSubjects(opts: LooseOrderInput): void {
  const { ctx, squaddedHandles, pausedUnitMap, liveHoverCursor } = opts;
  const { grid, serviceLayer, cache, unitInfoByHandle, selected, hoveredHandle, ribbons } = ctx;
  const { unitOrderByHandle, realSlotByHandle, orderedLooseGroups } = resolveLooseOrders(opts);
  const claimedLooseGroupKeys = new Set<string>();

  const hoverLooseHandles: number[] = [];
  let hoverClusters: number[][] | undefined;
  const summaries = new Map<readonly number[], UnitGroupSummary>();
  if (liveHoverCursor !== null) {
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
  }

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
    // A full selection often previews the same marching group. Only reuse
    // the search when the ordered inputs coincide in this very frame.
    if (
      hoverLooseHandles.length === mobileHandles.length &&
      mobileHandles.every((h, i) => hoverLooseHandles[i] === h)
    ) {
      hoverClusters = clusters;
    }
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

      const summary = summarizeCluster(ctx, effectiveHandles, n >= 2);
      // Reconciliation can append arrived members to the centroid. Never
      // include these unselected peers in a live hover preview.
      if (
        hoverClusters === clusters &&
        n === clusterHandles.length &&
        effectiveHandles.length === n
      ) {
        summaries.set(clusterHandles, summary);
      }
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
            return lockedSlots;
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
    for (const cluster of hoverClusters ??
      clusterHandlesSpatially(hoverLooseHandles, unitInfoByHandle)) {
      const summary = summaries.get(cluster) ?? summarizeCluster(ctx, cluster, cluster.length >= 2);
      emitLiveHoverGhostPreview(ctx, {
        ownerKey: `lu:h:${Math.min(...cluster)}`,
        summary,
        avgSpeed: summary.avgSpeed,
        targetX: liveHoverCursor.x,
        targetY: liveHoverCursor.y,
        isGroup: cluster.length >= 2,
        destinationKind: 'loose',
      });
    }
  }
}
