// 3D ray-volume entity picking (ADR 0060/0062): tests elevated unit
// cylinders and structure AABBs along a 3D cursor ray before falling back
// to ground-point picking so shallow-pitch camera angles still click tall
// silhouettes accurately while closer terrain occludes entities behind
// cliffs. Ray math lives in render/picking.
import type { ContentDb } from '../../../content/index';
import { readChannel, type Snapshot } from '../../../core/index';
import {
  STATE_BLUEPRINT,
  STATE_RUIN,
  STATE_SITE,
  STATE_WAITING,
  StructuresChannel,
} from '../../construction/protocol';
import type { PausedPlacement } from '../../construction/ui/index';
import { DenseUnitsChannel, type DenseUnits } from '../../units/protocol';
import {
  groundMaxT,
  normalizeRay,
  rayAabbHitT,
  rayCylinderHitT,
  surfaceHeightAt,
  type Ray,
} from '../../../client/picking';
import { airHoverOffset } from '../../../client/world';
import { isAirUnitDef, pickSubjectAt, type PickResult } from './pick';

export { isAirUnitDef };

// Reusable handle -> kindIndex lookup table keyed by DenseUnits channel
// identity so 60-120Hz pointermove picking avoids per-event Map allocations.
let cachedKindChannel: DenseUnits | null = null;
const cachedUnitKindByHandle = new Map<number, number>();

export function resolveUnitKindMap(snapshot: Snapshot | null): ReadonlyMap<number, number> {
  const denseUnits = readChannel(snapshot, DenseUnitsChannel);
  if (denseUnits === null) {
    if (cachedKindChannel !== null || cachedUnitKindByHandle.size > 0) {
      cachedKindChannel = null;
      cachedUnitKindByHandle.clear();
    }
    return cachedUnitKindByHandle;
  }
  if (denseUnits !== cachedKindChannel) {
    cachedKindChannel = denseUnits;
    cachedUnitKindByHandle.clear();
    for (let i = 0; i < denseUnits.handles.length; i++) {
      cachedUnitKindByHandle.set(denseUnits.handles[i] ?? 0, denseUnits.kind[i] ?? 0);
    }
  }
  return cachedUnitKindByHandle;
}

// In 3D spectate views, hovering air units float well above ground; if the 3D
// ray passes underneath their elevated cylinder, do not let 2D ground fallback
// "ghost-pick" them from their ground shadow.
const SKIP_AIR_GROUND_FALLBACK_Y = 0.6;

