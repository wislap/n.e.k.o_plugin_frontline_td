// Selection canvas intent handlers (ADR 0062 step 4b): cursor.move feeds
// cursor state + hover subjects (+ road/demolish tool hovers via the
// owning features' public pickers), select.click picks a subject and
// selects/pins it, select.box projects own units/structures into the
// marquee. Moved verbatim from render/input-dispatch.ts.
import { readChannel, type Snapshot } from '../../../core/index';
import { useCameraStore } from '../../../client/camera-store';
import { cursorState } from '../../../client/cursor';
import { useInspectorStore } from '../../../client/inspector-store';
import { useInteractionStore } from '../../../client/interaction-store';
import { useRuntimeStore } from '../../../client/runtime-store';
import { useSelectionStore } from '../../../client/selection-store';
import type { SimClient, SnapshotPair } from '../../../client/sim-client';
import { useUiStore } from '../../../client/ui-store';
import {
  defineCanvasIntentHandler,
  type CanvasInputEnv,
  type CanvasIntentHandlerDef,
} from '../../../client/canvas-input';
import {
  ChannelPositionInterpolator,
  interpAlpha,
  type InterpEntity,
} from '../../../client/interpolate';
import { pickGround, type Ray } from '../../../client/picking';
import { airHoverOffset, HEIGHT_STEP } from '../../../client/world';
import { StructuresChannel } from '../../construction/protocol';
import { pickDemolishableByRay, usePausePlanStore } from '../../construction/ui/index';
import { LogisticsNetworkChannel, type LogisticsNetwork } from '../../logistics/protocol';
import { nearestLink, useRoadToolStore } from '../../logistics/ui/index';
import { DenseUnitsChannel } from '../../units/protocol';
import { ownSubjectForHandle } from './pick';
import { isAirUnitDef, pickSubjectByRay, resolveUnitKindMap } from './pick-ray';

const CLICK_RADIUS_CELLS = 0.6;

// Reusable per-client unit interpolator and pooled entity map to avoid
// allocating 3 full-map Maps and N objects per 60-120Hz pointermove.
let cachedClient: SimClient | null = null;
let cachedPrevSnap: Snapshot | null = null;
let cachedLatestSnap: Snapshot | null = null;
let cachedAlpha = -1;
let unitInterp = new ChannelPositionInterpolator(DenseUnitsChannel);
const unitMap = new Map<number, InterpEntity>();
const unitPool: InterpEntity[] = [];

function getInterpolatedUnits(
  client: SimClient,
  pair: SnapshotPair,
  nowMs: number,
): ReadonlyMap<number, InterpEntity> {
  if (
    client !== cachedClient ||
    (pair.latest === cachedLatestSnap && pair.previous !== cachedPrevSnap)
  ) {
    cachedClient = client;
    unitInterp = new ChannelPositionInterpolator(DenseUnitsChannel);
    cachedLatestSnap = null;
    cachedPrevSnap = null;
    cachedAlpha = -1;
  }
  const alpha = interpAlpha(nowMs, pair.receivedAt, pair.intervalMs);
  if (
    pair.latest === cachedLatestSnap &&
    pair.previous === cachedPrevSnap &&
    alpha === cachedAlpha
  ) {
    return unitMap;
  }
  unitMap.clear();
  const latest = unitInterp.update(pair);
  cachedLatestSnap = pair.latest;
  cachedPrevSnap = pair.previous;
  cachedAlpha = alpha;
  if (latest === null) {
    return unitMap;
  }
  for (let i = 0; i < latest.handles.length; i++) {
    const handle = latest.handles[i] ?? 0;
    const pos = unitInterp.interpolated(latest, i, alpha);
    let slot = unitPool[i];
    if (slot === undefined) {
      slot = { x: pos.x, y: pos.y, faction: latest.faction[i] ?? 0 };
      unitPool.push(slot);
    } else {
      slot.x = pos.x;
      slot.y = pos.y;
      slot.faction = latest.faction[i] ?? 0;
    }
    unitMap.set(handle, slot);
  }
  return unitMap;
}

