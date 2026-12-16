// Match tactical UI & command audio bridge (ADR 0085): routes Active Pause/speed
// steps, primary/secondary modes & tools, live/paused tactical commands, blueprints
// & 2-step demolition, road link painting, entity/inspector focus, HUD/camera
// toggles, and client-side placement rejection toasts.
import type { AudioCueId, AudioDirector, AudioListenerPose } from '../audio/index';
import { visibleGroundHeight } from '../client/camera-math';
import { useCameraStore } from '../client/camera-store';
import { sameHoverSubject, useInspectorStore } from '../client/inspector-store';
import { useInteractionStore, type SecondaryTool } from '../client/interaction-store';
import { useOverlayStore } from '../client/overlay-store';
import { usePauseCommandStore } from '../client/pause-command-store';
import { usePausePlanStore } from '../client/pause-plan-store';
import { useRoadToolStore } from '../client/road-tool-store';
import { useRuntimeStore } from '../client/runtime-store';
import { useSelectionStore } from '../client/selection-store';
import { registerSessionReset } from '../client/session';
import type { SimClient } from '../client/sim-client';
import { useUiStore } from '../client/ui-store';
import {
  ActivateCommand,
  CancelCommand,
  DeactivateCommand,
  PlaceCommand,
  UpgradeLinksCommand,
} from '../features/construction/protocol';
import { SetPrioritiesCommand } from '../features/logistics/protocol';
import { MoveCommand } from '../features/movement/protocol';
import {
  SquadsAssign,
  SquadsCreate,
  SquadsDisband,
  SquadsOrder,
  SquadsSetStrength,
} from '../features/squads/protocol';
import { useToastStore } from '../ui/toast-store';

const CLIENT_REJECT_TOAST_IDS = new Set(['toast-key-rejected-paused', 'toast-key-rejected-locked']);

// Runtime callbacks consumed by the Match tactical UI & command audio bridge.
export interface AudioMatchBridgeContext {
  readonly client: SimClient;
  readonly director: AudioDirector;
  readonly computeInMatch: () => boolean;
  readonly isDuringSnapshotNotify: () => boolean;
  readonly isDisposed: () => boolean;
  readonly isResettingSession: () => boolean;
  readonly bumpDedicatedSeq: () => number;
  readonly getResetEpoch: () => number;
  readonly markSessionReset: (resetting: boolean) => void;
  readonly playDedicatedUi: (cue: AudioCueId) => void;
  readonly scheduleDeferredUi: (cue: AudioCueId, canStillPlay?: () => boolean) => void;
}

// Computes the current camera-aligned 2D listener pose for spatialized world SFX.
export function readCameraListenerPose(): AudioListenerPose {
  const cam = useCameraStore.getState();
  return {
    centerX: cam.center.x,
    centerY: cam.center.y,
    yawRad: cam.yaw,
    groundSpan: visibleGroundHeight(cam.mode, cam.zoom, cam.pitchOffsetDeg),
  };
}

function countByFlushed(items: readonly { readonly flushed: boolean }[], flushed: boolean): number {
  let count = 0;
  for (const item of items) if (item.flushed === flushed) count += 1;
  return count;
}

function secondaryToolKey(tool: SecondaryTool): string {
  return tool.kind === 'place' ? `place:${tool.structureKindId}` : tool.kind;
}

function selectionSignature(selected: ReadonlySet<number>): string {
  return selected.size === 0 ? '' : [...selected].sort((a, b) => a - b).join(',');
}

function isStrictSubset(subset: ReadonlySet<number>, superset: ReadonlySet<number>): boolean {
  if (subset.size >= superset.size) return false;
  for (const handle of subset) if (!superset.has(handle)) return false;
  return true;
}

function hasItems(payload: unknown, key: string): boolean {
  if (payload === null || typeof payload !== 'object') return false;
  const val = (payload as Record<string, unknown>)[key];
  return Array.isArray(val) && val.length > 0;
}

