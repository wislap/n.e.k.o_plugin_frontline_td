// World-anchored committed trajectory caching, prefix consumption, blocker
// invalidation, and loose-group arrival preservation (ADR 0073).
import type { UnitMoveOrderView } from '../../movement/protocol';
import {
  isExplored,
  knownLineWalkable,
  knownPassable,
  type CorridorSample,
  type KnownGrid,
  type PredictedCorridorRoute,
} from '../../pathing/rules/index';
import { clearanceAnchorCell, type ClearanceTier } from '../../terrain/rules/index';
import type { PausedUnitCommandPlan } from '../ui/index';
import {
  FOG_COLOR,
  MOVE_COLOR,
  bevelSamples,
  predictCached,
  pushRibbon,
  splitSegmentsByFog,
  type BakedCorridorPlan,
  type CommandRibbonPolyline,
  type CommandRouteCache,
  type CommittedLooseGroup,
  type CommittedRouteEntry,
  type Pt2D,
  type UnitDenseInfo,
} from './command-order-route';
import { bakeCorridorPlan } from './command-order-stream';

const REPLAN_DEVIATION_DIST_SQ = 4.5 * 4.5;
const BACK_JITTER_DEADBAND = 1.2;
const LEAD_CONNECT_MAX = 1.35;
const ARRIVED_SLOT_HOLD_DIST_SQ = 3.0 * 3.0;

export interface ResolvedCommittedLeg {
  readonly predicted: PredictedCorridorRoute;
  readonly arcOffset: number;
  readonly consumedArc: number;
  readonly terminalHeading: { readonly hx: number; readonly hy: number } | null;
  readonly baked: BakedCorridorPlan | null;
}

