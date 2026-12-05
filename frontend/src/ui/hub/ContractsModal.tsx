// Planet Contracts Board modal overlay (ADR 0077): browse single-sector and
// multi-sector contracts, inspect sector chains, rewards, and KPIs, and switch
// or launch contracts with safety confirmation when another contract is active.
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ContentId } from '../../core/index';
import { IconClose } from '../icons';
import { ActionButton, cx } from '../kit/index';
import { useModalFocusTrap } from '../use-modal-focus-trap';
import styles from './ContractsModal.module.css';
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

export function ContractsModal({
  contracts,
  activeProject,
  readOnly,
  onSelectProject,
  onClose,
  zIndex = 1000,
  isTopMost = true,
  inert = false,
}: ContractsModalProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [confirmProjectId, setConfirmProjectId] = useState<ContentId | null>(null);

  useModalFocusTrap({ containerRef: dialogRef, active: true, isTopMost });

  const hasIncompleteActive = activeProject !== null && !activeProject.completed;

  const startOrConfirm = (projectId: ContentId): void => {
    if (readOnly) return;
    if (hasIncompleteActive && confirmProjectId !== projectId) {
      setConfirmProjectId(projectId);
      return;
    }
    setConfirmProjectId(null);
    onSelectProject(projectId);
    onClose();
  };

  return (
    <div
      className={styles['backdrop']}
      style={{ zIndex }}
      inert={inert}
      aria-hidden={inert || undefined}
      role="dialog"
      aria-modal="true"
      aria-label={t('hub.contracts.title')}
      data-testid="hub-contracts-modal"
      onClick={(e) => {
        if (isTopMost && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div ref={dialogRef} className={styles['dialog']}>
        <header className={styles['header']}>
          <div className={styles['titleGroup']}>
            <h2 className={styles['title']}>{t('hub.contracts.title')}</h2>
          </div>
          <button
            type="button"
            className={styles['closeBtn']}
            onClick={onClose}
            title={t('hub.contracts.close')}
            aria-label={t('hub.contracts.close')}
            data-testid="contracts-close-btn"
          >
            <IconClose size={14} />
          </button>
        </header>

        <div className={styles['body']}>
          <p className={styles['subtitle']}>{t('hub.contracts.subtitle')}</p>
          <div className={styles['contractList']}>
            {contracts.map((opt) => {
              const isCurrentRunning = opt.active && hasIncompleteActive;
              const awaitingConfirm = confirmProjectId === opt.id;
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
      </div>
    </div>
  );
}
