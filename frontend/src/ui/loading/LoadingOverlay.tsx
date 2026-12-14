// Full-screen aerospace loading overlay for Cold Boot:
// renders real weighted progress, localized stage telemetry, subsystem chips,
// focus isolation while active, and an automatic failsafe timeout so software
// rendering or slow networks never hang.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOverlayStore } from '../../client/overlay-store';
import {
  usePreloadStore,
  type PreloadTaskEntry,
  type PreloadTaskId,
  type PreloadTaskStatus,
} from '../../client/preload-store';
import { ActionButton, TacticalPanel, cx } from '../kit/index';
import { useModalFocusTrap } from '../use-modal-focus-trap';
import styles from './LoadingOverlay.module.css';

const FAILSAFE_NORMAL_MS = 10_000;
const FAILSAFE_FAST_MS = 6_000;
const EXIT_FADE_MS = 220;

type LoadingChipKey =
  'loading.chip.bridge' | 'loading.chip.assets' | 'loading.chip.avatar' | 'loading.chip.shaders';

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

function resolveGroupStatus(
  ids: readonly PreloadTaskId[],
  tasks: Readonly<Record<string, PreloadTaskEntry>>,
): PreloadTaskStatus {
  let found = 0;
  let hasActive = false;
  let hasPending = false;
  let hasDegraded = false;
  for (const id of ids) {
    const entry = tasks[id];
    if (entry === undefined) continue;
    found += 1;
    if (entry.status === 'active') hasActive = true;
    else if (entry.status === 'pending') hasPending = true;
    else if (entry.status === 'degraded') hasDegraded = true;
  }
  if (found === 0) return 'pending';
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

export function LoadingOverlay() {
  const { t } = useTranslation();
  const overlayRef = useRef<HTMLDivElement>(null);
  const mode = usePreloadStore((s) => s.mode);
  const phase = usePreloadStore((s) => s.phase);
  const overlayVisible = usePreloadStore((s) => s.overlayVisible);
  const sessionId = usePreloadStore((s) => s.sessionId);
  const fast = usePreloadStore((s) => s.fast);
  const tasks = usePreloadStore((s) => s.tasks);
  const activeStageKey = usePreloadStore((s) => s.activeStageKey);
  const progress = usePreloadStore((s) => s.progress);

  const isBlocking = phase === 'loading' && mode !== null && overlayVisible;

  useModalFocusTrap({
    containerRef: overlayRef,
    active: isBlocking,
    isTopMost: true,
  });

  useEffect(() => {
    if (!isBlocking) {
      return;
    }
    return useOverlayStore.getState().registerEscapeInterceptor(() => true);
  }, [isBlocking]);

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
    const instant = fast || prefersReducedMotion() || !overlayVisible;
    const id = window.setTimeout(
      () => {
        usePreloadStore.getState().finishExit(sessionId);
      },
      instant ? 0 : EXIT_FADE_MS,
    );
    return () => {
      window.clearTimeout(id);
    };
  }, [fast, overlayVisible, phase, sessionId]);

  if (phase === 'idle' || mode === null || !overlayVisible) {
    return null;
  }

  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
  const isExiting = phase === 'exiting';
  const instantExit = isExiting && fast;

  return (
    <div
      ref={overlayRef}
      tabIndex={isBlocking ? 0 : -1}
      className={cx(
        styles['overlay'],
        isExiting && !instantExit && styles['exiting'],
        instantExit && styles['fastExiting'],
      )}
      data-testid="loading-overlay"
      data-loading-mode={mode}
      data-loading-phase={phase}
      data-loading-progress={pct}
      role="dialog"
      aria-modal={isBlocking || undefined}
      aria-busy={isBlocking || undefined}
      aria-label={t('loading.aria_label')}
    >
      <div className={styles['card']} role="status" aria-live="polite">
        <div className={styles['kickerRow']}>
          <span className={styles['kickerDot']} aria-hidden="true" />
          <span className={styles['kicker']}>{t('loading.boot_kicker')}</span>
          <span className={styles['badge']}>{t('loading.badge_boot')}</span>
        </div>

        <h2 className={styles['title']}>{t('loading.boot_title')}</h2>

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
          {BOOT_CHIPS.map((group) => {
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

// Only shown if the deployment is still waiting after its normal deadline.
export function DeploymentWait({
  delayMs,
  onCancel,
}: {
  readonly delayMs: number;
  readonly onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setWaiting(true);
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [delayMs]);
  if (!waiting) return null;
  return (
    <div className={styles['deploymentWait']} data-testid="deployment-wait">
      <TacticalPanel compact tone="neutral" bodyClassName={styles['deploymentBody']}>
        <span role="status">{t('loading.deployment_wait')}</span>
        <ActionButton onClick={onCancel}>{t('menu.exit_to_hub')}</ActionButton>
      </TacticalPanel>
    </div>
  );
}