export interface ReconciledLooseGroup {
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

export function beginCommandOverlayFrame(cache: CommandRouteCache): void {
  cache.frameSeq += 1;
}

export function pruneStaleCommitted(cache: CommandRouteCache): void {
  const curFrame = cache.frameSeq;
  for (const [k, v] of cache.committed) {
    if (v.lastSeenFrame !== curFrame) {
      cache.committed.delete(k);
    }
  }
  for (const [k, v] of cache.looseGroups) {
    if (v.lastSeenFrame !== curFrame) {
      cache.looseGroups.delete(k);
    }
  }
}

function refreshSamplesFog(grid: KnownGrid, samples: readonly CorridorSample[]): CorridorSample[] {
  return samples.map((s) => ({
    ...s,
    inFog: !isExplored(grid, Math.floor(s.x), Math.floor(s.y)),
  }));
}

function interpolateSampleAtArc(
  samples: readonly CorridorSample[],
  targetArc: number,
  segIdxHint?: number,
): CorridorSample {
  const first = samples[0];
  const last = samples[samples.length - 1];
  if (first === undefined || last === undefined) {
    return {
      x: 0,
      y: 0,
      arc: 0,
      tx: 1,
      ty: 0,
      leftW: 0.45,
      rightW: 0.45,
      aperture: 1,
      inFog: false,
      speedFactor: 1,
    };
  }
  if (targetArc <= first.arc + 1e-6) {
    return first;
  }
  if (targetArc >= last.arc - 1e-6) {
    return last;
  }
  let idx = segIdxHint ?? 0;
  if (segIdxHint === undefined) {
    for (let i = 0; i < samples.length - 1; i++) {
      const next = samples[i + 1];
      if (next !== undefined && next.arc >= targetArc) {
        idx = i;
        break;
      }
    }
  }
  const a = samples[idx] ?? first;
  const b = samples[idx + 1] ?? last;
  const span = b.arc - a.arc;
  const t = span > 1e-6 ? Math.max(0, Math.min(1, (targetArc - a.arc) / span)) : 0;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dLen = Math.sqrt(dx * dx + dy * dy);
  return {
    x: a.x + dx * t,
    y: a.y + dy * t,
    arc: targetArc,
    tx: dLen > 1e-6 ? dx / dLen : b.tx,
    ty: dLen > 1e-6 ? dy / dLen : b.ty,
    leftW: a.leftW + (b.leftW - a.leftW) * t,
    rightW: a.rightW + (b.rightW - a.rightW) * t,
    aperture: a.aperture + (b.aperture - a.aperture) * t,
    inFog: a.inFog || b.inFog,
    speedFactor: a.speedFactor + (b.speedFactor - a.speedFactor) * t,
  };
}

function isRemainingRouteWalkable(
  grid: KnownGrid,
  cls: number,
  tier: ClearanceTier,
  samples: readonly CorridorSample[],
  startIdx: number,
): boolean {
  const last = samples[samples.length - 1];
  if (last === undefined) {
    return false;
  }
  const endAx = clearanceAnchorCell(last.x, tier, grid.width);
  const endAy = clearanceAnchorCell(last.y, tier, grid.height);
  if (!knownPassable(grid, endAx, endAy, cls, tier)) {
    return false;
  }
  const clampedStart = Math.max(0, Math.min(samples.length - 2, startIdx));
  for (let i = clampedStart; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    if (a === undefined || b === undefined) {
      continue;
    }
    if (i === 0 && clampedStart === 0) {
      const aAx = clearanceAnchorCell(a.x, tier, grid.width);
      const aAy = clearanceAnchorCell(a.y, tier, grid.height);
      if (!knownPassable(grid, aAx, aAy, cls, tier)) {
        continue;
      }
    }
    if (!knownLineWalkable(grid, cls, a.x, a.y, b.x, b.y, tier)) {
      return false;
    }
  }
  return true;
}

function sliceCommittedLeg(
  grid: KnownGrid,
  cls: number,
  blockerVersion: number,
  entry: CommittedRouteEntry,
  curX: number,
  curY: number,
  consumePrefix: boolean,
): ResolvedCommittedLeg | null {
  const samples = entry.route.samples;
  const last = samples[samples.length - 1];
  if (last === undefined) {
    return null;
  }
  const terminalHeading = samples.length >= 2 ? { hx: last.tx, hy: last.ty } : null;

  if (samples.length < 2) {
    const dx = curX - last.x;
    const dy = curY - last.y;
    if (consumePrefix && dx * dx + dy * dy > REPLAN_DEVIATION_DIST_SQ) {
      return null;
    }
    return {
      predicted: { ...entry.route, samples: refreshSamplesFog(grid, samples) },
      arcOffset: 0,
      consumedArc: 0,
      terminalHeading,
      baked: entry.baked,
    };
  }

  const blockerChanged = entry.verifiedBlockerVersion !== blockerVersion;
  if (!consumePrefix) {
    if (blockerChanged && !isRemainingRouteWalkable(grid, cls, entry.route.usedTier, samples, 0)) {
      return null;
    }
    return {
      predicted: { ...entry.route, samples: refreshSamplesFog(grid, samples) },
      arcOffset: 0,
      consumedArc: 0,
      terminalHeading,
      baked: entry.baked,
    };
  }

  let bestDistSq = Infinity;
  let bestArc = 0;
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    if (a === undefined || b === undefined) {
      continue;
    }
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const lenSq = abx * abx + aby * aby;
    const t =
      lenSq > 1e-9
        ? Math.max(0, Math.min(1, ((curX - a.x) * abx + (curY - a.y) * aby) / lenSq))
        : 0;
    const px = a.x + abx * t;
    const py = a.y + aby * t;
    const dSq = (curX - px) * (curX - px) + (curY - py) * (curY - py);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestArc = a.arc + (b.arc - a.arc) * t;
    }
  }
  if (bestDistSq > REPLAN_DEVIATION_DIST_SQ) {
    return null;
  }

  let consumedArc = bestArc;
  if (
    entry.lastConsumedArc > 0 &&
    bestArc < entry.lastConsumedArc &&
    entry.lastConsumedArc - bestArc < BACK_JITTER_DEADBAND
  ) {
    consumedArc = entry.lastConsumedArc;
  }
  consumedArc = Math.max(0, Math.min(entry.route.arcLength, consumedArc));
  entry.lastConsumedArc = consumedArc;

  let segIdx = 0;
  for (let i = 0; i < samples.length - 1; i++) {
    const b = samples[i + 1];
    if (b !== undefined && b.arc >= consumedArc) {
      segIdx = i;
      break;
    }
    segIdx = i;
  }
  if (
    blockerChanged &&
    !isRemainingRouteWalkable(grid, cls, entry.route.usedTier, samples, segIdx)
  ) {
    return null;
  }

  const spineAnchor = interpolateSampleAtArc(samples, consumedArc, segIdx);
  const dxS = curX - spineAnchor.x;
  const dyS = curY - spineAnchor.y;
  const distToSpine = Math.sqrt(dxS * dxS + dyS * dyS);
  const curAx = clearanceAnchorCell(curX, entry.route.usedTier, grid.width);
  const curAy = clearanceAnchorCell(curY, entry.route.usedTier, grid.height);
  const canLead =
    distToSpine > 0.25 && knownPassable(grid, curAx, curAy, cls, entry.route.usedTier);

  const outSamples: CorridorSample[] = [];
  let arcOffset = consumedArc;
  let appendAfterArc = consumedArc;

  if (canLead) {
    const leadArc = Math.min(
      entry.route.arcLength,
      consumedArc + Math.min(LEAD_CONNECT_MAX, distToSpine * 1.1),
    );
    const leadPt = interpolateSampleAtArc(samples, leadArc);
    if (knownLineWalkable(grid, cls, curX, curY, leadPt.x, leadPt.y, entry.route.usedTier)) {
      const ldx = leadPt.x - curX;
      const ldy = leadPt.y - curY;
      const dLead = Math.sqrt(ldx * ldx + ldy * ldy);
      arcOffset = leadArc - dLead;
      appendAfterArc = leadArc;
      outSamples.push({
        x: curX,
        y: curY,
        arc: arcOffset,
        tx: dLead > 1e-6 ? ldx / dLead : leadPt.tx,
        ty: dLead > 1e-6 ? ldy / dLead : leadPt.ty,
        leftW: leadPt.leftW,
        rightW: leadPt.rightW,
        aperture: leadPt.aperture,
        inFog: !isExplored(grid, Math.floor(curX), Math.floor(curY)),
        speedFactor: leadPt.speedFactor,
      });
      outSamples.push(leadPt);
    } else {
      outSamples.push(spineAnchor);
    }
  } else {
    outSamples.push(spineAnchor);
  }

  for (const s of samples) {
    if (s.arc > appendAfterArc + 1e-4) {
      outSamples.push(s);
    }
  }
  const remainingArc = Math.max(0, entry.route.arcLength - consumedArc);
  return {
    predicted: {
      ...entry.route,
      arcLength: remainingArc,
      samples: refreshSamplesFog(grid, outSamples),
    },
    arcOffset,
    consumedArc,
    terminalHeading,
    baked: entry.baked,
  };
}

