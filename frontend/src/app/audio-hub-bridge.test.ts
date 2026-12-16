// Stage, Orbital Hub, War Table, Meta progression & Save controller audio tests (ADR 0085).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioBackend, OneShotRequest } from '../audio/index';
import { emitUiAudioCue } from '../client/audio-events';
import { useHubStageStore } from '../client/hub-stage-store';
import { useOverlayStore } from '../client/overlay-store';
import { applyBootstrapPreferences, patchAudioPreference } from '../client/preferences';
import { resetClientState } from '../client/session';
import type { SimClient, SnapshotPair } from '../client/sim-client';
import { useWarTableStore } from '../client/war-table-store';
import { loadContent } from '../content/index';
import { loadMetaCatalog } from '../content/meta';
import type { ContentId } from '../core/index';
import { createLocalSaveStorage } from '../host/storage';
import { installAudioRuntime, type AudioRuntimeHandle } from './audio-runtime';
import { createHubSaveController, type HubSaveBindings } from './hub-save-controller';
import { createFreshSlotProfile, type HubSlotState } from './hub-view-model';

const db = loadContent();
const metaCatalog = loadMetaCatalog(db);

function createMemoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem(key) {
      data.delete(key);
    },
    setItem(key, value) {
      data.set(key, value);
    },
  };
}
function createSpyBackend() {
  const oneShots: OneShotRequest[] = [];
  const backend: AudioBackend = {
    ensureReady: () => true,
    setSuspended: vi.fn(),
    setBusGains: vi.fn(),
    playOneShot: (req) => {
      oneShots.push(req);
    },
    setLoop: vi.fn(),
    dispose: vi.fn(),
  };
  return { backend, oneShots };
}

function createIdleSimClient(): SimClient {
  return {
    start: vi.fn(),
    restart: vi.fn(),
    stop: vi.fn(),
    isRunning: () => false,
    submit: vi.fn(),
    setSpeedIndex: vi.fn(),
    togglePause: vi.fn(),
    snapshots: (): SnapshotPair => ({ previous: null, latest: null, receivedAt: 0, intervalMs: 0 }),
    inspect: vi.fn(),
    inspection: () => null,
    eventsSince: () => ({ events: [], cursor: 0 }),
    subscribe: () => () => undefined,
  };
}

function createFakeRoot() {
  const capture = new Map<string, Set<(ev: Event) => void>>();
  const bubble = new Map<string, Set<(ev: Event) => void>>();
  const bucket = (opts?: boolean | AddEventListenerOptions) =>
    opts === true || (typeof opts === 'object' && opts.capture === true) ? capture : bubble;
  return {
    addEventListener(
      type: string,
      fn: EventListenerOrEventListenerObject,
      opts?: boolean | AddEventListenerOptions,
    ) {
      if (typeof fn !== 'function') return;
      const map = bucket(opts);
      const set = map.get(type) ?? new Set<(ev: Event) => void>();
      map.set(type, set);
      set.add(fn);
    },
    removeEventListener(
      type: string,
      fn: EventListenerOrEventListenerObject,
      opts?: boolean | AddEventListenerOptions,
    ) {
      if (typeof fn === 'function') bucket(opts).get(type)?.delete(fn);
    },
    clickButton(onReactClick: () => void) {
      const btn = {
        disabled: false,
        getAttribute: () => null,
        closest: (sel: string) => (sel.includes('button') ? btn : null),
      };
      const ev = { target: btn } as unknown as Event;
      for (const fn of [...(capture.get('click') ?? [])]) fn(ev);
      onReactClick();
      for (const fn of [...(bubble.get('click') ?? [])]) fn(ev);
    },
  };
}

