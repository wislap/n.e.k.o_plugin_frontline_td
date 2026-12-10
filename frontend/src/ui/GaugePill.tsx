// Top-center gauge pill (visual-languages HUD): system menu button + clock +
// pause state + speed selector. Menu button sits on the far left so 800x600
// adds zero vertical stack height.
import { useTranslation } from 'react-i18next';
import { useIntentRouter } from '../client/intent';
import { useActionPrimaryKey } from '../client/keybinding-store';
import { formatClock } from '../client/match-info';
import { useOverlayStore } from '../client/overlay-store';
import { useRuntimeStore } from '../client/runtime-store';
import { SPEED_STEPS } from '../protocol/index';
import { IconMenu } from './icons';
import { ActionButton, cx, SegmentedTabs, TacticalPanel } from './kit/index';
import styles from './GaugePill.module.css';

const SPEED_OPTIONS = SPEED_STEPS.filter((n) => n > 0);

export function GaugePill() {
  const { t } = useTranslation();
  const router = useIntentRouter();
  const tick = useRuntimeStore((s) => s.stats?.tick ?? -1);
  const paused = useRuntimeStore((s) => s.stats?.paused === true);
  const speedIndex = useRuntimeStore((s) => s.stats?.speedIndex ?? 1);
  const pauseKey = useActionPrimaryKey('global.pause');
  const menuOpen = useOverlayStore((s) =>
    s.stack.some((e) => e.id === 'pause' || e.id === 'settings'),
  );

  const speedValue = paused ? '0' : String(speedIndex);

  return (
    <div className={styles['root']} data-sim-tick={tick}>
      <TacticalPanel tone="neutral" variant="capsule" bodyClassName={styles['body']}>
        <div className={styles['row']}>
          <button
            type="button"
            className={cx(styles['menuBtn'], menuOpen && styles['menuBtnActive'])}
            data-testid="system-menu-trigger"
            aria-label={t('menu.open')}
            aria-expanded={menuOpen}
            title={t('menu.open_hint')}
            onClick={() => {
              router.dispatch({ kind: 'ui.open_pause_menu' });
            }}
          >
            <IconMenu size={14} />
          </button>
          <div className={styles['clockPill']}>
            <span className={cx(styles['dot'], paused && styles['dotPaused'])} />
            <span className={styles['clockTime']}>{formatClock(Math.max(0, tick))}</span>
            <span className={styles['clockTick']}>
              {t('hud.clock_tick', { tick: Math.max(0, tick) })}
            </span>
          </div>
          <ActionButton
            size="sm"
            kbd={pauseKey}
            variant={paused ? 'primary' : 'default'}
            className={styles['pauseBtn']}
            onClick={() => {
              router.dispatch({ kind: 'runtime.toggle_pause' });
            }}
          >
            {t(paused ? 'dev.resume' : 'dev.pause')}
          </ActionButton>
          <SegmentedTabs
            size="sm"
            surface="inline"
            ariaLabel={t('dev.speed')}
            value={speedValue}
            items={SPEED_OPTIONS.map((step) => ({
              value: String(step),
              label: t('dev.speed_value', { n: step }),
            }))}
            onChange={(val) => {
              router.dispatch({ kind: 'runtime.set_speed', index: Number(val) });
            }}
          />
        </div>
      </TacticalPanel>
    </div>
  );
}
