// App audio runtime, delegated DOM router, and Match tactical bridge tests (ADR 0085).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AudioBackend, OneShotRequest } from '../audio/index';
import { useCameraStore } from '../client/camera-store';
import { useHubStageStore } from '../client/hub-stage-store';
import { useInspectorStore } from '../client/inspector-store';
import { useInteractionStore } from '../client/interaction-store';
import { useOverlayStore } from '../client/overlay-store';
import { usePauseCommandStore } from '../client/pause-command-store';
import { usePausePlanStore } from '../client/pause-plan-store';
import {
  applyBootstrapPreferences,
  patchAudioPreference,
  patchGraphicsPreference,
  subscribeAudioPreferences,
} from '../client/preferences';
import { useRoadToolStore } from '../client/road-tool-store';
import { useRuntimeStore } from '../client/runtime-store';
import { useSelectionStore } from '../client/selection-store';
import { resetClientState } from '../client/session';
import type { SimClient, SnapshotPair } from '../client/sim-client';
import { useUiStore } from '../client/ui-store';
import { loadContent } from '../content/index';
import {
  COMMAND_REJECTED,
  toFactionId,
  toTick,
  type Snapshot,
  type SnapshotEventEntry,
} from '../core/index';
import { CapturePointsChannel } from '../features/capture/protocol';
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
  SquadsChannel,
  SquadsCreate,
  SquadsDisband,
  SquadsOrder,
  SquadsSetStrength,
} from '../features/squads/protocol';
import { playerSquadTag } from '../features/squads/ui/index';
import { DenseUnitsChannel } from '../features/units/protocol';
import { VISION_STATE_LAYER_ID } from '../features/vision/protocol';
import { AssaultEnded } from '../modes/assault/protocol';
import { MatchSummaryChannel } from '../protocol/index';
import { useToastStore } from '../ui/toast-store';
import { installAudioRuntime, type AudioRuntimeHandle } from './audio-runtime';
import { createIntentRouter } from './dispatch';
import { pruneSelectionFromSnapshot } from './selection-pruning';

const db = loadContent();
type LoopReq = Parameters<AudioBackend['setLoop']>[0];

function createSpyBackend() {
  const oneShots: OneShotRequest[] = [];
  const loops: LoopReq[] = [];
  const ensureReady = vi.fn(() => true);
  const setSuspended = vi.fn();
  const setBusGains = vi.fn();
  const backend: AudioBackend = {
    ensureReady,
    setSuspended,
    setBusGains,
    playOneShot: (req) => {
      oneShots.push(req);
    },
    setLoop: (req) => {
      loops.push(req);
    },
    dispose: vi.fn(),
  };
  return { backend, oneShots, loops, ensureReady, setSuspended, setBusGains };
}