export interface ResolveCommittedRouteOptions {
  readonly key: string;
  readonly goalKey: string;
  readonly startX: number;
  readonly startY: number;
  readonly goalX: number;
  readonly goalY: number;
  readonly cls: number;
  readonly preferredTier: ClearanceTier;
  readonly targetHalfW: number;
  readonly consumePrefix: boolean;
  readonly initialUnits?: readonly { readonly x: number; readonly y: number }[];
  readonly inheritedPlan?: BakedCorridorPlan | null;
}

export function resolveCommittedRoute(
  cache: CommandRouteCache,
  grid: KnownGrid,
  opts: ResolveCommittedRouteOptions,
): ResolvedCommittedLeg {
  const {
    key,
    goalKey,
    startX,
    startY,
    goalX,
    goalY,
    cls,
    preferredTier,
    targetHalfW,
    consumePrefix,
    initialUnits,
    inheritedPlan,
  } = opts;
  const existing = cache.committed.get(key);
  if (
    existing !== undefined &&
    existing.goalKey === goalKey &&
    existing.cls === cls &&
    existing.preferredTier === preferredTier
  ) {
    if (!existing.route.reachable) {
      if (existing.verifiedBlockerVersion === cache.blockerVersion) {
        existing.lastSeenFrame = cache.frameSeq;
        return {
          predicted: {
            ...existing.route,
            samples: refreshSamplesFog(grid, existing.route.samples),
          },
          arcOffset: 0,
          consumedArc: 0,
          terminalHeading: null,
          baked: null,
        };
      }
    } else {
      const sliced = sliceCommittedLeg(
        grid,
        cls,
        cache.blockerVersion,
        existing,
        startX,
        startY,
        consumePrefix,
      );
      if (sliced !== null) {
        existing.verifiedBlockerVersion = cache.blockerVersion;
        existing.lastSeenFrame = cache.frameSeq;
        if (existing.baked === null) {
          existing.baked = bakeCorridorPlan(
            existing.route.samples,
            targetHalfW,
            initialUnits ?? [],
            inheritedPlan,
          );
          return { ...sliced, baked: existing.baked };
        }
        return sliced;
      }
    }
  }

  const route = predictCached(
    cache,
    grid,
    startX,
    startY,
    goalX,
    goalY,
    cls,
    preferredTier,
    targetHalfW,
  );
  const baked = route.reachable
    ? bakeCorridorPlan(route.samples, targetHalfW, initialUnits ?? [], inheritedPlan)
    : null;
  cache.committed.set(key, {
    goalKey,
    cls,
    preferredTier,
    targetHalfW,
    route,
    baked,
    verifiedBlockerVersion: cache.blockerVersion,
    lastConsumedArc: 0,
    lastSeenFrame: cache.frameSeq,
  });
  const lastSample = route.samples[route.samples.length - 1];
  const terminalHeading =
    route.samples.length >= 2 && lastSample !== undefined
      ? { hx: lastSample.tx, hy: lastSample.ty }
      : null;
  return { predicted: route, arcOffset: 0, consumedArc: 0, terminalHeading, baked };
}

