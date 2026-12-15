import i18n from 'i18next';
import { createRoot } from 'react-dom/client';
import '../i18n';
import '../ui/styles/tokens.css';
import '../ui/styles/base.css';
import { useCameraStore } from '../client/camera-store';
import { getCapture } from '../client/capture-mode';
import { cursorState } from '../client/cursor';
import { useHubStageStore } from '../client/hub-stage-store';
import { useInteractionStore } from '../client/interaction-store';
import { useKeybindingStore } from '../client/keybinding-store';
import { clearTransientInput, installOverlayPauseBridge } from '../client/overlay-pause';
import { useOverlayStore } from '../client/overlay-store';
import { applyBootstrapPreferences, flushPreferencesOnPageHide } from '../client/preferences';
import { usePreloadStore } from '../client/preload-store';
import { useRuntimeStore } from '../client/runtime-store';
import { createSimClient } from '../client/sim-client';
import { loadContent, type ResolvedMap } from '../content/index';
import { composeBaseScenarioSetup, loadMetaCatalog } from '../content/meta';
import { createLocalSaveStorage, createNoopSaveStorage } from '../host/storage';
import { installVisibilityPause } from '../host/visibility';
import { loadVrmAvatarPref } from '../host/vrm-storage';
import type { Intent } from '../input/intents';
import { hubIntentForKey, installKeyboard } from '../input/keyboard';
import { createPanTracker, installPanTracking } from '../input/pan';
import { createDefaultProfile } from '../meta/index';
import { installDevWebGpuPipelineWatch } from '../dev/webgpu-pipeline-watch';
import { defaultSetup } from '../modes/assault/index';
import { LoadingOverlay } from '../ui/loading/index';
import { installAudioRuntime } from './audio-runtime';
import { AppRoot, type InitialHubState } from './AppRoot';
import { createIntentRouter } from './dispatch';
import { createDefaultSaveSlot } from './hub-save-controller';
import { buildLookDevSetup, wrapLookDevClient } from './lookdev-setup';
import { warmTerrainPbrAtlas } from '../features/terrain/render/index';
import {
  centerOnStart,
  createFreshSlotProfile,
  isGameInputBlocked,
  isMatchEndedSnapshot,
  isMatchScreenActive,
  projectSaveSlots,
  sanitizeLoadedSlot,
  type MatchInputBridge,
} from './hub-view-model';

let activeRoot: ReturnType<typeof createRoot> | null = null;

function renderBootFailure(err: unknown): void {
  activeRoot?.unmount();
  activeRoot = null;
  const target: HTMLElement = document.getElementById('root') ?? document.body;
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.style.cssText =
    'margin:32px auto;max-width:560px;padding:16px 20px;background:#161b20;color:#e6edf3;border:1px solid #d94a4a;border-radius:8px;font:14px/1.5 system-ui,sans-serif;';
  const title = document.createElement('strong');
  title.textContent = 'Frontline TD failed to initialize';
  const detail = document.createElement('p');
  detail.style.cssText = 'margin:8px 0 0;color:#a8b3bd;word-break:break-word;';
  detail.textContent = err instanceof Error ? err.message : String(err);
  box.append(title, detail);
  target.replaceChildren(box);
}

function createMatchInputBridge(): MatchInputBridge {
  let onRestart: () => void = () => undefined;
  let onCancelPointer: () => void = () => undefined;
  let onCancelDiveAutoResume: () => void = () => undefined;
  return {
    setOnRestart: (fn) => {
      onRestart = fn;
    },
    setOnCancelPointer: (fn) => {
      onCancelPointer = fn;
    },
    setOnCancelDiveAutoResume: (fn) => {
      onCancelDiveAutoResume = fn;
    },
    triggerRestart: () => {
      onRestart();
    },
    cancelPointer: () => {
      onCancelPointer();
    },
    cancelDiveAutoResume: () => {
      onCancelDiveAutoResume();
    },
  };
}

function canDispatchHubInteract(): boolean {
  const stage = useHubStageStore.getState();
  return (
    stage.screen === 'hub' &&
    stage.transition.kind === 'idle' &&
    !useOverlayStore.getState().hasInputBlocker()
  );
}

