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
  useStationOverlaySync,
  type HubStationId,
} from '../../client/hub-stage-store';
import { useOverlayStore, type HubOverlayId } from '../../client/overlay-store';
import { useWarTableStore } from '../../client/war-table-store';
import { cx } from '../kit/index';
import { AcademyModal } from './AcademyModal';
import { ContractsModal } from './ContractsModal';
import { DirectiveOfferModal } from './DirectiveOfferModal';
import { FoundryModal } from './FoundryModal';
import styles from './HubOverlay.module.css';
import { MailDrawer } from './MailDrawer';
import {
  HubRecoveryBanners,
  HubSaveButton,
  HubSaveSlotModal,
  resolveAllHubLayers,
} from './TitleOverlay';
import { WardrobeModal } from './WardrobeModal';
import { WarTableFocusHud } from './WarTableFocusHud';
import type { HubScreenProps } from './types';

export interface HubOverlayProps extends HubScreenProps {
  readonly onBackToTitle?: (() => void) | undefined;
  readonly onSelectBuiltinVrm?: ((builtinId: 'sensei' | 'sister') => void) | undefined;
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

const INTERACT_KEYS: Readonly<Record<HubStationId, readonly [string, string]>> = {
  'war-table': ['hub.interact.code_war_table', 'hub.interact.action_war_table'],
  contracts: ['hub.interact.code_contracts', 'hub.interact.action_contracts'],
  foundry: ['hub.interact.code_foundry', 'hub.interact.action_foundry'],
  academy: ['hub.interact.code_academy', 'hub.interact.action_academy'],
  wardrobe: ['hub.interact.code_wardrobe', 'hub.interact.action_wardrobe'],
};
const noopAsync = (): void => undefined;

function StationInteractIcon({ station }: { readonly station: HubStationId }) {
  if (station === 'war-table') {
    return (
      <svg viewBox="0 0 18 18" className={styles['interactIcon']} aria-hidden="true">
        <circle cx="9" cy="9" r="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <ellipse
          cx="9"
          cy="9"
          rx="7.5"
          ry="3.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          transform="rotate(-24 9 9)"
        />
        <circle cx="14.5" cy="6.2" r="1.3" fill="currentColor" />
      </svg>
    );
  }
  if (station === 'contracts') {
    return (
      <svg viewBox="0 0 18 18" className={styles['interactIcon']} aria-hidden="true">
        <path d="M4 2.5h7.5L14 5v10.5H4V2.5z" fill="none" stroke="currentColor" strokeWidth="1.4" />
        <path d="M6.5 8h5M6.5 11h5M6.5 13.5h3" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    );
  }
  if (station === 'foundry') {
    return (
      <svg viewBox="0 0 18 18" className={styles['interactIcon']} aria-hidden="true">
        <polygon
          points="9,2 15,5.5 15,12.5 9,16 3,12.5 3,5.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
        />
        <circle cx="9" cy="9" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    );
  }
  if (station === 'academy') {
    return (
      <svg viewBox="0 0 18 18" className={styles['interactIcon']} aria-hidden="true">
        <path
          d="M9 2.2l6 2.6v4.4c0 3.4-2.5 5.6-6 6.6-3.5-1-6-3.2-6-6.6V4.8l6-2.6z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
        />
        <path d="M9 6v5M6.8 8.5h4.4" stroke="currentColor" strokeWidth="1.3" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 18 18" className={styles['interactIcon']} aria-hidden="true">
      <circle cx="9" cy="5.5" r="2.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M4 15.5c.6-2.8 2.4-4.2 5-4.2s4.4 1.4 5 4.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
      />
    </svg>
  );
}

export function HubOverlay(props: HubOverlayProps) {
  const { t } = useTranslation();
  const stack = useOverlayStore((s) => s.stack);
  const activeStation = useHubStageStore((s) => s.activeStation);
  const nearbyStation = useHubStageStore((s) => s.nearbyStation);
  const avatarPref = useHubStageStore((s) => s.avatarPref);
  const avatarStatus = useHubStageStore((s) => s.avatarStatus);
  const [confirmSaveId, setConfirmSaveId] = useState<string | null>(null);

  const c = styles;
  const activeSaveKey = props.activeSaveId ?? '';
  const confirmAbandon = confirmSaveId !== null && confirmSaveId === activeSaveKey;
  const L = resolveAllHubLayers(stack);
  const anyOverlayOpen = stack.length > 0 || props.pendingOffer !== null;
  const openSave = (): void => {
    openOverlay('hub-save-manager');
  };
  useStationOverlaySync(
    activeStation,
    L.foundry.open || L.academy.open || L.contracts.open || L.wardrobe.open,
    L.wardrobe.open,
    stack.length,
  );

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
  const selectedIdRef = useRef(selectedSector?.scenarioId ?? null);
  useEffect(() => {
    selectedIdRef.current = selectedSector?.scenarioId ?? null;
  });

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
  const promptStation = !anyOverlayOpen && activeStation === null ? nearbyStation : null;
  const promptKeys = promptStation !== null ? INTERACT_KEYS[promptStation] : null;
  const onSelectBuiltin = (builtinId: 'sensei' | 'sister'): void => {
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
        inert={anyOverlayOpen}
        aria-hidden={anyOverlayOpen || undefined}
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
              classes={c}
            />

            {promptStation !== null && promptKeys !== null && (
              <button
                type="button"
                data-testid="hub-interact-prompt"
                className={c['interactPrompt']}
                onClick={() => {
                  activateStation(promptStation);
                }}
              >
                <span className={c['interactKeyWrap']} aria-hidden="true">
                  <span className={c['interactKeyHalo']} />
                  <span className={c['interactKeyDiamond']}>
                    <span className={c['interactKeyGlyph']}>{t('hub.interact.key_glyph')}</span>
                  </span>
                </span>
                <span className={c['interactRibbon']}>
                  <span className={c['interactBar']} aria-hidden="true" />
                  <StationInteractIcon station={promptStation} />
                  <span className={c['interactTextCol']}>
                    <span className={c['interactCode']} aria-hidden="true">
                      {t(promptKeys[0] as never)}
                    </span>
                    <span className={c['interactLabel']}>{t(promptKeys[1] as never)}</span>
                  </span>
                  <svg viewBox="0 0 16 14" className={c['interactChevrons']} aria-hidden="true">
                    <path
                      d="M2 2l4.5 5L2 12M8.5 2L13 7l-4.5 5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
              </button>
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
          {...L.offer.props}
        />
      )}
      {L.save.open && (
        <HubSaveSlotModal
          {...props}
          onClose={() => {
            closeOverlay('hub-save-manager');
          }}
          layerProps={L.save.props}
        />
      )}
      {L.mail.open && (
        <MailDrawer
          mails={props.mails}
          unreadCount={props.unreadMailCount}
          onMarkMailRead={props.onMarkMailRead}
          onClose={() => {
            closeOverlay('hub-mail');
          }}
          {...L.mail.props}
        />
      )}
      {L.foundry.open && (
        <FoundryModal
          nodes={props.foundryNodes}
          researchPoints={props.researchPoints}
          readOnly={isReadOnly}
          onUnlockNode={props.onUnlockFoundryNode}
          onClose={closeFoundry}
          {...L.foundry.props}
        />
      )}
      {L.academy.open && (
        <AcademyModal
          doctrineGroups={props.doctrineGroups}
          practicePoints={props.practicePoints}
          readOnly={isReadOnly}
          onUnlockDoctrine={props.onUnlockDoctrine}
          onEquipDoctrine={props.onEquipDoctrine}
          onClose={closeAcademy}
          {...L.academy.props}
        />
      )}
      {L.contracts.open && (
        <ContractsModal
          contracts={props.availableProjects}
          activeProject={proj}
          readOnly={isReadOnly}
          onSelectProject={(id) => {
            if (props.onStartProjectById !== undefined) props.onStartProjectById(id);
            else props.onStartProject();
          }}
          onClose={closeContracts}
          {...L.contracts.props}
        />
      )}
      {L.wardrobe.open && (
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
          {...L.wardrobe.props}
        />
      )}
    </>
  );
}
