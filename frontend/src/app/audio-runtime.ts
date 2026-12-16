// App audio runtime coordinator (ADR 0085): composes the Web Audio director,
// host lifecycle/preferences/overlay stack, stateless semantic cue bus, FoW-gated
// simulation tick contributions, and the three domain bridges (App DOM, Hub, Match).
import {
  createAudioDirector,
  createNoopAudioBackend,
  createWebAudioBackend,
  type AudioBackend,
  type AudioCueId,
  type AudioDirector,
} from '../audio/index';
import { createAudioTickContext } from '../client/audio-contributions';
import { subscribeUiAudioCues } from '../client/audio-events';
import { useCameraStore } from '../client/camera-store';
import { useHubStageStore } from '../client/hub-stage-store';
import { useOverlayStore, type OverlayEntry } from '../client/overlay-store';
import { getAudioPreferences, subscribeAudioPreferences } from '../client/preferences';
import { useRuntimeStore } from '../client/runtime-store';
import type { SimClient } from '../client/sim-client';
import type { ContentDb } from '../content/index';
import { COMMAND_REJECTED, readLayer } from '../core/index';
import { VISION_STATE_LAYER_ID } from '../features/vision/protocol';
import { isCellVisible } from '../features/vision/rules/index';
import { assembleAudioContributions } from './audio-contributions';
import {
  installAudioDomRouter,
  type AudioDocLike,
  type AudioEventTargetLike,
} from './audio-dom-router';
import { installAudioHubBridge } from './audio-hub-bridge';
import { installAudioMatchBridge, readCameraListenerPose } from './audio-match-bridge';
import { isMatchEndedSnapshot } from './hub-view-model';

// Active match map dimensions and hostility predicate required for spatialized FoW audio.
export interface AudioMatchContext {
  readonly mapWidth: number;
  readonly isHostile: (observer: number, faction: number) => boolean;
}

// Lifecycle handle returned by installAudioRuntime for match binding and teardown.
export interface AudioRuntimeHandle {
  readonly director: AudioDirector;
  readonly setActiveMatch: (match: AudioMatchContext | null) => void;
  dispose(): void;
}

// Configuration options for installing the top-level app audio runtime.
export interface InstallAudioRuntimeOptions {
  readonly db: ContentDb;
  readonly client: SimClient;
  readonly captureMode: boolean;
  readonly backend?: AudioBackend | undefined;
  readonly doc?: AudioDocLike | undefined;
  readonly rootElement?: AudioEventTargetLike | null | undefined;
}

function audibleOverlayIds(stack: readonly OverlayEntry[]): readonly string[] {
  return stack.filter((e) => e.id !== 'context-lost' && e.id !== 'end-screen').map((e) => e.id);
}

