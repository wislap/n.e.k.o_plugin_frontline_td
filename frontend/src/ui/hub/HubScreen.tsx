// Command Hub shell (ADR 0071): displays save slot status, read-only recovery
// isolation, audit mail, project progress, sector cards, doctrines, and Deploy.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatClock } from '../../client/match-info';
import { useOverlayStore, type HubOverlayId, type OverlayEntry } from '../../client/overlay-store';
import { ActionButton, cx } from '../kit/index';
import { AcademyModal } from './AcademyModal';
import { ContractsModal } from './ContractsModal';
import { DirectiveOfferModal } from './DirectiveOfferModal';
import { FoundryModal } from './FoundryModal';
import styles from './HubScreen.module.css';
import { MailDrawer } from './MailDrawer';
import { MapThumbnail } from './MapThumbnail';
import { SaveManagerModal } from './SaveManagerModal';
import type { HubScreenProps, HubSectorView } from './types';

function SectorCard({
  sector,
  isSelected,
  onSelect,
  tr,
}: {
  readonly sector: HubSectorView;
  readonly isSelected: boolean;
  readonly onSelect: (id: HubSectorView['scenarioId']) => void;
  readonly tr: (key: string) => string;
}) {
  const { t } = useTranslation();
  const lockedLabel =
    sector.lockedReasonKey !== undefined ? tr(sector.lockedReasonKey) : t('hub.sector.locked');
  return (
    <button
      type="button"
      data-testid={`hub-sector-${sector.localName}`}
      aria-pressed={isSelected}
      className={cx(
        styles['sectorCard'],
        isSelected && styles['sectorCardSelected'],
        !sector.unlocked && styles['sectorCardLocked'],
      )}
      onClick={() => {
        onSelect(sector.scenarioId);
      }}
    >
      <MapThumbnail
        preview={sector.preview}
        label={tr(sector.titleKey)}
        className={styles['sectorThumb']}
      />
      <div className={styles['sectorInfo']}>
        <div className={styles['sectorTitleRow']}>
          <span className={styles['sectorTitle']}>{tr(sector.titleKey)}</span>
          <div className={styles['badgeRow']}>
            <span className={styles['badge']}>{t(`hub.difficulty.${sector.difficulty}`)}</span>
            {sector.conquered && (
              <span className={cx(styles['badge'], styles['badgeConquered'])}>
                {t('hub.sector.conquered')}
              </span>
            )}
            {!sector.unlocked && (
              <span className={cx(styles['badge'], styles['badgeLocked'])}>{lockedLabel}</span>
            )}
          </div>
        </div>
        <p className={styles['sectorDesc']}>{tr(sector.descKey)}</p>
        {sector.borderBonuses.length > 0 && (
          <div className={styles['chipList']}>
            {sector.borderBonuses.map((bonus) => (
              <span key={bonus.id} className={styles['bonusChip']}>
                {tr(bonus.titleKey)}
              </span>
            ))}
          </div>
        )}
      </div>
    </button>
  );
}

function resolveOverlayLayer(
  stack: readonly OverlayEntry[],
  id: HubOverlayId,
): { readonly zIndex: number; readonly isTopMost: boolean; readonly inert: boolean } {
  const idx = stack.findIndex((e) => e.id === id);
  const zIndex = idx >= 0 ? 1000 + idx * 10 : 1000;
  const isTopMost = idx >= 0 ? stack[stack.length - 1]?.id === id : stack.length === 0;
  return { zIndex, isTopMost, inert: !isTopMost };
}

