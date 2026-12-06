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
import { loadMetaCatalog } from '../content/meta';
import { createLocalSaveStorage, createNoopSaveStorage } from '../host/storage';
import { installVisibilityPause } from '../host/visibility';
import { loadVrmAvatarPref } from '../host/vrm-storage';
import type { Intent } from '../input/intents';
import { installKeyboard } from '../input/keyboard';
import { createPanTracker, installPanTracking } from '../input/pan';
import { createDefaultProfile } from '../meta/index';
import { defaultSetup } from '../modes/assault/index';
import { LoadingOverlay } from '../ui/loading/index';
import { AppRoot, type InitialHubState } from './AppRoot';
import { createIntentRouter } from './dispatch';
import { createDefaultSaveSlot } from './hub-save-controller';
import {
  centerOnStart,
  createFreshSlotProfile,
  isGameInputBlocked,
  isMatchEndedSnapshot,
  projectSaveSlots,
  sanitizeLoadedSlot,
  type MatchInputBridge,
} from './hub-view-model';

function renderBootFailure(err: unknown): void {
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

function createMatchInputBridge(initialScreen: 'title' | 'hub' | 'match'): MatchInputBridge {
  let screen = initialScreen;
  let webglContextLost = false;
  let onRestart: () => void = () => undefined;
  let onCancelPointer: () => void = () => undefined;
  return {
    getScreen: () => screen,
    isWebglContextLost: () => webglContextLost,
    setScreen: (next) => {
      screen = next;
    },
    setWebglContextLost: (lost) => {
      webglContextLost = lost;
    },
    setOnRestart: (fn) => {
      onRestart = fn;
    },
    setOnCancelPointer: (fn) => {
      onCancelPointer = fn;
    },
    triggerRestart: () => {
      onRestart();
    },
    cancelPointer: () => {
      onCancelPointer();
    },
  };
}

function createHubAwareKeyboardTarget(
  bridge: MatchInputBridge,
): Pick<HTMLElement, 'addEventListener' | 'removeEventListener'> {
  const wrapped = new Map<EventListenerOrEventListenerObject, EventListener>();
  return {
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const fn: EventListener = (event) => {
        if (
          type === 'keydown' &&
          bridge.getScreen() !== 'match' &&
          useOverlayStore.getState().stack.length === 0 &&
          useHubStageStore.getState().activeStation === null
        ) {
          return;
        }
        if (typeof listener === 'function') {
          listener(event);
        } else {
          listener.handleEvent(event);
        }
      };
      wrapped.set(listener, fn);
      window.addEventListener(type, fn);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const fn = wrapped.get(listener);
      if (fn !== undefined) {
        window.removeEventListener(type, fn);
        wrapped.delete(listener);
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
  const capture = getCapture();
  const container = document.getElementById('root');
  if (container === null) {
    throw new Error('missing #root element');
  }
  const root = createRoot(container);
  const bootSessionId = capture === null ? usePreloadStore.getState().beginBoot() : 0;
  if (capture === null) {
    root.render(<LoadingOverlay />);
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
  const bridge = createMatchInputBridge(capture !== null ? 'match' : 'title');

  const isMatchEnded = (): boolean =>
    bridge.getScreen() === 'match' && isMatchEndedSnapshot(client.snapshots().latest);

  const isInputBlocked = (): boolean => isGameInputBlocked(bridge, client);

  const pauseBridge = installOverlayPauseBridge({
    client,
    panTracker,
    onInputBlocked: () => {
      bridge.cancelPointer();
    },
    isMatchActive: () => bridge.getScreen() === 'match',
  });

  const router = createIntentRouter({
    client,
    db,
    isMatchEnded,
    onRestart: () => {
      bridge.triggerRestart();
    },
  });

  const dispatchKeyIntent = (intent: Intent): void => {
    if (bridge.getScreen() !== 'match') {
      if (intent.kind === 'escape') {
        useOverlayStore.getState().consumeEscape();
      }
      return;
    }
    router.dispatch(intent);
  };

  installKeyboard(
    createHubAwareKeyboardTarget(bridge),
    () => useInteractionStore.getState().mode,
    dispatchKeyIntent,
    (held) => {
      cursorState.setShift(held);
    },
    () => useKeybindingStore.getState().resolved,
    isInputBlocked,
  );
  installPanTracking(window, panTracker, isInputBlocked);

  // Auto-pause when the tab hides; never auto-resumes (M3 E5 / ADR 0032).
  // Pause even during the initial 250ms boot window before the first stats tick arrives.
  installVisibilityPause(document, () => {
    pauseBridge.onVisibilityHidden();
    clearTransientInput(panTracker);
    bridge.cancelPointer();
    if (bridge.getScreen() === 'match' && useRuntimeStore.getState().stats?.paused !== true) {
      client.setSpeedIndex(0);
    }
  });

  if (capture !== null) {
    useHubStageStore.getState().finishDeployDive();
    const setup = defaultSetup(capture.seed);
    const map = resolveMapOrThrow(db, setup.mapId ?? '');
    client.start(setup);

    const cam = useCameraStore.getState();
    centerOnStart(setup, map);
    if (capture.cameraMode === 'tactical') {
      cam.setMode('tactical', false);
    }
    if (capture.center === 'map') {
      cam.setCenter({ x: map.width / 2, y: map.height / 2 });
    }
    if (capture.zoom !== null) {
      cam.setZoom(capture.zoom);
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
        client={client}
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
      />
      <LoadingOverlay />
    </>,
  );
}

void boot().catch((err: unknown) => {
  usePreloadStore.getState().dismiss();
  renderBootFailure(err);
});
