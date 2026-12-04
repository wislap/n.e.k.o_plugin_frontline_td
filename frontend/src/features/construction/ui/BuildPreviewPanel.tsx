// Bottom-left structure preview card (F2 build mode): displays hovered card
// specs with priority over currently selected placement tool card. Zero snapshot
// subscriptions outside build mode or when no card is hovered/selected.
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useInteractionStore } from '../../../client/interaction-store';
import { useSnapshotValue } from '../../../client/use-snapshot';
import { localName, type ContentDb } from '../../../content/index';
import type { Snapshot } from '../../../core/index';
import type { HudPanelProps } from '../../../ui/hud-panels';
import { TacticalPanel, cx } from '../../../ui/kit/index';
import { inspectorStyles } from '../../../ui/inspector/index';
import { sameBuildMenuSnapshot, selectBuildMenuSnapshot } from './BuildMenu';
import { useBuildMenuStore } from './build-menu-store';
import { computeStructureBuildProfile } from './structure-catalog';
import { StructureSpecSummary } from './StructureSpecSummary';
import styles from './BuildPreviewPanel.module.css';

function BuildPreviewCard({
  db,
  kindId,
  snapshot = null,
  isSelected = false,
}: {
  readonly db: ContentDb;
  readonly kindId: string;
  readonly snapshot?: Snapshot | null;
  readonly isSelected?: boolean | undefined;
}) {
  const { t } = useTranslation();
  const structure = db.structures.byId(kindId);
  const observer = snapshot?.observer ?? 0;

  const profile = useMemo(
    () =>
      structure !== undefined
        ? computeStructureBuildProfile(db, snapshot, observer, structure)
        : null,
    [db, snapshot, observer, structure],
  );

  if (structure === undefined || structure.build === undefined || profile === null) {
    return null;
  }

  const localKey = localName(structure.id);
  const title = t(`structure.${localKey}`, { defaultValue: localKey });
  const categoryLabel = t(`build.category.${structure.build.category}`);
  const footprintLabel = t('build.footprint', {
    w: structure.footprint.w,
    h: structure.footprint.h,
  });
  const desc = t(`structure_desc.${localKey}`, { defaultValue: '' });

  return (
    <TacticalPanel
      tone={isSelected ? 'mode' : 'preview'}
      title={title}
      badge={`${categoryLabel} · ${footprintLabel}`}
      className={styles['panel']}
      bodyClassName={styles['body']}
    >
      {desc.length > 0 && <p className={styles['desc']}>{desc}</p>}

      <div className={inspectorStyles['section']}>
        {profile.costs.length > 0 && (
          <div className={inspectorStyles['kvRow']}>
            <span className={inspectorStyles['kvLabel']}>{t('build.preview.cost_label')}</span>
            <span
              className={cx(
                inspectorStyles['kvValue'],
                !profile.allAffordable && styles['warnVal'],
              )}
            >
              {profile.costs
                .map((c) => {
                  const cargoLabel = t(`cargo.${c.cargoKey}`, { defaultValue: c.cargoKey });
                  if (c.stockMilli === null) {
                    return `${c.formatted} ${cargoLabel}`;
                  }
                  const stockUnits = Math.floor(c.stockMilli / 1000);
                  return t('build.preview.stock_ratio', {
                    need: c.formatted,
                    stock: stockUnits,
                    cargo: cargoLabel,
                  });
                })
                .join(' · ')}
            </span>
          </div>
        )}

        <div className={styles['statRow']}>
          <div className={styles['statCell']}>
            <span className={inspectorStyles['kvLabel']}>{t('build.preview.time_label')}</span>
            <span className={inspectorStyles['kvValue']}>
              {profile.buildSecondsText === null
                ? '—'
                : t('build.time_sec', { s: profile.buildSecondsText })}
            </span>
          </div>
          {profile.maxHp > 0 && (
            <div className={styles['statCell']}>
              <span className={inspectorStyles['kvLabel']}>{t('build.preview.hp_label')}</span>
              <span className={inspectorStyles['kvValue']}>{profile.maxHp}</span>
            </div>
          )}
          <div className={styles['statCell']}>
            <span className={inspectorStyles['kvLabel']}>{t('build.preview.vision_label')}</span>
            <span className={inspectorStyles['kvValue']}>
              {t('build.preview.cells', { n: profile.vision })}
            </span>
          </div>
        </div>
      </div>

      <StructureSpecSummary profile={profile} />
    </TacticalPanel>
  );
}

function BuildPreviewConnected({
  ctx,
  kindId,
  isSelected,
}: {
  readonly ctx: HudPanelProps['ctx'];
  readonly kindId: string;
  readonly isSelected: boolean;
}) {
  const { snapshot } = useSnapshotValue(
    ctx.client,
    selectBuildMenuSnapshot,
    sameBuildMenuSnapshot,
    100,
  );
  return (
    <BuildPreviewCard db={ctx.db} kindId={kindId} snapshot={snapshot} isSelected={isSelected} />
  );
}

export function BuildPreviewPanel({ ctx }: HudPanelProps) {
  const mode = useInteractionStore((s) => s.mode);
  const tool = useInteractionStore((s) => s.tool);
  const hoveredKindId = useBuildMenuStore((s) => s.hoveredKindId);

  if (mode !== 'build') {
    return null;
  }

  const activeKindId = hoveredKindId ?? (tool.kind === 'place' ? tool.structureKindId : null);
  if (activeKindId === null) {
    return null;
  }

  const isSelected = hoveredKindId === null && tool.kind === 'place';
  return <BuildPreviewConnected ctx={ctx} kindId={activeKindId} isSelected={isSelected} />;
}
