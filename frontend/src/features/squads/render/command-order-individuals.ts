// L0 / L1 / L2 individual-unit telemetry overlay builders (ADR 0073):
// - L0: role/clearance/HP/energy-encoded micro-pips at destination slots
// - L1: exception-driven callouts (blackout stranded X, spatial-bucketed join traces,
//       supply-coverage exit & individual battery reachability alerts, engage split)
// - L2: on-demand hovered/focused individual personal slot tether & weapon range ring
import type { ContentDb } from '../../../content/index';
import { readChannel, type Snapshot } from '../../../core/index';
import type { CorridorSample, KnownFormationMember, KnownGrid } from '../../pathing/rules/index';
import { CLEARANCE_HEAVY, clearanceTierForRadius } from '../../terrain/rules/index';
import { DenseUnitsChannel } from '../../units/protocol';
import type { SquadView } from '../protocol';
import { resolveCommittedRoute } from './command-order-commit';
import {
  ENGAGE_COLOR,
  PREVIEW_COLOR,
  RESUPPLY_COLOR,
  UNREACHABLE_COLOR,
  bevelSamples,
  predictCached,
  pushCircleRibbon,
  pushRibbon,
  type CommandPipMarker,
  type CommandRibbonPolyline,
  type CommandRouteCache,
  type CommandWorldLabel,
  type Pt2D,
  type UnitDenseInfo,
} from './command-order-route';

const STRAY_LINE_DIST = 6;
const MAX_JOIN_BRANCHES = 6;
const SUPPLY_WARN_COLOR = '#ffab42';
const DEFAULT_UNIT_SPEED = 0.125;

function buildDrainRateTable(db: ContentDb): Map<number, number> {
  const out = new Map<number, number>();
  const energyIdx = db.cargos.byId('frontline_td:energy')?.index ?? -1;
  if (energyIdx < 0) {
    return out;
  }
  const cycleTicks = Math.max(1, db.logistics.cycleTicks);
  for (const u of db.units.list) {
    const store = u.stores?.find(
      (s) => !s.export && s.cargo === energyIdx && s.rateMilliPerCycle < 0 && s.capacityMilli > 0,
    );
    if (store !== undefined) {
      out.set(
        u.index,
        (Math.abs(store.rateMilliPerCycle) * 10000) / (store.capacityMilli * cycleTicks),
      );
    }
  }
  return out;
}

export function buildUnitDenseInfoMap(
  db: ContentDb,
  snapshot: Snapshot,
  unitPositions: ReadonlyMap<number, { readonly x: number; readonly y: number }>,
  observer: number,
): Map<number, UnitDenseInfo> {
  const unitInfoByHandle = new Map<number, UnitDenseInfo>();
  const dense = readChannel(snapshot, DenseUnitsChannel);
  if (dense === null) {
    return unitInfoByHandle;
  }
  const drainByKind = buildDrainRateTable(db);
  for (let i = 0; i < dense.handles.length; i++) {
    if ((dense.faction[i] ?? -1) !== observer) {
      continue;
    }
    const handle = dense.handles[i] ?? 0;
    const kindIdx = dense.kind[i] ?? 0;
    const uDef = db.units.byIndex(kindIdx);
    const radius = uDef?.radius ?? 0.35;
    const pos = unitPositions.get(handle);
    unitInfoByHandle.set(handle, {
      handle,
      x: pos?.x ?? dense.x[i] ?? 0,
      y: pos?.y ?? dense.y[i] ?? 0,
      radius,
      range: uDef?.weapon?.range ?? 0,
      cls: uDef?.movementClass ?? 0,
      tier: clearanceTierForRadius(radius),
      speed: uDef?.cellsPerTick ?? DEFAULT_UNIT_SPEED,
      hpBp: dense.hpBp[i] ?? 10000,
      energyBp: dense.energyBp[i] ?? 0xffff,
      moving: dense.moving[i] ?? 0,
      drainBpPerTick: drainByKind.get(kindIdx) ?? 0,
    });
  }
  return unitInfoByHandle;
}