// Installs match-domain command, planning, mode/tool, selection, and HUD/camera audio subscriptions.
export function installAudioMatchBridge(ctx: AudioMatchBridgeContext): () => void {
  const { client, director } = ctx;
  let selectionResetTick = false;
  let placeCommitted = false;
  let demolishCommitted = false;
  let roadCommitted = false;
  let selectionSelected = false;
  let selectionCleared = false;
  let restoredCommand = false;
  let modeOrToolChanged = false;
  let pendingOrder: 'order.move' | 'order.guard' | null = null;

  const armFlag = (get: () => boolean, set: (v: boolean) => void): void => {
    if (get()) return;
    set(true);
    queueMicrotask(() => {
      set(false);
    });
  };
  const canEmit = (): boolean =>
    !ctx.isResettingSession() &&
    ctx.computeInMatch() &&
    !useOverlayStore.getState().hasInputBlocker() &&
    useRuntimeStore.getState().stats !== null &&
    client.isRunning();

  const queueOrderCue = (kind: 'order.move' | 'order.guard'): void => {
    if (pendingOrder === null) {
      pendingOrder = kind;
      ctx.bumpDedicatedSeq();
      const epoch = ctx.getResetEpoch();
      queueMicrotask(() => {
        const resolved = pendingOrder;
        pendingOrder = null;
        if (!ctx.isDisposed() && ctx.getResetEpoch() === epoch && resolved !== null) {
          director.playUi(resolved);
        }
      });
    } else if (kind === 'order.guard') {
      pendingOrder = 'order.guard';
    }
  };

  const origSubmit = client.submit.bind(client);
  const submitDesc = Object.getOwnPropertyDescriptor(client, 'submit');
  const wrappedSubmit: SimClient['submit'] = (command) => {
    if (!ctx.isDisposed() && canEmit()) {
      const paused = useRuntimeStore.getState().stats?.paused === true;
      const { type, payload } = command;
      if (!paused) {
        if (type === MoveCommand.type) {
          queueOrderCue('order.move');
        } else if (type === SquadsOrder.type) {
          const kind = (payload as { readonly kind?: unknown } | null)?.kind;
          queueOrderCue(kind === 'guard' ? 'order.guard' : 'order.move');
        } else if (type === PlaceCommand.type) {
          const ghost = useInteractionStore.getState().ghost;
          armFlag(
            () => placeCommitted,
            (v) => (placeCommitted = v),
          );
          if (ghost === null || ghost.code === 'ok' || ghost.code === 'units_in_way') {
            const bp = (payload as { readonly blueprint?: unknown } | null)?.blueprint === true;
            ctx.playDedicatedUi(bp ? 'build.blueprint' : 'ui.draft_place');
          }
        } else if (type === ActivateCommand.type && hasItems(payload, 'blueprints')) {
          ctx.playDedicatedUi('build.blueprint');
        } else if (type === DeactivateCommand.type && hasItems(payload, 'blueprints')) {
          ctx.playDedicatedUi('ui.toggle_off');
        } else if (type === CancelCommand.type && hasItems(payload, 'targets')) {
          armFlag(
            () => demolishCommitted,
            (v) => (demolishCommitted = v),
          );
          ctx.playDedicatedUi('build.demolish');
        }
      }
      if (type === SquadsCreate.type || type === SquadsAssign.type) {
        ctx.playDedicatedUi('squad.form');
      } else if (type === SquadsDisband.type) {
        ctx.playDedicatedUi('ui.close');
      } else if (type === SquadsSetStrength.type || type === SetPrioritiesCommand.type) {
        ctx.playDedicatedUi('ui.tab');
      } else if (type === UpgradeLinksCommand.type && hasItems(payload, 'links')) {
        armFlag(
          () => roadCommitted,
          (v) => (roadCommitted = v),
        );
        ctx.playDedicatedUi('ui.confirm');
      }
    }
    origSubmit(command);
  };
  client.submit = wrappedSubmit;

  let prevSelectedSet: ReadonlySet<number> = new Set(useSelectionStore.getState().selected);
  let prevSelectionSig = selectionSignature(prevSelectedSet);
  const unsubSelection = useSelectionStore.subscribe((state) => {
    if (state.selected.size === 0 && state.moveMarker === null) {
      armFlag(
        () => selectionResetTick,
        (v) => (selectionResetTick = v),
      );
    }
    const nextSig = selectionSignature(state.selected);
    if (nextSig === prevSelectionSig) return;
    const duringSnap = ctx.isDuringSnapshotNotify();
    const pruned = duringSnap && isStrictSubset(state.selected, prevSelectedSet);
    const hadSelection = prevSelectedSet.size > 0;
    prevSelectedSet = new Set(state.selected);
    prevSelectionSig = nextSig;
    if (state.selected.size === 0 && hadSelection && !duringSnap) {
      armFlag(
        () => selectionCleared,
        (v) => (selectionCleared = v),
      );
    } else if (state.selected.size > 0 && !pruned && canEmit()) {
      armFlag(
        () => selectionSelected,
        (v) => (selectionSelected = v),
      );
      ctx.playDedicatedUi('ui.select');
    }
  });

  let prevPinned = useInspectorStore.getState().pinned;
  const unsubInspector = useInspectorStore.subscribe((state) => {
    if (selectionResetTick && state.hovered === null && state.pinned === null) {
      prevPinned = null;
      ctx.markSessionReset(true);
      queueMicrotask(() => {
        ctx.markSessionReset(false);
      });
      return;
    }
    if (sameHoverSubject(prevPinned, state.pinned)) return;
    const wasPinned = prevPinned !== null;
    prevPinned = state.pinned;
    if (ctx.isDuringSnapshotNotify() || !canEmit()) return;
    if (state.pinned !== null) {
      if (!selectionSelected) ctx.playDedicatedUi('ui.select');
    } else if (wasPinned && !selectionCleared && !demolishCommitted) {
      ctx.scheduleDeferredUi(
        'ui.close',
        () => canEmit() && useInspectorStore.getState().pinned === null,
      );
    }
  });

  const unsubSessionReset = registerSessionReset(() => {
    selectionResetTick = false;
    prevPinned = useInspectorStore.getState().pinned;
    ctx.markSessionReset(false);
  });

  const runtime0 = useRuntimeStore.getState();
  let prevSimPaused: boolean | null = runtime0.stats?.paused ?? null;
  let prevSpeedIndex: number | null = runtime0.stats?.speedIndex ?? null;
  let nonTacticalPause =
    prevSimPaused === true &&
    (!ctx.computeInMatch() || useOverlayStore.getState().hasSimPauseLock());
  const unsubRuntime = useRuntimeStore.subscribe((state) => {
    const nextPaused = state.stats?.paused ?? null;
    const nextSpeed = state.stats?.speedIndex ?? null;
    director.updateState({ simPaused: nextPaused === true });
    if (nextPaused === null) {
      prevSimPaused = null;
      prevSpeedIndex = null;
      nonTacticalPause = false;
      return;
    }
    const inMatch = ctx.computeInMatch();
    const overlay = useOverlayStore.getState();
    const blocked = overlay.hasInputBlocker();
    if (!ctx.isResettingSession() && inMatch && !blocked && prevSimPaused !== null) {
      if (nextPaused !== prevSimPaused) {
        if (nextPaused) {
          nonTacticalPause = false;
          ctx.playDedicatedUi('ui.pause');
        } else if (nonTacticalPause) {
          nonTacticalPause = false;
        } else {
          ctx.playDedicatedUi('ui.resume');
        }
      } else if (
        !nextPaused &&
        prevSpeedIndex !== null &&
        nextSpeed !== null &&
        nextSpeed > 0 &&
        prevSpeedIndex > 0 &&
        nextSpeed !== prevSpeedIndex
      ) {
        ctx.playDedicatedUi('ui.tab');
      }
    } else if (nextPaused && prevSimPaused !== true) {
      if (!inMatch || blocked || overlay.hasSimPauseLock()) nonTacticalPause = true;
    } else if (!nextPaused) {
      nonTacticalPause = false;
    }
    prevSimPaused = nextPaused;
    prevSpeedIndex = nextSpeed;
  });

  const cam0 = useCameraStore.getState();
  let prevCamMode = cam0.mode;
  let prevCamAuto = cam0.autoSwitch;
  let prevCamCenter = cam0.center;
  let prevCamLocked = cam0.locked;
  const unsubCamera = useCameraStore.subscribe((state) => {
    director.updateState({ listenerPose: readCameraListenerPose() });
    if (state.locked !== prevCamLocked) {
      prevCamLocked = state.locked;
      if (canEmit()) ctx.playDedicatedUi(state.locked ? 'ui.toggle_on' : 'ui.toggle_off');
    }
    if (state.mode !== prevCamMode) {
      const autoRestored = prevCamAuto && restoredCommand;
      restoredCommand = false;
      if (canEmit() && state.center === prevCamCenter && !state.autoSwitch && !autoRestored) {
        ctx.playDedicatedUi('ui.tab');
      }
      prevCamMode = state.mode;
    }
    prevCamAuto = state.autoSwitch;
    prevCamCenter = state.center;
  });

  const inter0 = useInteractionStore.getState();
  let prevMode = inter0.mode;
  let prevTool = secondaryToolKey(inter0.tool);
  let prevConfirm = inter0.demolishConfirm;
  const unsubInteraction = useInteractionStore.subscribe((state) => {
    const nextTool = secondaryToolKey(state.tool);
    const oldConfirm = prevConfirm;
    prevConfirm = state.demolishConfirm;
    if (state.mode !== prevMode) {
      armFlag(
        () => modeOrToolChanged,
        (v) => (modeOrToolChanged = v),
      );
      if (state.mode === 'command')
        armFlag(
          () => restoredCommand,
          (v) => (restoredCommand = v),
        );
      else restoredCommand = false;
      if (canEmit()) ctx.playDedicatedUi('ui.mode_switch');
      prevMode = state.mode;
      prevTool = nextTool;
      return;
    }
    if (nextTool !== prevTool) {
      armFlag(
        () => modeOrToolChanged,
        (v) => (modeOrToolChanged = v),
      );
      const wasArmed = prevTool !== 'none';
      prevTool = nextTool;
      if (canEmit()) {
        if (state.tool.kind !== 'none') {
          placeCommitted = false;
          ctx.playDedicatedUi('ui.select');
        } else if (wasArmed && !placeCommitted && !roadCommitted) {
          ctx.scheduleDeferredUi(
            'ui.close',
            () => canEmit() && useInteractionStore.getState().tool.kind === 'none',
          );
        }
      }
      return;
    }
    if (state.demolishConfirm !== oldConfirm && canEmit()) {
      if (oldConfirm === null && state.demolishConfirm !== null) {
        ctx.playDedicatedUi('build.demolish_arm');
      } else if (
        oldConfirm !== null &&
        state.demolishConfirm === null &&
        !demolishCommitted &&
        !selectionCleared &&
        !selectionSelected
      ) {
        ctx.scheduleDeferredUi(
          'ui.close',
          () => canEmit() && useInteractionStore.getState().demolishConfirm === null,
        );
      }
    }
  });

  let prevRoadLen = useRoadToolStore.getState().roadSel.length;
  const unsubRoadTool = useRoadToolStore.subscribe((state) => {
    const nextLen = state.roadSel.length;
    const oldLen = prevRoadLen;
    prevRoadLen = nextLen;
    if (
      nextLen !== oldLen &&
      !roadCommitted &&
      canEmit() &&
      useInteractionStore.getState().tool.kind === 'road'
    ) {
      ctx.playDedicatedUi(nextLen > oldLen ? 'build.blueprint' : 'ui.undo');
    }
  });

  const ui0 = useUiStore.getState();
  let prevLog = ui0.logisticsOverlay;
  let prevKey = ui0.keymapHelpOpen;
  let prevMin = ui0.minimapOpen;
  let prevDbg = ui0.debugPanelOpen;
  const unsubUi = useUiStore.subscribe((state) => {
    const logChanged = state.logisticsOverlay !== prevLog;
    const keyChanged = state.keymapHelpOpen !== prevKey;
    const minChanged = state.minimapOpen !== prevMin;
    const dbgChanged = state.debugPanelOpen !== prevDbg;
    prevLog = state.logisticsOverlay;
    prevKey = state.keymapHelpOpen;
    prevMin = state.minimapOpen;
    prevDbg = state.debugPanelOpen;
    if (!canEmit()) return;
    if (logChanged) {
      const suppress = modeOrToolChanged;
      modeOrToolChanged = false;
      if (!suppress) ctx.playDedicatedUi(state.logisticsOverlay ? 'ui.toggle_on' : 'ui.toggle_off');
    } else if (keyChanged) {
      ctx.playDedicatedUi(state.keymapHelpOpen ? 'ui.toggle_on' : 'ui.toggle_off');
    } else if (minChanged) {
      ctx.playDedicatedUi(state.minimapOpen ? 'ui.toggle_on' : 'ui.toggle_off');
    } else if (dbgChanged) {
      ctx.playDedicatedUi(state.debugPanelOpen ? 'ui.toggle_on' : 'ui.toggle_off');
    }
  });

  const plan0 = usePausePlanStore.getState();
  let prevPlanLen = plan0.history.length;
  let prevPlanSeq = plan0.lastHistorySeq();
  let prevFlushed = countByFlushed(plan0.placements, true);
  let prevUnflushed = countByFlushed(plan0.placements, false);
  let prevCancels = plan0.cancels.length;
  let prevActivates = plan0.activates.length;
  let prevDeactivates = plan0.deactivates.length;
  let prevNextId = plan0.nextId;
  const unsubPausePlan = usePausePlanStore.subscribe((state) => {
    const nextLen = state.history.length;
    const nextSeq = state.lastHistorySeq();
    const nextFlushed = countByFlushed(state.placements, true);
    const nextUnflushed = countByFlushed(state.placements, false);
    const nextCancels = state.cancels.length;
    const nextActivates = state.activates.length;
    const nextDeactivates = state.deactivates.length;
    const prevOps = prevCancels + prevActivates + prevDeactivates;
    const nextOps = nextCancels + nextActivates + nextDeactivates;
    const pausedMatch =
      !ctx.isResettingSession() &&
      useRuntimeStore.getState().stats?.paused === true &&
      ctx.computeInMatch();
    const flushOrReset = nextFlushed !== prevFlushed || (state.nextId === 1 && prevNextId > 1);
    if (pausedMatch && !flushOrReset) {
      const grew = nextLen > prevPlanLen || (nextLen === prevPlanLen && nextSeq > prevPlanSeq);
      const steppedBack = prevPlanLen > 0 && nextLen === prevPlanLen - 1;
      if (
        nextUnflushed < prevUnflushed ||
        (nextUnflushed === prevUnflushed && nextOps < prevOps && grew) ||
        steppedBack
      ) {
        ctx.playDedicatedUi('ui.undo');
      } else if (nextUnflushed > prevUnflushed) {
        armFlag(
          () => placeCommitted,
          (v) => (placeCommitted = v),
        );
        const draft = state.placements[state.placements.length - 1];
        ctx.playDedicatedUi(draft?.blueprint === true ? 'build.blueprint' : 'ui.draft_place');
      } else if (nextCancels > prevCancels) {
        armFlag(
          () => demolishCommitted,
          (v) => (demolishCommitted = v),
        );
        ctx.playDedicatedUi('build.demolish');
      } else if (nextActivates > prevActivates) {
        ctx.playDedicatedUi('build.blueprint');
      } else if (nextDeactivates > prevDeactivates) {
        ctx.playDedicatedUi('ui.toggle_off');
      } else if (grew) {
        const last = state.history[state.history.length - 1];
        const target =
          last?.kind === 'toggle_placement_mode'
            ? state.placements.find((p) => p.id === last.id)
            : undefined;
        ctx.playDedicatedUi(target?.blueprint === true ? 'build.blueprint' : 'ui.draft_place');
      }
    }
    prevPlanLen = nextLen;
    prevPlanSeq = nextSeq;
    prevFlushed = nextFlushed;
    prevUnflushed = nextUnflushed;
    prevCancels = nextCancels;
    prevActivates = nextActivates;
    prevDeactivates = nextDeactivates;
    prevNextId = state.nextId;
  });

  const cmd0 = usePauseCommandStore.getState();
  let prevCmdLen = cmd0.history.length;
  let prevCmdSeq = cmd0.lastHistorySeq();
  let prevCmdFlushed = countByFlushed(cmd0.squadPlans, true) + countByFlushed(cmd0.unitPlans, true);
  let prevSquadPlans = cmd0.squadPlans;
  const unsubPauseCommand = usePauseCommandStore.subscribe((state) => {
    const nextLen = state.history.length;
    const nextSeq = state.lastHistorySeq();
    const nextFlushed =
      countByFlushed(state.squadPlans, true) + countByFlushed(state.unitPlans, true);
    if (
      !ctx.isResettingSession() &&
      useRuntimeStore.getState().stats?.paused === true &&
      ctx.computeInMatch()
    ) {
      if (nextLen > prevCmdLen || (nextLen === prevCmdLen && nextSeq > prevCmdSeq)) {
        const prevMap = new Map(prevSquadPlans.map((p) => [p.squad, p]));
        const hasGuard = state.squadPlans.some(
          (p) =>
            !p.flushed &&
            p !== prevMap.get(p.squad) &&
            p.waypoints[p.waypoints.length - 1]?.kind === 'guard',
        );
        ctx.playDedicatedUi(hasGuard ? 'order.guard' : 'order.move');
      } else if (prevCmdLen > 0 && nextLen === prevCmdLen - 1 && nextFlushed === prevCmdFlushed) {
        ctx.playDedicatedUi('ui.undo');
      }
    }
    prevCmdLen = nextLen;
    prevCmdSeq = nextSeq;
    prevCmdFlushed = nextFlushed;
    prevSquadPlans = state.squadPlans;
  });

  const seenToasts = new WeakSet(useToastStore.getState().items);
  const unsubToast = useToastStore.subscribe((state) => {
    let rejected = false;
    for (const item of state.items) {
      if (!seenToasts.has(item)) {
        seenToasts.add(item);
        if (CLIENT_REJECT_TOAST_IDS.has(item.id)) rejected = true;
      }
    }
    if (!ctx.isResettingSession() && rejected && ctx.computeInMatch()) {
      ctx.playDedicatedUi('ui.reject');
    }
  });

  return () => {
    if (Object.getOwnPropertyDescriptor(client, 'submit')?.value === wrappedSubmit) {
      if (submitDesc !== undefined) Object.defineProperty(client, 'submit', submitDesc);
      else Reflect.deleteProperty(client, 'submit');
    }
    unsubSelection();
    unsubInspector();
    unsubSessionReset();
    unsubRuntime();
    unsubCamera();
    unsubInteraction();
    unsubRoadTool();
    unsubUi();
    unsubPausePlan();
    unsubPauseCommand();
    unsubToast();
  };
}
