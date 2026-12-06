import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { makeIsHostile } from '../client/hostility';
import { useHubStageStore } from '../client/hub-stage-store';
import { IntentContext } from '../client/intent';
import { clearTransientInput, type OverlayPauseBridge } from '../client/overlay-pause';
import { useOverlayStore } from '../client/overlay-store';
import { resetClientState } from '../client/session';
import type { SimClient } from '../client/sim-client';
import { useWarTableStore } from '../client/war-table-store';
import { localName, type ContentDb, type ResolvedMap } from '../content/index';
import type { MetaCatalog } from '../content/meta';
import type { ContentId } from '../core/index';
import {
  createSilhouetteGeometries,
  disposeSilhouetteGeometries,
} from '../features/construction/render/structure-geometries';
import { usePausePlanStore } from '../features/construction/ui/index';
import { usePauseCommandStore } from '../features/squads/ui/index';
import { readTerrainHeights } from '../features/terrain/render/index';
import type { BackupReason, SaveSlotInfo, SaveStorage, StorageBackendKind } from '../host/storage';
import { clearCustomVrm, saveCustomVrm, saveVrmAvatarPref } from '../host/vrm-storage';
import type { PanTracker } from '../input/pan';
import {
  abandonCampaign,
  chooseDirective,
  composeMatchSetup,
  equipDoctrine,
  markMailRead,
  unlockAcademyDoctrine,
  unlockFoundryNode,
  type PlayerProfileV1,
} from '../meta/index';
import { defaultSetup } from '../modes/assault/index';
import type { MatchSetup } from '../protocol/index';
import type { FoundryShowcaseItem } from '../render/hub/HubCommandRoom';
import { PersistentStage } from '../render/PersistentStage';
import { VISUAL } from '../render/theme/index';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { HubOverlay, TitleOverlay, type EndSettlementSummary } from '../ui/hub/index';
import { SystemMenu } from '../ui/system-menu/SystemMenu';
import { App } from './App';
import { buildWarTableIntel } from './war-table-intel';
import { CANVAS_INTENTS } from './canvas-intents';
import type { AppIntentRouter } from './dispatch';
import { createHubSaveController } from './hub-save-controller';
import {
  applyMatchSettlement,
  buildHubTerrainData,
  buildHubViewModel,
  buildMapPreviewCache,
  centerOnStart,
  countEquippedCorps,
  isGameInputBlocked,
  isMatchEndedSnapshot,
  projectSaveSlots,
  startDefaultCampaign,
  startProjectCampaign,
  type HubSlotState,
  type LoadedSaveSlot,
  type MatchInputBridge,
} from './hub-view-model';
import { SCENE_LAYERS } from './scene-layers';

export type InitialHubState = HubSlotState;

interface InitialMatchState {
  readonly setup: MatchSetup;
  readonly map: ResolvedMap;
  readonly scenarioId?: ContentId | null | undefined;
}

interface AppRootProps {
  readonly db: ContentDb;
  readonly metaCatalog: MetaCatalog;
  readonly client: SimClient;
  readonly storage: SaveStorage;
  readonly storageBackend: StorageBackendKind;
  readonly panTracker: PanTracker;
  readonly router: AppIntentRouter;
  readonly pauseBridge: OverlayPauseBridge;
  readonly bridge: MatchInputBridge;
  readonly isInputBlocked?: (() => boolean) | undefined;
  readonly captureMode: boolean;
  readonly initialHub: InitialHubState;
  readonly initialMatch?: InitialMatchState | undefined;
}

interface ActiveMatch {
  readonly setup: MatchSetup;
  readonly map: ResolvedMap;
  readonly isHostile: (observer: number, faction: number) => boolean;
}