function isCellCovered(
  serviceLayer: ArrayLike<number> | null,
  width: number,
  height: number,
  x: number,
  y: number,
): boolean {
  if (serviceLayer === null) {
    return true;
  }
  const gx = Math.floor(x);
  const gy = Math.floor(y);
  if (gx < 0 || gy < 0 || gx >= width || gy >= height) {
    return false;
  }
  return (serviceLayer[gy * width + gx] ?? 0) !== 0;
}

export function isStrandedBlackoutUnit(
  info: UnitDenseInfo,
  serviceLayer: ArrayLike<number> | null,
  width: number,
  height: number,
): boolean {
  return info.energyBp === 0 && !isCellCovered(serviceLayer, width, height, info.x, info.y);
}

export function pushStrandedUnitMarkers(
  ribbons: CommandRibbonPolyline[],
  stranded: readonly UnitDenseInfo[],
): void {
  const s = 0.26;
  for (const m of stranded) {
    pushRibbon(
      ribbons,
      [
        { x: m.x - s, y: m.y - s },
        { x: m.x + s, y: m.y + s },
      ],
      0.052,
      UNREACHABLE_COLOR,
      0.92,
      0,
      0,
    );
    pushRibbon(
      ribbons,
      [
        { x: m.x - s, y: m.y + s },
        { x: m.x + s, y: m.y - s },
      ],
      0.052,
      UNREACHABLE_COLOR,
      0.92,
      0,
      0,
    );
  }
}

export function pushIndividualSlotPips(
  pips: CommandPipMarker[],
  orderedMembers: readonly KnownFormationMember[],
  slots: readonly { handle: number; x: number; y: number }[],
  infoByHandle: ReadonlyMap<number, UnitDenseInfo>,
  lineColor: string,
  lowThresholdBp: number,
  focusedHandle: number | null,
  centerX: number,
  centerY: number,
  lockProgress01: number,
): void {
  const clampedLock = Math.max(0, Math.min(1, lockProgress01));
  const ease = 1 - Math.pow(1 - clampedLock, 3);
  const scale = 1 + 0.13 * (1 - ease);
  const vanguardCutoff = Math.max(1, Math.ceil(orderedMembers.length * 0.35));
  const vanguardHandles = new Set(orderedMembers.slice(0, vanguardCutoff).map((m) => m.handle));

  for (const s of slots) {
    const info = infoByHandle.get(s.handle);
    const isHeavy = info?.tier === CLEARANCE_HEAVY;
    const isVan = vanguardHandles.has(s.handle);
    const isFocused = focusedHandle !== null && s.handle === focusedHandle;
    const shape = isHeavy ? 2 : isVan ? 1 : 0;
    const baseR = isHeavy ? 0.195 : isVan ? 0.138 : 0.105;
    let color = lineColor;
    if (isFocused) {
      color = '#ffffff';
    } else if (info !== undefined && info.hpBp <= 3500) {
      color = '#ff8a6b';
    } else if (
      info !== undefined &&
      info.energyBp !== 0xffff &&
      info.energyBp > 0 &&
      info.energyBp < lowThresholdBp
    ) {
      color = ENGAGE_COLOR;
    }
    pips.push({
      x: centerX + (s.x - centerX) * scale,
      y: centerY + (s.y - centerY) * scale,
      radius: isFocused ? baseR * 1.38 : baseR,
      color,
      opacity: isFocused ? 1.0 : isHeavy ? 0.88 : isVan ? 0.86 : 0.56,
      diamond: shape,
    });
  }
}

