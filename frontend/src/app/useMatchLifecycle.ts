// Match lifecycle orchestration for AppRoot: deploy-dive paused worker startup
// & auto-resume on landing (5A), context-loss overlay preservation (P1-11),
// restart/exit resets (ARCH-05), and match-end settlement persistence.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { makeIsHostile } from '../client/hostility';
import { useHubStageStore } from '../client/hub-stage-store';
import { clearTransientInput, type OverlayPauseBridge } from '../client/overlay-pause';
import { useOverlayStore } from '../client/overlay-store';
import { resetClientState } from '../client/session';
import type { SimClient } from '../client/sim-client';
import { useWarTableStore } from '../client/war-table-store';
import { localName, type ContentDb, type ResolvedMap } from '../content/index';
import type { MetaCatalog } from '../content/meta';
import type { ContentId } from '../core/index';
import { usePausePlanStore } from '../features/construction/ui/index';
import { usePauseCommandStore } from '../features/squads/ui/index';
import type { PanTracker } from '../input/pan';
import { composeMatchSetup } from '../meta/index';
import { defaultSetup } from '../modes/assault/index';
import type { MatchSetup } from '../protocol/index';
import type { EndSettlementSummary } from '../ui/hub/index';
import type { AppIntentRouter } from './dispatch';
import type { createHubSaveController } from './hub-save-controller';
import {
  applyMatchSettlement,
  centerOnStart,
  isMatchEndedSnapshot,
  isMatchScreenActive,
  isWebglContextLost,
  type HubSlotState,
  type MatchInputBridge,
} from './hub-view-model';

export interface InitialMatchState {
  readonly setup: MatchSetup;
  readonly map: ResolvedMap;
  readonly scenarioId?: ContentId | null | undefined;
}

export interface ActiveMatch {
  readonly setup: MatchSetup;
  readonly map: ResolvedMap;
  readonly isHostile: (observer: number, faction: number) => boolean;
}

export interface UseMatchLifecycleArgs {
  readonly db: ContentDb;
  readonly metaCatalog: MetaCatalog;
  readonly client: SimClient;
  readonly panTracker: PanTracker;
  readonly router: AppIntentRouter;
  readonly pauseBridge: OverlayPauseBridge;
  readonly bridge: MatchInputBridge;
  readonly captureMode: boolean;
  readonly fastTransition: boolean;
  readonly initialMatch?: InitialMatchState | undefined;
  readonly hubRef: RefObject<HubSlotState>;
  readonly applyHubUpdate: (fn: (prev: HubSlotState) => HubSlotState) => void;
  readonly saveController: ReturnType<typeof createHubSaveController>;
}

export interface MatchEndEvaluationContext {
  readonly client: Pick<SimClient, 'snapshots'>;
  readonly metaCatalog: MetaCatalog;
  readonly panTracker: PanTracker;
  readonly pauseBridge: Pick<OverlayPauseBridge, 'cancelAutoResume'>;
  readonly captureMode: boolean;
  readonly getMatchKey: () => number;
  readonly getScenarioId: () => ContentId | null;
  readonly getHubState: () => HubSlotState;
  readonly getWasEnded: () => boolean;
  readonly setWasEnded: (ended: boolean) => void;
  readonly getSettledMatchKey: () => number;
  readonly setSettledMatchKey: (key: number) => void;
  readonly cancelDiveAutoResume: () => void;
  readonly cancelPointer?: (() => void) | null | undefined;
  readonly onSettled: (
    settled: NonNullable<ReturnType<typeof applyMatchSettlement>>,
    prevProfile: HubSlotState['profile'],
  ) => void;
}

export function applyMatchContextLost({
  client,
  panTracker,
  pauseBridge,
  cancelPointer,
  cancelDiveAutoResume,
}: {
  readonly client: Pick<SimClient, 'isRunning' | 'setSpeedIndex'>;
  readonly panTracker: PanTracker;
  readonly pauseBridge: Pick<OverlayPauseBridge, 'cancelAutoResume'>;
  readonly cancelPointer?: (() => void) | null | undefined;
  readonly cancelDiveAutoResume: () => void;
}): void {
  cancelDiveAutoResume();
  clearTransientInput(panTracker);
  cancelPointer?.();
  // Single source of truth for GPU context-loss state: push non-dismissible
  // 'context-lost' top overlay (blocksInput + pausesSim) so end-screen /
  // hub-directive-offer survive recovery and Esc stays LIFO (P1-11, #16-B1).
  pauseBridge.cancelAutoResume();
  useOverlayStore.getState().openContextLost();
  // Unconditionally freeze an active match worker regardless of stale
  // stats?.paused so async postMessage windows cannot leave the sim running.
  if (client.isRunning()) {
    client.setSpeedIndex(0);
  }
}