function selectionInfo2d(env: CanvasInputEnv): number {
  if (!useUiStore.getState().info2d) {
    return 0;
  }
  if (env.info2d !== undefined) {
    return env.info2d();
  }
  return useCameraStore.getState().mode === 'tactical' ? 1 : 0;
}

const cursorMove = defineCanvasIntentHandler({
  id: 'selection.cursor_move',
  kind: 'cursor.move',
  handle(intent, env, nowMs) {
    const { width: mapWidth, height: mapHeight, ramps } = env.map.grid;
    cursorState.setScreen(intent.x, intent.y);
    const ray: Ray = env.rayAt(intent.x, intent.y);
    const ground = pickGround(ray, env.heights, mapWidth, mapHeight, HEIGHT_STEP, ramps);
    cursorState.setGround(ground);
    const pair = env.client.snapshots();
    const latest = pair.latest;
    const observer = latest?.observer ?? -1;
    const paused = useRuntimeStore.getState().stats?.paused === true;
    const pausedPlacements = paused ? usePausePlanStore.getState().placements : undefined;
    const units = getInterpolatedUnits(env.client, pair, nowMs);
    const picked = pickSubjectByRay(
      env.db,
      { width: mapWidth, height: mapHeight },
      env.heights,
      HEIGHT_STEP,
      ray,
      ground,
      latest,
      observer,
      units,
      CLICK_RADIUS_CELLS,
      pausedPlacements,
      ramps,
      selectionInfo2d(env),
    );
    useInspectorStore.getState().setHovered(picked.subject);

    const interaction = useInteractionStore.getState();
    if (interaction.tool.kind === 'road') {
      const links: LogisticsNetwork['links'] | { a: []; pathOffsets: []; pathCells: [] } =
        readChannel(latest, LogisticsNetworkChannel)?.links ?? {
          a: [],
          pathOffsets: [],
          pathCells: [],
        };
      const link = ground === null ? -1 : nearestLink(links, mapWidth, ground.x, ground.y);
      useRoadToolStore.getState().setRoadHover(link);
    } else if (interaction.tool.kind === 'demolish') {
      const hit = pickDemolishableByRay(
        env.db,
        { width: mapWidth, height: mapHeight },
        env.heights,
        HEIGHT_STEP,
        ray,
        ground,
        latest,
        observer,
        CLICK_RADIUS_CELLS,
        pausedPlacements,
        ramps,
      );
      if (hit === null) {
        interaction.setDemolishHover(null);
      } else if (hit.pausedDraftId !== undefined) {
        interaction.setDemolishHover(null);
        useInspectorStore.getState().setHovered({
          kind: 'paused_placement',
          draftId: hit.pausedDraftId,
        });
      } else {
        interaction.setDemolishHover({ handle: hit.handle, refunds: hit.refunds });
      }
    }
  },
});

const selectClick = defineCanvasIntentHandler({
  id: 'selection.select_click',
  kind: 'select.click',
  handle(intent, env, nowMs) {
    const { width: mapWidth, height: mapHeight, ramps } = env.map.grid;
    const ray: Ray = env.rayAt(intent.x, intent.y);
    const ground = pickGround(ray, env.heights, mapWidth, mapHeight, HEIGHT_STEP, ramps);
    const selection = useSelectionStore.getState();
    const inspector = useInspectorStore.getState();
    const pair = env.client.snapshots();
    const latest = pair.latest;
    const observer = latest?.observer ?? -1;
    const paused = useRuntimeStore.getState().stats?.paused === true;
    const pausedPlacements = paused ? usePausePlanStore.getState().placements : undefined;
    const units = getInterpolatedUnits(env.client, pair, nowMs);
    const picked = pickSubjectByRay(
      env.db,
      { width: mapWidth, height: mapHeight },
      env.heights,
      HEIGHT_STEP,
      ray,
      ground,
      latest,
      observer,
      units,
      CLICK_RADIUS_CELLS,
      pausedPlacements,
      ramps,
      selectionInfo2d(env),
    );
    if (picked.subject === null) {
      if (!intent.additive) {
        selection.clear();
        inspector.unpin();
        useInteractionStore.getState().clearDemolishConfirm();
      }
      return;
    }
    if (picked.ownHandle !== null && picked.subject.kind !== 'cell') {
      selection.setSelection(new Set([picked.ownHandle]), intent.additive);
      useInteractionStore.getState().clearDemolishConfirm();
      const nextSelected = useSelectionStore.getState().selected;
      if (nextSelected.size > 1) {
        inspector.pin({ kind: 'multi_own', count: nextSelected.size });
      } else {
        inspector.pin(picked.subject);
      }
      return;
    }
    if (picked.subject.kind === 'cell') {
      if (!intent.additive) {
        selection.clear();
        useInteractionStore.getState().clearDemolishConfirm();
      }
      inspector.unpin();
      return;
    }
    // Hostile / ruin / salvage / memory: pin for inspection without altering own selection.
    useInteractionStore.getState().clearDemolishConfirm();
    inspector.pin(picked.subject);
  },
});

