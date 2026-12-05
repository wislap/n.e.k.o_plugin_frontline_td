// Level-2 Diegetic Hub Overlay floating over the live 3D Command Room:
// keeps the room & avatar open in the center while surfacing telemetry,
// 5-station quick jump, War Table sector briefing, Deploy CTA, and modals.
import { useState } from 'react';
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
import { formatClock } from '../../client/match-info';
import { useOverlayStore, type HubOverlayId } from '../../client/overlay-store';
import { cx } from '../kit/index';
import { AcademyModal } from './AcademyModal';
import { ContractsModal } from './ContractsModal';
import { DirectiveOfferModal } from './DirectiveOfferModal';
import { FoundryModal } from './FoundryModal';
import styles from './HubOverlay.module.css';
import { MailDrawer } from './MailDrawer';
import { MapThumbnail } from './MapThumbnail';
import {
  HubRecoveryBanners,
  HubSaveButton,
  HubSaveSlotModal,
  resolveAllHubLayers,
} from './TitleOverlay';
import { WardrobeModal } from './WardrobeModal';
import type { HubScreenProps, HubSectorView } from './types';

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

const stationLabel = (id: HubStationId) =>
  STATIONS.find((s) => s[0] === id)?.[2] ?? 'hub.station.war_table';
const noopAsync = (): void => undefined;