function createHubAwareKeyboardTarget(): Pick<
  HTMLElement,
  'addEventListener' | 'removeEventListener'
> {
  const wrappedByType = new Map<string, Map<EventListenerOrEventListenerObject, EventListener>>();
  return {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const fn: EventListener = (event) => {
        if (type === 'keydown' && !isMatchScreenActive()) {
          const ke = event as KeyboardEvent;
          const stage = useHubStageStore.getState();
          const overlay = useOverlayStore.getState();
          const hasEscapeConsumer =
            overlay.stack.length > 0 ||
            stage.activeStation !== null ||
            overlay.hasEscapeInterceptors();
          const isHubInteract = canDispatchHubInteract() && hubIntentForKey(ke) !== null;
          if (!hasEscapeConsumer && !isHubInteract) {
            return;
          }
          if (ke.code === 'Escape' && !hasEscapeConsumer) {
            return;
          }
        }
        if (typeof listener === 'function') {
          listener(event);
        } else {
          listener.handleEvent(event);
        }
      };
      let byListener = wrappedByType.get(type);
      if (byListener === undefined) {
        byListener = new Map();
        wrappedByType.set(type, byListener);
      }
      byListener.set(listener, fn);
      window.addEventListener(type, fn);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const byListener = wrappedByType.get(type);
      const fn = byListener?.get(listener);
      if (fn !== undefined && byListener !== undefined) {
        window.removeEventListener(type, fn);
        byListener.delete(listener);
      }
    },
  };
}

function resolveMapOrThrow(db: ReturnType<typeof loadContent>, mapId: string): ResolvedMap {
  const found = db.maps.byId(mapId);
  if (found === undefined) {
    throw new Error(`map '${mapId}' is missing from the content db`);
  }
  return found;
}

