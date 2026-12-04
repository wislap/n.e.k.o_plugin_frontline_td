// Shared compact structure capability summary (production recipe, logistics
// node/reserves, weapon specs, passive upkeep, and terrain deposit rule) reused
// by BuildPreviewPanel (bottomLeft) and construction inspector views (bottomRight).
import { useTranslation } from 'react-i18next';
import { inspectorStyles } from '../../../ui/inspector/index';
import type { StructureBuildProfile } from './structure-catalog';

const styles = inspectorStyles;

export function StructureSpecSummary({
  profile,
  showDeposit = true,
  hideSectionTopBorder = false,
}: {
  readonly profile: StructureBuildProfile;
  readonly showDeposit?: boolean | undefined;
  readonly hideSectionTopBorder?: boolean | undefined;
}) {
  const { t } = useTranslation();

  const hasContent =
    (showDeposit && profile.requiresDepositKey !== null) ||
    profile.producer !== null ||
    profile.node !== null ||
    profile.weapon !== null ||
    profile.upkeep.length > 0;
  if (!hasContent) {
    return null;
  }

  const sectionStyle = hideSectionTopBorder ? { paddingTop: 0, borderTop: 'none' } : undefined;

  return (
    <div className={styles['section']} style={sectionStyle}>
      {showDeposit && profile.requiresDepositKey !== null && (
        <div className={styles['warnText']}>
          {t('build.preview.requires_deposit', {
            cargo: t(`cargo.${profile.requiresDepositKey}`, {
              defaultValue: profile.requiresDepositKey,
            }),
          })}
        </div>
      )}

      {profile.producer !== null && (
        <div className={styles['kvRow']}>
          <span className={styles['kvLabel']}>{t('build.preview.recipe_label')}</span>
          <span className={styles['kvValue']}>
            {`${
              profile.producer.inputs.length > 0
                ? profile.producer.inputs
                    .map(
                      (i) =>
                        `${i.formatted} ${t(`cargo.${i.cargoKey}`, { defaultValue: i.cargoKey })}`,
                    )
                    .join(' + ')
                : '—'
            } → ${[
              ...profile.producer.outputs.map(
                (o) => `${o.formatted} ${t(`cargo.${o.cargoKey}`, { defaultValue: o.cargoKey })}`,
              ),
              ...profile.producer.unitOutputs.map((u) => t(`unit.${u}`, { defaultValue: u })),
            ].join(' + ')} / ${t('build.preview.cycle_sec', { s: profile.producer.cycleSec })}`}
          </span>
        </div>
      )}

      {profile.node !== null && (
        <div className={styles['kvRow']}>
          <span className={styles['kvLabel']}>{t('build.preview.node_label')}</span>
          <span className={styles['kvValue']}>
            {t('build.preview.node_summary', {
              connect: profile.node.connectCells,
              service: profile.node.service,
              vehicles: profile.node.vehicles,
            })}
          </span>
        </div>
      )}

      {profile.reserves.length > 0 && (
        <div className={styles['kvRow']}>
          <span className={styles['kvLabel']}>{t('build.preview.reserve_label')}</span>
          <span className={styles['kvValue']}>
            {profile.reserves
              .map((r) => `${t(`cargo.${r.cargoKey}`, { defaultValue: r.cargoKey })} ${r.capacity}`)
              .join(' · ')}
          </span>
        </div>
      )}

      {profile.weapon !== null && (
        <div className={styles['kvRow']}>
          <span className={styles['kvLabel']}>{t('build.preview.weapon_label')}</span>
          <span className={styles['kvValue']}>
            {t('build.preview.weapon_summary', {
              range: profile.weapon.range,
              damage: profile.weapon.damage,
              dps: profile.weapon.dps,
            })}
            {profile.weapon.costCargoKey !== null && profile.weapon.costFormatted !== null
              ? ` · ${profile.weapon.costFormatted} ${t(`cargo.${profile.weapon.costCargoKey}`, {
                  defaultValue: profile.weapon.costCargoKey,
                })}`
              : ''}
          </span>
        </div>
      )}

      {profile.upkeep.length > 0 && (
        <div className={styles['kvRow']}>
          <span className={styles['kvLabel']}>{t('build.preview.upkeep_label')}</span>
          <span className={styles['kvValue']}>
            {profile.upkeep
              .map(
                (u) =>
                  `-${u.ratePerSec} ${t(`cargo.${u.cargoKey}`, { defaultValue: u.cargoKey })}${t('stock.per_sec')}`,
              )
              .join(' · ')}
          </span>
        </div>
      )}
    </div>
  );
}
