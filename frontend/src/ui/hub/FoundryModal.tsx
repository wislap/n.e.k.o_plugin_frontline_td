// Engineering Foundry modal overlay (ADR 0076): unlocks permanent tactical
// structures and unit tech lines using Research Points.
import { useTranslation } from 'react-i18next';
import type { ContentId } from '../../core/index';
import { ActionButton, cx } from '../kit/index';
import styles from './FoundryModal.module.css';
import { HubModalShell, hubModalShellStyles } from './HubModalShell';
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
const MODAL_TEST_ID = 'hub-foundry-modal';
const CLOSE_BTN_TEST_ID = 'foundry-close-btn';

export function FoundryModal({
  nodes,
  researchPoints,
  readOnly,
  onUnlockNode,
  onClose,
  zIndex,
  isTopMost,
  inert,
}: FoundryModalProps) {
  const { t } = useTranslation();

  const orderedBranches: string[] = [
    ...BRANCH_ORDER,
    ...Array.from(new Set(nodes.map((n) => n.branch))).filter(
      (branch) => !(BRANCH_ORDER as readonly string[]).includes(branch),
    ),
  ];

  return (
    <HubModalShell
      overlayId="hub-foundry"
      size="xl"
      ariaLabel={t('hub.foundry.title')}
      data-testid={MODAL_TEST_ID}
      title={t('hub.foundry.title')}
      headerMeta={
        <span className={styles['balancePill']} data-testid="foundry-research-balance">
          {t('hub.research_points', { count: researchPoints })}
        </span>
      }
      closeLabel={t('hub.foundry.close')}
      closeTestId={CLOSE_BTN_TEST_ID}
      onClose={onClose}
      zIndex={zIndex}
      isTopMost={isTopMost}
      inert={inert}
    >
      <div className={hubModalShellStyles['body']}>
        <p className={hubModalShellStyles['subtitle']}>{t('hub.foundry.subtitle')}</p>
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
    </HubModalShell>
  );
}
