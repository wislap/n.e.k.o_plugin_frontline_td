// Pure Node unit tests for match lifecycle context-loss freezing,
// deploy-dive callback ordering, context-lost overlay preservation on match end,
// and deploy-dive / tick-0 match-end settlement (#16-A4).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  type Creator<T> = import('zustand/vanilla').StateCreator<T>;
  const createImpl = <T>(createState: Creator<T>) => {
    const api = createStore<T>()(createState);
    const useBound = (selector?: (s: T) => unknown): unknown =>
      selector !== undefined ? selector(api.getState()) : api.getState();
    return Object.assign(useBound, api);
  };
  return {
    create: (<T>(createState?: Creator<T>) =>
      createState !== undefined
        ? createImpl(createState)
        : (fn: Creator<T>) => createImpl(fn)) as unknown,
  };
});

const { useHubStageStore } = await import('../client/hub-stage-store');
const { useOverlayStore } = await import('../client/overlay-store');
const { useRuntimeStore } = await import('../client/runtime-store');
const { resetClientState } = await import('../client/session');
const { loadContent } = await import('../content/index');
const { loadMetaCatalog } = await import('../content/meta');
const { contentId, toFactionId, toTick } = await import('../core/index');
const { createPanTracker } = await import('../input/pan');
const { MatchSummaryChannel } = await import('../protocol/index');
const { installOverlayPauseBridge } = await import('../client/overlay-pause');
const { dispatchStageContextLost } = await import('../render/PersistentStage');
const { createFreshSlotProfile, isWebglContextLost } = await import('./hub-view-model');
const {
  applyMatchContextLost,
  completeMatchDeployDive,
  evaluateMatchEndSnapshot,
  isMatchEndTrackingActive,
  openMatchEndOverlayPreservingContextLost,
} = await import('./useMatchLifecycle');

import type { OverlayPauseBridge } from '../client/overlay-pause';
import type { SimClient, SnapshotPair } from '../client/sim-client';
import type { Snapshot } from '../core/index';
import type { HubSlotState } from './hub-view-model';

const simDb = loadContent();
const metaCatalog = loadMetaCatalog(simDb);
const SECTOR_PROTO = contentId('frontline_td:sector_proto_01');

function makePauseBridge() {
  const cancelAutoResume = vi.fn<() => void>();
  const pauseBridge: OverlayPauseBridge = {
    cancelAutoResume,
    onVisibilityHidden: vi.fn<() => void>(),
    onRestart: vi.fn<() => void>(),
    dispose: vi.fn<() => void>(),
  };
  return { pauseBridge, cancelAutoResume };
}

function makeClient(opts?: { readonly running?: boolean; readonly latest?: Snapshot | null }) {
  const setSpeedIndex = vi.fn<(index: number) => void>();
  const running = opts?.running ?? true;
  const latest = opts?.latest ?? null;
  const client: SimClient = {
    start: vi.fn(),
    restart: vi.fn(),
    stop: vi.fn(),
    isRunning: () => running,
    submit: vi.fn(),
    setSpeedIndex,
    togglePause: vi.fn(),
    snapshots: (): SnapshotPair => ({ previous: null, latest, receivedAt: 0, intervalMs: 0 }),
    inspect: vi.fn(),
    inspection: () => null,
    eventsSince: () => ({ events: [], cursor: 0 }),
    subscribe: () => () => undefined,
  };
  return { client, setSpeedIndex };
}

function makeEndedSnapshot(tick = 0, winner = 1): Snapshot {
  return {
    tick: toTick(tick),
    observer: toFactionId(1),
    channels: {
      [MatchSummaryChannel.id]: {
        ended: true,
        winner,
        tick: toTick(tick),
        factions: [],
      },
    },
    layers: {},
    events: [],
  } as unknown as Snapshot;
}

