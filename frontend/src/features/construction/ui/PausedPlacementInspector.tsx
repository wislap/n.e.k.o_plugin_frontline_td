// Paused placement draft inspector subject (ADR 0069): lets players hover
// or pin paused blueprint/build drafts in bottomRight, inspect planned specs,
// toggle dormant-blueprint vs build-on-resume mode, or cancel directly.
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useInspectorStore } from '../../../client/inspector-store';
import { localName } from '../../../content/index';
import {
  defineInspectorSubject,
  inspectorStyles,
  type InspectorViewContext,
} from '../../../ui/inspector/index';
import { ActionButton, cx } from '../../../ui/kit/index';
import { useToastStore } from '../../../ui/toast-store';
import { usePausePlanStore, type TogglePlacementValidation } from './pause-plan';
import { computeStructureBuildProfile, type StructureBuildProfile } from './structure-catalog';
import { StructureSpecSummary } from './StructureSpecSummary';

const styles = inspectorStyles;
const PAUSE_UNDONE_DEDUPE = 'pause-undone';

export interface PausedPlacementView {
  readonly kind: 'paused_placement';
  readonly draftId: number;
  readonly contentId: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly blueprint: boolean;
  readonly activate: boolean;
  readonly profile: StructureBuildProfile | null;
  readonly validation: TogglePlacementValidation | null;
}

function PausedPlacementSubjectView({
  view,
  ctx,
}: {
  readonly view: PausedPlacementView;
  readonly ctx: InspectorViewContext;
}) {
  const { t } = useTranslation();
  const liveDraft = usePausePlanStore(
    (s) => s.placements.find((p) => p.id === view.draftId) ?? null,
  );
  const expired = liveDraft === null || liveDraft.flushed;

  useEffect(() => {
    if (!expired) {
      return;
    }
    const inspector = useInspectorStore.getState();
    if (ctx.actions.isPinned) {
      inspector.unpin();
    } else if (
      inspector.hovered?.kind === 'paused_placement' &&
      inspector.hovered.draftId === view.draftId
    ) {
      inspector.setHovered(null);
    }
  }, [ctx.actions.isPinned, expired, view.draftId]);

  if (expired) {
    return null;
  }

  const isDormantBlueprint = liveDraft.blueprint && !liveDraft.activate;
  const profile = view.profile;

  return (
    <>
      <div className={styles['metaRow']}>
        <span
          className={cx(
            styles['tag'],
            isDormantBlueprint ? styles['tagWarn'] : styles['tagAccent'],
          )}
        >
          {t(
            isDormantBlueprint ? 'inspector.draft_state_blueprint' : 'inspector.draft_state_build',
          )}
        </span>
        <span className={styles['tag']}>
          {t('build.footprint', { w: liveDraft.w, h: liveDraft.h })}
        </span>
        <span className={styles['kvValue']}>
          {t('inspector.coords', { x: liveDraft.x, y: liveDraft.y })}
        </span>
      </div>

      {profile !== null && (
        <div className={styles['section']}>
          {profile.costs.length > 0 && (
            <div className={styles['kvRow']}>
              <span className={styles['kvLabel']}>{t('inspector.planned_cost')}</span>
              <span className={styles['kvValue']}>
                {profile.costs
                  .map(
                    (c) =>
                      `${c.formatted} ${t(`cargo.${c.cargoKey}`, { defaultValue: c.cargoKey })}`,
                  )
                  .join(' · ')}
              </span>
            </div>
          )}
          <div className={styles['kvRow']}>
            <span className={styles['kvLabel']}>{t('inspector.planned_time')}</span>
            <span className={styles['kvValue']}>
              {profile.buildSecondsText === null
                ? '—'
                : t('build.time_sec', { s: profile.buildSecondsText })}
            </span>
          </div>
          {profile.maxHp > 0 && (
            <div className={styles['kvRow']}>
              <span className={styles['kvLabel']}>{t('inspector.hp_label')}</span>
              <span className={styles['kvValue']}>{profile.maxHp}</span>
            </div>
          )}
        </div>
      )}

      {profile !== null && <StructureSpecSummary profile={profile} />}

      {ctx.actions.isPinned && (
        <div className={styles['actionsRow']}>
          <ActionButton
            size="sm"
            variant="default"
            onClick={() => {
              usePausePlanStore
                .getState()
                .togglePlacementMode(liveDraft.id, view.validation ?? undefined);
            }}
          >
            {t(isDormantBlueprint ? 'inspector.draft_to_build' : 'inspector.draft_to_blueprint')}
          </ActionButton>
          <ActionButton
            size="sm"
            variant="danger"
            onClick={() => {
              if (usePausePlanStore.getState().removePlacementById(liveDraft.id)) {
                useToastStore.getState().push('info', t('hud.pause_undone'), PAUSE_UNDONE_DEDUPE);
              }
              useInspectorStore.getState().unpin();
            }}
          >
            {t('inspector.draft_cancel')}
          </ActionButton>
        </div>
      )}
    </>
  );
}

export const pausedPlacementSubject = defineInspectorSubject({
  kind: 'paused_placement',
  inspects: false,
  hostile: false,
  resolve({ db, map, snapshot, isHostile, subject }): PausedPlacementView | null {
    const draft = usePausePlanStore
      .getState()
      .placements.find((p) => p.id === subject.draftId && !p.flushed);
    if (draft === undefined) {
      return null;
    }
    const structure = db.structures.byId(draft.kindId) ?? null;
    const observer = snapshot?.observer ?? 0;
    const profile =
      structure !== null ? computeStructureBuildProfile(db, snapshot, observer, structure) : null;
    const validation: TogglePlacementValidation | null =
      map !== null && snapshot !== null ? { db, map, snapshot, isHostile } : null;
    return {
      kind: 'paused_placement',
      draftId: draft.id,
      contentId: draft.kindId,
      x: draft.x,
      y: draft.y,
      w: draft.w,
      h: draft.h,
      blueprint: draft.blueprint,
      activate: draft.activate,
      profile,
      validation,
    };
  },
  title(view, t) {
    const name = localName(view.contentId);
    return t(`structure.${name}`, { defaultValue: name });
  },
  View: PausedPlacementSubjectView,
});