export function resolveOrderLeg(
  cache: CommandRouteCache,
  grid: KnownGrid,
  goalOcc: Map<string, number>,
  ownerKeyPrefix: string,
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  cls: number,
  preferredTier: ClearanceTier,
  targetHalfW: number,
  isPreview: boolean,
  consumePrefix: boolean,
  initialUnits?: readonly { readonly x: number; readonly y: number }[],
  inheritedPlan?: BakedCorridorPlan | null,
): ResolvedCommittedLeg {
  const gxKey = Math.floor(targetX);
  const gyKey = Math.floor(targetY);
  const baseGoalKey = `${gxKey},${gyKey}|${cls}|${preferredTier}`;
  const occ = goalOcc.get(baseGoalKey) ?? 0;
  goalOcc.set(baseGoalKey, occ + 1);
  if (isPreview) {
    const predicted = predictCached(
      cache,
      grid,
      startX,
      startY,
      targetX,
      targetY,
      cls,
      preferredTier,
      targetHalfW,
    );
    const last = predicted.samples[predicted.samples.length - 1];
    const baked = predicted.reachable
      ? bakeCorridorPlan(predicted.samples, targetHalfW, initialUnits ?? [], inheritedPlan)
      : null;
    return {
      predicted,
      arcOffset: 0,
      consumedArc: 0,
      terminalHeading:
        predicted.samples.length >= 2 && last !== undefined ? { hx: last.tx, hy: last.ty } : null,
      baked,
    };
  }
  return resolveCommittedRoute(cache, grid, {
    key: `${ownerKeyPrefix}:leg:${baseGoalKey}#${occ}`,
    goalKey: baseGoalKey,
    startX,
    startY,
    goalX: targetX,
    goalY: targetY,
    cls,
    preferredTier,
    targetHalfW,
    consumePrefix,
    ...(initialUnits !== undefined ? { initialUnits } : {}),
    ...(inheritedPlan !== undefined ? { inheritedPlan } : {}),
  });
}