async function boot(): Promise<void> {
  if (import.meta.env.DEV) {
    installDevWebGpuPipelineWatch({
      isSettled: () => usePreloadStore.getState().phase === 'idle',
    });
  }
  const capture = getCapture();
  const container = document.getElementById('root');
  if (container === null) {
    throw new Error('missing #root element');
  }
  const root = createRoot(container);
  activeRoot = root;
  const bootSessionId = capture === null ? usePreloadStore.getState().beginBoot() : 0;
  if (capture === null) {
    // Keep the Fragment slot layout identical to the post-boot render so
    // <LoadingOverlay /> does not unmount/remount and reset its failsafe timer.
    root.render(
      <>
        {null}
        <LoadingOverlay />
      </>,
    );
  }

  const db = loadContent();
  const metaCatalog = loadMetaCatalog(db);
  const storage = capture !== null ? createNoopSaveStorage() : createLocalSaveStorage();
  const bootState = await storage.bootstrap();

  applyBootstrapPreferences(bootState.prefs, storage, (overrides) => {
    useKeybindingStore.getState().hydrate(overrides);
  });

  window.addEventListener('pagehide', () => {
    flushPreferencesOnPageHide();
  });

  const client = createSimClient(
    () => new Worker(new URL('./sim-worker.ts', import.meta.url), { type: 'module' }),
  );
  const panTracker = createPanTracker(() => useKeybindingStore.getState().resolved.pan);
  const bridge = createMatchInputBridge();

  const isMatchEnded = (): boolean =>
    isMatchScreenActive() && isMatchEndedSnapshot(client.snapshots().latest);

  const isInputBlocked = (): boolean => isGameInputBlocked(client);

  const pauseBridge = installOverlayPauseBridge({
    client,
    panTracker,
    onInputBlocked: () => {
      bridge.cancelPointer();
    },
    isMatchActive: isMatchScreenActive,
  });

  const router = createIntentRouter({
    client,
    db,
    isMatchEnded,
    onRestart: () => {
      bridge.triggerRestart();
    },
  });

  const audioRuntime = installAudioRuntime({
    db,
    client,
    captureMode: capture !== null,
    doc: document,
    rootElement: container,
  });

  const dispatchKeyIntent = (intent: Intent): void => {
    if (intent.kind === 'hub.interact') {
      if (!canDispatchHubInteract()) {
        return;
      }
      const stage = useHubStageStore.getState();
      if (stage.activeStation === 'war-table') {
        stage.setActiveStation(null);
      } else if (stage.activeStation === null && stage.nearbyStation !== null) {
        stage.setActiveStation(stage.nearbyStation);
      }
      return;
    }
    if (!isMatchScreenActive()) {
      if (intent.kind === 'escape') {
        useOverlayStore.getState().consumeEscape();
      }
      return;
    }
    router.dispatch(intent);
  };

  installKeyboard(
    createHubAwareKeyboardTarget(),
    () => useInteractionStore.getState().mode,
    dispatchKeyIntent,
    (held) => {
      cursorState.setShift(held);
    },
    () => useKeybindingStore.getState().resolved,
    isInputBlocked,
    (ke) => (canDispatchHubInteract() ? hubIntentForKey(ke) : null),
  );
  installPanTracking(window, panTracker, isInputBlocked);

  // Auto-pause when the tab hides; never auto-resumes (M3 E5 / ADR 0032).
  // Gated on client.isRunning() so active matches and deploy-dive worker starts
  // both pause cleanly even during the initial 250ms stats boot window.
  installVisibilityPause(document, () => {
    pauseBridge.onVisibilityHidden();
    bridge.cancelDiveAutoResume();
    clearTransientInput(panTracker);
    bridge.cancelPointer();
    if (client.isRunning() && useRuntimeStore.getState().stats?.paused !== true) {
      client.setSpeedIndex(0);
    }
  });

  if (capture !== null) {
    useHubStageStore.getState().finishDeployDive();
    const isLookDevCapture = capture.preset === 'lookdev' || capture.preset === 'lookdev_close';
    const captureScenario =
      capture.scenarioId !== undefined ? metaCatalog.scenarios.byId(capture.scenarioId) : undefined;
    const setup = isLookDevCapture
      ? buildLookDevSetup(capture.seed)
      : captureScenario !== undefined
        ? composeBaseScenarioSetup(db, captureScenario, capture.seed)
        : defaultSetup(capture.seed);
    const map = resolveMapOrThrow(db, setup.mapId ?? '');
    const activeClient = isLookDevCapture
      ? wrapLookDevClient(client, map.width, map.height)
      : client;
    activeClient.start(setup);

    const cam = useCameraStore.getState();
    centerOnStart(setup, map);
    if (capture.cameraMode === 'tactical') {
      cam.setMode('tactical', false);
    }
    if (capture.center === 'map') {
      cam.setCenter({ x: map.width / 2, y: map.height / 2 });
    } else if (typeof capture.center === 'object') {
      cam.setCenter(capture.center);
    }
    if (capture.zoom !== null) {
      cam.setZoom(capture.zoom);
    }
    if (capture.yaw !== undefined || capture.pitchOffsetDeg !== undefined) {
      cam.orbitBy(capture.yaw ?? 0, capture.pitchOffsetDeg ?? 0);
    }
    if (capture.interactionMode !== 'command') {
      useInteractionStore.getState().setMode(capture.interactionMode);
    }

    const emptyHub: InitialHubState = {
      activeSaveId: null,
      saves: [],
      corruptedSaveIds: [],
      backupsBySaveId: {},
      profile: createDefaultProfile(),
      readOnlyReason: null,
      needsPreMigrateBackup: false,
      storageError: null,
    };
    root.render(
      <AppRoot
        db={db}
        metaCatalog={metaCatalog}
        client={activeClient}
        storage={storage}
        storageBackend={bootState.backend}
        panTracker={panTracker}
        router={router}
        pauseBridge={pauseBridge}
        bridge={bridge}
        isInputBlocked={isInputBlocked}
        captureMode
        initialHub={emptyHub}
        initialMatch={{ setup, map }}
        onActiveMatchAudioChange={audioRuntime.setActiveMatch}
      />,
    );
    return;
  }

  let initialHub: InitialHubState;
  const nowIso = new Date().toISOString();
  if (bootState.saves.length === 0 && bootState.corruptedSaveIds.length === 0) {
    const displayName = i18n.t('hub.save.default_slot_name', {
      number: 1,
      defaultValue: 'Slot 1',
    });
    const created = await createDefaultSaveSlot(
      storage,
      metaCatalog,
      'slot_1',
      displayName,
      nowIso,
    );
    if (created.ok) {
      await storage.setActiveSave(created.slot.saveId);
      initialHub = {
        activeSaveId: created.slot.saveId,
        saves: created.saves,
        corruptedSaveIds: [],
        backupsBySaveId: { [created.slot.saveId]: created.slot.backups },
        profile: created.slot.profile,
        readOnlyReason: null,
        needsPreMigrateBackup: false,
        storageError: null,
      };
    } else {
      initialHub = {
        activeSaveId: null,
        saves: [],
        corruptedSaveIds: [],
        backupsBySaveId: {},
        profile: createFreshSlotProfile(metaCatalog, nowIso),
        readOnlyReason: null,
        needsPreMigrateBackup: false,
        storageError: created.errorKey,
      };
    }
  } else {
    const activeSaveId =
      bootState.activeSaveId ??
      bootState.saves.find((s) => !s.corrupted)?.meta.saveId ??
      bootState.saves[0]?.meta.saveId ??
      bootState.corruptedSaveIds[0] ??
      null;
    const isCorrupted =
      activeSaveId !== null &&
      (bootState.activeCorrupted ||
        bootState.corruptedSaveIds.includes(activeSaveId) ||
        bootState.activeProfile === null);
    const loaded =
      activeSaveId !== null
        ? sanitizeLoadedSlot(
            activeSaveId,
            bootState.activeProfile,
            isCorrupted,
            bootState.activeBackups,
            db,
            metaCatalog,
            bootState.activeMeta?.revision ?? 0,
            bootState.activeMeta?.schemaVersion,
          )
        : null;
    const initialBackups = activeSaveId !== null ? { [activeSaveId]: bootState.activeBackups } : {};
    const projected = projectSaveSlots(bootState.saves, {
      corruptedSaveIds: bootState.corruptedSaveIds,
      activeSaveId,
      activeReadOnlyReason: loaded?.readOnlyReason ?? null,
      backupsBySaveId: initialBackups,
    });
    initialHub = {
      activeSaveId,
      saves: projected.saves,
      corruptedSaveIds: projected.corruptedSaveIds,
      backupsBySaveId: initialBackups,
      profile: loaded?.profile ?? createFreshSlotProfile(metaCatalog, nowIso),
      readOnlyReason: loaded?.readOnlyReason ?? null,
      incompatibleSaveWarning: loaded?.warning,
      needsPreMigrateBackup: loaded?.needsPreMigrateBackup ?? false,
      storageError: null,
    };
  }

  useHubStageStore.getState().returnToTitle();
  useHubStageStore.getState().setAvatarPref(loadVrmAvatarPref());
  // Start the page-wide bake in parallel with Hub initialization.
  void warmTerrainPbrAtlas();
  usePreloadStore.getState().completeTask('storage', false, bootSessionId);

  // Why Not <StrictMode>: React 19 dev double-mount re-runs useEffect cleanups
  // without re-running useMemo, disposing live Three.js GPU objects (see render/use-gpu-resource.ts).
  root.render(
    <>
      <AppRoot
        db={db}
        metaCatalog={metaCatalog}
        client={client}
        storage={storage}
        storageBackend={bootState.backend}
        panTracker={panTracker}
        router={router}
        pauseBridge={pauseBridge}
        bridge={bridge}
        isInputBlocked={isInputBlocked}
        captureMode={false}
        initialHub={initialHub}
        onActiveMatchAudioChange={audioRuntime.setActiveMatch}
      />
      <LoadingOverlay />
    </>,
  );
}

void boot().catch((err: unknown) => {
  usePreloadStore.getState().dismiss();
  renderBootFailure(err);
});