export function AppRoot({
  db,
  metaCatalog,
  client,
  storage,
  storageBackend,
  panTracker,
  router,
  pauseBridge,
  bridge,
  isInputBlocked,
  captureMode,
  initialHub,
  initialMatch,
}: AppRootProps) {
  const { t } = useTranslation();
  const stageScreen = useHubStageStore((s) => s.screen);
  const stageTransition = useHubStageStore((s) => s.transition);
  const [softwareGl, setSoftwareGl] = useState(false);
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
  const [hub, setHub] = useState<HubSlotState>(initialHub);
  const [selectedScenarioId, setSelectedScenarioId] = useState<ContentId | null>(null);
  const fastTransition = captureMode || softwareGl;
  const effectiveScreen =
    initialMatch !== undefined &&
    activeMatch !== null &&
    stageScreen === 'title' &&
    stageTransition.kind === 'idle'
      ? 'match'
      : stageScreen;
  const buildDraftCount = usePausePlanStore(
    (s) =>
      s.placements.filter((p) => !p.flushed).length +
      s.activates.length +
      s.deactivates.length +
      s.cancels.length,
  );
  const commandDraftCount = usePauseCommandStore((s) => s.pendingCount());
  const pauseDraftCount = buildDraftCount + commandDraftCount;

  const hubRef = useRef(hub);
  const activeScenarioIdRef = useRef(activeScenarioId);
  const matchKeyRef = useRef(matchKey);
  const settledMatchKeyRef = useRef(-1);
  const wasEndedRef = useRef(false);
  const cancelCanvasPointerRef = useRef<(() => void) | null>(null);
  const unsubWebglEscRef = useRef<(() => void) | null>(null);

  const previewsByMapId = useMemo(() => buildMapPreviewCache(db), [db]);

  useEffect(() => {
    hubRef.current = hub;
    activeScenarioIdRef.current = activeScenarioId;
    matchKeyRef.current = matchKey;
  }, [activeScenarioId, hub, matchKey]);

  useEffect(() => {
    document.title = t('app.title');
  }, [t]);

  useEffect(() => {
    bridge.setOnCancelPointer(() => {
      cancelCanvasPointerRef.current?.();
    });
  }, [bridge]);

  const applyHubUpdate = useCallback((fn: (prev: HubSlotState) => HubSlotState): void => {
    setHub((prev) => {
      const next = fn(prev);
      hubRef.current = next;
      return next;
    });
  }, []);

  const commitSlot = useCallback(
    (slot: LoadedSaveSlot, saves: readonly SaveSlotInfo[]): void => {
      const overlay = useOverlayStore.getState();
      overlay.closeHubOverlay('hub-mail');
      overlay.closeHubOverlay('hub-foundry');
      overlay.closeHubOverlay('hub-academy');
      overlay.closeHubOverlay('hub-contracts');
      const pendingOffer = slot.profile.activeCampaign?.pendingOffer;
      if (pendingOffer !== null && pendingOffer !== undefined) {
        overlay.closeHubOverlay('hub-save-manager');
      }
      applyHubUpdate((prev) => {
        const nextBackups = { ...prev.backupsBySaveId, [slot.saveId]: slot.backups };
        const projected = projectSaveSlots(saves, {
          corruptedSaveIds: saves.filter((s) => s.corrupted).map((s) => s.meta.saveId),
          activeSaveId: slot.saveId,
          activeReadOnlyReason: slot.readOnlyReason,
          backupsBySaveId: nextBackups,
        });
        return {
          activeSaveId: slot.saveId,
          saves: projected.saves,
          corruptedSaveIds: projected.corruptedSaveIds,
          backupsBySaveId: nextBackups,
          profile: slot.profile,
          readOnlyReason: slot.readOnlyReason,
          incompatibleSaveWarning: slot.warning,
          needsPreMigrateBackup: slot.needsPreMigrateBackup,
          storageError: null,
        };
      });
      setSelectedScenarioId(null);
    },
    [applyHubUpdate],
  );

  const saveController = useMemo(
    () => createHubSaveController({ storage, simDb: db, metaCatalog, captureMode }),
    [captureMode, db, metaCatalog, storage],
  );

  useEffect(() => {
    saveController.bind({
      getHub: () => hubRef.current,
      commitSlot,
      updateHub: applyHubUpdate,
      defaultSlotName: () => t('hub.save.default_slot_name', { number: 1, defaultValue: 'Slot 1' }),
    });
  }, [applyHubUpdate, commitSlot, saveController, t]);

  const updateProfile = useCallback(
    (
      updater: (prev: PlayerProfileV1) => PlayerProfileV1,
      persistOpts?: { readonly preWriteBackupReason?: BackupReason },
    ): void => {
      const current = hubRef.current;
      if (current.readOnlyReason !== null) return;
      const next = updater(current.profile);
      if (next === current.profile) return;
      applyHubUpdate((prev) =>
        prev.readOnlyReason !== null ? prev : { ...prev, profile: next, storageError: null },
      );
      void saveController.persistProfile(next, {
        ...persistOpts,
        rollbackProfile: current.profile,
      });
    },
    [applyHubUpdate, saveController],
  );

  const clearWebglEscInterceptor = useCallback((): void => {
    unsubWebglEscRef.current?.();
    unsubWebglEscRef.current = null;
  }, []);

  const handleContextLost = useCallback((): void => {
    bridge.setWebglContextLost(true);
    pauseBridge.cancelAutoResume();
    clearTransientInput(panTracker);
    cancelCanvasPointerRef.current?.();
    useOverlayStore.getState().closeAll(true);
    if (unsubWebglEscRef.current === null) {
      unsubWebglEscRef.current = useOverlayStore.getState().registerEscapeInterceptor(() => true);
    }
  }, [bridge, panTracker, pauseBridge]);

  const handleContextRestored = useCallback((): void => {
    bridge.setWebglContextLost(false);
    clearWebglEscInterceptor();
  }, [bridge, clearWebglEscInterceptor]);

  useEffect(() => clearWebglEscInterceptor, [clearWebglEscInterceptor]);

  const resetMatchTransientState = useCallback((): void => {
    wasEndedRef.current = false;
    bridge.setWebglContextLost(false);
    clearWebglEscInterceptor();
    // Call pauseBridge.onRestart() BEFORE resetClientState() so resetting
    // useOverlayStore never auto-resumes the old sim at pre-restart speed (ARCH-05).
    pauseBridge.onRestart();
    resetClientState();
    clearTransientInput(panTracker);
    cancelCanvasPointerRef.current?.();
    router.resetLastDigit();
  }, [bridge, clearWebglEscInterceptor, panTracker, pauseBridge, router]);

  useEffect(() => {
    if (initialMatch !== undefined) {
      useHubStageStore.getState().finishDeployDive();
      bridge.setScreen('match');
    }
  }, [bridge, initialMatch]);

  const launchMatch = useCallback(
    (scenarioId: ContentId): void => {
      if (hubRef.current.readOnlyReason !== null) return;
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
    },
    [client, db, metaCatalog, resetMatchTransientState],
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
      launchMatch(scenarioId);
      useHubStageStore.getState().beginDeployDive(scenarioId, fastTransition);
    },
    [fastTransition, launchMatch],
  );

  const handleDeployDiveComplete = useCallback((): void => {
    bridge.setScreen('match');
    useHubStageStore.getState().finishDeployDive();
  }, [bridge]);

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
      bridge.setScreen('match');
      useHubStageStore.getState().finishDeployDive();
      return;
    }
    if (activeScenarioIdRef.current !== null) {
      launchMatch(activeScenarioIdRef.current);
      bridge.setScreen('match');
      useHubStageStore.getState().finishDeployDive();
    }
  }, [activeMatch, bridge, captureMode, client, launchMatch, resetMatchTransientState]);

  useEffect(() => {
    bridge.setOnRestart(restartMatch);
  }, [bridge, restartMatch]);

  const exitToHub = useCallback((): void => {
    if (useHubStageStore.getState().transition.kind !== 'idle') return;
    bridge.setScreen('hub');
    client.stop();
    resetMatchTransientState();
    activeScenarioIdRef.current = null;
    setActiveScenarioId(null);
    setSettlementSummary(null);
    useHubStageStore.getState().beginExitRise(fastTransition);
  }, [bridge, client, fastTransition, resetMatchTransientState]);

  const handleExitRiseComplete = useCallback((): void => {
    setActiveMatch(null);
    useHubStageStore.getState().finishExitRise();
  }, []);

  useEffect(() => {
    return client.subscribe(() => {
      if (bridge.getScreen() !== 'match') return;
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
    bridge,
    captureMode,
    client,
    metaCatalog,
    panTracker,
    pauseBridge,
    saveController,
  ]);

  const hubModel = useMemo(
    () => buildHubViewModel(db, metaCatalog, hub.profile, selectedScenarioId, previewsByMapId),
    [db, hub.profile, metaCatalog, previewsByMapId, selectedScenarioId],
  );
  const hasPendingOffer = hubModel.pendingOffer !== null;

  useEffect(() => {
    const store = useOverlayStore.getState();
    if (effectiveScreen === 'hub' && stageTransition.kind !== 'deploy-dive' && hasPendingOffer) {
      if (!store.stack.some((e) => e.id === 'hub-directive-offer')) {
        store.openHubOverlay('hub-directive-offer', { dismissible: false });
      }
    } else if (store.stack.some((e) => e.id === 'hub-directive-offer')) {
      store.closeHubOverlay('hub-directive-offer');
    }
  }, [effectiveScreen, hasPendingOffer, stageTransition.kind]);

  useEffect(() => {
    if (
      effectiveScreen !== 'hub' ||
      stageTransition.kind === 'deploy-dive' ||
      stageTransition.kind === 'exit-rise'
    ) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.repeat ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.code !== 'KeyE'
      ) {
        return;
      }
      const target = event.target as { isContentEditable?: boolean; tagName?: string } | null;
      if (
        target !== null &&
        (target.isContentEditable === true ||
          target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (useOverlayStore.getState().hasInputBlocker() || hasPendingOffer) {
        return;
      }
      const stage = useHubStageStore.getState();
      if (stage.activeStation === 'war-table') {
        event.preventDefault();
        stage.setActiveStation(null);
        return;
      }
      if (stage.activeStation === null && stage.nearbyStation !== null) {
        event.preventDefault();
        stage.setActiveStation(stage.nearbyStation);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [effectiveScreen, hasPendingOffer, stageTransition.kind]);

  const handleStartProject = useCallback((): void => {
    updateProfile((prev) =>
      startDefaultCampaign(prev, metaCatalog, new Date().toISOString(), Date.now() >>> 0),
    );
  }, [metaCatalog, updateProfile]);

  const handleStartProjectById = useCallback(
    (projectId: ContentId): void => {
      const hasPrev = hubRef.current.profile.activeCampaign !== null;
      updateProfile(
        (prev) =>
          startProjectCampaign(
            prev,
            metaCatalog,
            projectId,
            new Date().toISOString(),
            Date.now() >>> 0,
          ),
        hasPrev ? { preWriteBackupReason: 'campaign_end' } : undefined,
      );
    },
    [metaCatalog, updateProfile],
  );

  const resolvedIsInputBlocked = useCallback(
    () => (isInputBlocked !== undefined ? isInputBlocked() : isGameInputBlocked(bridge, client)),
    [bridge, client, isInputBlocked],
  );

  const silhouetteGeos = useMemo(() => createSilhouetteGeometries(VISUAL.geometry.bevel), []);
  useEffect(
    () => () => {
      disposeSilhouetteGeometries(silhouetteGeos);
    },
    [silhouetteGeos],
  );

  const terrainData = useMemo(
    () =>
      buildHubTerrainData(
        db,
        metaCatalog,
        hubModel.selectedScenarioId,
        hubModel.sectors[0]?.scenarioId ?? null,
      ),
    [db, hubModel.sectors, hubModel.selectedScenarioId, metaCatalog],
  );

  const warTableIntel = useMemo(
    () =>
      buildWarTableIntel(
        db,
        metaCatalog,
        hub.profile,
        hubModel.activeProject,
        hubModel.sectors,
        hubModel.selectedScenarioId,
      ),
    [db, hub.profile, hubModel, metaCatalog],
  );
  useEffect(() => {
    useWarTableStore.getState().setIntel(warTableIntel);
  }, [warTableIntel]);

  const foundryShowcase = useMemo((): readonly FoundryShowcaseItem[] => {
    return hubModel.foundryNodes.map((node) => {
      const def = metaCatalog.foundryNodes.byId(node.id);
      const structure =
        def?.grantsStructureId !== undefined
          ? db.structures.byId(def.grantsStructureId)
          : undefined;
      return {
        id: node.id,
        unlocked: node.status === 'unlocked',
        geometry: silhouetteGeos[structure?.visual.silhouette ?? 'block'],
      };
    });
  }, [db.structures, hubModel.foundryNodes, metaCatalog.foundryNodes, silhouetteGeos]);

  const equippedCorpsCounts = useMemo(
    () => countEquippedCorps(hubModel.doctrineGroups),
    [hubModel.doctrineGroups],
  );
  const doctrinesEquippedCount =
    equippedCorpsCounts.aero + equippedCorpsCounts.combat + equippedCorpsCounts.logistics;

  const handleEnterHub = useCallback((): void => {
    bridge.setScreen('hub');
    useHubStageStore.getState().enterHub(fastTransition);
  }, [bridge, fastTransition]);

  const handleBackToTitle = useCallback((): void => {
    useOverlayStore.getState().closeAll(true);
    bridge.setScreen('title');
    useHubStageStore.getState().returnToTitle();
  }, [bridge]);

  const handleOpenSettings = useCallback((): void => {
    useOverlayStore.getState().openSettings(undefined, { standalone: true });
  }, []);

  const applyAvatarPref = useCallback((pref: Parameters<typeof saveVrmAvatarPref>[0]): void => {
    saveVrmAvatarPref(pref);
    const stage = useHubStageStore.getState();
    stage.setAvatarPref(pref);
    stage.bumpAvatarVersion();
  }, []);

  const handleSelectBuiltinVrm = useCallback(
    (builtinId: 'sensei' | 'sister'): void => {
      applyAvatarPref({ source: 'builtin', builtinId });
    },
    [applyAvatarPref],
  );

  const handleUploadCustomVrm = useCallback(
    async (file: File): Promise<void> => {
      const bytes = await file.arrayBuffer();
      if (!(await saveCustomVrm(file.name, bytes))) {
        throw new Error(
          t('hub.wardrobe.error_upload', { defaultValue: 'Failed to store VRM in IndexedDB' }),
        );
      }
      const { builtinId } = useHubStageStore.getState().avatarPref;
      applyAvatarPref({ source: 'custom', builtinId, customName: file.name });
    },
    [applyAvatarPref, t],
  );

  const handleClearCustomVrm = useCallback(async (): Promise<void> => {
    await clearCustomVrm();
    const { builtinId } = useHubStageStore.getState().avatarPref;
    applyAvatarPref({ source: 'builtin', builtinId });
  }, [applyAvatarPref]);

  const activeSlot = hub.saves.find((s) => s.meta.saveId === hub.activeSaveId);
  const saveDisplayName = activeSlot?.meta.displayName ?? hub.activeSaveId ?? '';
  const isEphemeralBackend = storageBackend === 'ephemeral' || storageBackend === 'noop';
  const sharedSaveOverlayProps = {
    activeSaveId: hub.activeSaveId,
    saveDisplayName,
    storageBackend,
    isEphemeralBackend,
    saves: hub.saves,
    backupsBySaveId: hub.backupsBySaveId,
    incompatibleSaveWarning: hub.incompatibleSaveWarning,
    readOnlyReason: hub.readOnlyReason,
    storageError: hub.storageError,
    onOpenSettings: handleOpenSettings,
    onCreateSave: saveController.createSave,
    onSwitchSave: saveController.switchSave,
    onRenameSave: saveController.renameSave,
    onCreateBackup: saveController.createBackup,
    onRestoreBackup: saveController.restoreBackup,
    onDeleteSave: saveController.deleteSave,
    onRequestBackups: saveController.requestBackups,
  };
  const isMatchView =
    effectiveScreen === 'match' && stageTransition.kind === 'idle' && activeMatch !== null;
  const stageMatchProps = useMemo(
    () =>
      activeMatch !== null
        ? { matchKey, map: activeMatch.map, isHostile: activeMatch.isHostile }
        : null,
    [activeMatch, matchKey],
  );

  const localizedMapName = useMemo(() => {
    if (!isMatchView) return undefined;
    const scenario =
      (activeScenarioId !== null ? metaCatalog.scenarios.byId(activeScenarioId) : undefined) ??
      metaCatalog.scenarios.list.find((s) => s.mapId === activeMatch.map.id);
    const mapLocal = localName(activeMatch.map.id);
    const titleKey = scenario?.titleKey ?? `hub.sector.${mapLocal}.title`;
    return t(titleKey, { defaultValue: mapLocal });
  }, [activeMatch, activeScenarioId, isMatchView, metaCatalog.scenarios, t]);

  return (
    <ErrorBoundary onRestart={isMatchView ? restartMatch : undefined}>
      <IntentContext.Provider value={router}>
        <PersistentStage
          client={client}
          db={db}
          layers={SCENE_LAYERS}
          canvasIntents={CANVAS_INTENTS}
          readHeights={readTerrainHeights}
          panTracker={panTracker}
          isInputBlocked={resolvedIsInputBlocked}
          onPointerCancelReady={(cancel) => {
            cancelCanvasPointerRef.current = cancel;
          }}
          onContextLost={handleContextLost}
          onContextRestored={handleContextRestored}
          onSoftwareRendererDetected={setSoftwareGl}
          activeMatch={stageMatchProps}
          terrainData={terrainData}
          foundryShowcase={foundryShowcase}
          equippedCorpsCounts={equippedCorpsCounts}
          doctrinesEquippedCount={doctrinesEquippedCount}
          unreadMailCount={hubModel.unreadMailCount}
          onDeployDiveComplete={handleDeployDiveComplete}
          onExitRiseComplete={handleExitRiseComplete}
        />
        {effectiveScreen === 'title' && (
          <TitleOverlay
            {...sharedSaveOverlayProps}
            conqueredCount={hubModel.activeProject?.conqueredCount}
            totalSectors={hubModel.activeProject?.totalSectors}
            hasActiveProject={hubModel.activeProject !== null}
            onEnterHub={handleEnterHub}
          />
        )}
        {effectiveScreen === 'hub' && stageTransition.kind !== 'deploy-dive' && (
          <HubOverlay
            {...hubModel}
            {...sharedSaveOverlayProps}
            onSelectSector={setSelectedScenarioId}
            onDeploy={deploySector}
            onEquipDoctrine={(id) => {
              updateProfile((prev) => equipDoctrine(prev, metaCatalog, id, { toggle: true }));
            }}
            onUnlockDoctrine={(id) => {
              updateProfile((prev) => unlockAcademyDoctrine(prev, metaCatalog, id));
            }}
            onUnlockFoundryNode={(nodeId) => {
              updateProfile((prev) => unlockFoundryNode(prev, metaCatalog, nodeId));
            }}
            onChooseDirective={(id) => {
              updateProfile((prev) => chooseDirective(prev, metaCatalog, id));
            }}
            onAbandonProject={() => {
              updateProfile((prev) => abandonCampaign(prev), {
                preWriteBackupReason: 'campaign_end',
              });
            }}
            onStartProject={handleStartProject}
            onStartNewProject={handleStartProject}
            onStartProjectById={handleStartProjectById}
            onMarkMailRead={(instanceId) => {
              updateProfile((prev) => markMailRead(prev, instanceId));
            }}
            onBackToTitle={handleBackToTitle}
            onSelectBuiltinVrm={handleSelectBuiltinVrm}
            onUploadCustomVrm={handleUploadCustomVrm}
            onClearCustomVrm={handleClearCustomVrm}
          />
        )}
        {isMatchView && (
          <App
            key={matchKey}
            client={client}
            db={db}
            map={activeMatch.map}
            onRestart={restartMatch}
            onExitToHub={captureMode ? undefined : exitToHub}
            settlementSummary={settlementSummary}
            hasPendingOffer={hasPendingOffer}
            isHostile={activeMatch.isHostile}
          />
        )}
        <SystemMenu
          onRestart={restartMatch}
          onExitToHub={isMatchView && !captureMode ? exitToHub : undefined}
          mapName={localizedMapName}
          pauseDraftCount={isMatchView ? pauseDraftCount : 0}
        />
      </IntentContext.Provider>
    </ErrorBoundary>
  );
}