export function pickSubjectByRay(
  db: ContentDb,
  mapDims: { width: number; height: number },
  heights: ArrayLike<number>,
  heightStep: number,
  ray: Ray,
  groundHit: { x: number; y: number } | null,
  snapshot: Snapshot | null,
  observer: number,
  units: ReadonlyMap<number, { x: number; y: number; faction: number }>,
  radius = 0.6,
  pausedPlacements?: readonly PausedPlacement[],
  ramps?: ArrayLike<number>,
  tacticalBlend = 0,
): PickResult {
  const nRay = normalizeRay(ray);
  const airHoverY = airHoverOffset(tacticalBlend);
  const unitKindByHandle = resolveUnitKindMap(snapshot);
  if (nRay !== null) {
    const maxT = groundMaxT(nRay, groundHit, heights, mapDims, heightStep, ramps);

    let bestT = Infinity;
    let bestIsUnit = false;
    let bestIsAirUnit = false;
    let bestIsOwnUnit = false;
    let bestPick: PickResult | null = null;

    for (const [handle, u] of units) {
      const kindIdx = unitKindByHandle.get(handle);
      const unitDef = kindIdx !== undefined ? db.units.byIndex(kindIdx) : undefined;
      const uRadius = unitDef?.radius ?? 0.35;
      const scale = unitDef?.visual.scale ?? 1;
      const isAir = isAirUnitDef(db, unitDef);
      const hoverY = isAir ? airHoverY : 0;
      const baseY =
        surfaceHeightAt(heights, mapDims.width, mapDims.height, u.x, u.y, heightStep, ramps) +
        hoverY;
      const t = rayCylinderHitT(
        nRay,
        u.x,
        baseY,
        baseY + Math.max(0.6 * scale + 0.25, 0.7),
        u.y,
        Math.max(uRadius * scale * 1.35, 0.45),
      );
      if (t === null || t > maxT) {
        continue;
      }
      const isOwn = u.faction === observer;
      if (t + 1e-6 < bestT || (Math.abs(t - bestT) <= 1e-6 && isOwn && !bestIsOwnUnit)) {
        bestT = t;
        bestIsUnit = true;
        bestIsAirUnit = isAir;
        bestIsOwnUnit = isOwn;
        bestPick = isOwn
          ? { ownHandle: handle, subject: { kind: 'own_unit', handle } }
          : { ownHandle: null, subject: { kind: 'hostile_unit', handle } };
      }
    }

    // In 2D tactical view (tacticalBlend > 0.3), airHoverOffset compresses below tall
    // structure roofs (0.39 vs 1.2-1.9); never let structure roofs occlude an
    // air unit flying over them under an orthographic top-down pick ray.
    const airWinsOverRoof = bestIsAirUnit && tacticalBlend > 0.3;

    const structures = readChannel(snapshot, StructuresChannel);
    if (structures !== null && !airWinsOverRoof) {
      for (let i = 0; i < structures.handles.length; i++) {
        const kindIdx = structures.kind[i] ?? 0;
        const kind = db.structures.byIndex(kindIdx);
        if (kind === undefined) {
          continue;
        }
        const sx = structures.x[i] ?? 0;
        const sy = structures.y[i] ?? 0;
        const cx = sx + kind.footprint.w / 2;
        const cy = sy + kind.footprint.h / 2;
        const baseY = surfaceHeightAt(
          heights,
          mapDims.width,
          mapDims.height,
          cx,
          cy,
          heightStep,
          ramps,
        );
        const state = structures.state[i] ?? 0;
        const full = kind.visual.height;
        const boxHeight =
          state === STATE_RUIN
            ? 0.35
            : state === STATE_BLUEPRINT || state === STATE_WAITING
              ? full * 0.5
              : state === STATE_SITE
                ? Math.max(0.35, full * ((structures.progressBp[i] ?? 0) / 10000))
                : full;
        const t = rayAabbHitT(
          nRay,
          sx,
          baseY,
          sy,
          sx + kind.footprint.w,
          baseY + Math.max(0.3, boxHeight),
          sy + kind.footprint.h,
        );
        // Slightly favour an already-hit unit right in front of or standing
        // inside a building pad when ray hits nearly overlap; never apply the
        // bias between two structures or paused placements.
        const threshold = bestIsUnit ? bestT - 0.15 : bestT;
        if (t === null || t > maxT || t >= threshold) {
          continue;
        }
        bestT = t;
        bestIsUnit = false;
        const handle = structures.handles[i] ?? 0;
        const faction = structures.faction[i] ?? 0;
        if (state === STATE_RUIN) {
          bestPick = { ownHandle: null, subject: { kind: 'ruin', handle } };
        } else if (faction === observer) {
          bestPick = { ownHandle: handle, subject: { kind: 'own_structure', handle } };
        } else {
          bestPick = { ownHandle: null, subject: { kind: 'hostile_structure', handle } };
        }
      }
    }

    if (pausedPlacements !== undefined && !airWinsOverRoof) {
      for (const p of pausedPlacements) {
        if (p.flushed) {
          continue;
        }
        const kind = db.structures.byId(p.kindId);
        if (kind === undefined) {
          continue;
        }
        const cx = p.x + p.w / 2;
        const cy = p.y + p.h / 2;
        const baseY = surfaceHeightAt(
          heights,
          mapDims.width,
          mapDims.height,
          cx,
          cy,
          heightStep,
          ramps,
        );
        const t = rayAabbHitT(
          nRay,
          p.x,
          baseY,
          p.y,
          p.x + p.w,
          baseY + Math.max(0.35, kind.visual.height),
          p.y + p.h,
        );
        const threshold = bestIsUnit ? bestT - 0.15 : bestT;
        if (t === null || t > maxT || t >= threshold) {
          continue;
        }
        bestT = t;
        bestIsUnit = false;
        bestPick = { ownHandle: null, subject: { kind: 'paused_placement', draftId: p.id } };
      }
    }

    if (bestPick !== null) {
      return bestPick;
    }
  }

  return groundHit !== null
    ? pickSubjectAt(
        db,
        mapDims,
        snapshot,
        observer,
        units,
        groundHit.x,
        groundHit.y,
        radius,
        pausedPlacements,
        nRay !== null && airHoverY > SKIP_AIR_GROUND_FALLBACK_Y
          ? { skipAirUnits: true, unitKindByHandle }
          : undefined,
      )
    : { ownHandle: null, subject: null };
}
