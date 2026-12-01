// Keybinding settings modal (ADR 0048/0049). One row per action in the merged
// table — clicking a binding captures the next key chord, conflicts are
// reported inline while the row that already owns the chord is highlighted
// (and scrolled into view), and overrides persist through
// client/keybinding-store. The help rail reads the same merged table, so it
// updates immediately after a rebind.
//
// The dialog is mounted only while open: closing unmounts it, so capture /
// notice / highlight state resets naturally without an effect writing state.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useIntentRouter } from '../client/intent';
import { useKeybindingStore } from '../client/keybinding-store';
import { useUiStore } from '../client/ui-store';
import {
  actionById,
  chordForEvent,
  findBindingConflict,
  formatChord,
  formatChords,
  isBindableCode,
  isReservedChord,
  keybindingGroups,
} from '../input/keymap';
import { ActionButton, cx, Kbd, TacticalPanel } from './kit/index';
import styles from './KeybindingSettings.module.css';

export function KeybindingSettings() {
  const open = useUiStore((s) => s.keybindingSettingsOpen);
  if (!open) {
    return null;
  }
  return <KeybindingSettingsDialog />;
}

function KeybindingSettingsDialog() {
  const { t } = useTranslation();
  const router = useIntentRouter();
  const overrides = useKeybindingStore((s) => s.overrides);
  const resolved = useKeybindingStore((s) => s.resolved);
  const [capturing, setCapturing] = useState<string | null>(null);
  // The modal sits above the toast stack, so conflicts are reported inline;
  // the owning row is highlighted and scrolled into view to find it fast.
  const [notice, setNotice] = useState<string | null>(null);
  const [conflictAction, setConflictAction] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (capturing === null) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      // Consume the capture keystroke before installKeyboard sees it.
      event.preventDefault();
      event.stopPropagation();
      if (event.code === 'Escape') {
        setCapturing(null);
        return;
      }
      if (!isBindableCode(event.code)) {
        return;
      }
      const chord = chordForEvent(event);
      if (isReservedChord(chord)) {
        setNotice(t('keybindings.reserved', { key: formatChord(chord) }));
        setConflictAction(null);
        return;
      }
      const conflict = findBindingConflict(capturing, [chord], overrides);
      if (conflict !== null) {
        const other = actionById(conflict.actionId);
        setConflictAction(conflict.actionId);
        setNotice(
          t('keybindings.conflict', {
            key: formatChord(chord),
            action:
              other === undefined
                ? conflict.actionId
                : t(other.descKey, { defaultValue: other.descKey }),
          }),
        );
        return;
      }
      useKeybindingStore.getState().setChords(capturing, [chord]);
      setCapturing(null);
      setNotice(null);
      setConflictAction(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [capturing, overrides, t]);

  // Bring the highlighted (chord-owning) row into view after a conflict.
  useEffect(() => {
    if (conflictAction === null) {
      return;
    }
    dialogRef.current
      ?.querySelector<HTMLElement>(`[data-keybinding-action="${conflictAction}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [conflictAction]);

  const close = (): void => {
    router.dispatch({ kind: 'ui.toggle_keybinding_settings' });
  };

  return (
    <div className={styles['backdrop']} role="presentation" onClick={close}>
      <div
        ref={dialogRef}
        className={styles['dialog']}
        role="dialog"
        aria-modal="true"
        aria-label={t('keybindings.title')}
        onClick={(event) => {
          event.stopPropagation();
        }}
      >
        <TacticalPanel
          tone="mode"
          title={t('keybindings.title')}
          headerActions={
            <>
              <ActionButton
                size="sm"
                variant="ghost"
                onClick={() => {
                  useKeybindingStore.getState().resetAll();
                  setNotice(null);
                  setConflictAction(null);
                }}
              >
                {t('keybindings.reset_all')}
              </ActionButton>
              <ActionButton size="sm" variant="ghost" onClick={close}>
                {t('keybindings.close')}
              </ActionButton>
            </>
          }
          className={styles['panel']}
          bodyClassName={styles['body']}
        >
          <p className={styles['hint']}>{t('keybindings.hint')}</p>
          {notice !== null && (
            <p className={styles['notice']} role="alert">
              {notice}
            </p>
          )}
          {keybindingGroups(resolved).map((group) => (
            <section key={group.titleKey} className={styles['group']}>
              <h3 className={styles['groupTitle']}>
                {t(group.titleKey, { defaultValue: group.titleKey })}
              </h3>
              {group.entries.map((entry) => {
                if (entry.actions === undefined) {
                  return null;
                }
                const multiple = entry.actions.length > 1;
                return entry.actions.map((actionId, index) => {
                  const action = actionById(actionId);
                  if (action === undefined) {
                    return null;
                  }
                  const isCapturing = capturing === actionId;
                  const changed = overrides[actionId] !== undefined;
                  const label = multiple
                    ? `${t(entry.descKey, { defaultValue: entry.descKey })} ${index + 1}`
                    : t(entry.descKey, { defaultValue: entry.descKey });
                  return (
                    <div
                      key={actionId}
                      data-keybinding-action={actionId}
                      className={cx(
                        styles['row'],
                        isCapturing && styles['rowCapturing'],
                        conflictAction === actionId && styles['rowConflict'],
                      )}
                    >
                      <span className={styles['label']}>{label}</span>
                      <button
                        type="button"
                        className={cx(styles['binding'], changed && styles['changed'])}
                        aria-pressed={isCapturing}
                        aria-label={t('keybindings.change_aria', { action: label })}
                        onClick={() => {
                          setCapturing(isCapturing ? null : actionId);
                          setNotice(null);
                          setConflictAction(null);
                        }}
                      >
                        <Kbd active={isCapturing || changed}>
                          {isCapturing
                            ? t('keybindings.press')
                            : formatChords(resolved.byAction.get(actionId) ?? [])}
                        </Kbd>
                      </button>
                      {changed ? (
                        <button
                          type="button"
                          className={styles['reset']}
                          aria-label={t('keybindings.reset_action_aria', { action: label })}
                          onClick={() => {
                            useKeybindingStore.getState().resetAction(actionId);
                          }}
                        >
                          {t('keybindings.reset')}
                        </button>
                      ) : (
                        <span className={styles['resetSpacer']} aria-hidden="true" />
                      )}
                    </div>
                  );
                });
              })}
            </section>
          ))}
        </TacticalPanel>
      </div>
    </div>
  );
}
