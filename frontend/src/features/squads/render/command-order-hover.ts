// Always-on live hover ghost preview and idle loose-cluster hover helpers
// (ADR 0073): previews share destination placement rules with the sim
// (spiral slots for loose units, global-bearing formation for squads).
import { TICKS_PER_SECOND } from '../../../core/index';
import {
  collectKnownSpiralSlots,
  projectKnownFormationSlots,
  type KnownFormationMember,
  type KnownGrid,
} from '../../pathing/rules/index';
import { CLEARANCE_HEAVY, CLEARANCE_STANDARD, type ClearanceTier } from '../../terrain/rules/index';
import {
  computeFormationHeading,
  computeFormationLayout,
  sortFormationMembers,
} from '../rules/index';
import { computeHullBackoffFromSlots, pushBlockedLegRibbon } from './command-order-flow';
import { pushS1DestinationHologram } from './command-order-hull';
import {
  isStrandedBlackoutUnit,
  pushIndividualSlotPips,
  pushSupplyAndBatteryWarnings,
} from './command-order-individuals';
import {
  LINE_HALF_W,
  MOVE_COLOR,
  PREVIEW_COLOR,
  UNREACHABLE_COLOR,
  bevelSamples,
  formatSeconds,
  isStrictUnreachable,
  predictCached,
  pushCircleRibbon,
  pushRibbon,
  type CommandHoloFillMesh,
  type CommandPipMarker,
  type CommandRibbonPolyline,
  type CommandRouteCache,
  type CommandWorldLabel,
  type Pt2D,
  type UnitDenseInfo,
} from './command-order-route';
import {
  bakeCorridorPlan,
  emitBakedCorridorRails,
  emitBakedFileLanes,
} from './command-order-stream';

const HOVER_MIN_DIST_SQ = 1.8 * 1.8;

export interface LiveHoverPreviewOptions {
  readonly grid: KnownGrid;
  readonly serviceLayer: ArrayLike<number> | null;
  readonly cache: CommandRouteCache;
  readonly ribbons: CommandRibbonPolyline[];
  readonly fills: CommandHoloFillMesh[];
  readonly pips: CommandPipMarker[];
  readonly labels: CommandWorldLabel[];
  readonly ownerKey: string;
  readonly startX: number;
  readonly startY: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly cls: number;
  readonly tier: ClearanceTier;
  readonly halfW: number;
  readonly avgSpeed: number;
  readonly activeInfos: readonly UnitDenseInfo[];
  readonly orderedMembers: readonly KnownFormationMember[];
  readonly offsets: ReadonlyMap<number, { readonly fwd: number; readonly right: number }>;
  readonly infoByHandle: ReadonlyMap<number, UnitDenseInfo>;
  readonly lowThresholdBp: number;
  readonly hoveredHandle: number | null;
  readonly isGroup: boolean;
  readonly destinationKind: 'squad' | 'loose';
}