export interface SpineAccumulator {
  readonly pts: Pt2D[];
  arcOffset: number;
}

export function flushSpineAccumulator(
  ribbons: CommandRibbonPolyline[],
  spine: SpineAccumulator,
  halfWidth: number,
  opacity: number,
  flowSpeed: number,
): void {
  if (spine.pts.length >= 2) {
    pushRibbon(
      ribbons,
      spine.pts,
      halfWidth,
      MOVE_COLOR,
      opacity,
      0,
      flowSpeed,
      false,
      spine.arcOffset,
    );
    spine.pts.length = 0;
  }
}

export function appendLegSamplesToSpine(
  ribbons: CommandRibbonPolyline[],
  spine: SpineAccumulator,
  samples: readonly CorridorSample[],
  isSolid: boolean,
  legColor: string,
  baseOpacity: number,
  dashedOpacity: number,
  solidHalfW: number,
  dashedHalfW: number,
  flowSpeed: number,
  legArcOffset: number,
): void {
  if (isSolid) {
    for (const seg of splitSegmentsByFog(samples)) {
      if (seg.fog) {
        flushSpineAccumulator(ribbons, spine, solidHalfW, baseOpacity, flowSpeed);
        pushRibbon(
          ribbons,
          bevelSamples(seg.pts),
          solidHalfW * 0.88,
          FOG_COLOR,
          baseOpacity * 0.72,
          1,
          0.85,
          false,
          seg.pts[0]?.arc ?? legArcOffset,
        );
      } else {
        const bev = bevelSamples(seg.pts);
        if (spine.pts.length === 0) {
          spine.arcOffset = seg.pts[0]?.arc ?? legArcOffset;
          spine.pts.push(...bev);
        } else {
          spine.pts.push(...bev.slice(1));
        }
      }
    }
    return;
  }
  flushSpineAccumulator(ribbons, spine, solidHalfW, baseOpacity, flowSpeed);
  pushRibbon(
    ribbons,
    bevelSamples(samples),
    dashedHalfW,
    legColor,
    dashedOpacity,
    1,
    flowSpeed,
    false,
    legArcOffset,
  );
}

export function reconcileCommittedLooseGroup(
  cache: CommandRouteCache,
  goalId: number,
  clusterHandles: readonly number[],
  realSlotByHandle: ReadonlyMap<number, Pt2D>,
  unitInfoByHandle: ReadonlyMap<number, UnitDenseInfo>,
  unitOrderByHandle: ReadonlyMap<number, UnitMoveOrderView>,
  pausedUnitMap: ReadonlyMap<number, PausedUnitCommandPlan>,
): ReconciledLooseGroup {
  const clusterSet = new Set(clusterHandles);
  let matched: CommittedLooseGroup | undefined;
  let bestOverlap = 0;
  for (const entry of cache.looseGroups.values()) {
    if (entry.goalId !== goalId) {
      continue;
    }
    let overlap = 0;
    for (const s of entry.lockedSlots) {
      if (clusterSet.has(s.handle)) {
        overlap += 1;
      }
    }
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      matched = entry;
    }
  }

  if (matched !== undefined) {
    matched.lastSeenFrame = cache.frameSeq;
    const seen = new Set<number>();
    const activeSlots: { handle: number; x: number; y: number }[] = [];
    const centroidHandles: number[] = [...clusterHandles];
    const centroidSet = new Set(clusterHandles);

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
          if (!centroidSet.has(s.handle)) {
            centroidHandles.push(s.handle);
            centroidSet.add(s.handle);
          }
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

  const baseKey = `lu:g:${goalId}`;
  const minH = sortedHandles[0] ?? 0;
  const groupKey = !cache.looseGroups.has(baseKey) ? baseKey : `${baseKey}:c${minH}`;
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
