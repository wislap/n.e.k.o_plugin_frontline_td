// Right Wing Two-Level Loadout Slots for the War Table Focus HUD:
// renders compact category slot summary cards (with equipped doctrine effect
// or dashed empty prompt) that expand an inline picker drawer on click, plus
// active battlefield directives and border bonuses.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { WarTableMode } from '../../client/war-table-store';
import type { ContentId } from '../../core/index';
import { cx } from '../kit/index';
import styles from './WarTableLoadoutWing.module.css';
import type { HubDoctrineGroupView, HubPackView, HubSectorView } from './types';

export interface WarTableLoadoutWingProps {
  readonly mode: WarTableMode;
  readonly doctrineGroups: readonly HubDoctrineGroupView[];
  readonly activeDirectives: readonly HubPackView[];
  readonly activeSector: HubSectorView | null;
  readonly isReadOnly: boolean;
  readonly onEquipDoctrine: (doctrineId: ContentId) => void;
}

export function WarTableLoadoutWing(props: WarTableLoadoutWingProps) {
  const { t } = useTranslation();
  const [openSlotId, setOpenSlotId] = useState<ContentId | null>(null);

  const translate = t as unknown as (
    key: string,
    params?: Readonly<Record<string, unknown>>,
  ) => string;
  const tr = (key: string, params?: Readonly<Record<string, string | number>>): string =>
    translate(key, { defaultValue: key, ...params });

  const unlockedDoctrineGroups = props.doctrineGroups
    .map((group) => ({
      ...group,
      unlockedOptions: group.options.filter((o) => o.unlocked !== false),
    }))
    .filter((group) => group.unlockedOptions.length > 0);

  const equippedSlotCount = unlockedDoctrineGroups.filter((g) =>
    g.unlockedOptions.some((o) => o.id === g.equippedId),
  ).length;

  const activeTacticalBonuses =
    props.mode === 'tactical' ? (props.activeSector?.borderBonuses ?? []) : [];
  const hasActiveBuffs = props.activeDirectives.length > 0 || activeTacticalBonuses.length > 0;

  return (
    <aside className={styles['rightWing']} aria-label={t('hub.wartable.left_wing_heading')}>
      <div className={styles['wingHead']}>
        <h2 className={styles['wingTitle']}>{t('hub.wartable.left_wing_heading')}</h2>
        <div className={styles['wingHeadRight']}>
          {unlockedDoctrineGroups.length > 0 && (
            <span className={styles['slotCounter']}>
              {`${equippedSlotCount}/${unlockedDoctrineGroups.length}`}
            </span>
          )}
          <span className={styles['wingCode']}>{t('hub.wartable.left_wing_code')}</span>
        </div>
      </div>

      <section className={styles['wingGroup']}>
        <h3 className={styles['groupHeading']}>{t('hub.briefing.doctrines_label')}</h3>
        {unlockedDoctrineGroups.length === 0 ? (
          <span className={styles['mutedNote']}>{t('hub.wartable.no_doctrines')}</span>
        ) : (
          <div className={styles['slotStack']}>
            {unlockedDoctrineGroups.map((group) => {
              const equippedOpt =
                group.unlockedOptions.find((o) => o.id === group.equippedId) ?? null;
              const isOpen = openSlotId === group.groupId;
              return (
                <div key={group.groupId} className={styles['slotUnit']}>
                  <button
                    type="button"
                    data-testid={`wt-slot-${group.groupId}`}
                    aria-expanded={isOpen}
                    className={cx(
                      styles['slotCard'],
                      equippedOpt !== null ? styles['slotCardEquipped'] : styles['slotCardEmpty'],
                      isOpen && styles['slotCardOpen'],
                    )}
                    onClick={() => {
                      setOpenSlotId((prev) => (prev === group.groupId ? null : group.groupId));
                    }}
                  >
                    <span className={styles['slotMetaRow']}>
                      <span className={styles['slotCategory']}>{tr(group.titleKey)}</span>
                      <span className={styles['slotActionCue']}>
                        {isOpen
                          ? t('hub.wartable.slot_close_action')
                          : equippedOpt !== null
                            ? t('hub.wartable.slot_change_action')
                            : t('hub.wartable.slot_options_count', {
                                count: group.unlockedOptions.length,
                              })}
                      </span>
                    </span>
                    {equippedOpt !== null ? (
                      <>
                        <span className={styles['slotEquippedTitle']}>
                          {tr(equippedOpt.titleKey)}
                        </span>
                        <span className={styles['slotEquippedDesc']}>
                          {tr(equippedOpt.descKey)}
                        </span>
                      </>
                    ) : (
                      <span className={styles['slotEmptyPrompt']}>
                        {t('hub.wartable.slot_empty_label')}
                      </span>
                    )}
                  </button>

                  {isOpen && (
                    <div className={styles['slotPicker']}>
                      {group.unlockedOptions.map((opt) => {
                        const isEquipped = opt.id === group.equippedId;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            aria-pressed={isEquipped}
                            disabled={props.isReadOnly}
                            className={cx(
                              styles['pickerOption'],
                              isEquipped && styles['pickerOptionActive'],
                            )}
                            onClick={() => {
                              props.onEquipDoctrine(opt.id);
                              setOpenSlotId(null);
                            }}
                          >
                            <span className={styles['pickerOptHead']}>
                              <span className={styles['pickerOptTitle']}>{tr(opt.titleKey)}</span>
                              {isEquipped && (
                                <span className={styles['equippedTag']}>
                                  {t('hub.wartable.slot_equipped_badge')}
                                </span>
                              )}
                            </span>
                            <span className={styles['pickerOptDesc']}>{tr(opt.descKey)}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {hasActiveBuffs && (
        <section className={styles['wingGroup']}>
          <h3 className={styles['groupHeading']}>{t('hub.wartable.active_buffs_heading')}</h3>
          <div className={styles['buffStack']}>
            {activeTacticalBonuses.map((b) => (
              <div key={b.id} className={cx(styles['buffCard'], styles['buffCardBonus'])}>
                <span className={styles['buffTitle']}>{tr(b.titleKey)}</span>
                <span className={styles['buffDesc']}>{tr(b.descKey)}</span>
              </div>
            ))}
            {props.activeDirectives.map((dir) => (
              <div key={dir.id} className={cx(styles['buffCard'], styles['buffCardDirective'])}>
                <span className={styles['buffTitle']}>{tr(dir.titleKey)}</span>
                <span className={styles['buffDesc']}>{tr(dir.descKey)}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </aside>
  );
}