export function pushJoinBranches(
  ribbons: CommandRibbonPolyline[],
  cache: CommandRouteCache,
  grid: KnownGrid,
  activeInfos: readonly UnitDenseInfo[],
  cx: number,
  cy: number,
  slots: readonly { handle: number; x: number; y: number }[],
  baseOpacity: number,
): void {
  const slotByHandle = new Map<number, Pt2D>();
  for (const s of slots) {
    slotByHandle.set(s.handle, { x: s.x, y: s.y });
  }
  const buckets = new Set<string>();
  let emitted = 0;
  for (const m of activeInfos) {
    if (emitted >= MAX_JOIN_BRANCHES) break;
    const dx = cx - m.x;
    const dy = cy - m.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d <= STRAY_LINE_DIST) continue;
    const bk = `${Math.floor(m.x / 2)},${Math.floor(m.y / 2)}`;
    if (buckets.has(bk)) continue;
    buckets.add(bk);
    emitted += 1;

    const assigned = d <= 12 ? slotByHandle.get(m.handle) : undefined;
    const target = assigned ?? { x: cx, y: cy };
    const predicted = predictCached(
      cache,
      grid,
      m.x,
      m.y,
      target.x,
      target.y,
      m.cls,
      m.tier,
      Math.max(0.5, m.radius * 1.4),
    );
    const pts =
      predicted.samples.length >= 2
        ? bevelSamples(predicted.samples, 0.4)
        : [{ x: m.x, y: m.y }, target];
    pushRibbon(ribbons, pts, 0.044, RESUPPLY_COLOR, Math.min(0.66, baseOpacity * 0.62), 2, 1.0);
  }
}

export function pushSupplyAndBatteryWarnings(
  ribbons: CommandRibbonPolyline[],
  labels: CommandWorldLabel[],
  keyPrefix: string,
  serviceLayer: ArrayLike<number> | null,
  width: number,
  height: number,
  legSamplesList: readonly (readonly CorridorSample[])[],
  activeInfos: readonly UnitDenseInfo[],
  cruiseSpeed: number,
): void {
  if (serviceLayer === null || activeInfos.length === 0 || legSamplesList.length === 0) {
    return;
  }
  const speed = Math.max(0.02, cruiseSpeed);
  let uncoveredTicks = 0;
  let exitEmitted = false;
  const checkpoints: { ticks: number; x: number; y: number; tx: number; ty: number }[] = [];

  for (const samples of legSamplesList) {
    if (samples.length === 0) continue;
    let prev = samples[0];
    if (prev === undefined) continue;
    let wasCovered = isCellCovered(serviceLayer, width, height, prev.x, prev.y);
    for (let i = 1; i < samples.length; i++) {
      const cur = samples[i];
      if (cur === undefined) continue;
      const covered = isCellCovered(serviceLayer, width, height, cur.x, cur.y);
      if (wasCovered && !covered && !exitEmitted) {
        exitEmitted = true;
        const nx = -cur.ty;
        const ny = cur.tx;
        pushRibbon(
          ribbons,
          [
            { x: cur.x - nx * 0.26, y: cur.y - ny * 0.26 },
            { x: cur.x + nx * 0.26, y: cur.y + ny * 0.26 },
          ],
          0.052,
          SUPPLY_WARN_COLOR,
          0.86,
          0,
          0,
        );
      }
      wasCovered = covered;
      const stepArc = Math.max(0, cur.arc - prev.arc);
      if (!covered && stepArc > 0) {
        uncoveredTicks += stepArc / speed;
        checkpoints.push({
          ticks: uncoveredTicks,
          x: cur.x,
          y: cur.y,
          tx: cur.tx,
          ty: cur.ty,
        });
      }
      prev = cur;
    }
  }

  if (uncoveredTicks <= 0 || checkpoints.length === 0) {
    return;
  }

  let atRiskCount = 0;
  let minRiskTicks = Infinity;
  for (const m of activeInfos) {
    if (m.energyBp !== 0xffff && m.energyBp > 0 && m.drainBpPerTick > 0) {
      const maxTicks = m.energyBp / m.drainBpPerTick;
      if (maxTicks < uncoveredTicks) {
        atRiskCount += 1;
        if (maxTicks < minRiskTicks) {
          minRiskTicks = maxTicks;
        }
      }
    }
  }
  if (atRiskCount === 0) {
    return;
  }

  let stall = checkpoints[checkpoints.length - 1];
  for (const cp of checkpoints) {
    if (cp.ticks >= minRiskTicks) {
      stall = cp;
      break;
    }
  }
  if (stall === undefined) return;
  const badgeColor = atRiskCount * 2 >= activeInfos.length ? UNREACHABLE_COLOR : SUPPLY_WARN_COLOR;
  const nx = -stall.ty;
  const ny = stall.tx;
  pushRibbon(
    ribbons,
    [
      { x: stall.x - nx * 0.28, y: stall.y - ny * 0.28 },
      { x: stall.x + nx * 0.28, y: stall.y + ny * 0.28 },
    ],
    0.056,
    badgeColor,
    0.92,
    0,
    0,
  );
  labels.push({
    key: `${keyPrefix}:bat`,
    x: stall.x + nx * 0.56,
    y: stall.y + ny * 0.56,
    text: `⚡${atRiskCount}`,
    color: badgeColor,
    tone: 'battery',
  });
}