function SectorBriefingCard({
  sector,
  tr,
}: {
  readonly sector: HubSectorView;
  readonly tr: (k: string) => string;
}) {
  const { t } = useTranslation();
  const best = sector.record?.bestTicks;
  const bestText =
    best !== null && best !== undefined ? formatClock(best) : t('hub.sector.no_best_time');
  return (
    <div className={styles['briefingCard']}>
      <div className={styles['briefingHeader']}>
        <h3 className={styles['briefingTitle']}>{tr(sector.titleKey)}</h3>
        <span className={styles['badge']}>{t(`hub.difficulty.${sector.difficulty}`)}</span>
      </div>
      <MapThumbnail
        preview={sector.preview}
        label={tr(sector.titleKey)}
        className={styles['briefingThumb']}
      />
      <p className={styles['briefingDesc']}>{tr(sector.descKey)}</p>
      {sector.record !== undefined && (
        <div className={styles['recordLine']}>
          {t('hub.sector.record', {
            attempts: sector.record.attempts,
            wins: sector.record.wins,
            best: bestText,
          })}
        </div>
      )}
      {sector.borderBonuses.map((b) => (
        <div key={b.id} className={styles['bonusNote']}>
          {tr(b.titleKey)}
        </div>
      ))}
    </div>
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

  const tr = (key: string): string => t(key, { defaultValue: key });
  const isReadOnly =
    props.readOnlyReason === 'future_version' || props.readOnlyReason === 'corrupted';
  const selectedSector =
    props.sectors.find((s) => s.scenarioId === props.selectedScenarioId) ??
    props.sectors[0] ??
    null;
  const canDeploy =
    !isReadOnly &&
    selectedSector !== null &&
    selectedSector.unlocked &&
    props.pendingOffer === null;
  const selectedLockedText =
    selectedSector?.lockedReasonKey !== undefined
      ? tr(selectedSector.lockedReasonKey)
      : t('hub.sector.locked');

  const openOverlay = (id: HubOverlayId): void => {
    if (id === 'hub-save-manager') setConfirmSaveId(null);
    useOverlayStore.getState().openHubOverlay(id, { dismissible: true });
  };
  const closeOverlay = (id: HubOverlayId): void => {
    useOverlayStore.getState().closeHubOverlay(id);
    useHubStageStore.getState().setActiveStation(null);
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
  const doctrinePills = props.doctrineGroups.flatMap((g) =>
    g.options
      .filter((o) => o.unlocked !== false)
      .map((o) => ({ opt: o, equipped: o.id === g.equippedId })),
  );
  const showWarTableExit = !anyOverlayOpen && activeStation === 'war-table';
  const showNearbyPrompt = !anyOverlayOpen && nearbyStation !== null && activeStation === null;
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
                {proj !== null ? tr(proj.titleKey) : t('hub.project.empty_title')}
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

        <aside className={c['rightRail']} aria-label={t('hub.briefing.aria_label')}>
          <h2 className={c['sectionHeading']}>{t('hub.briefing.heading')}</h2>
          <div className={c['briefingScroll']}>
            <div className={c['sectorChips']} aria-label={t('hub.sectors.aria_label')}>
              {props.sectors.map((sec) => {
                const isSel = selectedSector?.scenarioId === sec.scenarioId;
                return (
                  <button
                    key={sec.scenarioId}
                    type="button"
                    data-testid={`hub-sector-${sec.localName}`}
                    aria-pressed={isSel}
                    className={cx(
                      c['sectorChip'],
                      isSel && c['sectorChipSelected'],
                      !sec.unlocked && c['sectorChipLocked'],
                    )}
                    onClick={() => {
                      props.onSelectSector(sec.scenarioId);
                    }}
                  >
                    <span>{tr(sec.titleKey)}</span>
                    {sec.conquered && (
                      <span className={c['chipTagOk']}>{t('hub.sector.conquered')}</span>
                    )}
                    {!sec.unlocked && (
                      <span className={c['chipTagWarn']}>{t('hub.sector.locked')}</span>
                    )}
                  </button>
                );
              })}
            </div>
            {selectedSector !== null ? (
              <SectorBriefingCard sector={selectedSector} tr={tr} />
            ) : (
              <p className={c['briefingDesc']}>{t('hub.sector.none_selected')}</p>
            )}
            {props.activeDirectives.length > 0 && (
              <div className={c['stripBlock']}>
                <span className={c['sectionHeading']}>{t('hub.briefing.directives_label')}</span>
                <div className={c['stripList']}>
                  {props.activeDirectives.map((dir) => (
                    <span key={dir.id} className={c['directivePill']} title={tr(dir.descKey)}>
                      {tr(dir.titleKey)}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <div className={c['stripBlock']}>
              <span className={c['sectionHeading']}>{t('hub.briefing.doctrines_label')}</span>
              <div className={c['stripList']}>
                {doctrinePills.map(({ opt, equipped }) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={equipped}
                    disabled={isReadOnly}
                    title={tr(opt.descKey)}
                    className={cx(c['doctrinePill'], equipped && c['doctrinePillActive'])}
                    onClick={() => {
                      props.onEquipDoctrine(opt.id);
                    }}
                  >
                    {tr(opt.titleKey)}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className={c['deployBar']}>
            {selectedSector !== null && !selectedSector.unlocked && (
              <p className={c['lockedHint']}>{selectedLockedText}</p>
            )}
            <button
              type="button"
              data-testid="hub-deploy-btn"
              className={c['deployBtn']}
              disabled={!canDeploy}
              onClick={() => {
                if (selectedSector !== null) props.onDeploy(selectedSector.scenarioId);
              }}
            >
              {t('hub.deploy_btn')}
            </button>
          </div>
        </aside>

        <div className={c['bottomDock']}>
          {(showNearbyPrompt || showWarTableExit) && (
            <button
              type="button"
              data-testid={showWarTableExit ? 'hub-exit-focus-btn' : 'hub-interact-prompt'}
              className={c['interactPrompt']}
              onClick={() => {
                if (showWarTableExit) useHubStageStore.getState().setActiveStation(null);
                else if (nearbyStation !== null) activateStation(nearbyStation);
              }}
            >
              {showWarTableExit
                ? t('hub.exit_focus')
                : t('hub.interact_prompt', {
                    station: t(
                      nearbyStation !== null
                        ? stationLabel(nearbyStation)
                        : 'hub.station.war_table',
                    ),
                  })}
            </button>
          )}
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
          onClose={() => {
            closeOverlay('hub-foundry');
          }}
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
          onClose={() => {
            closeOverlay('hub-academy');
          }}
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
          onClose={() => {
            closeOverlay('hub-contracts');
          }}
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
            useHubStageStore.getState().setActiveStation(null);
          }}
          {...L.wardrobe.props}
        />
      )}
    </>
  );
}
