// D1 Apple HIG Frosted Light Settings Workspace (ADR 0070):
// unified left-anchored sheet, 0px nav-rail shift, grouped pure-white cards,
// and keyboard-accessible tablist navigation.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useActionPrimaryKey } from '../../client/keybinding-store';
import { useOverlayStore } from '../../client/overlay-store';
import type { SettingsTabId } from '../../input/intents';
import { IconChevronLeft } from '../icons';
import { cx } from '../kit/index';
import { SETTINGS_SECTIONS } from './sections';
import styles from './SettingsWorkspace.module.css';

const HORIZONTAL_NAV_MEDIA = '(max-width: 720px)';

export function SettingsWorkspace({
  tab,
  isLeaving,
}: {
  readonly tab: SettingsTabId;
  readonly isLeaving: boolean;
}) {
  const { t } = useTranslation();
  const hasPauseUnderneath = useOverlayStore((s) => s.stack.some((e) => e.id === 'pause'));
  const escKey = useActionPrimaryKey('global.escape');
  const isWide = tab === 'controls';
  const section = SETTINGS_SECTIONS.find((entry) => entry.id === tab) ?? SETTINGS_SECTIONS[0];
  const tabRefs = useRef<Partial<Record<SettingsTabId, HTMLButtonElement | null>>>({});
  const [isHorizontalNav, setIsHorizontalNav] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(HORIZONTAL_NAV_MEDIA).matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(HORIZONTAL_NAV_MEDIA);
    const update = (): void => {
      setIsHorizontalNav(mql.matches);
    };
    update();
    mql.addEventListener('change', update);
    return () => {
      mql.removeEventListener('change', update);
    };
  }, []);

  useEffect(() => {
    if (isLeaving) {
      return;
    }
    tabRefs.current[useOverlayStore.getState().activeTab]?.focus();
  }, [isLeaving]);

  const handleTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const currentIndex = SETTINGS_SECTIONS.findIndex((entry) => entry.id === section?.id);
    if (currentIndex < 0) {
      return;
    }
    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown' || (isHorizontalNav && event.key === 'ArrowRight')) {
      nextIndex = (currentIndex + 1) % SETTINGS_SECTIONS.length;
    } else if (event.key === 'ArrowUp' || (isHorizontalNav && event.key === 'ArrowLeft')) {
      nextIndex = (currentIndex - 1 + SETTINGS_SECTIONS.length) % SETTINGS_SECTIONS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = SETTINGS_SECTIONS.length - 1;
    }
    if (nextIndex === null) {
      return;
    }
    const target = SETTINGS_SECTIONS[nextIndex];
    if (target === undefined) {
      return;
    }
    event.preventDefault();
    useOverlayStore.getState().setSettingsTab(target.id);
    tabRefs.current[target.id]?.focus();
  };

  return (
    <div
      className={cx(
        styles['settingsFrame'],
        isWide && styles['settingsFrameWide'],
        isLeaving
          ? cx(styles['settingsExit'], styles['settingsFrameLeaving'])
          : styles['settingsEnter'],
      )}
    >
      <aside className={styles['navRail']} data-settings-nav={isLeaving ? undefined : 'true'}>
        <button
          type="button"
          className={styles['backBtn']}
          onClick={() => {
            useOverlayStore.getState().popDismissible();
          }}
        >
          <span className={styles['backLabel']}>
            <IconChevronLeft size={12} />
            <span>{t(hasPauseUnderneath ? 'settings.back_to_pause' : 'settings.back')}</span>
          </span>
          <span className={styles['railEscPill']}>{escKey}</span>
        </button>

        <div className={styles['navCaption']}>{t('settings.title')}</div>

        <div
          className={styles['navList']}
          role="tablist"
          aria-orientation={isHorizontalNav ? 'horizontal' : 'vertical'}
          aria-label={t('settings.title')}
          onKeyDown={handleTabListKeyDown}
        >
          {SETTINGS_SECTIONS.map((entry) => {
            const selected = entry.id === section?.id;
            return (
              <button
                key={entry.id}
                ref={(el) => {
                  tabRefs.current[entry.id] = el;
                }}
                id={isLeaving ? undefined : `settings-tab-${entry.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={isLeaving ? undefined : 'settings-tabpanel'}
                className={cx(styles['navItem'], selected && styles['navItemActive'])}
                onClick={() => {
                  useOverlayStore.getState().setSettingsTab(entry.id);
                }}
              >
                <span>{t(entry.labelKey, { defaultValue: entry.labelKey })}</span>
              </button>
            );
          })}
        </div>
      </aside>

      <main className={styles['workspaceMain']}>
        <div
          id={isLeaving ? undefined : 'settings-tabpanel'}
          className={styles['contentScroll']}
          role="tabpanel"
          aria-labelledby={
            isLeaving || section === undefined ? undefined : `settings-tab-${section.id}`
          }
        >
          {section !== undefined && (
            <div key={section.id} className={isLeaving ? undefined : styles['sectionContent']}>
              <section.Component />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