export function completeMatchDeployDive({
  client,
  shouldResume,
  isDocumentHidden = typeof document !== 'undefined' && document.hidden,
}: {
  readonly client: Pick<SimClient, 'isRunning' | 'setSpeedIndex' | 'snapshots'>;
  readonly shouldResume: boolean;
  readonly isDocumentHidden?: boolean | undefined;
}): boolean {
  useHubStageStore.getState().finishDeployDive();
  if (
    shouldResume &&
    client.isRunning() &&
    !isDocumentHidden &&
    !isWebglContextLost() &&
    !useOverlayStore.getState().hasSimPauseLock() &&
    !isMatchEndedSnapshot(client.snapshots().latest)
  ) {
    client.setSpeedIndex(1);
    return true;
  }
  return false;
}

export function isMatchEndTrackingActive(): boolean {
  // Include in-flight 'deploy-dive' so tick-0 / dive-period match ends are
  // never dropped while transition.kind !== 'idle' (excluding 'exit-rise').
  if (isMatchScreenActive()) {
    return true;
  }
  return useHubStageStore.getState().transition.kind === 'deploy-dive';
}

export function openMatchEndOverlayPreservingContextLost(): void {
  const overlay = useOverlayStore.getState();
  // Preserve non-dismissible overlays (such as 'context-lost'); overlay-store's
  // upsertTop keeps 'context-lost' pinned above 'end-screen'.
  overlay.closeAll(false);
  overlay.openEndScreen();
}

export function evaluateMatchEndSnapshot(ctx: MatchEndEvaluationContext): boolean {
  if (!isMatchEndTrackingActive()) return false;
  const latest = ctx.client.snapshots().latest;
  if (!isMatchEndedSnapshot(latest)) {
    ctx.setWasEnded(false);
    return false;
  }
  if (!ctx.getWasEnded()) {
    ctx.setWasEnded(true);
    ctx.cancelDiveAutoResume();
    ctx.pauseBridge.cancelAutoResume();
    clearTransientInput(ctx.panTracker);
    ctx.cancelPointer?.();
    openMatchEndOverlayPreservingContextLost();
  }
  const currentKey = ctx.getMatchKey();
  const scenarioId = ctx.getScenarioId();
  const hubState = ctx.getHubState();
  if (
    ctx.captureMode ||
    scenarioId === null ||
    ctx.getSettledMatchKey() === currentKey ||
    hubState.readOnlyReason !== null
  ) {
    return false;
  }
  const prevProfile = hubState.profile;
  const settled = applyMatchSettlement(
    prevProfile,
    ctx.metaCatalog,
    scenarioId,
    latest,
    new Date().toISOString(),
    (Date.now() ^ currentKey) >>> 0,
  );
  if (settled === null) return false;
  ctx.setSettledMatchKey(currentKey);
  ctx.onSettled(settled, prevProfile);
  return true;
}