function createFakeSimClient() {
  let latest: Snapshot | null = null;
  let seq = 0;
  const eventLog: { seq: number; type: string; payload: SnapshotEventEntry['payload'] }[] = [];
  const listeners = new Set<() => void>();
  const submitSpy = vi.fn();
  const client: SimClient = {
    start: vi.fn(),
    restart: vi.fn(),
    stop: vi.fn(),
    isRunning: () => latest !== null,
    submit: submitSpy,
    setSpeedIndex: vi.fn(),
    togglePause: vi.fn(),
    snapshots: (): SnapshotPair => ({ previous: null, latest, receivedAt: 0, intervalMs: 0 }),
    inspect: vi.fn(),
    inspection: () => null,
    eventsSince: (cursor) => {
      if (cursor >= seq || eventLog.length === 0) return { events: [], cursor: seq };
      const idx = eventLog.findIndex((e) => e.seq > cursor);
      return { events: idx === -1 ? [] : eventLog.slice(idx), cursor: seq };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    client,
    submitSpy,
    resetEventLogWithoutNullSnapshot() {
      seq = 0;
      eventLog.length = 0;
    },
    pushSnapshot(
      tick: number,
      events: readonly SnapshotEventEntry[] = [],
      extra?: { readonly channels?: Snapshot['channels']; readonly layers?: Snapshot['layers'] },
    ) {
      latest = {
        tick: toTick(tick),
        observer: toFactionId(1),
        channels: extra?.channels ?? {},
        events: [...events],
        layers: extra?.layers ?? {},
        changedLayers: Object.keys(extra?.layers ?? {}),
      };
      for (const ev of events)
        eventLog.push({ seq: (seq += 1), type: ev.type, payload: ev.payload });
      for (const listener of [...listeners]) listener();
    },
  };
}

function createFakeEventTarget() {
  const captureListeners = new Map<string, Set<(ev: Event) => void>>();
  const bubbleListeners = new Map<string, Set<(ev: Event) => void>>();
  const bucketFor = (capture?: boolean | AddEventListenerOptions) =>
    capture === true || (typeof capture === 'object' && capture.capture === true)
      ? captureListeners
      : bubbleListeners;
  return {
    addEventListener(
      type: string,
      fn: EventListenerOrEventListenerObject,
      opts?: boolean | AddEventListenerOptions,
    ) {
      if (typeof fn !== 'function') return;
      const map = bucketFor(opts);
      const set = map.get(type) ?? new Set<(ev: Event) => void>();
      map.set(type, set);
      set.add(fn);
    },
    removeEventListener(
      type: string,
      fn: EventListenerOrEventListenerObject,
      opts?: boolean | AddEventListenerOptions,
    ) {
      if (typeof fn === 'function') bucketFor(opts).get(type)?.delete(fn);
    },
    emit(type: string, event: unknown, onReactBubble?: () => void) {
      for (const fn of [...(captureListeners.get(type) ?? [])]) fn(event as Event);
      onReactBubble?.();
      for (const fn of [...(bubbleListeners.get(type) ?? [])]) fn(event as Event);
    },
  };
}

function makeFakeControl(init: {
  readonly role?: 'switch' | 'tab' | 'radio';
  readonly ariaChecked?: string;
  readonly ariaSelected?: string;
  readonly dataAudio?: string;
  readonly disabled?: boolean;
  readonly mutedAncestor?: boolean;
}) {
  const attrs = new Map<string, string>();
  if (init.role !== undefined) attrs.set('role', init.role);
  if (init.ariaChecked !== undefined) attrs.set('aria-checked', init.ariaChecked);
  if (init.ariaSelected !== undefined) attrs.set('aria-selected', init.ariaSelected);
  if (init.dataAudio !== undefined) attrs.set('data-audio', init.dataAudio);
  const control = {
    disabled: init.disabled ?? false,
    setAttr: (name: string, value: string) => {
      attrs.set(name, value);
    },
    getAttribute: (name: string) => attrs.get(name) ?? null,
    closest: (sel: string) => {
      if (sel === '[data-audio="none"]') return init.mutedAncestor === true ? {} : null;
      return sel.includes('button') ||
        (init.role !== undefined && sel.includes(`[role="${init.role}"]`))
        ? control
        : null;
    },
  };
  return control;
}

function setRunningStats(tick: number, paused = false, speedIndex = paused ? 0 : 1): void {
  useRuntimeStore.getState().setStats({
    tick: toTick(tick),
    tickRate: paused ? 0 : 20,
    speedIndex,
    paused,
    entityCount: 1,
    systems: [],
    probes: {},
  });
}

describe('installAudioRuntime & match tactical bridge', () => {
  let runtime: AudioRuntimeHandle | null = null;
  let fakeNow = 1000;
  let nowStep = 500;

  beforeEach(() => {
    fakeNow = 1000;
    nowStep = 500;
    vi.spyOn(performance, 'now').mockImplementation(() => (fakeNow += nowStep));
    resetClientState();
    useHubStageStore.getState().returnToTitle();
    useOverlayStore.getState().reset({ clearInterceptors: true });
    useRuntimeStore.getState().reset();
    usePausePlanStore.getState().reset();
    usePauseCommandStore.getState().reset();
    useRoadToolStore.getState().reset();
    applyBootstrapPreferences(null, { writePrefs: () => Promise.resolve() });
  });

  afterEach(() => {
    runtime?.dispose();
    runtime = null;
    vi.restoreAllMocks();
  });

  it('stays silent while muted by default, isolates graphics prefs, unlocks + chimes on unmute, and routes delegated DOM controls', () => {
    const spy = createSpyBackend();
    const fakeSim = createFakeSimClient();
    const doc = {
      visibilityState: 'visible' as DocumentVisibilityState,
      activeElement: null as unknown,
      ...createFakeEventTarget(),
    };
    const root = createFakeEventTarget();
    runtime = installAudioRuntime({
      db,
      client: fakeSim.client,
      captureMode: false,
      backend: spy.backend,
      doc,
      rootElement: root,
    });

    expect(runtime.director.isSilenced()).toBe(true);
    expect(spy.setSuspended).toHaveBeenCalledWith(true);

    const audioPrefNotify = vi.fn();
    const unsubAudio = subscribeAudioPreferences(audioPrefNotify);
    patchGraphicsPreference({ grassDensity: 0.5 });
    expect(audioPrefNotify).not.toHaveBeenCalled();
    unsubAudio();

    root.emit('pointerdown', {});
    useHubStageStore.getState().beginDeployDive('frontline_td:sector_proto_01' as never, false);
    expect(spy.ensureReady).not.toHaveBeenCalled();
    expect(spy.oneShots).toHaveLength(0);

    patchAudioPreference({ muted: false });
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.confirm']);

    spy.oneShots.length = 0;
    const sw = makeFakeControl({ role: 'switch', ariaChecked: 'false' });
    root.emit('click', { target: sw }, () => {
      sw.setAttr('aria-checked', 'true');
    });
    root.emit('click', { target: sw }, () => {
      sw.setAttr('aria-checked', 'false');
    });
    const muteSw = makeFakeControl({ role: 'switch', ariaChecked: 'false', mutedAncestor: true });
    root.emit('click', { target: muteSw }, () => {
      patchAudioPreference({ muted: true });
    });
    root.emit('click', { target: muteSw }, () => {
      patchAudioPreference({ muted: false });
    });
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.toggle_on', 'ui.toggle_off', 'ui.confirm']);

    spy.oneShots.length = 0;
    root.emit('click', { target: makeFakeControl({ role: 'tab', ariaSelected: 'true' }) });
    const tab = makeFakeControl({ role: 'tab', ariaSelected: 'false' });
    root.emit('click', { target: tab }, () => {
      tab.setAttr('aria-selected', 'true');
    });
    const radioA = makeFakeControl({ role: 'radio', ariaChecked: 'true' });
    const radioB = makeFakeControl({ role: 'radio', ariaChecked: 'false' });
    doc.activeElement = radioA;
    root.emit('keydown', { key: 'Home', target: radioA, defaultPrevented: true });
    root.emit('keydown', { key: 'ArrowRight', target: radioA, defaultPrevented: true }, () => {
      doc.activeElement = radioB;
    });
    root.emit('click', { target: makeFakeControl({ dataAudio: 'confirm' }) });
    root.emit('click', { target: makeFakeControl({ disabled: true }) });
    root.emit('click', { target: makeFakeControl({}) });
    const slider = { tagName: 'INPUT', type: 'range', value: '0.4', disabled: false };
    root.emit('input', { target: slider });
    root.emit('input', { target: slider });
    slider.value = '0.5';
    root.emit('input', { target: slider });
    expect(spy.oneShots.map((s) => s.cue)).toEqual([
      'ui.tab',
      'ui.tab',
      'ui.confirm',
      'ui.click',
      'ui.tick',
      'ui.tick',
    ]);
  });

  it('routes primary modes, camera lock/mode/reset, squad double-tap center, pause/settings/speed, HUD toggles, and reset silence', async () => {
    const spy = createSpyBackend();
    const fakeSim = createFakeSimClient();
    const doc = {
      visibilityState: 'visible' as DocumentVisibilityState,
      ...createFakeEventTarget(),
    };
    const root = createFakeEventTarget();
    runtime = installAudioRuntime({
      db,
      client: fakeSim.client,
      captureMode: false,
      backend: spy.backend,
      doc,
      rootElement: root,
    });
    const router = createIntentRouter({ client: fakeSim.client, db });
    patchAudioPreference({ muted: false });
    const btn = { target: makeFakeControl({}) };
    spy.oneShots.length = 0;

    root.emit('click', btn, () => {
      useHubStageStore.getState().beginDeployDive('frontline_td:sector_proto_01' as never, false);
    });
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['stage.deploy_dive']);

    runtime.setActiveMatch({ mapWidth: 8, isHostile: (a, b) => b !== 0 && a !== b });
    fakeSim.pushSnapshot(0, [], {
      channels: {
        [SquadsChannel.id]: {
          squads: [
            {
              id: 1,
              faction: 1,
              tag: playerSquadTag(1),
              members: [101],
              memberCount: 1,
              strength: 4,
              order: { kind: 'idle', x: 4, y: 4, radius: 3 },
              phase: 'idle',
              centroid: { x: 6, y: 6 },
            },
          ],
        },
      },
    });
    setRunningStats(0, true, 0);
    useHubStageStore.getState().finishDeployDive();
    setRunningStats(1, false, 1);
    useCameraStore.getState().setCenter({ x: 4, y: 4 });
    spy.oneShots.length = 0;

    router.dispatch({ kind: 'mode.select', mode: 'build' });
    router.dispatch({ kind: 'mode.select', mode: 'command' });
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.mode_switch', 'ui.mode_switch']);
    await Promise.resolve();

    spy.oneShots.length = 0;
    root.emit('click', btn, () => {
      router.dispatch({ kind: 'camera.toggle_mode' });
    });
    router.dispatch({ kind: 'camera.toggle_lock' });
    router.dispatch({ kind: 'camera.toggle_lock' });
    router.dispatch({ kind: 'camera.reset_orientation' });
    expect(spy.oneShots.map((s) => s.cue)).toEqual([
      'ui.tab',
      'ui.toggle_on',
      'ui.toggle_off',
      'ui.tab',
    ]);

    spy.oneShots.length = 0;
    nowStep = 80;
    router.dispatch({ kind: 'squad.digit', digit: 1, ctrl: false });
    router.dispatch({ kind: 'squad.digit', digit: 1, ctrl: false });
    nowStep = 500;
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.select', 'hub.holo_focus']);

    spy.oneShots.length = 0;
    useUiStore.getState().toggleLogisticsOverlay();
    useUiStore.getState().toggleLogisticsOverlay();
    useUiStore.getState().toggleKeymapHelp();
    useUiStore.getState().toggleMinimap();
    useUiStore.getState().toggleDebugPanel();
    expect(spy.oneShots.map((s) => s.cue)).toEqual([
      'ui.toggle_on',
      'ui.toggle_off',
      'ui.toggle_on',
      'ui.toggle_off',
      'ui.toggle_on',
    ]);

    spy.oneShots.length = 0;
    useOverlayStore.getState().openPause();
    setRunningStats(2, true, 0);
    useOverlayStore.getState().openSettings('general');
    useOverlayStore.getState().setSettingsTab('audio');
    useOverlayStore.getState().popDismissible();
    await Promise.resolve();
    useOverlayStore.getState().popDismissible();
    setRunningStats(2, false, 1);
    await Promise.resolve();
    expect(spy.oneShots.map((s) => s.cue)).toEqual([
      'ui.open',
      'ui.open',
      'ui.tab',
      'ui.close',
      'ui.close',
    ]);

    spy.oneShots.length = 0;
    setRunningStats(3, true, 0);
    setRunningStats(3, false, 1);
    setRunningStats(4, false, 2);
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.pause', 'ui.resume', 'ui.tab']);

    setRunningStats(5, true, 0);
    useOverlayStore.getState().openPause();
    spy.oneShots.length = 0;
    resetClientState();
    await Promise.resolve();
    expect(spy.oneShots).toEqual([]);

    useHubStageStore.getState().beginExitRise(false);
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['stage.exit_rise']);
    doc.visibilityState = 'hidden';
    doc.emit('visibilitychange', {});
    expect(runtime.director.isSilenced()).toBe(true);
  });

  it('routes live & paused orders, squads, blueprints, 2-step demolish, road painting, selection/inspector, and rejections', async () => {
    const spy = createSpyBackend();
    const fakeSim = createFakeSimClient();
    const unsubPrune = fakeSim.client.subscribe(() => {
      pruneSelectionFromSnapshot(fakeSim.client.snapshots().latest);
    });

    try {
      runtime = installAudioRuntime({
        db,
        client: fakeSim.client,
        captureMode: false,
        backend: spy.backend,
      });
      patchAudioPreference({ muted: false });
      useHubStageStore.getState().beginDeployDive('frontline_td:sector_proto_01' as never, true);
      useHubStageStore.getState().finishDeployDive();
      runtime.setActiveMatch({ mapWidth: 8, isHostile: (a, b) => b !== 0 && a !== b });
      fakeSim.pushSnapshot(1);
      setRunningStats(1, false, 1);
      spy.oneShots.length = 0;

      fakeSim.client.submit({ type: MoveCommand.type, payload: { units: [101], x: 3, y: 3 } });
      await Promise.resolve();
      fakeSim.client.submit({ type: MoveCommand.type, payload: { units: [102], x: 5, y: 5 } });
      fakeSim.client.submit({
        type: SquadsOrder.type,
        payload: { squad: 1, kind: 'guard', x: 5, y: 5 },
      });
      await Promise.resolve();
      fakeSim.client.submit({ type: SquadsCreate.type, payload: { units: [101, 102] } });
      fakeSim.client.submit({ type: SquadsSetStrength.type, payload: { squad: 1, strength: 6 } });
      fakeSim.client.submit({
        type: SetPrioritiesCommand.type,
        payload: { order: ['production', 'construction'] },
      });
      fakeSim.client.submit({ type: SquadsDisband.type, payload: { squad: 1 } });
      expect(spy.oneShots.map((s) => s.cue)).toEqual([
        'order.move',
        'order.guard',
        'squad.form',
        'ui.tab',
        'ui.tab',
        'ui.close',
      ]);

      useInteractionStore.getState().setMode('build');
      useInteractionStore.getState().enterPlace('frontline_td:power_node');
      useInteractionStore.getState().setGhost({ x: 2, y: 2, code: 'ok' });
      spy.oneShots.length = 0;
      fakeSim.client.submit({
        type: PlaceCommand.type,
        payload: { kind: 'frontline_td:power_node', x: 2, y: 2, blueprint: true },
      });
      fakeSim.client.submit({
        type: PlaceCommand.type,
        payload: { kind: 'frontline_td:power_node', x: 3, y: 3, blueprint: false },
      });
      useInteractionStore.getState().exitTool();
      await Promise.resolve();
      expect(spy.oneShots.map((s) => s.cue)).toEqual(['build.blueprint', 'ui.draft_place']);

      spy.oneShots.length = 0;
      fakeSim.client.submit({ type: ActivateCommand.type, payload: { blueprints: [11] } });
      fakeSim.client.submit({ type: DeactivateCommand.type, payload: { blueprints: [11] } });
      useInteractionStore.getState().armDemolishConfirm([11], fakeNow);
      useInteractionStore.getState().clearDemolishConfirm();
      await Promise.resolve();
      useInteractionStore.getState().armDemolishConfirm([11], fakeNow);
      fakeSim.client.submit({ type: CancelCommand.type, payload: { targets: [11] } });
      useInteractionStore.getState().clearDemolishConfirm();
      await Promise.resolve();
      expect(spy.oneShots.map((s) => s.cue)).toEqual([
        'build.blueprint',
        'ui.toggle_off',
        'build.demolish_arm',
        'ui.close',
        'build.demolish_arm',
        'build.demolish',
      ]);

      useInteractionStore.getState().enterRoad();
      spy.oneShots.length = 0;
      useRoadToolStore.getState().toggleRoadLink({ a: 1, b: 2 });
      useRoadToolStore.getState().toggleRoadLink({ a: 2, b: 3 });
      useRoadToolStore.getState().toggleRoadLink({ a: 2, b: 3 });
      fakeSim.client.submit({
        type: UpgradeLinksCommand.type,
        payload: { links: [{ a: 1, b: 2 }], level: 1 },
      });
      useRoadToolStore.getState().setRoadSel([]);
      expect(spy.oneShots.map((s) => s.cue)).toEqual([
        'build.blueprint',
        'build.blueprint',
        'ui.undo',
        'ui.confirm',
      ]);

      setRunningStats(5, true, 0);
      useInteractionStore.getState().setMode('build');
      spy.oneShots.length = 0;
      usePausePlanStore.getState().addPlacement({
        kindId: 'power_node',
        x: 2,
        y: 2,
        w: 2,
        h: 2,
        blueprint: false,
        activate: false,
        queuedAtTick: 5,
      });
      usePausePlanStore.getState().addPlacement({
        kindId: 'power_node',
        x: 5,
        y: 5,
        w: 2,
        h: 2,
        blueprint: true,
        activate: true,
        queuedAtTick: 5,
      });
      usePausePlanStore.getState().toggleCancel(42);
      usePausePlanStore.getState().toggleCancel(42);
      usePausePlanStore.getState().toggleDeactivate(43);
      usePauseCommandStore.getState().queueOrders({
        snapshot: fakeSim.client.snapshots().latest,
        squads: [1],
        plainUnits: [],
        x: 4,
        y: 4,
        guard: true,
        append: false,
        tick: 5,
      });
      usePauseCommandStore.getState().queueOrders({
        snapshot: fakeSim.client.snapshots().latest,
        squads: [],
        plainUnits: [101],
        x: 6,
        y: 6,
        guard: false,
        append: false,
        tick: 5,
      });
      usePauseCommandStore.getState().undo();
      expect(spy.oneShots.map((s) => s.cue)).toEqual([
        'ui.draft_place',
        'build.blueprint',
        'build.demolish',
        'ui.undo',
        'ui.toggle_off',
        'order.guard',
        'order.move',
        'ui.undo',
      ]);

      setRunningStats(6, false, 1);
      useInteractionStore.getState().setMode('command');
      spy.oneShots.length = 0;
      useSelectionStore.getState().setSelection(new Set([101, 102]), false);
      useInspectorStore.getState().pin({ kind: 'multi_own', count: 2 });
      expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.select']);

      spy.oneShots.length = 0;
      fakeSim.pushSnapshot(7, [], {
        channels: {
          [DenseUnitsChannel.id]: {
            handles: new Float64Array([101]),
            x: new Float32Array([4]),
            y: new Float32Array([4]),
            kind: new Uint16Array([0]),
            faction: new Uint16Array([1]),
            moving: new Uint8Array([0]),
            hpBp: new Uint16Array([10000]),
            energyBp: new Uint16Array([0xffff]),
          },
        },
      });
      useSelectionStore.getState().clear();
      useInspectorStore.getState().unpin();
      await Promise.resolve();
      expect(spy.oneShots).toEqual([]);

      useInspectorStore.getState().pin({ kind: 'hostile_unit', handle: 900 });
      useInspectorStore.getState().unpin();
      await Promise.resolve();
      useToastStore.getState().push('danger', 'Locked', 'rejected-locked');
      expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.select', 'ui.close', 'ui.reject']);

      // Selecting another entity while demolishConfirm is armed emits only ui.select (no ui.close).
      useSelectionStore.getState().setSelection(new Set([10]), false);
      useInteractionStore.getState().armDemolishConfirm([10], 1000);
      spy.oneShots.length = 0;
      useSelectionStore.getState().setSelection(new Set([20]), false);
      await Promise.resolve();
      expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.select']);

      runtime.dispose();
      expect(Object.getOwnPropertyDescriptor(fakeSim.client, 'submit')?.value).toBe(
        fakeSim.submitSpy,
      );
    } finally {
      unsubPrune();
    }
  });

  it('plays match outcome cues, clears contested capture loop on EndScreen, and resets eventCursor on tick rollback', () => {
    const spy = createSpyBackend();
    const fakeSim = createFakeSimClient();
    runtime = installAudioRuntime({
      db,
      client: fakeSim.client,
      captureMode: false,
      backend: spy.backend,
    });

    patchAudioPreference({ muted: false });
    useHubStageStore.getState().beginDeployDive('frontline_td:sector_proto_01' as never, true);
    useHubStageStore.getState().finishDeployDive();
    runtime.setActiveMatch({ mapWidth: 8, isHostile: (a, b) => b !== 0 && a !== b });
    useCameraStore.getState().setCenter({ x: 4, y: 4 });
    setRunningStats(20, false);
    spy.oneShots.length = 0;

    const visibleLayer = new Uint8Array(64).fill(2);
    const contestedPoints = {
      handles: new Float64Array([101]),
      x: new Float32Array([4]),
      y: new Float32Array([4]),
      radius: new Float32Array([3]),
      owner: new Uint16Array([1]),
      progressBp: new Uint16Array([5000]),
      leader: new Uint16Array([0]),
      contested: new Uint8Array([1]),
    };

    fakeSim.pushSnapshot(20, [], {
      channels: { [CapturePointsChannel.id]: contestedPoints },
      layers: { [`${VISION_STATE_LAYER_ID}#1`]: visibleLayer },
    });
    expect(spy.loops.at(-1)?.gain).toBeGreaterThan(0);

    fakeSim.pushSnapshot(21, [{ type: AssaultEnded.type, payload: { winner: 1, tick: 21 } }], {
      channels: {
        [CapturePointsChannel.id]: contestedPoints,
        [MatchSummaryChannel.id]: { ended: true, winner: 1, tick: toTick(21), factions: [] },
      },
      layers: { [`${VISION_STATE_LAYER_ID}#1`]: visibleLayer },
    });
    expect(spy.oneShots.map((s) => s.cue)).toContain('match.victory');
    expect(spy.loops.at(-1)).toEqual({ loop: 'loop.capture_contested', gain: 0, pan: 0 });
    expect(spy.setBusGains).toHaveBeenLastCalledWith(expect.objectContaining({ loop: 0 }));

    spy.oneShots.length = 0;
    fakeSim.resetEventLogWithoutNullSnapshot();
    fakeSim.pushSnapshot(0, [
      {
        type: COMMAND_REJECTED.type,
        payload: { type: 'frontline_td:place', issuer: 1, reason: 'occupied' },
      },
    ]);
    expect(spy.oneShots.map((s) => s.cue)).toEqual(['ui.reject']);

    spy.oneShots.length = 0;
    fakeSim.pushSnapshot(1, [{ type: AssaultEnded.type, payload: { winner: 2, tick: 1 } }], {
      channels: {
        [MatchSummaryChannel.id]: { ended: true, winner: 2, tick: toTick(1), factions: [] },
      },
    });
    expect(spy.oneShots.map((s) => s.cue)).toContain('match.defeat');

    fakeSim.resetEventLogWithoutNullSnapshot();
    fakeSim.pushSnapshot(0);
    spy.oneShots.length = 0;
    fakeSim.pushSnapshot(2, [{ type: AssaultEnded.type, payload: { winner: -1, tick: 2 } }], {
      channels: {
        [MatchSummaryChannel.id]: { ended: true, winner: -1, tick: toTick(2), factions: [] },
      },
    });
    expect(spy.oneShots.map((s) => s.cue)).toContain('match.draw');
  });
});
