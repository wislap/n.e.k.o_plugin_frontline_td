// Top-level 3-tier stage shell (Title -> Command Hub -> Battle): composes
// PersistentStage, Hub/Title overlays, active match HUD, and SystemMenu.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHubStageStore } from '../client/hub-stage-store';
import { IntentContext } from '../client/intent';
import type { OverlayPauseBridge } from '../client/overlay-pause';
import type { SimClient } from '../client/sim-client';
import type { ContentDb } from '../content/index';
import type { MetaCatalog } from '../content/meta';
import { acquireSharedSilhouetteGeometries } from '../features/construction/render/index';
import { readTerrainHeights } from '../features/terrain/render/index';
import type { SaveStorage, StorageBackendKind } from '../host/storage';
import type { PanTracker } from '../input/pan';
import { PersistentStage, type ShowcaseGeometryBundle } from '../render/PersistentStage';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { HubOverlay, TitleOverlay } from '../ui/hub/index';
import { STAGE_COMPILE_SAFETY_CAP_MS } from '../render/stage-transition-state';
import { DeploymentWait } from '../ui/loading/index';
import { HudTextPrewarm } from '../ui/Hud';
import { ContextLossOverlay } from '../ui/ContextLossOverlay';
import { SystemMenu } from '../ui/system-menu/SystemMenu';
import type { AudioMatchContext } from './audio-runtime';
import { App } from './App';
import { CANVAS_INTENTS } from './canvas-intents';
import type { AppIntentRouter } from './dispatch';
import { isGameInputBlocked, type HubSlotState, type MatchInputBridge } from './hub-view-model';
import { SCENE_LAYERS } from './scene-layers';
import { useHubStageData } from './useHubStageData';
import { useMatchLifecycle, type InitialMatchState } from './useMatchLifecycle';

export type InitialHubState = HubSlotState;

