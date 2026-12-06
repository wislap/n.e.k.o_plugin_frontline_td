// Full-screen aerospace loading overlay for Cold Boot & Battle Deployment:
// renders real weighted progress, localized stage telemetry, subsystem chips,
// and an automatic failsafe timeout so software WebGL or slow networks never hang.
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import {
  usePreloadStore,
  type PreloadMode,
  type PreloadTaskEntry,
  type PreloadTaskId,
  type PreloadTaskStatus,
} from '../../client/preload-store';
import { cx } from '../kit/index';
import styles from './LoadingOverlay.module.css';

const FAILSAFE_NORMAL_MS = 10_000;
const FAILSAFE_FAST_MS = 6_000;
const EXIT_FADE_MS = 220;

type LoadingChipKey =
  | 'loading.chip.bridge'
  | 'loading.chip.assets'
  | 'loading.chip.avatar'
  | 'loading.chip.shaders'
  | 'loading.chip.sim'
  | 'loading.chip.terrain';

interface ChipGroupSpec {
  readonly labelKey: LoadingChipKey;
  readonly ids: readonly PreloadTaskId[];
}

const BOOT_CHIPS: readonly ChipGroupSpec[] = [
  { labelKey: 'loading.chip.bridge', ids: ['storage', 'bridge_scene'] },
  { labelKey: 'loading.chip.assets', ids: ['war_table_glb', 'holo_props_glb'] },
  { labelKey: 'loading.chip.avatar', ids: ['vrm_avatar'] },
  { labelKey: 'loading.chip.shaders', ids: ['hub_shaders', 'steady_frame'] },
];

const BATTLE_CHIPS: readonly ChipGroupSpec[] = [
  { labelKey: 'loading.chip.sim', ids: ['worker_snapshot'] },
  { labelKey: 'loading.chip.terrain', ids: ['battle_layers'] },
  { labelKey: 'loading.chip.shaders', ids: ['battle_shaders', 'steady_frame'] },
];

function resolveGroupStatus(
  ids: readonly PreloadTaskId[],
  tasks: Readonly<Record<string, PreloadTaskEntry>>,
): PreloadTaskStatus {
  let hasActive = false;
  let hasPending = false;
  let hasDegraded = false;
  for (const id of ids) {
    const entry = tasks[id];
    if (entry === undefined) continue;
    if (entry.status === 'active') hasActive = true;
    else if (entry.status === 'pending') hasPending = true;
    else if (entry.status === 'degraded') hasDegraded = true;
  }
  if (hasActive) return 'active';
  if (hasPending) return 'pending';
  if (hasDegraded) return 'degraded';
  return 'done';
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function resolveChipClass(status: PreloadTaskStatus): string {
  if (status === 'active') return styles['chipActive'] ?? '';
  if (status === 'done') return styles['chipDone'] ?? '';
  if (status === 'degraded') return styles['chipDegraded'] ?? '';
  return '';
}

function chipsForMode(mode: PreloadMode): readonly ChipGroupSpec[] {
  return mode === 'boot' ? BOOT_CHIPS : BATTLE_CHIPS;
}

export function LoadingOverlay() {
  const { t } = useTranslation();
  const mode = usePreloadStore((s) => s.mode);
  const phase = usePreloadStore((s) => s.phase);
  const overlayVisible = usePreloadStore((s) => s.overlayVisible);
  const sessionId = usePreloadStore((s) => s.sessionId);
  const fast = usePreloadStore((s) => s.fast);
  const tasks = usePreloadStore((s) => s.tasks);
  const activeStageKey = usePreloadStore((s) => s.activeStageKey);
  const progress = usePreloadStore((s) => s.progress);

  useEffect(() => {
    if (phase !== 'loading') {
      return;
    }
    const timeoutMs = fast ? FAILSAFE_FAST_MS : FAILSAFE_NORMAL_MS;
    const id = window.setTimeout(() => {
      const state = usePreloadStore.getState();
      if (state.phase === 'loading' && state.sessionId === sessionId) {
        const pending = state.order.filter((tid) => {
          const entry = state.tasks[tid];
          return entry !== undefined && entry.status !== 'done' && entry.status !== 'degraded';
        });
        console.warn(
          '[Preload] Failsafe timeout reached; proceeding with available assets:',
          pending,
        );
        state.forceComplete('timeout', sessionId);
      }
    }, timeoutMs);
    return () => {
      window.clearTimeout(id);
    };
  }, [fast, phase, sessionId]);

  useEffect(() => {
    if (phase !== 'exiting') {
      return;
    }
    const instant = fast || prefersReducedMotion();
    const id = window.setTimeout(
      () => {
        usePreloadStore.getState().finishExit(sessionId);
      },
      instant ? 0 : EXIT_FADE_MS,
    );
    return () => {
      window.clearTimeout(id);
    };
  }, [fast, phase, sessionId]);

  if (phase === 'idle' || mode === null || !overlayVisible) {
    return null;
  }

  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
  const isExiting = phase === 'exiting';
  const instantExit = isExiting && fast;
  const deferredBattleEnter = mode === 'battle' && !isExiting && !fast;
  const chips = chipsForMode(mode);

  return (
    <div
      className={cx(
        styles['overlay'],
        deferredBattleEnter && styles['deferredEnter'],
        isExiting && !instantExit && styles['exiting'],
        instantExit && styles['fastExiting'],
      )}
      data-testid="loading-overlay"
      data-loading-mode={mode}
      data-loading-phase={phase}
      data-loading-progress={pct}
      role="status"
      aria-live="polite"
      aria-label={t('loading.aria_label')}
    >
      <div className={styles['card']}>
        <div className={styles['kickerRow']}>
          <span className={styles['kickerDot']} aria-hidden="true" />
          <span className={styles['kicker']}>
            {t(mode === 'boot' ? 'loading.boot_kicker' : 'loading.battle_kicker')}
          </span>
          <span className={styles['badge']}>
            {t(mode === 'boot' ? 'loading.badge_boot' : 'loading.badge_battle')}
          </span>
        </div>

        <h2 className={styles['title']}>
          {t(mode === 'boot' ? 'loading.boot_title' : 'loading.battle_title')}
        </h2>

        <div className={styles['progressSection']}>
          <div className={styles['stageRow']}>
            <p className={styles['stageText']}>{t(activeStageKey)}</p>
            <span className={styles['pctText']}>{t('loading.progress_pct', { pct })}</span>
          </div>
          <div
            className={styles['track']}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-label={t(activeStageKey)}
          >
            <div className={styles['fill']} style={{ width: `${pct}%` }} />
          </div>
        </div>

        <div className={styles['chips']}>
          {chips.map((group) => {
            const status = resolveGroupStatus(group.ids, tasks);
            return (
              <span
                key={group.labelKey}
                className={cx(styles['chip'], resolveChipClass(status))}
                data-chip-status={status}
              >
                <span className={styles['chipDot']} aria-hidden="true" />
                {t(group.labelKey)}
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