export function pushEngagementSplitOverlays(
  ribbons: CommandRibbonPolyline[],
  sq: SquadView,
  activeInfos: readonly UnitDenseInfo[],
): void {
  if (sq.phase !== 'engaging') {
    return;
  }
  const slotByHandle = new Map<number, Pt2D>();
  for (const s of sq.slots ?? []) {
    slotByHandle.set(s.handle, { x: s.x, y: s.y });
  }
  for (const m of activeInfos) {
    if (m.moving === 0) {
      const r = Math.max(0.32, m.radius * 1.1);
      const pts: Pt2D[] = [];
      for (let i = 0; i <= 6; i++) {
        const a = (i / 6) * Math.PI * 1.35 - Math.PI * 0.675;
        pts.push({ x: m.x + Math.cos(a) * r, y: m.y + Math.sin(a) * r });
      }
      pushRibbon(ribbons, pts, 0.036, ENGAGE_COLOR, 0.64, 0, 0);
    } else {
      const s = slotByHandle.get(m.handle);
      if (s === undefined) continue;
      const dx = s.x - m.x;
      const dy = s.y - m.y;
      if (dx * dx + dy * dy > 1.5 * 1.5) {
        pushRibbon(ribbons, [{ x: m.x, y: m.y }, s], 0.038, ENGAGE_COLOR, 0.54, 2, 1.0);
      }
    }
  }
}

export function pushFocusedIndividualOverlay(
  ribbons: CommandRibbonPolyline[],
  cache: CommandRouteCache,
  grid: KnownGrid,
  focusedInfo: UnitDenseInfo,
  focusedSlot: Pt2D,
  showWeaponRange: boolean,
): void {
  const { predicted, arcOffset } = resolveCommittedRoute(cache, grid, {
    key: `focus:${focusedInfo.handle}`,
    goalKey: `${Math.round(focusedSlot.x * 2)},${Math.round(focusedSlot.y * 2)}|${focusedInfo.cls}|${focusedInfo.tier}`,
    startX: focusedInfo.x,
    startY: focusedInfo.y,
    goalX: focusedSlot.x,
    goalY: focusedSlot.y,
    cls: focusedInfo.cls,
    preferredTier: focusedInfo.tier,
    targetHalfW: Math.max(0.45, focusedInfo.radius * 1.3),
    consumePrefix: true,
  });
  const pts =
    predicted.samples.length >= 2
      ? bevelSamples(predicted.samples, 0.35)
      : [{ x: focusedInfo.x, y: focusedInfo.y }, focusedSlot];
  pushRibbon(ribbons, pts, 0.054, PREVIEW_COLOR, 0.92, 3, 1.4, false, arcOffset);
  pushCircleRibbon(
    ribbons,
    focusedSlot.x,
    focusedSlot.y,
    Math.max(0.34, focusedInfo.radius * 1.15),
    24,
    0.044,
    PREVIEW_COLOR,
    0.92,
    0,
  );
  if (showWeaponRange && focusedInfo.range > 0) {
    pushCircleRibbon(
      ribbons,
      focusedSlot.x,
      focusedSlot.y,
      focusedInfo.range,
      48,
      0.036,
      PREVIEW_COLOR,
      0.24,
      2,
    );
  }
}
