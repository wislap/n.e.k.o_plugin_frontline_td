// Pure command-order overlay IR compiler in S1 Holographic Optics style
// (ADR 0073): normalizes both SquadsChannel and MoveOrdersChannel into a unified
// CommandGroupSubject model, merges paused drafts, Right-Drag facing, and live
// hover previews, and dispatches every subject through emitCommandSubject.
import { readChannel, readLayer } from '../../../core/index';
import { SERVICE_LAYER_ID } from '../../logistics/protocol';
import { MoveOrdersChannel } from '../../movement/protocol';
import { projectKnownFormationSlots } from '../../pathing/rules/index';
import { SquadsChannel } from '../protocol';
import { beginCommandOverlayFrame, pruneStaleCommitted } from './command-order-commit';
import {
  emitCommandSubject,
  emitLiveHoverGhostPreview,
  type CommandGroupSubject,
  type OverlayEmitContext,
} from './command-order-emit';
import { buildUnitDenseInfoMap, isStrandedBlackoutUnit } from './command-order-individuals';
import {
  DEFAULT_UNIT_SPEED,
  buildEffectiveLegs,
  collectLooseOrderSubjects,
  normalizeCellCenter,
  summarizeUnitGroup,
} from './command-order-loose';
import { createCommandRouteCache, getOrBuildKnownGrid } from './command-order-route';
import {
  GUARD_RADIUS_DEFAULT,
  type CollectCommandOverlayInput,
  type CommandHoloFillMesh,
  type CommandOverlayOutput,
  type CommandPipMarker,
  type CommandRibbonPolyline,
  type CommandSquadDraftLike,
  type CommandUnitDraftLike,
  type CommandWorldLabel,
  type EffectiveLeg,
  type UnitDenseInfo,
} from './command-order-types';

export { createCommandRouteCache, type CommandOverlayOutput };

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

  const pausedSquadMap = new Map<number, CommandSquadDraftLike>();
  for (const p of pausedSquadPlans) {
    if (!p.flushed) {
      pausedSquadMap.set(p.squad, p);
    }
  }
  const pausedUnitMap = new Map<number, CommandUnitDraftLike>();
  for (const p of pausedUnitPlans) {
    if (!p.flushed) {
      pausedUnitMap.set(p.handle, p);
    }
  }

  const hoveredHandle =
    hovered !== null &&
    (hovered.kind === 'own_unit' || hovered.kind === 'hostile_unit') &&
    'handle' in hovered &&
    typeof hovered.handle === 'number'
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
    snapshot,
    observer,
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