describe('installAudioHubBridge & semantic cue bus', () => {
  let runtime: AudioRuntimeHandle | null = null;
  let fakeNow = 1000;

  beforeEach(() => {
    fakeNow = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => {
      fakeNow += 600;
      return fakeNow;
    });
    resetClientState();
    useHubStageStore.getState().returnToTitle();
    useWarTableStore.getState().reset();
    useOverlayStore.getState().reset({ clearInterceptors: true });
    applyBootstrapPreferences(null, { writePrefs: () => Promise.resolve() });
  });

  afterEach(() => {
    runtime?.dispose();
    runtime = null;
    vi.restoreAllMocks();
  });

  it('routes Title -> Hub, proximity, quick-jump teleport vs modal open, War Table interactions, and Back to Title without double-chiming', async () => {
    const spy = createSpyBackend();
    const root = createFakeRoot();
    runtime = installAudioRuntime({
      db,
      client: createIdleSimClient(),
      captureMode: false,
      backend: spy.backend,
      rootElement: root,
    });
    patchAudioPreference({ muted: false });
    spy.oneShots.length = 0;

    // 1) Title -> Hub enterHub button plays stage.title_enter and suppresses generic ui.click.
    root.clickButton(() => {
      useHubStageStore.getState().enterHub(true);
    });
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['stage.title_enter']);
    useHubStageStore.getState().finishTitleToHub();

    // 2) Walking into station range emits hub.proximity; leaving to null stays silent;
    //    while modal is open, proximity is suppressed.
    spy.oneShots.length = 0;
    useHubStageStore.getState().setNearbyStation('foundry');
    useHubStageStore.getState().setNearbyStation(null);
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['hub.proximity']);

    spy.oneShots.length = 0;
    useOverlayStore.getState().openHubOverlay('hub-mail', { dismissible: true });
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.open']);
    spy.oneShots.length = 0;
    useHubStageStore.getState().setNearbyStation('academy');
    expect(spy.oneShots).toEqual([]);
    useOverlayStore.getState().closeHubOverlay('hub-mail');
    useHubStageStore.getState().setNearbyStation(null);
    await Promise.resolve();
    spy.oneShots.length = 0;

    // 3) Standalone requestTeleport emits hub.holo_focus; quick-jump button that also
    //    opens a station modal or War Table emits only ui.open (zero double-chime!).
    root.clickButton(() => {
      useHubStageStore.getState().requestTeleport('academy');
    });
    await Promise.resolve();
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['hub.holo_focus']);
    useHubStageStore.getState().clearTeleport();

    spy.oneShots.length = 0;
    root.clickButton(() => {
      useHubStageStore.getState().requestTeleport('foundry');
      useHubStageStore.getState().setActiveStation('foundry');
      useOverlayStore.getState().openHubOverlay('hub-foundry', { dismissible: true });
    });
    await Promise.resolve();
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.open']);

    spy.oneShots.length = 0;
    useOverlayStore.getState().closeHubOverlay('hub-foundry');
    useHubStageStore.getState().setActiveStation(null);
    useHubStageStore.getState().clearTeleport();
    await Promise.resolve();
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.close']);

    // 4) War Table focus/exit + enterFocus/reset silence + galaxy/tactical/planet/POI/layer cues.
    const scenarioA = (metaCatalog.scenarios.list[0]?.id ??
      'frontline_td:sector_proto_01') as ContentId;
    const scenarioB = (metaCatalog.scenarios.list[1]?.id ??
      'frontline_td:sector_proto_02') as ContentId;
    spy.oneShots.length = 0;
    root.clickButton(() => {
      useHubStageStore.getState().requestTeleport('war-table');
      useHubStageStore.getState().setActiveStation('war-table');
    });
    await Promise.resolve();
    // Simulate HubOverlay passive useEffect calling enterFocus after commit: must stay silent!
    useWarTableStore.getState().enterFocus(scenarioA);
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.open']);

    spy.oneShots.length = 0;
    useWarTableStore.getState().selectPlanet(scenarioB);
    useWarTableStore.getState().setMode('tactical');
    useWarTableStore.getState().selectPoi('poi-hq');
    useWarTableStore.getState().setLayer('threat');
    useWarTableStore.getState().selectPoi(null);
    expect(spy.oneShots.map((s) => s.cue)).toEqual([
      'ui.select',
      'hub.holo_focus',
      'hub.holo_focus',
      'ui.tab',
    ]);

    // Contract start resets War Table and emits hub.unlock via cue bus (no phantom holo_focus/tab!).
    spy.oneShots.length = 0;
    root.clickButton(() => {
      useWarTableStore.getState().reset({ preserveBindings: true });
      emitUiAudioCue('hub.unlock');
    });
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['hub.unlock']);

    // Directive offer modal: opening plays ui.open; choosing directive plays hub.unlock and
    // auto-closing non-dismissible hub-directive-offer does not clobber it with ui.close.
    spy.oneShots.length = 0;
    useOverlayStore.getState().openHubOverlay('hub-directive-offer', { dismissible: false });
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.open']);
    spy.oneShots.length = 0;
    emitUiAudioCue('hub.unlock');
    useOverlayStore.getState().closeHubOverlay('hub-directive-offer');
    await Promise.resolve();
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['hub.unlock']);

    // Leaving War Table plays ui.close; Back to Title from Hub plays single ui.close.
    spy.oneShots.length = 0;
    useHubStageStore.getState().setActiveStation(null);
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.close']);

    spy.oneShots.length = 0;
    useOverlayStore.getState().openSettings(undefined, { standalone: true });
    spy.oneShots.length = 0;
    root.clickButton(() => {
      useOverlayStore.getState().closeAll(false);
      useWarTableStore.getState().reset({ preserveBindings: true });
      useHubStageStore.getState().returnToTitle();
    });
    await Promise.resolve();
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.close']);
  });

  it('emits save-slot confirm/demolish/reject cues on user slot actions while keeping persistProfile and captureMode silent', async () => {
    const spy = createSpyBackend();
    runtime = installAudioRuntime({
      db,
      client: createIdleSimClient(),
      captureMode: false,
      backend: spy.backend,
    });
    patchAudioPreference({ muted: false });
    spy.oneShots.length = 0;

    const storage = createLocalSaveStorage({ storage: createMemoryStorage() });
    let hubState: HubSlotState = {
      activeSaveId: null,
      saves: [],
      corruptedSaveIds: [],
      backupsBySaveId: {},
      profile: createFreshSlotProfile(metaCatalog, '2026-12-14T00:00:00.000Z'),
      readOnlyReason: null,
      incompatibleSaveWarning: undefined,
      needsPreMigrateBackup: false,
      storageError: null,
    };
    const bindings: HubSaveBindings = {
      getHub: () => hubState,
      commitSlot: (slot, saves) => {
        hubState = {
          ...hubState,
          activeSaveId: slot.saveId,
          saves,
          profile: slot.profile,
          readOnlyReason: slot.readOnlyReason,
          backupsBySaveId: { ...hubState.backupsBySaveId, [slot.saveId]: slot.backups },
        };
      },
      updateHub: (fn) => {
        hubState = fn(hubState);
      },
      defaultSlotName: () => 'Slot 1',
    };

    const controller = createHubSaveController(
      {
        storage,
        simDb: db,
        metaCatalog,
        captureMode: false,
        now: () => '2026-12-14T00:00:00.000Z',
      },
      bindings,
    );

    expect(await controller.createSave('Alpha')).toBeNull();
    expect(await controller.createSave('Beta')).toBeNull();
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.confirm', 'ui.confirm']);

    // Background persistProfile and requestBackups stay completely silent.
    spy.oneShots.length = 0;
    expect(await controller.persistProfile(hubState.profile)).toBeNull();
    await controller.requestBackups('slot_1');
    expect(spy.oneShots).toEqual([]);

    // switchSave, renameSave, createBackup, restoreBackup, and missing-slot error rejection.
    expect(await controller.switchSave('slot_1')).toBeNull();
    expect(await controller.renameSave('slot_1', 'Alpha Prime')).toBeNull();
    expect(await controller.createBackup('slot_1')).toBeNull();
    const backupId = hubState.backupsBySaveId['slot_1']?.[0]?.backupId ?? '';
    expect(await controller.restoreBackup('slot_1', backupId)).toBeNull();
    expect(await controller.switchSave('slot_missing')).not.toBeNull();
    expect(await controller.deleteSave('slot_2')).toBeNull();
    expect(spy.oneShots.map((s) => s.cue)).toEqual([
      'ui.confirm',
      'ui.confirm',
      'ui.confirm',
      'ui.confirm',
      'ui.reject',
      'build.demolish',
    ]);

    // captureMode: true controller never emits cues.
    spy.oneShots.length = 0;
    const captureController = createHubSaveController(
      { storage, simDb: db, metaCatalog, captureMode: true },
      bindings,
    );
    await captureController.createSave('Silent');
    expect(spy.oneShots).toEqual([]);
  });
});
