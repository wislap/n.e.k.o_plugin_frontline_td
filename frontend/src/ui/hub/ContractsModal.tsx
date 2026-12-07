// Planet Contracts Board modal overlay (ADR 0077): browse single-sector and
// multi-sector contracts, inspect sector chains, rewards, and KPIs, and switch
// or launch contracts with safety confirmation when another contract is active.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isOverlayTopMost, useOverlayStore } from '../../client/overlay-store';
import type { ContentId } from '../../core/index';
import { ActionButton, cx } from '../kit/index';
import styles from './ContractsModal.module.css';
import { HubModalShell, hubModalShellStyles } from './HubModalShell';
import type { HubProjectOptionView, HubProjectView } from './types';

export interface ContractsModalProps {
  readonly contracts: readonly HubProjectOptionView[];
  readonly activeProject: HubProjectView | null;
  readonly readOnly: boolean;
  readonly onSelectProject: (projectId: ContentId) => void;
  readonly onClose: () => void;
  readonly zIndex?: number | undefined;
  readonly isTopMost?: boolean | undefined;
  readonly inert?: boolean | undefined;
}

const MODAL_TEST_ID = 'hub-contracts-modal';
const CLOSE_BTN_TEST_ID = 'contracts-close-btn';

export function ContractsModal({
  contracts,
  activeProject,
  readOnly,
  onSelectProject,
  onClose,
  zIndex,
  isTopMost: isTopMostProp,
  inert,
}: ContractsModalProps) {
  const { t } = useTranslation();
  const stack = useOverlayStore((s) => s.stack);
  const inStack = stack.some((entry) => entry.id === 'hub-contracts');
  const isTopMost =
    isTopMostProp ?? (inStack ? isOverlayTopMost(stack, 'hub-contracts') : stack.length === 0);
  const [confirmProjectId, setConfirmProjectId] = useState<ContentId | null>(null);

  const hasIncompleteActive = activeProject !== null && !activeProject.completed;
  const activeConfirmId = hasIncompleteActive ? confirmProjectId : null;

  useEffect(() => {
    if (!isTopMost || activeConfirmId === null) return;
    return useOverlayStore.getState().registerEscapeInterceptor(() => {
      setConfirmProjectId(null);
      return true;
    });
  }, [activeConfirmId, isTopMost]);

  const startOrConfirm = (projectId: ContentId): void => {
    if (readOnly) return;
    if (hasIncompleteActive && activeConfirmId !== projectId) {
      setConfirmProjectId(projectId);
      return;
    }
    setConfirmProjectId(null);
    onSelectProject(projectId);
    onClose();
  };

  return (
    <HubModalShell
      overlayId="hub-contracts"
      size="xl"
      ariaLabel={t('hub.contracts.title')}
      data-testid={MODAL_TEST_ID}
      title={t('hub.contracts.title')}
      closeLabel={t('hub.contracts.close')}
      closeTestId={CLOSE_BTN_TEST_ID}
      onClose={onClose}
      zIndex={zIndex}
      isTopMost={isTopMostProp}
      inert={inert}
    >
      <div className={hubModalShellStyles['body']}>
        <p className={hubModalShellStyles['subtitle']}>{t('hub.contracts.subtitle')}</p>
        <div className={styles['contractList']}>
          {contracts.map((opt) => {
            const isCurrentRunning = opt.active && hasIncompleteActive;
            const awaitingConfirm = activeConfirmId === opt.id;
            return (
              <article
                key={opt.id}
                data-testid={`contract-card-${opt.id}`}
                className={cx(styles['contractCard'], opt.active && styles['contractCardActive'])}
              >
                <div className={styles['cardHeader']}>
                  <div className={styles['cardTitleWrap']}>
                    <h3 className={styles['cardTitle']}>
                      {t(opt.titleKey, { defaultValue: opt.titleKey })}
                    </h3>
                    <div className={styles['badgeRow']}>
                      <span className={styles['tierBadge']}>
                        {t(`hub.project.tier.${opt.tier}`)}
                      </span>
                      {opt.active && (
                        <span className={styles['activeBadge']}>
                          {t('hub.contracts.active_badge')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <p className={styles['cardDesc']}>
                  {t(opt.descKey, { defaultValue: opt.descKey })}
                </p>

                <div className={styles['metaRow']}>
                  <span className={styles['metaLabel']}>{t('hub.contracts.sectors_label')}</span>
                  <div className={styles['chipRow']}>
                    {opt.sectorTitleKeys.map((key) => (
                      <span key={key} className={styles['chip']}>
                        {t(key, { defaultValue: key })}
                      </span>
                    ))}
                  </div>
                </div>

                <div className={styles['metaRow']}>
                  <span className={styles['metaLabel']}>{t('hub.contracts.rewards_label')}</span>
                  <div className={styles['chipRow']}>
                    <span className={styles['chip']}>
                      {t('hub.credits', { count: opt.totalBaseCredits })}
                    </span>
                    <span className={styles['chip']}>
                      {t('hub.research_points', { count: opt.totalBaseResearch })}
                    </span>
                    <span className={styles['chip']}>
                      {t('hub.practice_points', { count: opt.totalBasePractice })}
                    </span>
                  </div>
                </div>

                {opt.kpis.length > 0 && (
                  <div className={styles['kpiBox']}>
                    <div className={styles['metaLabel']}>{t('hub.contracts.kpis_label')}</div>
                    {opt.kpis.map((kpi) => (
                      <div key={kpi.id} className={styles['kpiRow']}>
                        <div className={styles['kpiInfo']}>
                          <span className={styles['kpiTitle']}>
                            {t(kpi.titleKey, { defaultValue: kpi.titleKey })}
                          </span>
                          <span className={styles['kpiDesc']}>
                            {t(kpi.descKey, {
                              threshold: kpi.threshold,
                              defaultValue: kpi.descKey,
                            })}
                          </span>
                        </div>
                        <span className={styles['kpiReward']}>
                          {t('hub.contracts.kpi_reward', {
                            credits: kpi.rewardCredits,
                            research: kpi.rewardResearch,
                            practice: kpi.rewardPractice,
                          })}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                <div className={styles['cardActions']}>
                  {isCurrentRunning ? (
                    <ActionButton variant="default" size="sm" disabled>
                      {t('hub.contracts.active_badge')}
                    </ActionButton>
                  ) : awaitingConfirm ? (
                    <div className={styles['confirmBar']} role="alert">
                      <span>{t('hub.contracts.confirm_switch')}</span>
                      <div className={styles['confirmBtns']}>
                        <ActionButton
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setConfirmProjectId(null);
                          }}
                        >
                          {t('menu.cancel')}
                        </ActionButton>
                        <ActionButton
                          variant="danger"
                          size="sm"
                          disabled={readOnly}
                          data-testid={`contract-confirm-${opt.id}`}
                          onClick={() => {
                            startOrConfirm(opt.id);
                          }}
                        >
                          {t('hub.contracts.confirm_switch_btn')}
                        </ActionButton>
                      </div>
                    </div>
                  ) : (
                    <ActionButton
                      variant="primary"
                      size="sm"
                      disabled={readOnly}
                      data-testid={`contract-start-${opt.id}`}
                      onClick={() => {
                        startOrConfirm(opt.id);
                      }}
                    >
                      {hasIncompleteActive
                        ? t('hub.contracts.switch_btn')
                        : t('hub.contracts.accept_btn')}
                    </ActionButton>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </HubModalShell>
  );
}
