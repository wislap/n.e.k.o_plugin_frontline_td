// Command Academy modal overlay (ADR 0076): unlocks advanced doctrines using
// Practice Points and allows zero-cost swapping across exclusive doctrine groups.
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { ContentId } from '../../core/index';
import { IconClose } from '../icons';
import { ActionButton, cx } from '../kit/index';
import { useModalFocusTrap } from '../use-modal-focus-trap';
import styles from './AcademyModal.module.css';
import type { HubDoctrineGroupView } from './types';

export interface AcademyModalProps {
  readonly doctrineGroups: readonly HubDoctrineGroupView[];
  readonly practicePoints: number;
  readonly readOnly: boolean;
  readonly onUnlockDoctrine: (doctrineId: ContentId) => void;
  readonly onEquipDoctrine: (doctrineId: ContentId) => void;
  readonly onClose: () => void;
  readonly zIndex?: number | undefined;
  readonly isTopMost?: boolean | undefined;
  readonly inert?: boolean | undefined;
}

export function AcademyModal({
  doctrineGroups,
  practicePoints,
  readOnly,
  onUnlockDoctrine,
  onEquipDoctrine,
  onClose,
  zIndex = 1000,
  isTopMost = true,
  inert = false,
}: AcademyModalProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);

  useModalFocusTrap({ containerRef: dialogRef, active: true, isTopMost });

  return (
    <div
      className={styles['backdrop']}
      style={{ zIndex }}
      inert={inert}
      aria-hidden={inert || undefined}
      role="dialog"
      aria-modal="true"
      aria-label={t('hub.academy.title')}
      data-testid="hub-academy-modal"
      onClick={(e) => {
        if (isTopMost && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div ref={dialogRef} className={styles['dialog']}>
        <header className={styles['header']}>
          <div className={styles['titleGroup']}>
            <h2 className={styles['title']}>{t('hub.academy.title')}</h2>
            <span className={styles['balancePill']} data-testid="academy-practice-balance">
              {t('hub.practice_points', { count: practicePoints })}
            </span>
          </div>
          <button
            type="button"
            className={styles['closeBtn']}
            onClick={onClose}
            title={t('hub.academy.close')}
            aria-label={t('hub.academy.close')}
            data-testid="academy-close-btn"
          >
            <IconClose size={14} />
          </button>
        </header>

        <div className={styles['body']}>
          <p className={styles['subtitle']}>{t('hub.academy.subtitle')}</p>
          {doctrineGroups.map((group) => (
            <section key={group.groupId} className={styles['groupCard']}>
              <h3 className={styles['groupTitle']}>
                {t(group.titleKey, { defaultValue: group.titleKey })}
              </h3>
              <div className={styles['doctrineGrid']}>
                {group.options.map((opt) => {
                  const unlocked = opt.unlocked ?? true;
                  const equipped = opt.id === group.equippedId;
                  const cost = opt.unlockCostPractice ?? 0;
                  const canAffordUnlock = opt.canUnlock ?? (!unlocked && practicePoints >= cost);
                  const canUnlock = !readOnly && canAffordUnlock;
                  return (
                    <article
                      key={opt.id}
                      data-testid={`academy-doctrine-${opt.id}`}
                      className={cx(
                        styles['doctrineCard'],
                        equipped && styles['doctrineCardEquipped'],
                        !unlocked && styles['doctrineCardLocked'],
                      )}
                    >
                      <div className={styles['cardHeader']}>
                        <span className={styles['doctrineTitle']}>
                          {t(opt.titleKey, { defaultValue: opt.titleKey })}
                        </span>
                        <span
                          className={cx(
                            styles['statusBadge'],
                            equipped
                              ? styles['badgeEquipped']
                              : unlocked
                                ? styles['badgeUnlocked']
                                : styles['badgeCost'],
                          )}
                        >
                          {equipped
                            ? t('hub.academy.equipped')
                            : unlocked
                              ? t('hub.academy.unlocked')
                              : t('hub.academy.cost_practice', { count: cost })}
                        </span>
                      </div>
                      <p className={styles['doctrineDesc']}>
                        {t(opt.descKey, { defaultValue: opt.descKey })}
                      </p>
                      <div className={styles['cardActions']}>
                        {unlocked ? (
                          <ActionButton
                            variant={equipped ? 'default' : 'primary'}
                            size="sm"
                            disabled={readOnly}
                            data-testid={`academy-equip-${opt.id}`}
                            onClick={() => {
                              onEquipDoctrine(opt.id);
                            }}
                          >
                            {t(equipped ? 'hub.academy.unequip_btn' : 'hub.academy.equip_btn')}
                          </ActionButton>
                        ) : (
                          <ActionButton
                            variant={canUnlock ? 'primary' : 'default'}
                            size="sm"
                            disabled={!canUnlock}
                            data-testid={`academy-unlock-${opt.id}`}
                            onClick={() => {
                              onUnlockDoctrine(opt.id);
                            }}
                          >
                            {!canAffordUnlock
                              ? t('hub.academy.unlock_insufficient')
                              : t('hub.academy.unlock_btn')}
                          </ActionButton>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
