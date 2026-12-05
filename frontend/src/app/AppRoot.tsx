import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { makeIsHostile } from '../client/hostility';
import { IntentContext } from '../client/intent';
import { clearTransientInput, type OverlayPauseBridge } from '../client/overlay-pause';
import { useOverlayStore } from '../client/overlay-store';
import { resetClientState } from '../client/session';
import type { SimClient } from '../client/sim-client';
import { localName, type ContentDb, type ResolvedMap } from '../content/index';
import type { MetaCatalog } from '../content/meta';
import type { ContentId } from '../core/index';
import { usePausePlanStore } from '../features/construction/ui/index';
import { usePauseCommandStore } from '../features/squads/ui/index';
import type { BackupReason, SaveSlotInfo, SaveStorage, StorageBackendKind } from '../host/storage';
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
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { HubScreen, type EndSettlementSummary } from '../ui/hub/index';
import { SystemMenu } from '../ui/system-menu/SystemMenu';
import { App } from './App';
import type { AppIntentRouter } from './dispatch';
import { createHubSaveController } from './hub-save-controller';
import {
  applyMatchSettlement,
  buildHubViewModel,
  buildMapPreviewCache,
  centerOnStart,
  isGameInputBlocked,
  isMatchEndedSnapshot,
  projectSaveSlots,
  startDefaultCampaign,
  startProjectCampaign,
  type HubSlotState,
  type LoadedSaveSlot,
  type MatchInputBridge,
} from './hub-view-model';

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
  const [screen, setScreen] = useState<'hub' | 'match'>(initialMatch ? 'match' : 'hub');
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

  const deploySector = useCallback(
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
      bridge.setScreen('match');
      matchKeyRef.current = nextKey;
      activeScenarioIdRef.current = scenarioId;
      resetMatchTransientState();
      centerOnStart(setup, map);
      setActiveScenarioId(scenarioId);
      setActiveMatch({ setup, map, isHostile: makeIsHostile(setup.relations) });
      setMatchKey(nextKey);
      setSettlementSummary(null);
      setScreen('match');
      if (client.isRunning()) client.restart(setup);
      else client.start(setup);
    },
    [bridge, client, db, metaCatalog, resetMatchTransientState],
  );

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
      return;
    }
    if (activeScenarioIdRef.current !== null) deploySector(activeScenarioIdRef.current);
  }, [activeMatch, captureMode, client, deploySector, resetMatchTransientState]);

  useEffect(() => {
    bridge.setOnRestart(restartMatch);
  }, [bridge, restartMatch]);

  const exitToHub = useCallback((): void => {
    bridge.setScreen('hub');
    client.stop();
    resetMatchTransientState();
    activeScenarioIdRef.current = null;
    setActiveScenarioId(null);
    setScreen('hub');
    setActiveMatch(null);
    setSettlementSummary(null);
  }, [bridge, client, resetMatchTransientState]);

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
          met: kpi.met,
          rewardCredits: kpi.rewardCredits,
          rewardResearch: kpi.rewardResearch,
          rewardPractice: kpi.rewardPractice,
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
    if (screen === 'hub' && hasPendingOffer) {
      if (!store.stack.some((e) => e.id === 'hub-directive-offer')) {
        store.openHubOverlay('hub-directive-offer', { dismissible: false });
      }
    } else if (store.stack.some((e) => e.id === 'hub-directive-offer')) {
      store.closeHubOverlay('hub-directive-offer');
    }
  }, [hasPendingOffer, screen]);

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

  const activeSlot = hub.saves.find((s) => s.meta.saveId === hub.activeSaveId);
  const saveDisplayName = activeSlot?.meta.displayName ?? hub.activeSaveId ?? '';
  const isEphemeralBackend = storageBackend === 'ephemeral' || storageBackend === 'noop';
  const isMatchView = screen === 'match' && activeMatch !== null;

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
        {isMatchView ? (
          <App
            key={matchKey}
            client={client}
            db={db}
            map={activeMatch.map}
            panTracker={panTracker}
            onRestart={restartMatch}
            onExitToHub={captureMode ? undefined : exitToHub}
            settlementSummary={settlementSummary}
            hasPendingOffer={hasPendingOffer}
            isHostile={activeMatch.isHostile}
            isInputBlocked={resolvedIsInputBlocked}
            onPointerCancelReady={(cancel) => {
              cancelCanvasPointerRef.current = cancel;
            }}
            onContextLost={handleContextLost}
            onContextRestored={handleContextRestored}
          />
        ) : (
          <HubScreen
            {...hubModel}
            activeSaveId={hub.activeSaveId}
            saveDisplayName={saveDisplayName}
            storageBackend={storageBackend}
            isEphemeralBackend={isEphemeralBackend}
            saves={hub.saves}
            backupsBySaveId={hub.backupsBySaveId}
            incompatibleSaveWarning={hub.incompatibleSaveWarning}
            readOnlyReason={hub.readOnlyReason}
            storageError={hub.storageError}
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
            onOpenSettings={() => {
              useOverlayStore.getState().openSettings(undefined, { standalone: true });
            }}
            onCreateSave={saveController.createSave}
            onSwitchSave={saveController.switchSave}
            onRenameSave={saveController.renameSave}
            onCreateBackup={saveController.createBackup}
            onRestoreBackup={saveController.restoreBackup}
            onDeleteSave={saveController.deleteSave}
            onRequestBackups={saveController.requestBackups}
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