export function useMatchLifecycle({
  db,
  metaCatalog,
  client,
  panTracker,
  router,
  pauseBridge,
  bridge,
  captureMode,
  fastTransition,
  initialMatch,
  hubRef,
  applyHubUpdate,
  saveController,
}: UseMatchLifecycleArgs) {
  const { t } = useTranslation();
  const [matchKey, setMatchKey] = useState(0);
  const [activeScenarioId, setActiveScenarioId] = useState<ContentId | null>(
    initialMatch?.scenarioId ?? null,
  );
  const [activeMatch, setActiveMatch] = useState<ActiveMatch | null>(() =>
    initialMatch
      ? {
          setup: initialMatch.setup,
          map: initialMatch.map,
          isHostile: makeIsHostile(initialMatch.setup.relations),
        }
      : null,
  );
  const [settlementSummary, setSettlementSummary] = useState<EndSettlementSummary | null>(null);

  const buildDraftCount = usePausePlanStore(
    (s) =>
      s.placements.filter((p) => !p.flushed).length +
      s.activates.length +
      s.deactivates.length +
      s.cancels.length,
  );
  const commandDraftCount = usePauseCommandStore((s) => s.pendingCount());
  const pauseDraftCount = buildDraftCount + commandDraftCount;

  const activeScenarioIdRef = useRef(activeScenarioId);
  const matchKeyRef = useRef(matchKey);
  const settledMatchKeyRef = useRef(-1);
  const wasEndedRef = useRef(false);
  const pendingDiveAutoResumeRef = useRef(false);
  const cancelCanvasPointerRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    activeScenarioIdRef.current = activeScenarioId;
    matchKeyRef.current = matchKey;
  }, [activeScenarioId, matchKey]);

  useEffect(() => {
    bridge.setOnCancelPointer(() => {
      cancelCanvasPointerRef.current?.();
    });
    bridge.setOnCancelDiveAutoResume(() => {
      pendingDiveAutoResumeRef.current = false;
    });
    return () => {
      bridge.setOnCancelPointer(() => undefined);
      bridge.setOnCancelDiveAutoResume(() => undefined);
    };
  }, [bridge]);

  const handleContextLost = useCallback((): void => {
    applyMatchContextLost({
      client,
      panTracker,
      pauseBridge,
      cancelPointer: cancelCanvasPointerRef.current,
      cancelDiveAutoResume: () => {
        pendingDiveAutoResumeRef.current = false;
      },
    });
  }, [client, panTracker, pauseBridge]);

  const handleContextRestored = useCallback((): void => {
    useOverlayStore.getState().closeContextLost();
  }, []);

  const resetMatchTransientState = useCallback((): void => {
    wasEndedRef.current = false;
    pendingDiveAutoResumeRef.current = false;
    // Call pauseBridge.onRestart() BEFORE resetClientState() so resetting
    // match overlays never auto-resumes the old sim at pre-restart speed (ARCH-05).
    pauseBridge.onRestart();
    resetClientState();
    clearTransientInput(panTracker);
    cancelCanvasPointerRef.current?.();
    router.resetLastDigit();
  }, [panTracker, pauseBridge, router]);

  useEffect(() => {
    if (initialMatch !== undefined) {
      useHubStageStore.getState().finishDeployDive();
    }
  }, [initialMatch]);

  const launchMatch = useCallback(
    (scenarioId: ContentId, opts?: { readonly startPaused?: boolean }): number | null => {
      if (hubRef.current.readOnlyReason !== null) return null;
      const scenario = metaCatalog.scenarios.byId(scenarioId);
      if (scenario === undefined) {
        throw new Error(`scenario '${scenarioId}' is missing from the meta catalog`);
      }
      const map = db.maps.byId(scenario.mapId);
      if (map === undefined) {
        throw new Error(`map '${scenario.mapId}' is missing from the content db`);
      }
      const setup = composeMatchSetup(db, metaCatalog, scenario, hubRef.current.profile, {
        seed: Date.now() >>> 0,
      });
      const nextKey = matchKeyRef.current + 1;
      matchKeyRef.current = nextKey;
      activeScenarioIdRef.current = scenarioId;
      resetMatchTransientState();
      centerOnStart(setup, map);
      setActiveScenarioId(scenarioId);
      setActiveMatch({ setup, map, isHostile: makeIsHostile(setup.relations) });
      setMatchKey(nextKey);
      setSettlementSummary(null);
      if (client.isRunning()) client.restart(setup);
      else client.start(setup);
      if (opts?.startPaused === true) {
        // Hold simulation at tick 0 while the deploy-dive portal plays (5A).
        client.setSpeedIndex(0);
      }
      return nextKey;
    },
    [client, db, hubRef, metaCatalog, resetMatchTransientState],
  );

  const deploySector = useCallback(
    (scenarioId: ContentId): void => {
      const transitionKind = useHubStageStore.getState().transition.kind;
      if (
        hubRef.current.readOnlyReason !== null ||
        transitionKind === 'deploy-dive' ||
        transitionKind === 'exit-rise'
      ) {
        return;
      }
      const nextKey = launchMatch(scenarioId, { startPaused: true });
      if (nextKey === null) return;
      pendingDiveAutoResumeRef.current = true;
      useHubStageStore.getState().beginDeployDive(scenarioId, fastTransition, nextKey);
    },
    [fastTransition, hubRef, launchMatch],
  );

  const handleDeployDiveComplete = useCallback((): void => {
    const shouldResume = pendingDiveAutoResumeRef.current;
    pendingDiveAutoResumeRef.current = false;
    completeMatchDeployDive({ client, shouldResume });
  }, [client]);

  const restartMatch = useCallback((): void => {
    if (captureMode && activeMatch !== null) {
      const next = defaultSetup(Date.now() >>> 0);
      const nextKey = matchKeyRef.current + 1;
      matchKeyRef.current = nextKey;
      resetMatchTransientState();
      centerOnStart(next, activeMatch.map);
      client.restart(next);
      setActiveMatch({
        setup: next,
        map: activeMatch.map,
        isHostile: makeIsHostile(next.relations),
      });
      setMatchKey(nextKey);
      useHubStageStore.getState().finishDeployDive();
      return;
    }
    if (activeScenarioIdRef.current !== null) {
      const nextKey = launchMatch(activeScenarioIdRef.current);
      if (nextKey !== null) {
        useHubStageStore.getState().finishDeployDive();
      }
    }
  }, [activeMatch, captureMode, client, launchMatch, resetMatchTransientState]);

  useEffect(() => {
    bridge.setOnRestart(restartMatch);
    return () => {
      bridge.setOnRestart(() => undefined);
    };
  }, [bridge, restartMatch]);

  const stopMatch = useCallback((): void => {
    client.stop();
    resetMatchTransientState();
    useWarTableStore.getState().reset({ preserveBindings: true });
    activeScenarioIdRef.current = null;
    setActiveScenarioId(null);
    setSettlementSummary(null);
  }, [client, resetMatchTransientState]);

  const exitToHub = useCallback((): void => {
    if (useHubStageStore.getState().transition.kind !== 'idle') return;
    stopMatch();
    useHubStageStore.getState().beginExitRise(fastTransition);
  }, [fastTransition, stopMatch]);

  const handleExitRiseComplete = useCallback((): void => {
    setActiveMatch(null);
    useHubStageStore.getState().finishExitRise();
  }, []);

  const cancelDeployment = useCallback((): void => {
    const { transition } = useHubStageStore.getState();
    if (transition.kind !== 'deploy-dive' || transition.matchKey !== matchKey) return;
    // The bridge is still on screen. There is no battle view to animate out.
    stopMatch();
    handleExitRiseComplete();
  }, [matchKey, stopMatch, handleExitRiseComplete]);

  useEffect(() => {
    const checkMatchEnd = (): void => {
      evaluateMatchEndSnapshot({
        client,
        metaCatalog,
        panTracker,
        pauseBridge,
        captureMode,
        getMatchKey: () => matchKeyRef.current,
        getScenarioId: () => activeScenarioIdRef.current,
        getHubState: () => hubRef.current,
        getWasEnded: () => wasEndedRef.current,
        setWasEnded: (ended) => {
          wasEndedRef.current = ended;
        },
        getSettledMatchKey: () => settledMatchKeyRef.current,
        setSettledMatchKey: (key) => {
          settledMatchKeyRef.current = key;
        },
        cancelDiveAutoResume: () => {
          pendingDiveAutoResumeRef.current = false;
        },
        cancelPointer: cancelCanvasPointerRef.current,
        onSettled: (settled, prevProfile) => {
          applyHubUpdate((prev) =>
            prev.readOnlyReason !== null
              ? prev
              : { ...prev, profile: settled.profile, storageError: null },
          );
          setSettlementSummary({
            rewardCredits: settled.rewardCredits,
            rewardResearch: settled.rewardResearch,
            rewardPractice: settled.rewardPractice,
            kpiResults: settled.kpiResults.map((kpi) => ({
              kpiId: kpi.kpiId,
              titleKey: kpi.titleKey,
              descKey: kpi.descKey,
              threshold: kpi.threshold,
              actual: kpi.actual,
              met: kpi.met,
            })),
            offerGenerated: settled.offerGenerated,
            campaignCompleted: settled.campaignCompleted,
          });
          void saveController.persistProfile(settled.profile, {
            backupReason: settled.campaignCompleted ? 'campaign_end' : 'match_end',
            rollbackProfile: prevProfile,
          });
        },
      });
    };
    checkMatchEnd();
    const unsubClient = client.subscribe(checkMatchEnd);
    const unsubStage = useHubStageStore.subscribe(checkMatchEnd);
    return () => {
      unsubClient();
      unsubStage();
    };
  }, [
    applyHubUpdate,
    captureMode,
    client,
    hubRef,
    metaCatalog,
    panTracker,
    pauseBridge,
    saveController,
  ]);

  const setPointerCancel = useCallback((cancel: (() => void) | null): void => {
    cancelCanvasPointerRef.current = cancel;
  }, []);

  const stageMatchProps = useMemo(
    () =>
      activeMatch !== null
        ? { matchKey, map: activeMatch.map, isHostile: activeMatch.isHostile }
        : null,
    [activeMatch, matchKey],
  );

  const getLocalizedMapName = useCallback(
    (isMatchView: boolean): string | undefined => {
      if (!isMatchView || activeMatch === null) return undefined;
      const scenario =
        (activeScenarioId !== null ? metaCatalog.scenarios.byId(activeScenarioId) : undefined) ??
        metaCatalog.scenarios.list.find((s) => s.mapId === activeMatch.map.id);
      const mapLocal = localName(activeMatch.map.id);
      const titleKey = scenario?.titleKey ?? `hub.sector.${mapLocal}.title`;
      return t(titleKey, { defaultValue: mapLocal });
    },
    [activeMatch, activeScenarioId, metaCatalog.scenarios, t],
  );

  return {
    matchKey,
    activeMatch,
    settlementSummary,
    pauseDraftCount,
    stageMatchProps,
    setPointerCancel,
    handleContextLost,
    handleContextRestored,
    deploySector,
    cancelDeployment,
    handleDeployDiveComplete,
    restartMatch,
    exitToHub,
    handleExitRiseComplete,
    getLocalizedMapName,
  };
}