const selectBox = defineCanvasIntentHandler({
  id: 'selection.select_box',
  kind: 'select.box',
  handle(intent, env, nowMs) {
    const { client, db } = env;
    const pair = client.snapshots();
    const latest = pair.latest;
    const observer = latest?.observer ?? -1;
    const mode = useInteractionStore.getState().mode;
    const units = getInterpolatedUnits(client, pair, nowMs);
    const box = {
      x0: Math.min(intent.x0, intent.x1),
      y0: Math.min(intent.y0, intent.y1),
      x1: Math.max(intent.x0, intent.x1),
      y1: Math.max(intent.y0, intent.y1),
    };
    const inside = (px: number, py: number): boolean =>
      px >= box.x0 && px <= box.x1 && py >= box.y0 && py <= box.y1;
    const picked = new Set<number>();

    if (mode !== 'build') {
      const unitKindByHandle = resolveUnitKindMap(latest);
      const airHoverY = airHoverOffset(selectionInfo2d(env));
      for (const [handle, u] of units) {
        if (u.faction !== observer) {
          continue;
        }
        const kindIdx = unitKindByHandle.get(handle);
        const unitDef = kindIdx !== undefined ? db.units.byIndex(kindIdx) : undefined;
        const elevOffset = 0.3 + (isAirUnitDef(db, unitDef) ? airHoverY : 0);
        const p = env.project(u.x, u.y, elevOffset);
        if (p.inFront && inside(p.x, p.y)) {
          picked.add(handle);
        }
      }
    }
    if (mode === 'build' || picked.size === 0) {
      const structures = readChannel(latest, StructuresChannel);
      if (structures !== null) {
        for (let i = 0; i < structures.handles.length; i++) {
          if ((structures.faction[i] ?? 0) !== observer) {
            continue;
          }
          const kind = db.structures.byIndex(structures.kind[i] ?? 0);
          if (kind === undefined) {
            continue;
          }
          const cx = (structures.x[i] ?? 0) + kind.footprint.w / 2;
          const cy = (structures.y[i] ?? 0) + kind.footprint.h / 2;
          const p = env.project(cx, cy, kind.visual.height * 0.45);
          if (p.inFront && inside(p.x, p.y)) {
            picked.add(structures.handles[i] ?? 0);
          }
        }
      }
    }
    const selection = useSelectionStore.getState();
    selection.setSelection(picked, intent.additive);
    useInteractionStore.getState().clearDemolishConfirm();
    const nextSelected = useSelectionStore.getState().selected;
    const inspector = useInspectorStore.getState();
    if (nextSelected.size > 1) {
      inspector.pin({ kind: 'multi_own', count: nextSelected.size });
    } else if (nextSelected.size === 1) {
      const single = [...nextSelected][0];
      if (single !== undefined) {
        inspector.pin(ownSubjectForHandle(latest, observer, units, single));
      }
    } else {
      inspector.unpin();
    }
  },
});

export const selectionCanvasIntents: readonly CanvasIntentHandlerDef[] = [
  cursorMove,
  defineCanvasIntentHandler({
    id: 'selection.cursor_leave',
    kind: 'cursor.leave',
    handle() {
      cursorState.setGround(null);
      useInspectorStore.getState().setHovered(null);
      useRoadToolStore.getState().setRoadHover(-1);
      useInteractionStore.getState().setDemolishHover(null);
    },
  }),
  selectClick,
  selectBox,
];
