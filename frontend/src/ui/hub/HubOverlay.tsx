// Level-2 Diegetic Hub Overlay floating over the live 3D Command Room:
// keeps Free Roam open with zero right briefing clutter, 5-station quick jump,
// anime-style E interact prompt, and level-by-level modal stack.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  WARDROBE_OVERLAY_ID,
  closeWardrobeOverlay,
  openWardrobeOverlay,
  stationOverlayId,
  useHubStageStore,
  type HubStationId,
} from '../../client/hub-stage-store';
import { useOverlayStore, type HubOverlayId } from '../../client/overlay-store';
import { usePreloadStore } from '../../client/preload-store';
import { useWarTableStore } from '../../client/war-table-store';
import type { BuiltinVrmId } from '../../host/vrm-storage';
import { cx } from '../kit/index';
import { AcademyModal } from './AcademyModal';
import { ContractsModal } from './ContractsModal';
import { DirectiveOfferModal } from './DirectiveOfferModal';
import { FoundryModal } from './FoundryModal';
import styles from './HubOverlay.module.css';
import { HubRecoveryBanners, HubSaveButton } from './HubShared';
import { MailDrawer } from './MailDrawer';
import { SaveManagerModal } from './SaveManagerModal';
import { StationInteractPrompt } from './StationInteractPrompt';
import { WardrobeModal } from './WardrobeModal';
import { WarTableFocusHud } from './WarTableFocusHud';
import type { HubScreenProps } from './types';
import { useStationOverlaySync } from './useStationOverlaySync';

export interface HubOverlayProps extends HubScreenProps {
  readonly onBackToTitle?: (() => void) | undefined;
  readonly onSelectBuiltinVrm?: ((builtinId: BuiltinVrmId) => void) | undefined;
  readonly onUploadCustomVrm?: ((file: File) => void | Promise<void>) | undefined;
  readonly onClearCustomVrm?: (() => void | Promise<void>) | undefined;
}

const STATIONS = [
  ['war-table', 'hub-wartable-btn', 'hub.station.war_table'],
  ['contracts', 'hub-contracts-btn', 'hub.station.contracts'],
  ['foundry', 'hub-foundry-btn', 'hub.station.foundry'],
  ['academy', 'hub-academy-btn', 'hub.station.academy'],
  ['wardrobe', 'hub-wardrobe-btn', 'hub.station.wardrobe'],
] as const satisfies readonly (readonly [HubStationId, string, string])[];

const noopAsync = (): void => undefined;

