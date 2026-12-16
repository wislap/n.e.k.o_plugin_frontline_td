// Stage & Orbital Hub audio bridge (ADR 0085): routes 3-tier stage transitions,
// station proximity & teleport focus, non-modal War Table open/close, and
// War Table galaxy/tactical hologram interactions without modal double-chimes.
import type { AudioCueId, AudioDirector } from '../audio/index';
import { useHubStageStore } from '../client/hub-stage-store';
import { useOverlayStore } from '../client/overlay-store';
import { useWarTableStore } from '../client/war-table-store';

// Runtime callbacks consumed by the Stage & Orbital Hub audio bridge.
export interface AudioHubBridgeContext {
  readonly director: AudioDirector;
  readonly computeInMatch: () => boolean;
  readonly isResettingSession: () => boolean;
  readonly playDedicatedUi: (cue: AudioCueId) => void;
  readonly playDedicatedStageSfx: (
    cue: 'stage.title_enter' | 'stage.deploy_dive' | 'stage.exit_rise',
  ) => void;
  readonly scheduleDeferredUi: (cue: AudioCueId, canStillPlay?: () => boolean) => void;
}

// Subscribes Stage (`useHubStageStore`) and War Table (`useWarTableStore`) semantic audio cues.
export function installAudioHubBridge(ctx: AudioHubBridgeContext): () => void {
  const stage0 = useHubStageStore.getState();
  let prevScreen = stage0.screen;
  let prevTransitionKind = stage0.transition.kind;
  let prevActiveStation = stage0.activeStation;
  let prevNearbyStation = stage0.nearbyStation;
  let prevTeleportTarget = stage0.teleportTarget;
  let warTableEnteredThisTurn = false;

  const unsubStage = useHubStageStore.subscribe((state) => {
    const kind = state.transition.kind;
    const prevScr = prevScreen;
    const prevTrans = prevTransitionKind;
    const prevActive = prevActiveStation;
    const prevNearby = prevNearbyStation;
    const prevTeleport = prevTeleportTarget;

    prevScreen = state.screen;
    prevTransitionKind = kind;
    prevActiveStation = state.activeStation;
    prevNearbyStation = state.nearbyStation;
    prevTeleportTarget = state.teleportTarget;

    if (kind !== prevTrans) {
      if (kind === 'title-to-hub') ctx.playDedicatedStageSfx('stage.title_enter');
      else if (kind === 'deploy-dive') ctx.playDedicatedStageSfx('stage.deploy_dive');
      else if (kind === 'exit-rise') ctx.playDedicatedStageSfx('stage.exit_rise');
    } else if (!ctx.isResettingSession()) {
      if (prevScr === 'hub' && state.screen === 'title' && kind === 'idle') {
        ctx.playDedicatedUi('ui.close');
      } else if (state.screen === 'hub' && kind === 'idle') {
        if (prevActive !== 'war-table' && state.activeStation === 'war-table') {
          if (!warTableEnteredThisTurn) {
            warTableEnteredThisTurn = true;
            queueMicrotask(() => {
              warTableEnteredThisTurn = false;
            });
          }
          ctx.playDedicatedUi('ui.open');
        } else if (prevActive === 'war-table' && state.activeStation === null) {
          ctx.playDedicatedUi('ui.close');
        } else if (prevTeleport === null && state.teleportTarget !== null) {
          // Deferred by one microtask so quick-jump station buttons that immediately
          // open a modal or focus War Table in the same turn play only 'ui.open'.
          ctx.scheduleDeferredUi('hub.holo_focus');
        } else if (
          prevNearby === null &&
          state.nearbyStation !== null &&
          state.activeStation === null &&
          !useOverlayStore.getState().hasInputBlocker()
        ) {
          ctx.playDedicatedUi('hub.proximity');
        }
      }
    }
    ctx.director.updateState({ inMatch: ctx.computeInMatch() });
  });

  // Guard War Table lifecycle syncs (`enterFocus` from HubOverlay useEffect and `reset`
  // on contract start/abandon/slot commit) so only direct user War Table interactions chime.
  let warTableLifecycleDepth = 0;
  const wt0 = useWarTableStore.getState();
  const origEnterFocus = wt0.enterFocus.bind(wt0);
  const origReset = wt0.reset.bind(wt0);
  const wrappedEnterFocus: typeof wt0.enterFocus = (selectedScenarioId) => {
    warTableLifecycleDepth += 1;
    try {
      origEnterFocus(selectedScenarioId);
    } finally {
      warTableLifecycleDepth -= 1;
    }
  };
  const wrappedReset: typeof wt0.reset = (opts) => {
    warTableLifecycleDepth += 1;
    try {
      origReset(opts);
    } finally {
      warTableLifecycleDepth -= 1;
    }
  };
  useWarTableStore.setState({ enterFocus: wrappedEnterFocus, reset: wrappedReset });

  let prevWtMode = wt0.mode;
  let prevWtLayer = wt0.layer;
  let prevWtPlanetId = wt0.selectedPlanetId;
  let prevWtPoiId = wt0.selectedPoiId;
  const unsubWarTable = useWarTableStore.subscribe((state) => {
    const modeChanged = state.mode !== prevWtMode;
    const layerChanged = state.layer !== prevWtLayer;
    const planetChanged = state.selectedPlanetId !== prevWtPlanetId;
    const poiChanged = state.selectedPoiId !== prevWtPoiId;
    prevWtMode = state.mode;
    prevWtLayer = state.layer;
    prevWtPlanetId = state.selectedPlanetId;
    prevWtPoiId = state.selectedPoiId;

    const stage = useHubStageStore.getState();
    if (
      ctx.isResettingSession() ||
      warTableLifecycleDepth > 0 ||
      warTableEnteredThisTurn ||
      stage.screen !== 'hub' ||
      stage.transition.kind !== 'idle' ||
      stage.activeStation !== 'war-table'
    ) {
      return;
    }
    if (modeChanged) {
      ctx.playDedicatedUi('hub.holo_focus');
    } else if (planetChanged && state.selectedPlanetId !== null) {
      ctx.playDedicatedUi('ui.select');
    } else if (poiChanged && state.selectedPoiId !== null) {
      ctx.playDedicatedUi('hub.holo_focus');
    } else if (layerChanged) {
      ctx.playDedicatedUi('ui.tab');
    }
  });

  return () => {
    unsubStage();
    unsubWarTable();
    const cur = useWarTableStore.getState();
    useWarTableStore.setState({
      ...(Object.is(Object.getOwnPropertyDescriptor(cur, 'enterFocus')?.value, wrappedEnterFocus)
        ? { enterFocus: origEnterFocus }
        : {}),
      ...(Object.is(Object.getOwnPropertyDescriptor(cur, 'reset')?.value, wrappedReset)
        ? { reset: origReset }
        : {}),
    });
  };
}
