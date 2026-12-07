// Match lifecycle orchestration for AppRoot: deploy-dive paused worker startup
// & auto-resume on landing (5A), context-loss overlay preservation (P1-11),
// restart/exit resets (ARCH-05), and match-end settlement persistence.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { makeIsHostile } from '../client/hostility';
import { useHubStageStore } from '../client/hub-stage-store';
import { clearTransientInput, type OverlayPauseBridge } from '../client/overlay-pause';
import { useOverlayStore } from '../client/overlay-store';
import { useRuntimeStore } from '../client/runtime-store';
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
  }, [bridge]);

  const handleContextLost = useCallback((): void => {
    bridge.setWebglContextLost(true);
    pendingDiveAutoResumeRef.current = false;
    clearTransientInput(panTracker);
    cancelCanvasPointerRef.current?.();
    // Push a non-dismissible top overlay instead of closeAll(true) so
    // end-screen / hub-directive-offer survive recovery and Esc stays LIFO.
    useOverlayStore.getState().openContextLost();
    pauseBridge.cancelAutoResume();
    if (client.isRunning() && useRuntimeStore.getState().stats?.paused !== true) {
      client.setSpeedIndex(0);
    }
  }, [bridge, client, panTracker, pauseBridge]);

  const handleContextRestored = useCallback((): void => {
    bridge.setWebglContextLost(false);
    useOverlayStore.getState().closeContextLost();
  }, [bridge]);

  const resetMatchTransientState = useCallback((): void => {
    wasEndedRef.current = false;
    pendingDiveAutoResumeRef.current = false;
    bridge.setWebglContextLost(false);
    useOverlayStore.getState().closeContextLost();
    // Call pauseBridge.onRestart() BEFORE resetClientState() so resetting
    // useOverlayStore never auto-resumes the old sim at pre-restart speed (ARCH-05).
    pauseBridge.onRestart();
    resetClientState();
    clearTransientInput(panTracker);
    cancelCanvasPointerRef.current?.();
    router.resetLastDigit();
  }, [bridge, panTracker, pauseBridge, router]);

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
    useHubStageStore.getState().finishDeployDive();
    const shouldResume = pendingDiveAutoResumeRef.current;
    pendingDiveAutoResumeRef.current = false;
    const isHidden = typeof document !== 'undefined' && document.hidden;
    if (
      shouldResume &&
      client.isRunning() &&
      !isHidden &&
      !bridge.isWebglContextLost() &&
      !useOverlayStore.getState().hasSimPauseLock()
    ) {
      client.setSpeedIndex(1);
    }
  }, [bridge, client]);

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
  }, [bridge, restartMatch]);

  const exitToHub = useCallback((): void => {
    if (useHubStageStore.getState().transition.kind !== 'idle') return;
    client.stop();
    resetMatchTransientState();
    useWarTableStore.getState().reset({ preserveBindings: true });
    activeScenarioIdRef.current = null;
    setActiveScenarioId(null);
    setSettlementSummary(null);
    useHubStageStore.getState().beginExitRise(fastTransition);
  }, [client, fastTransition, resetMatchTransientState]);

  const handleExitRiseComplete = useCallback((): void => {
    setActiveMatch(null);
    useHubStageStore.getState().finishExitRise();
  }, []);

  useEffect(() => {
    return client.subscribe(() => {
      if (!isMatchScreenActive()) return;
      const latest = client.snapshots().latest;
      if (!isMatchEndedSnapshot(latest)) {
        wasEndedRef.current = false;
        return;
      }
      if (!wasEndedRef.current) {
        wasEndedRef.current = true;
        pauseBridge.cancelAutoResume();
        clearTransientInput(panTracker);
        cancelCanvasPointerRef.current?.();
        const overlay = useOverlayStore.getState();
        overlay.closeAll(true);
        overlay.openEndScreen();
      }
      const currentKey = matchKeyRef.current;
      const scenarioId = activeScenarioIdRef.current;
      if (
        captureMode ||
        scenarioId === null ||
        settledMatchKeyRef.current === currentKey ||
        hubRef.current.readOnlyReason !== null
      ) {
        return;
      }
      const prevProfile = hubRef.current.profile;
      const settled = applyMatchSettlement(
        prevProfile,
        metaCatalog,
        scenarioId,
        latest,
        new Date().toISOString(),
        (Date.now() ^ currentKey) >>> 0,
      );
      if (settled === null) return;
      settledMatchKeyRef.current = currentKey;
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
    });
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
    handleDeployDiveComplete,
    restartMatch,
    exitToHub,
    handleExitRiseComplete,
    getLocalizedMapName,
  };
}