export function HubOverlay(props: HubOverlayProps) {
  const { t } = useTranslation();
  const stack = useOverlayStore((s) => s.stack);
  const loadingActive = usePreloadStore((s) => s.phase === 'loading' && s.overlayVisible);
  const activeStation = useHubStageStore((s) => s.activeStation);
  const nearbyStation = useHubStageStore((s) => s.nearbyStation);
  const avatarPref = useHubStageStore((s) => s.avatarPref);
  const avatarStatus = useHubStageStore((s) => s.avatarStatus);
  const [confirmSaveId, setConfirmSaveId] = useState<string | null>(null);

  const c = styles;
  const activeSaveKey = props.activeSaveId ?? '';
  const confirmAbandon = confirmSaveId !== null && confirmSaveId === activeSaveKey;
  const hasOpenOverlay = (id: HubOverlayId): boolean => stack.some((e) => e.id === id);
  const saveOpen = hasOpenOverlay('hub-save-manager');
  const mailOpen = hasOpenOverlay('hub-mail');
  const foundryOpen = hasOpenOverlay('hub-foundry');
  const academyOpen = hasOpenOverlay('hub-academy');
  const contractsOpen = hasOpenOverlay('hub-contracts');
  const wardrobeOpen = hasOpenOverlay(WARDROBE_OVERLAY_ID);
  const anyOverlayOpen = stack.length > 0 || props.pendingOffer !== null;
  const shellInert = anyOverlayOpen || loadingActive;

  useStationOverlaySync(
    activeStation,
    foundryOpen || academyOpen || contractsOpen || wardrobeOpen,
    wardrobeOpen,
    stack.length,
  );

  const openOverlay = (id: HubOverlayId): void => {
    if (id === 'hub-save-manager') setConfirmSaveId(null);
    useOverlayStore.getState().openHubOverlay(id, { dismissible: true });
  };
  const closeOverlay = (id: HubOverlayId): void => {
    useOverlayStore.getState().closeHubOverlay(id);
    const curStation = useHubStageStore.getState().activeStation;
    if (curStation !== null && stationOverlayId(curStation) === id) {
      useHubStageStore.getState().setActiveStation(null);
    }
  };
  const openSave = (): void => {
    openOverlay('hub-save-manager');
  };

  const isReadOnly =
    props.readOnlyReason === 'future_version' || props.readOnlyReason === 'corrupted';
  const selectedSector =
    props.sectors.find((s) => s.scenarioId === props.selectedScenarioId) ??
    props.sectors[0] ??
    null;
  const closeFoundry = (): void => {
    closeOverlay('hub-foundry');
  };
  const closeAcademy = (): void => {
    closeOverlay('hub-academy');
  };
  const closeContracts = (): void => {
    closeOverlay('hub-contracts');
  };
  const selectedScenarioId = selectedSector?.scenarioId ?? null;
  const selectedIdRef = useRef(selectedScenarioId);
  useEffect(() => {
    selectedIdRef.current = selectedScenarioId;
  }, [selectedScenarioId]);

  useEffect(() => {
    if (!confirmAbandon || anyOverlayOpen) return;
    return useOverlayStore.getState().registerEscapeInterceptor(() => {
      setConfirmSaveId(null);
      return true;
    }, null);
  }, [anyOverlayOpen, confirmAbandon]);

  useEffect(() => {
    if (activeStation === 'war-table') {
      useWarTableStore.getState().enterFocus(selectedIdRef.current);
    }
  }, [activeStation]);

  useEffect(() => {
    useWarTableStore.getState().registerActions({
      onSelectSector: props.onSelectSector,
      onDeploy: props.onDeploy,
      onSelectProject: props.onStartProjectById,
    });
    return () => {
      useWarTableStore.getState().registerActions(null);
    };
  }, [props.onDeploy, props.onSelectSector, props.onStartProjectById]);

  const activateStation = (station: HubStationId): void => {
    const stage = useHubStageStore.getState();
    stage.requestTeleport(station);
    if (station === 'war-table') {
      stage.setActiveStation(stage.activeStation === 'war-table' ? null : 'war-table');
      return;
    }
    stage.setActiveStation(station);
    const overlayId = stationOverlayId(station);
    if (overlayId === WARDROBE_OVERLAY_ID) openWardrobeOverlay();
    else if (overlayId !== undefined) openOverlay(overlayId);
  };

  const proj = props.activeProject;
  const promptStation = !shellInert && activeStation === null ? nearbyStation : null;
  const onSelectBuiltin = (builtinId: BuiltinVrmId): void => {
    if (props.onSelectBuiltinVrm !== undefined) {
      props.onSelectBuiltinVrm(builtinId);
      return;
    }
    const stage = useHubStageStore.getState();
    stage.setAvatarPref({ source: 'builtin', builtinId });
    stage.bumpAvatarVersion();
  };

  return (
    <>
      <div
        className={c['shell']}
        data-testid="hub-screen"
        inert={shellInert}
        aria-hidden={shellInert || undefined}
      >
        {activeStation === 'war-table' ? (
          <WarTableFocusHud
            activeProject={proj}
            sectors={props.sectors}
            selectedSector={selectedSector}
            activeDirectives={props.activeDirectives}
            doctrineGroups={props.doctrineGroups}
            isReadOnly={isReadOnly}
            hasPendingOffer={props.pendingOffer !== null}
            onExitFocus={() => {
              useHubStageStore.getState().setActiveStation(null);
            }}
            onSelectSector={props.onSelectSector}
            onSelectProjectById={props.onStartProjectById}
            onEquipDoctrine={props.onEquipDoctrine}
            onOpenContracts={() => {
              openOverlay('hub-contracts');
            }}
            onDeploy={props.onDeploy}
          />
        ) : (
          <>
            <header className={c['topBar']}>
              <div className={c['topLeft']}>
                <button
                  type="button"
                  className={c['backTitleBtn']}
                  data-testid="hub-back-title-btn"
                  aria-label={t('hub.back_to_title_aria')}
                  onClick={() => {
                    if (props.onBackToTitle !== undefined) props.onBackToTitle();
                    else useHubStageStore.getState().returnToTitle();
                  }}
                >
                  {t('hub.back_to_title')}
                </button>
                <div className={c['brandGroup']}>
                  <h1 className={c['title']}>{t('app.title')}</h1>
                  <span className={c['projectChip']}>
                    {proj !== null
                      ? t(proj.titleKey, { defaultValue: proj.titleKey })
                      : t('hub.project.empty_title')}
                  </span>
                </div>
                <div className={c['telemetryRow']}>
                  {proj !== null && (
                    <span className={c['statPill']}>
                      {t('hub.project.progress', {
                        conquered: proj.conqueredCount,
                        total: proj.totalSectors,
                      })}
                    </span>
                  )}
                  <span className={cx(c['statPill'], c['creditsPill'])}>
                    {t('hub.credits', { count: props.credits })}
                  </span>
                  <span
                    className={cx(c['statPill'], c['researchPill'])}
                    data-testid="hub-research-balance"
                  >
                    {t('hub.research_points', { count: props.researchPoints })}
                  </span>
                  <span
                    className={cx(c['statPill'], c['practicePill'])}
                    data-testid="hub-practice-balance"
                  >
                    {t('hub.practice_points', { count: props.practicePoints })}
                  </span>
                  {proj !== null && proj.kpis.length > 0 && (
                    <span className={c['statPill']} data-testid="hub-project-kpi-badge">
                      {t('hub.project.kpi_count', { count: proj.kpis.length })}
                    </span>
                  )}
                  {proj?.completed === true && (
                    <span className={cx(c['statPill'], c['completedPill'])}>
                      {t('hub.project.completed')}
                    </span>
                  )}
                  {proj === null ? (
                    <button
                      type="button"
                      className={c['projectActionBtn']}
                      disabled={isReadOnly}
                      onClick={props.onStartProject}
                    >
                      {t('hub.project.start_btn')}
                    </button>
                  ) : !proj.completed && confirmAbandon ? (
                    <div className={c['confirmInline']} role="alert">
                      <span>{t('hub.project.abandon_confirm')}</span>
                      <button
                        type="button"
                        className={c['projectActionBtn']}
                        onClick={() => {
                          setConfirmSaveId(null);
                        }}
                      >
                        {t('menu.cancel')}
                      </button>
                      <button
                        type="button"
                        className={c['projectActionBtn']}
                        disabled={isReadOnly}
                        onClick={() => {
                          setConfirmSaveId(null);
                          props.onAbandonProject();
                        }}
                      >
                        {t('hub.project.abandon_confirm_btn')}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className={c['projectActionBtn']}
                      disabled={isReadOnly}
                      onClick={() => {
                        if (proj.completed) props.onStartNewProject();
                        else setConfirmSaveId(activeSaveKey);
                      }}
                    >
                      {t(proj.completed ? 'hub.project.new_project' : 'hub.project.abandon')}
                    </button>
                  )}
                </div>
              </div>

              <div className={c['topRight']}>
                <HubSaveButton
                  saveDisplayName={props.saveDisplayName}
                  storageBackend={props.storageBackend}
                  isEphemeralBackend={props.isEphemeralBackend}
                  onClick={openSave}
                  className={cx(c['topBtn'], c['saveTopBtn'])}
                  labelClassName={c['saveBtnLabel']}
                  chipClassName={c['noopChip']}
                  prefixLabel={t('hub.save_code')}
                  prefixClassName={c['topBtnCode']}
                />
                <button
                  type="button"
                  className={c['topBtn']}
                  data-testid="hub-mail-btn"
                  onClick={() => {
                    openOverlay('hub-mail');
                  }}
                >
                  <span>{t('hub.mail.button')}</span>
                  {props.unreadMailCount > 0 && (
                    <span className={c['mailBadge']}>{props.unreadMailCount}</span>
                  )}
                </button>
                <button
                  type="button"
                  className={c['topBtn']}
                  data-testid="hub-settings-btn"
                  onClick={props.onOpenSettings}
                >
                  <span>{t('menu.settings')}</span>
                </button>
              </div>
            </header>

            <HubRecoveryBanners
              activeSaveId={props.activeSaveId}
              readOnlyReason={props.readOnlyReason}
              incompatibleSaveWarning={props.incompatibleSaveWarning}
              storageError={props.storageError}
              onOpenRecovery={openSave}
              stackClassName={c['bannerStack']}
            />

            {promptStation !== null && (
              <StationInteractPrompt station={promptStation} onActivate={activateStation} />
            )}

            <div className={c['bottomDock']}>
              <nav className={c['stationBar']} data-testid="hub-station-bar">
                {STATIONS.map(([id, testId, labelKey]) => {
                  const isAct = activeStation === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      data-testid={testId}
                      aria-pressed={isAct}
                      className={cx(
                        c['stationBtn'],
                        isAct && c['stationBtnActive'],
                        nearbyStation === id && !isAct && c['stationBtnNearby'],
                      )}
                      onClick={() => {
                        activateStation(id);
                      }}
                    >
                      {t(labelKey)}
                    </button>
                  );
                })}
              </nav>
            </div>
          </>
        )}
      </div>

      {props.pendingOffer !== null && (
        <DirectiveOfferModal
          offer={props.pendingOffer}
          onChooseDirective={props.onChooseDirective}
        />
      )}
      {saveOpen && (
        <SaveManagerModal
          saves={props.saves}
          activeSaveId={props.activeSaveId}
          storageBackend={props.storageBackend}
          isEphemeralBackend={props.isEphemeralBackend}
          readOnlyReason={props.readOnlyReason}
          storageError={props.storageError}
          backupsBySaveId={props.backupsBySaveId}
          onCreateSave={props.onCreateSave}
          onSwitchSave={props.onSwitchSave}
          onRenameSave={props.onRenameSave}
          onCreateBackup={props.onCreateBackup}
          onRestoreBackup={props.onRestoreBackup}
          onDeleteSave={props.onDeleteSave}
          onRequestBackups={props.onRequestBackups}
          onClose={() => {
            closeOverlay('hub-save-manager');
          }}
        />
      )}
      {mailOpen && (
        <MailDrawer
          mails={props.mails}
          unreadCount={props.unreadMailCount}
          onMarkMailRead={props.onMarkMailRead}
          onClose={() => {
            closeOverlay('hub-mail');
          }}
        />
      )}
      {foundryOpen && (
        <FoundryModal
          nodes={props.foundryNodes}
          researchPoints={props.researchPoints}
          readOnly={isReadOnly}
          onUnlockNode={props.onUnlockFoundryNode}
          onClose={closeFoundry}
        />
      )}
      {academyOpen && (
        <AcademyModal
          doctrineGroups={props.doctrineGroups}
          practicePoints={props.practicePoints}
          readOnly={isReadOnly}
          onUnlockDoctrine={props.onUnlockDoctrine}
          onEquipDoctrine={props.onEquipDoctrine}
          onClose={closeAcademy}
        />
      )}
      {contractsOpen && (
        <ContractsModal
          contracts={props.availableProjects}
          activeProject={proj}
          readOnly={isReadOnly}
          onSelectProject={(id) => {
            if (props.onStartProjectById !== undefined) props.onStartProjectById(id);
            else props.onStartProject();
          }}
          onClose={closeContracts}
        />
      )}
      {wardrobeOpen && (
        <WardrobeModal
          avatarPref={avatarPref}
          avatarStatus={avatarStatus}
          onSelectBuiltin={onSelectBuiltin}
          onUploadCustomVrm={props.onUploadCustomVrm ?? noopAsync}
          onClearCustomVrm={props.onClearCustomVrm ?? noopAsync}
          onClose={() => {
            closeWardrobeOverlay();
            if (useHubStageStore.getState().activeStation === 'wardrobe') {
              useHubStageStore.getState().setActiveStation(null);
            }
          }}
        />
      )}
    </>
  );
}