export function emitLiveHoverGhostPreview(opts: LiveHoverPreviewOptions): void {
  const {
    grid,
    serviceLayer,
    cache,
    ribbons,
    fills,
    pips,
    labels,
    ownerKey,
    startX,
    startY,
    targetX,
    targetY,
    cls,
    tier,
    halfW,
    avgSpeed,
    activeInfos,
    orderedMembers,
    offsets,
    infoByHandle,
    lowThresholdBp,
    hoveredHandle,
    isGroup,
    destinationKind,
  } = opts;

  const gx = Math.floor(targetX);
  const gy = Math.floor(targetY);
  if (gx < 0 || gy < 0 || gx >= grid.width || gy >= grid.height) {
    return;
  }
  const goalX = gx + 0.5;
  const goalY = gy + 0.5;
  const dx = goalX - startX;
  const dy = goalY - startY;
  if (dx * dx + dy * dy < HOVER_MIN_DIST_SQ) {
    return;
  }

  const predicted = predictCached(cache, grid, startX, startY, goalX, goalY, cls, tier, halfW);
  const blocked = isStrictUnreachable(grid, goalX, goalY, predicted, cls);
  const marchCellsPerSec = Math.max(0.5, avgSpeed * TICKS_PER_SECOND);
  const ribbonFlowSpeed = Math.max(0.75, avgSpeed * 8);

  if (blocked) {
    pushBlockedLegRibbon(
      ribbons,
      [],
      grid,
      cache,
      startX,
      startY,
      goalX,
      goalY,
      cls,
      tier,
      halfW,
      ribbonFlowSpeed,
      LINE_HALF_W,
      0.85,
      true,
      isGroup,
    );
    labels.push({
      key: `${ownerKey}:hover:blocked`,
      x: goalX + 0.58,
      y: goalY + 0.58,
      text: '×',
      color: UNREACHABLE_COLOR,
      tone: 'danger',
    });
    return;
  }

  const lastSample = predicted.samples[predicted.samples.length - 1];
  const approachHeading =
    predicted.samples.length >= 2 && lastSample !== undefined
      ? { hx: lastSample.tx, hy: lastSample.ty }
      : computeFormationHeading(startX, startY, predicted.goalX, predicted.goalY);
  // Sim squads orient around global centroid -> goal bearing (or fixed facing); loose units use
  // axis-aligned spiral slots with vanguard chevron aligned to the route approach tangent.
  const hullHeading =
    destinationKind === 'loose'
      ? approachHeading
      : computeFormationHeading(startX, startY, predicted.goalX, predicted.goalY);

  let etaAnchor: Pt2D;
  let hullBackoff = 0;
  if (isGroup) {
    const ghostSlots =
      destinationKind === 'loose'
        ? collectKnownSpiralSlots(
            grid,
            predicted.goalX,
            predicted.goalY,
            cls,
            tier,
            orderedMembers.map((m) => m.handle),
          )
        : projectKnownFormationSlots(
            grid,
            predicted.goalX,
            predicted.goalY,
            hullHeading.hx,
            hullHeading.hy,
            orderedMembers,
            offsets,
          );
    hullBackoff = computeHullBackoffFromSlots(
      ghostSlots,
      predicted.goalX,
      predicted.goalY,
      approachHeading.hx,
      approachHeading.hy,
      halfW,
    );
    const anchor = pushS1DestinationHologram(
      grid,
      cls,
      ribbons,
      fills,
      predicted.goalX,
      predicted.goalY,
      hullHeading.hx,
      hullHeading.hy,
      ghostSlots,
      'preview',
      1,
    );
    pushIndividualSlotPips(
      pips,
      orderedMembers,
      ghostSlots,
      infoByHandle,
      PREVIEW_COLOR,
      lowThresholdBp,
      hoveredHandle,
      predicted.goalX,
      predicted.goalY,
      1,
    );
    etaAnchor = { x: anchor.labelX, y: anchor.labelY };
    pushSupplyAndBatteryWarnings(
      ribbons,
      labels,
      `${ownerKey}:hover`,
      serviceLayer,
      grid.width,
      grid.height,
      [predicted.samples],
      activeInfos,
      avgSpeed,
    );
  } else {
    pushCircleRibbon(
      ribbons,
      predicted.goalX,
      predicted.goalY,
      0.24,
      16,
      0.044,
      PREVIEW_COLOR,
      0.72,
      1,
    );
    etaAnchor = { x: predicted.goalX + 0.55, y: predicted.goalY + 0.55 };
  }

  const plan = bakeCorridorPlan(predicted.samples, isGroup ? halfW : 0.45, activeInfos);
  if (plan !== null && isGroup) {
    const laneStart = Math.min(plan.totalArc, plan.bakedFrontPad);
    const clipEnd = Math.max(laneStart, plan.totalArc - hullBackoff);
    emitBakedCorridorRails(
      ribbons,
      grid,
      plan,
      0,
      Math.max(0, plan.totalArc - hullBackoff),
      PREVIEW_COLOR,
      0.85,
      true,
    );
    emitBakedFileLanes(ribbons, plan, laneStart, clipEnd, PREVIEW_COLOR, 0.62, marchCellsPerSec);
  }
  pushRibbon(
    ribbons,
    bevelSamples(predicted.samples),
    LINE_HALF_W * 0.74,
    PREVIEW_COLOR,
    isGroup ? 0.14 : 0.46,
    1,
    ribbonFlowSpeed,
  );

  const sec = formatSeconds(predicted.arcLength, avgSpeed);
  labels.push({
    key: `${ownerKey}:hover:eta`,
    x: etaAnchor.x,
    y: etaAnchor.y,
    text: `${sec}s`,
    seconds: sec,
    color: MOVE_COLOR,
    tone: 'eta',
  });
}