// Installs the three-domain procedural audio runtime and returns its lifecycle handle.
export function installAudioRuntime({
  db,
  client,
  captureMode,
  backend,
  doc = typeof document !== 'undefined' ? document : undefined,
  rootElement = null,
}: InstallAudioRuntimeOptions): AudioRuntimeHandle {
  const resolvedBackend =
    backend ?? (captureMode ? createNoopAudioBackend() : createWebAudioBackend());
  const director = createAudioDirector(resolvedBackend);
  const contributions = assembleAudioContributions(db);

  let activeMatch: AudioMatchContext | null = null;
  let disposed = false;
  let dedicatedCueSeq = 0;
  let resettingSession = false;
  let sessionResetEpoch = 0;
  let clientNotifyingThisTurn = false;
  let lastSeenSnapshot = client.snapshots().latest;

  const bumpDedicatedSeq = (): number => {
    dedicatedCueSeq += 1;
    return dedicatedCueSeq;
  };
  const playDedicatedUi = (cue: AudioCueId): void => {
    dedicatedCueSeq += 1;
    director.playUi(cue);
  };
  const playDedicatedStageSfx = (cue: AudioCueId): void => {
    dedicatedCueSeq += 1;
    director.playGlobalSfx(cue);
  };
  const scheduleDeferredUi = (cue: AudioCueId, canStillPlay?: () => boolean): void => {
    dedicatedCueSeq += 1;
    const seq = dedicatedCueSeq;
    const resetEpoch = sessionResetEpoch;
    queueMicrotask(() => {
      if (
        !disposed &&
        !resettingSession &&
        sessionResetEpoch === resetEpoch &&
        dedicatedCueSeq === seq &&
        (canStillPlay === undefined || canStillPlay())
      ) {
        director.playUi(cue);
      }
    });
  };

  const computeInMatch = (): boolean => {
    if (activeMatch === null || isMatchEndedSnapshot(client.snapshots().latest)) return false;
    if (captureMode) return true;
    const stage = useHubStageStore.getState();
    return stage.screen === 'match' && stage.transition.kind === 'idle';
  };

  const runtime0 = useRuntimeStore.getState();
  const overlay0 = useOverlayStore.getState();
  director.updateState({
    prefs: getAudioPreferences(),
    listenerPose: readCameraListenerPose(),
    simPaused: runtime0.stats?.paused === true,
    documentHidden: doc !== undefined ? doc.visibilityState === 'hidden' : false,
    contextLost: overlay0.stack.some((entry) => entry.id === 'context-lost'),
    inMatch: computeInMatch(),
  });

  const unsubCueBus = subscribeUiAudioCues((cue) => {
    if (disposed) return;
    if (cue.startsWith('stage.')) playDedicatedStageSfx(cue);
    else playDedicatedUi(cue);
  });

  let prevMuted = getAudioPreferences().muted;
  const unsubPrefs = subscribeAudioPreferences(() => {
    const prefs = getAudioPreferences();
    director.updateState({ prefs });
    if (prevMuted && !prefs.muted) {
      director.unlockOnGesture();
      playDedicatedUi('ui.confirm');
    }
    prevMuted = prefs.muted;
  });

  const onVisibilityChange = (): void => {
    if (doc !== undefined) {
      director.updateState({ documentHidden: doc.visibilityState === 'hidden' });
    }
  };
  doc?.addEventListener('visibilitychange', onVisibilityChange);

  let prevAudibleOverlays = audibleOverlayIds(overlay0.stack);
  let prevSettingsTab = overlay0.activeTab;
  const unsubOverlay = useOverlayStore.subscribe((state) => {
    director.updateState({ contextLost: state.stack.some((entry) => entry.id === 'context-lost') });
    const nextAudible = audibleOverlayIds(state.stack);
    const prevAudible = prevAudibleOverlays;
    const tabChanged = state.activeTab !== prevSettingsTab;
    prevAudibleOverlays = nextAudible;
    prevSettingsTab = state.activeTab;

    const stage = useHubStageStore.getState();
    if (resettingSession || stage.transition.kind !== 'idle') return;
    const prevTop = prevAudible[prevAudible.length - 1] ?? null;
    const nextTop = nextAudible[nextAudible.length - 1] ?? null;
    const hadNextTop = nextTop !== null && prevAudible.includes(nextTop);

    if (
      nextAudible.length > prevAudible.length ||
      (nextTop !== null && nextTop !== prevTop && !hadNextTop)
    ) {
      playDedicatedUi('ui.open');
    } else if (
      nextAudible.length < prevAudible.length &&
      !isMatchEndedSnapshot(client.snapshots().latest)
    ) {
      const removedIds = prevAudible.filter((id) => !nextAudible.includes(id));
      if (removedIds.length === 1 && removedIds[0] === 'hub-directive-offer') return;
      const closeScreen = stage.screen;
      const targetLen = nextAudible.length;
      scheduleDeferredUi('ui.close', () => {
        const curStage = useHubStageStore.getState();
        return (
          curStage.transition.kind === 'idle' &&
          curStage.screen === closeScreen &&
          !isMatchEndedSnapshot(client.snapshots().latest) &&
          audibleOverlayIds(useOverlayStore.getState().stack).length <= targetLen
        );
      });
    } else if (tabChanged && nextTop === 'settings' && prevTop === 'settings') {
      playDedicatedUi('ui.tab');
    }
  });

  const unsubHub = installAudioHubBridge({
    director,
    computeInMatch,
    isResettingSession: () => resettingSession,
    playDedicatedUi,
    playDedicatedStageSfx,
    scheduleDeferredUi,
  });

  const unsubMatch = installAudioMatchBridge({
    client,
    director,
    computeInMatch,
    isDuringSnapshotNotify: () =>
      clientNotifyingThisTurn || client.snapshots().latest !== lastSeenSnapshot,
    isDisposed: () => disposed,
    isResettingSession: () => resettingSession,
    bumpDedicatedSeq,
    getResetEpoch: () => sessionResetEpoch,
    markSessionReset: (resetting) => {
      sessionResetEpoch += 1;
      resettingSession = resetting;
    },
    playDedicatedUi,
    scheduleDeferredUi,
  });

  let eventCursor = 0;
  let lastTick = -1;
  let wasEndedSnapshot = false;
  const resetContributions = (): void => {
    director.clearLoops();
    for (const c of contributions) c.reset?.();
  };

  const unsubClient = client.subscribe(() => {
    if (!clientNotifyingThisTurn) {
      clientNotifyingThisTurn = true;
      queueMicrotask(() => {
        clientNotifyingThisTurn = false;
      });
    }
    const latest = client.snapshots().latest;
    lastSeenSnapshot = latest;
    if (latest === null) {
      eventCursor = 0;
      lastTick = -1;
      resetContributions();
      if (wasEndedSnapshot) {
        wasEndedSnapshot = false;
        director.updateState({ inMatch: computeInMatch() });
      }
      return;
    }
    if (latest.tick < lastTick) {
      eventCursor = 0;
      lastTick = -1;
      resetContributions();
    }
    const ended = isMatchEndedSnapshot(latest);
    if (!ended && wasEndedSnapshot) {
      wasEndedSnapshot = false;
      director.updateState({ inMatch: computeInMatch() });
    }
    const { events, cursor } = client.eventsSince(eventCursor);
    eventCursor = cursor;
    for (const ev of events) {
      if (ev.type === COMMAND_REJECTED.type) {
        playDedicatedUi('ui.reject');
        break;
      }
    }
    if (activeMatch !== null && (latest.tick !== lastTick || events.length > 0)) {
      lastTick = latest.tick;
      const match = activeMatch;
      const visionLayer =
        readLayer(latest, `${VISION_STATE_LAYER_ID}#${latest.observer}`) ?? undefined;
      const cam = useCameraStore.getState();
      const tickCtx = createAudioTickContext({
        snapshot: latest,
        events,
        observer: latest.observer,
        listenerX: cam.center.x,
        listenerY: cam.center.y,
        isHostile: match.isHostile,
        isPointVisible: (x, y) => isCellVisible(visionLayer, match.mapWidth, x, y),
        director,
      });
      for (const c of contributions) c.onTick(tickCtx);
    }
    if (ended) {
      wasEndedSnapshot = true;
      director.clearLoops();
      director.updateState({ inMatch: computeInMatch() });
    }
  });

  const unsubDom = installAudioDomRouter(rootElement, doc, director, () => dedicatedCueSeq);

  return {
    director,
    setActiveMatch: (match) => {
      if (disposed) return;
      activeMatch = match;
      if (match === null) {
        lastTick = -1;
        resetContributions();
      }
      director.updateState({ inMatch: computeInMatch() });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      doc?.removeEventListener('visibilitychange', onVisibilityChange);
      unsubCueBus();
      unsubPrefs();
      unsubOverlay();
      unsubHub();
      unsubMatch();
      unsubClient();
      unsubDom();
      resetContributions();
      director.dispose();
    },
  };
}