export function HubScreen(props: HubScreenProps) {
  const { t } = useTranslation();
  const stack = useOverlayStore((s) => s.stack);
  const [confirmAbandonSaveId, setConfirmAbandonSaveId] = useState<string | null>(null);
  const activeSaveKey = props.activeSaveId ?? '';
  const confirmAbandon = confirmAbandonSaveId !== null && confirmAbandonSaveId === activeSaveKey;

  const anyOverlayOpen = stack.length > 0 || props.pendingOffer !== null;
  const saveOpen = stack.some((e) => e.id === 'hub-save-manager');
  const mailOpen = stack.some((e) => e.id === 'hub-mail');
  const foundryOpen = stack.some((e) => e.id === 'hub-foundry');
  const academyOpen = stack.some((e) => e.id === 'hub-academy');
  const contractsOpen = stack.some((e) => e.id === 'hub-contracts');

  const tr = (key: string): string => t(key, { defaultValue: key });
  const isReadOnly =
    props.readOnlyReason === 'future_version' || props.readOnlyReason === 'corrupted';
  const showRecoveryBanner = isReadOnly || props.incompatibleSaveWarning !== undefined;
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
  const openSaveManager = (): void => {
    setConfirmAbandonSaveId(null);
    useOverlayStore.getState().openHubOverlay('hub-save-manager', { dismissible: true });
  };
  const openMailDrawer = (): void => {
    useOverlayStore.getState().openHubOverlay('hub-mail', { dismissible: true });
  };
  const openFoundry = (): void => {
    useOverlayStore.getState().openHubOverlay('hub-foundry', { dismissible: true });
  };
  const openAcademy = (): void => {
    useOverlayStore.getState().openHubOverlay('hub-academy', { dismissible: true });
  };
  const openContracts = (): void => {
    useOverlayStore.getState().openHubOverlay('hub-contracts', { dismissible: true });
  };
  const closeSaveManager = (): void => {
    useOverlayStore.getState().closeHubOverlay('hub-save-manager');
  };
  const closeMailDrawer = (): void => {
    useOverlayStore.getState().closeHubOverlay('hub-mail');
  };
  const closeFoundry = (): void => {
    useOverlayStore.getState().closeHubOverlay('hub-foundry');
  };
  const closeAcademy = (): void => {
    useOverlayStore.getState().closeHubOverlay('hub-academy');
  };
  const closeContracts = (): void => {
    useOverlayStore.getState().closeHubOverlay('hub-contracts');
  };
  const proj = props.activeProject;
  const recoveryMessage =
    props.readOnlyReason === 'corrupted'
      ? t('hub.save.corrupted_warning', { saveId: props.activeSaveId ?? '' })
      : props.readOnlyReason === 'future_version'
        ? t('hub.save.future_version_warning', {
            saveId: props.incompatibleSaveWarning?.saveId ?? props.activeSaveId ?? '',
            version: props.incompatibleSaveWarning?.version ?? '?',
          })
        : t('hub.save.incompatible_warning', {
            saveId: props.incompatibleSaveWarning?.saveId ?? props.activeSaveId ?? '',
            version: props.incompatibleSaveWarning?.version ?? '?',
          });
  const cancelAbandon = (): void => {
    setConfirmAbandonSaveId(null);
  };

  return (
    <>
      <div
        className={styles['shell']}
        data-testid="hub-screen"
        inert={anyOverlayOpen}
        aria-hidden={anyOverlayOpen || undefined}
      >
        <header className={styles['topBar']}>
          <div className={styles['brand']}>
            <span className={styles['kicker']}>{t('hub.kicker')}</span>
            <h1 className={styles['title']}>{t('app.title')}</h1>
          </div>

          <div className={styles['topActions']}>
            <button
              type="button"
              className={cx(styles['topBtn'], styles['saveTopBtn'])}
              data-testid="hub-save-btn"
              onClick={openSaveManager}
            >
              <span className={styles['saveBtnLabel']}>
                {t('hub.save.badge_label', { name: props.saveDisplayName })}
              </span>
              {props.isEphemeralBackend && (
                <span className={styles['noopChip']}>
                  {t(
                    props.storageBackend === 'noop'
                      ? 'hub.save.noop_badge'
                      : 'hub.save.ephemeral_badge',
                  )}
                </span>
              )}
            </button>

            <button
              type="button"
              className={styles['topBtn']}
              data-testid="hub-mail-btn"
              onClick={openMailDrawer}
            >
              <span>{t('hub.mail.button')}</span>
              {props.unreadMailCount > 0 && (
                <span className={styles['mailBadge']}>{props.unreadMailCount}</span>
              )}
            </button>

            <button
              type="button"
              className={styles['topBtn']}
              data-testid="hub-settings-btn"
              onClick={props.onOpenSettings}
            >
              <span>{t('menu.settings')}</span>
            </button>
          </div>
        </header>

        {showRecoveryBanner && (
          <div className={styles['warningBar']} role="alert" data-testid="hub-readonly-banner">
            <span>{recoveryMessage}</span>
            <button
              type="button"
              className={styles['recoveryBtn']}
              data-testid="hub-recovery-save-btn"
              onClick={openSaveManager}
            >
              {t('hub.save.open_manager_recovery')}
            </button>
          </div>
        )}

        {props.storageError !== undefined &&
          props.storageError !== null &&
          props.storageError.length > 0 && (
            <div className={styles['errorBar']} role="alert" data-testid="hub-storage-error">
              {tr(props.storageError)}
            </div>
          )}

        <div className={styles['workspace']}>
          <section className={styles['leftPane']} aria-label={t('hub.sectors.aria_label')}>
            <div className={styles['card']}>
              <div className={styles['projectHeader']}>
                <div>
                  <h2 className={styles['projectTitle']}>
                    {proj !== null ? tr(proj.titleKey) : t('hub.project.empty_title')}
                  </h2>
                  <p className={styles['projectDesc']}>
                    {proj !== null ? tr(proj.descKey) : t('hub.project.empty')}
                  </p>
                </div>
                <div className={styles['projectStats']}>
                  {proj !== null && (
                    <span className={styles['statPill']}>
                      {t('hub.project.progress', {
                        conquered: proj.conqueredCount,
                        total: proj.totalSectors,
                      })}
                    </span>
                  )}
                  <span className={cx(styles['statPill'], styles['creditsPill'])}>
                    {t('hub.credits', { count: props.credits })}
                  </span>
                  <span
                    className={cx(styles['statPill'], styles['researchPill'])}
                    data-testid="hub-research-balance"
                  >
                    {t('hub.research_points', { count: props.researchPoints })}
                  </span>
                  <span
                    className={cx(styles['statPill'], styles['practicePill'])}
                    data-testid="hub-practice-balance"
                  >
                    {t('hub.practice_points', { count: props.practicePoints })}
                  </span>
                  {proj !== null && proj.kpis.length > 0 && (
                    <span className={styles['statPill']} data-testid="hub-project-kpi-badge">
                      {t('hub.project.kpi_count', { count: proj.kpis.length })}
                    </span>
                  )}
                  {proj?.completed === true && (
                    <span className={cx(styles['statPill'], styles['completedPill'])}>
                      {t('hub.project.completed')}
                    </span>
                  )}
                </div>
              </div>
              {proj === null ? (
                <div className={styles['projectActions']}>
                  <ActionButton
                    variant="primary"
                    size="md"
                    disabled={isReadOnly}
                    onClick={props.onStartProject}
                  >
                    {t('hub.project.start_btn')}
                  </ActionButton>
                  <div className={styles['facilityRow']}>
                    <button
                      type="button"
                      className={styles['facilityBtn']}
                      data-testid="hub-contracts-btn"
                      onClick={openContracts}
                    >
                      {t('hub.contracts.button')}
                    </button>
                    <button
                      type="button"
                      className={styles['facilityBtn']}
                      data-testid="hub-foundry-btn"
                      onClick={openFoundry}
                    >
                      {t('hub.foundry.button')}
                    </button>
                    <button
                      type="button"
                      className={styles['facilityBtn']}
                      data-testid="hub-academy-btn"
                      onClick={openAcademy}
                    >
                      {t('hub.academy.button')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className={styles['projectActions']}>
                  {!proj.completed && confirmAbandon ? (
                    <div className={styles['confirmInline']} role="alert">
                      <span>{t('hub.project.abandon_confirm')}</span>
                      <div className={styles['confirmBtns']}>
                        <ActionButton variant="ghost" size="sm" onClick={cancelAbandon}>
                          {t('menu.cancel')}
                        </ActionButton>
                        <ActionButton
                          variant="danger"
                          size="sm"
                          disabled={isReadOnly}
                          onClick={() => {
                            setConfirmAbandonSaveId(null);
                            props.onAbandonProject();
                          }}
                        >
                          {t('hub.project.abandon_confirm_btn')}
                        </ActionButton>
                      </div>
                    </div>
                  ) : (
                    <>
                      <ActionButton
                        variant={proj.completed ? 'primary' : 'default'}
                        size="sm"
                        disabled={isReadOnly}
                        onClick={() => {
                          if (proj.completed) {
                            props.onStartNewProject();
                          } else {
                            setConfirmAbandonSaveId(activeSaveKey);
                          }
                        }}
                      >
                        {t(proj.completed ? 'hub.project.new_project' : 'hub.project.abandon')}
                      </ActionButton>
                      <div className={styles['facilityRow']}>
                        <button
                          type="button"
                          className={styles['facilityBtn']}
                          data-testid="hub-contracts-btn"
                          onClick={openContracts}
                        >
                          {t('hub.contracts.button')}
                        </button>
                        <button
                          type="button"
                          className={styles['facilityBtn']}
                          data-testid="hub-foundry-btn"
                          onClick={openFoundry}
                        >
                          {t('hub.foundry.button')}
                        </button>
                        <button
                          type="button"
                          className={styles['facilityBtn']}
                          data-testid="hub-academy-btn"
                          onClick={openAcademy}
                        >
                          {t('hub.academy.button')}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>

            <h2 className={styles['sectionHeading']}>{t('hub.sectors.heading')}</h2>
            <div className={styles['sectorList']}>
              {props.sectors.map((sector) => (
                <SectorCard
                  key={sector.scenarioId}
                  sector={sector}
                  isSelected={selectedSector?.scenarioId === sector.scenarioId}
                  onSelect={props.onSelectSector}
                  tr={tr}
                />
              ))}
            </div>
          </section>

          <section className={styles['rightPane']} aria-label={t('hub.briefing.aria_label')}>
            <div className={styles['card']}>
              {selectedSector !== null ? (
                <>
                  <div className={styles['briefingHeader']}>
                    <div>
                      <h2 className={styles['briefingTitle']}>{tr(selectedSector.titleKey)}</h2>
                      <p className={styles['projectDesc']}>{tr(selectedSector.descKey)}</p>
                    </div>
                    <span className={styles['badge']}>
                      {t(`hub.difficulty.${selectedSector.difficulty}`)}
                    </span>
                  </div>
                  {selectedSector.record !== undefined && (
                    <div className={styles['recordLine']}>
                      {t('hub.sector.record', {
                        attempts: selectedSector.record.attempts,
                        wins: selectedSector.record.wins,
                        best:
                          selectedSector.record.bestTicks !== null
                            ? formatClock(selectedSector.record.bestTicks)
                            : t('hub.sector.no_best_time'),
                      })}
                    </div>
                  )}
                  {selectedSector.borderBonuses.length > 0 && (
                    <div className={styles['bonusPanel']}>
                      {selectedSector.borderBonuses.map((bonus) => (
                        <div key={bonus.id}>
                          <div className={styles['bonusTitle']}>{tr(bonus.titleKey)}</div>
                          <div className={styles['bonusDesc']}>{tr(bonus.descKey)}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <p className={styles['mutedText']}>{t('hub.sector.none_selected')}</p>
              )}
            </div>

            <div className={styles['card']}>
              <h3 className={styles['sectionHeading']}>{t('hub.directives.title')}</h3>
              {props.activeDirectives.length === 0 ? (
                <p className={styles['mutedText']}>{t('hub.directives.empty')}</p>
              ) : (
                <div className={styles['chipList']}>
                  {props.activeDirectives.map((dir) => (
                    <div key={dir.id} className={styles['directiveChip']}>
                      <span className={styles['directiveTitle']}>{tr(dir.titleKey)}</span>
                      <span className={styles['directiveDesc']}>{tr(dir.descKey)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className={styles['card']}>
              <h3 className={styles['sectionHeading']}>{t('hub.doctrines.title')}</h3>
              {props.doctrineGroups.map((group) => {
                const unlockedOptions = group.options.filter((opt) => opt.unlocked !== false);
                if (unlockedOptions.length === 0) return null;
                return (
                  <div key={group.groupId} className={styles['doctrineGroup']}>
                    <span className={styles['groupLabel']}>{tr(group.titleKey)}</span>
                    <div className={styles['doctrineRow']}>
                      {unlockedOptions.map((opt) => {
                        const equipped = opt.id === group.equippedId;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            aria-pressed={equipped}
                            disabled={isReadOnly}
                            className={cx(
                              styles['doctrineBtn'],
                              equipped && styles['doctrineBtnActive'],
                            )}
                            onClick={() => {
                              props.onEquipDoctrine(opt.id);
                            }}
                          >
                            <span className={styles['doctrineTitle']}>{tr(opt.titleKey)}</span>
                            <span className={styles['doctrineDesc']}>{tr(opt.descKey)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className={styles['deployBar']}>
              {selectedSector !== null && !selectedSector.unlocked && (
                <p className={styles['mutedText']}>{selectedLockedText}</p>
              )}
              <button
                type="button"
                data-testid="hub-deploy-btn"
                className={styles['deployBtn']}
                disabled={!canDeploy}
                onClick={() => {
                  if (selectedSector !== null) props.onDeploy(selectedSector.scenarioId);
                }}
              >
                {t('hub.deploy_btn')}
              </button>
            </div>
          </section>
        </div>
      </div>

      {props.pendingOffer !== null && (
        <DirectiveOfferModal
          offer={props.pendingOffer}
          onChooseDirective={props.onChooseDirective}
          {...resolveOverlayLayer(stack, 'hub-directive-offer')}
        />
      )}
      {saveOpen && (
        <SaveManagerModal
          {...props}
          onClose={closeSaveManager}
          {...resolveOverlayLayer(stack, 'hub-save-manager')}
        />
      )}
      {mailOpen && (
        <MailDrawer
          mails={props.mails}
          unreadCount={props.unreadMailCount}
          onMarkMailRead={props.onMarkMailRead}
          onClose={closeMailDrawer}
          {...resolveOverlayLayer(stack, 'hub-mail')}
        />
      )}
      {foundryOpen && (
        <FoundryModal
          nodes={props.foundryNodes}
          researchPoints={props.researchPoints}
          readOnly={isReadOnly}
          onUnlockNode={props.onUnlockFoundryNode}
          onClose={closeFoundry}
          {...resolveOverlayLayer(stack, 'hub-foundry')}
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
          {...resolveOverlayLayer(stack, 'hub-academy')}
        />
      )}
      {contractsOpen && (
        <ContractsModal
          contracts={props.availableProjects}
          activeProject={proj}
          readOnly={isReadOnly}
          onSelectProject={(projectId) => {
            if (props.onStartProjectById !== undefined) {
              props.onStartProjectById(projectId);
            } else {
              props.onStartProject();
            }
          }}
          onClose={closeContracts}
          {...resolveOverlayLayer(stack, 'hub-contracts')}
        />
      )}
    </>
  );
}