describe('useMatchLifecycle context-lost & match-end invariants', () => {
  beforeEach(() => {
    resetClientState();
    useOverlayStore.getState().reset();
    useHubStageStore.getState().reset();
    useRuntimeStore.getState().reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('freezes worker and never emits setSpeedIndex(1) when context is lost mid-deploy-dive even with stale stats.paused', () => {
    const { client, setSpeedIndex } = makeClient({ running: true });
    const { pauseBridge, cancelAutoResume } = makePauseBridge();
    const panTracker = createPanTracker();
    const cancelPointer = vi.fn();

    // Simulate deploy-dive active with stale stats.paused === true (from startPaused: true).
    useHubStageStore.getState().enterHub(true);
    useHubStageStore.getState().finishTitleToHub();
    useHubStageStore.getState().beginDeployDive(SECTOR_PROTO, true, 1);
    useRuntimeStore.getState().setStats({
      tick: toTick(0),
      tickRate: 0,
      speedIndex: 0,
      paused: true,
      ackedSpeedSeq: 1,
      entityCount: 0,
      systems: [],
      probes: {},
    });

    let pendingDiveAutoResume = true;
    const callOrder: string[] = [];

    // Full renderer-loss chain: ContextLossBridge -> PersistentStage -> useMatchLifecycle.
    dispatchStageContextLost({
      transitionKind: useHubStageStore.getState().transition.kind,
      onContextLost: () => {
        callOrder.push('onContextLost');
        applyMatchContextLost({
          client,
          panTracker,
          pauseBridge,
          cancelPointer,
          cancelDiveAutoResume: () => {
            pendingDiveAutoResume = false;
          },
        });
      },
      onDeployDiveComplete: () => {
        callOrder.push('onDeployDiveComplete');
        const shouldResume = pendingDiveAutoResume;
        pendingDiveAutoResume = false;
        const resumed = completeMatchDeployDive({
          client,
          shouldResume,
          isDocumentHidden: false,
        });
        expect(resumed).toBe(false);
      },
      onExitRiseComplete: () => {
        callOrder.push('onExitRiseComplete');
      },
    });

    expect(callOrder).toEqual(['onContextLost', 'onDeployDiveComplete']);
    expect(isWebglContextLost()).toBe(true);
    expect(cancelPointer).toHaveBeenCalledTimes(1);
    expect(cancelAutoResume).toHaveBeenCalledTimes(1);
    expect(useHubStageStore.getState().screen).toBe('match');
    expect(useHubStageStore.getState().transition.kind).toBe('idle');
    expect(useOverlayStore.getState().topOverlay()?.id).toBe('context-lost');

    expect(setSpeedIndex.mock.calls).toEqual([[0]]);
  });

  it('blocks setSpeedIndex(1) in completeMatchDeployDive when context is lost or auto-resume was cancelled, and resumes normally otherwise', () => {
    const { client, setSpeedIndex } = makeClient({ running: true });

    // Case 1: context already lost via single overlay truth even if shouldResume flag was true.
    useOverlayStore.getState().openContextLost();
    expect(
      completeMatchDeployDive({
        client,
        shouldResume: true,
        isDocumentHidden: false,
      }),
    ).toBe(false);
    expect(setSpeedIndex).not.toHaveBeenCalled();

    // Case 2: auto-resume cancelled (shouldResume === false).
    useOverlayStore.getState().closeContextLost();
    expect(
      completeMatchDeployDive({
        client,
        shouldResume: false,
        isDocumentHidden: false,
      }),
    ).toBe(false);
    expect(setSpeedIndex).not.toHaveBeenCalled();

    // Case 3: healthy landing resumes worker at 1x.
    expect(
      completeMatchDeployDive({
        client,
        shouldResume: true,
        isDocumentHidden: false,
      }),
    ).toBe(true);
    expect(setSpeedIndex).toHaveBeenCalledWith(1);
  });

  it.each([false, true])(
    'freezes once without stats and never resumes on recovery (menu open: %s)',
    (menu) => {
      const { client, setSpeedIndex } = makeClient();
      const panTracker = createPanTracker();
      const pauseBridge = installOverlayPauseBridge({ client, panTracker });
      try {
        const overlays = useOverlayStore.getState();
        if (menu) {
          overlays.openPause();
          setSpeedIndex.mockClear();
        }
        applyMatchContextLost({ client, panTracker, pauseBridge, cancelDiveAutoResume: vi.fn() });
        overlays.closeContextLost();
        if (menu) {
          overlays.consumeEscape();
        }
        expect(setSpeedIndex.mock.calls).toEqual([[0]]);
      } finally {
        pauseBridge.dispose();
      }
    },
  );

  it('skips stopped clients and dispatches onContextLost before onExitRiseComplete during exit-rise', () => {
    const { client: stoppedClient, setSpeedIndex } = makeClient({ running: false });
    applyMatchContextLost({
      client: stoppedClient,
      panTracker: createPanTracker(),
      pauseBridge: makePauseBridge().pauseBridge,
      cancelDiveAutoResume: vi.fn(),
    });
    expect(setSpeedIndex).not.toHaveBeenCalled();

    const order: string[] = [];
    dispatchStageContextLost({
      transitionKind: 'exit-rise',
      onContextLost: () => order.push('onContextLost'),
      onDeployDiveComplete: () => order.push('onDeployDiveComplete'),
      onExitRiseComplete: () => order.push('onExitRiseComplete'),
    });
    expect(order).toEqual(['onContextLost', 'onExitRiseComplete']);
  });

  it('preserves non-dismissible context-lost overlay on top during match-end settlement and reveals end-screen after restore', () => {
    const overlay = useOverlayStore.getState();
    overlay.openPause();
    overlay.openContextLost();
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual(['pause', 'context-lost']);

    openMatchEndOverlayPreservingContextLost();

    // Dismissible 'pause' is closed; 'context-lost' survives on top of 'end-screen'.
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual([
      'end-screen',
      'context-lost',
    ]);
    expect(useOverlayStore.getState().topOverlay()?.id).toBe('context-lost');

    // Once GPU context restores, end-screen is cleanly revealed on top.
    useOverlayStore.getState().closeContextLost();
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual(['end-screen']);
    expect(useOverlayStore.getState().topOverlay()?.id).toBe('end-screen');
  });

  it('settles tick-0 / deploy-dive match ends (#16-A4) without double-settling on landing and ignores hub/exit-rise', () => {
    const profile = createFreshSlotProfile(metaCatalog, '2026-12-07T00:00:00Z');
    const hubState: HubSlotState = {
      activeSaveId: 'save-1',
      saves: [],
      corruptedSaveIds: [],
      backupsBySaveId: {},
      profile,
      needsPreMigrateBackup: false,
      readOnlyReason: null,
      storageError: null,
    };
    const endedSnap = makeEndedSnapshot(0, 1);
    const { client } = makeClient({ running: true, latest: endedSnap });
    const { pauseBridge } = makePauseBridge();
    const panTracker = createPanTracker();

    // Hub idle & exit-rise must NOT trigger settlement.
    useHubStageStore.getState().enterHub(true);
    useHubStageStore.getState().finishTitleToHub();
    expect(isMatchEndTrackingActive()).toBe(false);

    let wasEnded = false;
    let settledMatchKey = -1;
    let pendingDiveAutoResume = true;
    const onSettled = vi.fn();

    const runEval = (): boolean =>
      evaluateMatchEndSnapshot({
        client,
        metaCatalog,
        panTracker,
        pauseBridge,
        captureMode: false,
        getMatchKey: () => 1,
        getScenarioId: () => SECTOR_PROTO,
        getHubState: () => hubState,
        getWasEnded: () => wasEnded,
        setWasEnded: (v) => {
          wasEnded = v;
        },
        getSettledMatchKey: () => settledMatchKey,
        setSettledMatchKey: (k) => {
          settledMatchKey = k;
        },
        cancelDiveAutoResume: () => {
          pendingDiveAutoResume = false;
        },
        onSettled,
      });

    expect(runEval()).toBe(false);
    expect(onSettled).not.toHaveBeenCalled();

    // Enter deploy-dive with context-lost already active -> tick-0 end MUST settle
    // and preserve 'context-lost' on top of 'end-screen'.
    useOverlayStore.getState().openContextLost();
    useHubStageStore.getState().beginDeployDive(SECTOR_PROTO, true, 1);
    expect(isMatchEndTrackingActive()).toBe(true);
    expect(runEval()).toBe(true);

    expect(wasEnded).toBe(true);
    expect(pendingDiveAutoResume).toBe(false);
    expect(settledMatchKey).toBe(1);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual([
      'end-screen',
      'context-lost',
    ]);

    // Landing on match idle must NOT double-settle.
    useHubStageStore.getState().finishDeployDive();
    expect(runEval()).toBe(false);
    expect(onSettled).toHaveBeenCalledTimes(1);

    // Exiting to Hub (exit-rise) disables tracking.
    useHubStageStore.getState().beginExitRise(true);
    expect(isMatchEndTrackingActive()).toBe(false);
  });
});