const LOOSE_CLUSTER_DIST_SQ = 11 * 11;

export function clusterHandlesSpatially(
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
  return clusters;
}

export function emitIdleLooseHoverClusters(opts: {
  readonly idleHoverHandles: readonly number[];
  readonly unitInfoByHandle: ReadonlyMap<number, UnitDenseInfo>;
  readonly serviceLayer: ArrayLike<number> | null;
  readonly grid: KnownGrid;
  readonly cache: CommandRouteCache;
  readonly ribbons: CommandRibbonPolyline[];
  readonly fills: CommandHoloFillMesh[];
  readonly pips: CommandPipMarker[];
  readonly labels: CommandWorldLabel[];
  readonly targetX: number;
  readonly targetY: number;
  readonly lowThresholdBp: number;
}): void {
  const {
    idleHoverHandles,
    unitInfoByHandle,
    serviceLayer,
    grid,
    cache,
    ribbons,
    fills,
    pips,
    labels,
    targetX,
    targetY,
    lowThresholdBp,
  } = opts;
  const mobileIdle: number[] = [];
  for (const h of idleHoverHandles) {
    const info = unitInfoByHandle.get(h);
    if (
      info !== undefined &&
      !isStrandedBlackoutUnit(info, serviceLayer, grid.width, grid.height)
    ) {
      mobileIdle.push(h);
    }
  }
  for (const cluster of clusterHandlesSpatially(mobileIdle, unitInfoByHandle)) {
    if (cluster.length === 0) continue;
    const infos: UnitDenseInfo[] = [];
    const memberInfos: KnownFormationMember[] = [];
    let cx = 0;
    let cy = 0;
    let speedSum = 0;
    let maxRadius = 0.35;
    let cls = 0;
    let tier: ClearanceTier = CLEARANCE_STANDARD;
    for (const h of cluster) {
      const info = unitInfoByHandle.get(h);
      if (info === undefined) continue;
      infos.push(info);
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
    if (infos.length === 0) continue;
    cx /= infos.length;
    cy /= infos.length;
    const orderedMembers = sortFormationMembers(memberInfos);
    const layout = computeFormationLayout(orderedMembers);
    const halfW =
      infos.length >= 2
        ? Math.max(0.75, layout.halfWidth)
        : Math.max(0.55, Math.min(2.2, maxRadius * 1.1));
    emitLiveHoverGhostPreview({
      grid,
      serviceLayer,
      cache,
      ribbons,
      fills,
      pips,
      labels,
      ownerKey: `lu:h:${Math.min(...cluster)}`,
      startX: cx,
      startY: cy,
      targetX,
      targetY,
      cls,
      tier,
      halfW,
      avgSpeed: speedSum / infos.length,
      activeInfos: infos,
      orderedMembers,
      offsets: layout.offsets,
      infoByHandle: unitInfoByHandle,
      lowThresholdBp,
      hoveredHandle: null,
      isGroup: infos.length >= 2,
      destinationKind: 'loose',
    });
  }
}