function createShowcaseGeometries(bevel: number): ShowcaseGeometryBundle {
  return acquireSharedSilhouetteGeometries(bevel);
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
  readonly onActiveMatchAudioChange?: ((match: AudioMatchContext | null) => void) | undefined;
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
  onActiveMatchAudioChange,
}: AppRootProps) {
  const { t } = useTranslation();
  const stageScreen = useHubStageStore((s) => s.screen);
  const stageTransition = useHubStageStore((s) => s.transition);
  const [softwareGl, setSoftwareGl] = useState(false);
  const fastTransition = captureMode || softwareGl;

  useEffect(() => {
    document.title = t('app.title');
  }, [t]);

  const hubData = useHubStageData({
    db,
    metaCatalog,
    storage,
    storageBackend,
    captureMode,
    initialHub,
    stageScreen,
    transitionKind: stageTransition.kind,
    fastTransition,
  });

  const match = useMatchLifecycle({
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
    hubRef: hubData.hubRef,
    applyHubUpdate: hubData.applyHubUpdate,
    saveController: hubData.saveController,
  });

  const activeAudioMatch = match.activeMatch;
  useEffect(() => {
    if (onActiveMatchAudioChange === undefined) {
      return undefined;
    }
    onActiveMatchAudioChange(
      activeAudioMatch === null
        ? null
        : {
            mapWidth: activeAudioMatch.map.width,
            isHostile: activeAudioMatch.isHostile,
          },
    );
    return () => {
      onActiveMatchAudioChange(null);
    };
  }, [activeAudioMatch, onActiveMatchAudioChange]);

  const effectiveScreen =
    initialMatch !== undefined &&
    match.activeMatch !== null &&
    stageScreen === 'title' &&
    stageTransition.kind === 'idle'
      ? 'match'
      : stageScreen;

  const resolvedIsInputBlocked = useCallback(
    () => (isInputBlocked !== undefined ? isInputBlocked() : isGameInputBlocked(client)),
    [client, isInputBlocked],
  );

  const isMatchView =
    effectiveScreen === 'match' && stageTransition.kind === 'idle' && match.activeMatch !== null;
  const { getLocalizedMapName } = match;
  const localizedMapName = useMemo(
    () => getLocalizedMapName(isMatchView),
    [getLocalizedMapName, isMatchView],
  );

  return (
    <ErrorBoundary onRestart={isMatchView ? match.restartMatch : undefined}>
      <IntentContext.Provider value={router}>
        <PersistentStage
          RecoveryOverlay={ContextLossOverlay}
          client={client}
          db={db}
          layers={SCENE_LAYERS}
          canvasIntents={CANVAS_INTENTS}
          readHeights={readTerrainHeights}
          panTracker={panTracker}
          isInputBlocked={resolvedIsInputBlocked}
          onPointerCancelReady={match.setPointerCancel}
          onContextLost={match.handleContextLost}
          onContextRestored={match.handleContextRestored}
          onSoftwareRendererDetected={setSoftwareGl}
          activeMatch={match.stageMatchProps}
          terrainData={hubData.terrainData}
          foundryShowcase={hubData.foundryShowcase}
          createShowcaseGeometries={createShowcaseGeometries}
          equippedCorpsCounts={hubData.equippedCorpsCounts}
          unreadMailCount={hubData.hubModel.unreadMailCount}
          onDeployDiveComplete={match.handleDeployDiveComplete}
          onExitRiseComplete={match.handleExitRiseComplete}
        />
        {stageTransition.kind === 'deploy-dive' && (
          <>
            <HudTextPrewarm />
            <DeploymentWait
              key={stageTransition.startedAtMs}
              delayMs={STAGE_COMPILE_SAFETY_CAP_MS + stageTransition.durationMs}
              onCancel={match.cancelDeployment}
            />
          </>
        )}
        {effectiveScreen === 'title' && (
          <TitleOverlay
            {...hubData.sharedSaveOverlayProps}
            conqueredCount={hubData.hubModel.activeProject?.conqueredCount}
            totalSectors={hubData.hubModel.activeProject?.totalSectors}
            hasActiveProject={hubData.hubModel.activeProject !== null}
            onEnterHub={hubData.handleEnterHub}
          />
        )}
        {effectiveScreen === 'hub' && stageTransition.kind !== 'deploy-dive' && (
          <HubOverlay
            {...hubData.hubModel}
            {...hubData.sharedSaveOverlayProps}
            onSelectSector={hubData.handleSelectSector}
            onDeploy={match.deploySector}
            onEquipDoctrine={hubData.handleEquipDoctrine}
            onUnlockDoctrine={hubData.handleUnlockDoctrine}
            onUnlockFoundryNode={hubData.handleUnlockFoundryNode}
            onChooseDirective={hubData.handleChooseDirective}
            onAbandonProject={hubData.handleAbandonProject}
            onStartProject={hubData.handleStartProject}
            onStartNewProject={hubData.handleStartProject}
            onStartProjectById={hubData.handleStartProjectById}
            onMarkMailRead={hubData.handleMarkMailRead}
            onBackToTitle={hubData.handleBackToTitle}
            onSelectBuiltinVrm={hubData.handleSelectBuiltinVrm}
            onUploadCustomVrm={hubData.handleUploadCustomVrm}
            onClearCustomVrm={hubData.handleClearCustomVrm}
          />
        )}
        {isMatchView && match.activeMatch !== null && (
          <App
            key={match.matchKey}
            client={client}
            db={db}
            map={match.activeMatch.map}
            onRestart={match.restartMatch}
            onExitToHub={captureMode ? undefined : match.exitToHub}
            settlementSummary={match.settlementSummary}
            hasPendingOffer={hubData.hasPendingOffer}
            isHostile={match.activeMatch.isHostile}
          />
        )}
        <SystemMenu
          onRestart={match.restartMatch}
          onExitToHub={isMatchView && !captureMode ? match.exitToHub : undefined}
          mapName={localizedMapName}
          pauseDraftCount={isMatchView ? match.pauseDraftCount : 0}
        />
      </IntentContext.Provider>
    </ErrorBoundary>
  );
}
