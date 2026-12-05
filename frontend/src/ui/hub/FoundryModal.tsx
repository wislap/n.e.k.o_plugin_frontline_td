// Engineering Foundry modal overlay (ADR 0076): unlocks permanent tactical
// structures and unit tech lines using Research Points.
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { ContentId } from '../../core/index';
import { IconClose } from '../icons';
import { ActionButton, cx } from '../kit/index';
import { useModalFocusTrap } from '../use-modal-focus-trap';
import styles from './FoundryModal.module.css';
import type { FoundryBranch, HubFoundryNodeView } from './types';

export interface FoundryModalProps {
  readonly nodes: readonly HubFoundryNodeView[];
  readonly researchPoints: number;
  readonly readOnly: boolean;
  readonly onUnlockNode: (nodeId: ContentId) => void;
  readonly onClose: () => void;
  readonly zIndex?: number | undefined;
  readonly isTopMost?: boolean | undefined;
  readonly inert?: boolean | undefined;
}

const BRANCH_ORDER: readonly FoundryBranch[] = ['air_defense', 'fire_support', 'heavy_recon'];

export function FoundryModal({
  nodes,
  researchPoints,
  readOnly,
  onUnlockNode,
  onClose,
  zIndex = 1000,
  isTopMost = true,
  inert = false,
}: FoundryModalProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);

  useModalFocusTrap({ containerRef: dialogRef, active: true, isTopMost });

  const orderedBranches: string[] = [
    ...BRANCH_ORDER,
    ...Array.from(new Set(nodes.map((n) => n.branch))).filter(
      (branch) => !(BRANCH_ORDER as readonly string[]).includes(branch),
    ),
  ];

  return (
    <div
      className={styles['backdrop']}
      style={{ zIndex }}
      inert={inert}
      aria-hidden={inert || undefined}
      role="dialog"
      aria-modal="true"
      aria-label={t('hub.foundry.title')}
      data-testid="hub-foundry-modal"
      onClick={(e) => {
        if (isTopMost && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div ref={dialogRef} className={styles['dialog']}>
        <header className={styles['header']}>
          <div className={styles['titleGroup']}>
            <h2 className={styles['title']}>{t('hub.foundry.title')}</h2>
            <span className={styles['balancePill']} data-testid="foundry-research-balance">
              {t('hub.research_points', { count: researchPoints })}
            </span>
          </div>
          <button
            type="button"
            className={styles['closeBtn']}
            onClick={onClose}
            title={t('hub.foundry.close')}
            aria-label={t('hub.foundry.close')}
            data-testid="foundry-close-btn"
          >
            <IconClose size={14} />
          </button>
        </header>

        <div className={styles['body']}>
          <p className={styles['subtitle']}>{t('hub.foundry.subtitle')}</p>
          <div className={styles['branchGrid']}>
            {orderedBranches.map((branch) => {
              const branchNodes = nodes.filter((n) => n.branch === branch);
              if (branchNodes.length === 0) return null;
              return (
                <section key={branch} className={styles['branchCard']}>
                  <h3 className={styles['branchTitle']}>
                    {t(`hub.foundry.branch.${branch}`, { defaultValue: branch })}
                  </h3>
                  <div className={styles['nodeList']}>
                    {branchNodes.map((node) => {
                      const canUnlock = !readOnly && node.status === 'available';
                      const unlocked = node.status === 'unlocked';
                      const prereqTitles = node.prerequisiteTitleKeys.map((k) =>
                        t(k, { defaultValue: k }),
                      );
                      return (
                        <article
                          key={node.id}
                          data-testid={`foundry-node-${node.id}`}
                          className={cx(styles['nodeCard'], unlocked && styles['nodeCardUnlocked'])}
                        >
                          <div className={styles['nodeHeader']}>
                            <span className={styles['nodeTitle']}>
                              {t(node.titleKey, { defaultValue: node.titleKey })}
                            </span>
                            <span
                              className={cx(
                                styles['statusTag'],
                                unlocked
                                  ? styles['statusUnlocked']
                                  : node.status === 'available'
                                    ? styles['statusAvailable']
                                    : styles['statusLocked'],
                              )}
                            >
                              {unlocked
                                ? t('hub.foundry.status_unlocked')
                                : t('hub.foundry.cost_research', { count: node.costResearch })}
                            </span>
                          </div>
                          <p className={styles['nodeDesc']}>
                            {t(node.descKey, { defaultValue: node.descKey })}
                          </p>
                          {(node.grantsStructureKey !== null || node.grantsUnitKey !== null) && (
                            <div className={styles['grantList']}>
                              {node.grantsStructureKey !== null && (
                                <span className={styles['grantChip']}>
                                  {t(node.grantsStructureKey, {
                                    defaultValue: node.grantsStructureKey,
                                  })}
                                </span>
                              )}
                              {node.grantsUnitKey !== null && (
                                <span className={styles['grantChip']}>
                                  {t(node.grantsUnitKey, { defaultValue: node.grantsUnitKey })}
                                </span>
                              )}
                            </div>
                          )}
                          {prereqTitles.length > 0 && !unlocked && (
                            <div className={styles['prereqLine']}>
                              {t('hub.foundry.prereq', { items: prereqTitles.join(', ') })}
                            </div>
                          )}
                          {!unlocked && (
                            <div className={styles['nodeActions']}>
                              <ActionButton
                                variant={canUnlock ? 'primary' : 'default'}
                                size="sm"
                                disabled={!canUnlock}
                                data-testid={`foundry-unlock-${node.id}`}
                                onClick={() => {
                                  onUnlockNode(node.id);
                                }}
                              >
                                {node.status === 'locked_prereq'
                                  ? t('hub.foundry.unlock_locked_prereq')
                                  : node.status === 'insufficient_research'
                                    ? t('hub.foundry.unlock_insufficient')
                                    : t('hub.foundry.unlock_btn')}
                              </ActionButton>
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
