// Multi-save slot & rolling backup manager modal (ADR 0071):
// supports create, switch, inline rename (Enter + IME safe), manual backup,
// timestamped restore, delete, and unified useOverlayStore Esc/Tab focus trap.
import { useEffect, useRef, useState, type KeyboardEvent, type SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useOverlayStore } from '../../client/overlay-store';
import type { BackupRecord } from '../../host/storage';
import { IconClose } from '../icons';
import { ActionButton, cx } from '../kit/index';
import { useHubModalFocusTrap } from './DirectiveOfferModal';
import styles from './SaveManagerModal.module.css';
import type { SaveManagerModalProps } from './types';

const MAX_DISPLAY_NAME_LEN = 40;
type SaveErrorKey = 'hub.save.error_empty_name' | 'hub.save.error_long_name';

function nameErrorKey(trimmed: string): SaveErrorKey | null {
  if (trimmed.length === 0) return 'hub.save.error_empty_name';
  return trimmed.length > MAX_DISPLAY_NAME_LEN ? 'hub.save.error_long_name' : null;
}

function isIme(e: KeyboardEvent<HTMLInputElement>): boolean {
  return e.nativeEvent.isComposing || e.key === 'Process';
}

export function SaveManagerModal(props: SaveManagerModalProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [newName, setNewName] = useState('');
  const [formErrorKey, setFormErrorKey] = useState<SaveErrorKey | null>(null);
  const [renamingSaveId, setRenamingSaveId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameErrorKey, setRenameErrorKey] = useState<SaveErrorKey | null>(null);
  const [expandedSaveId, setExpandedSaveId] = useState<string | null>(props.activeSaveId);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmRestoreKey, setConfirmRestoreKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isTopMost = useHubModalFocusTrap(dialogRef, 'hub-save-manager');

  useEffect(() => {
    if (renamingSaveId !== null) {
      renameInputRef.current?.focus();
    }
  }, [renamingSaveId]);

  useEffect(() => {
    const active =
      renamingSaveId !== null || confirmDeleteId !== null || confirmRestoreKey !== null;
    if (!isTopMost || !active) return;
    return useOverlayStore.getState().registerEscapeInterceptor(() => {
      if (renamingSaveId !== null) {
        setRenamingSaveId(null);
        setRenameErrorKey(null);
      } else if (confirmDeleteId !== null) {
        setConfirmDeleteId(null);
      } else if (confirmRestoreKey !== null) {
        setConfirmRestoreKey(null);
      } else {
        return false;
      }
      return true;
    });
  }, [confirmDeleteId, confirmRestoreKey, isTopMost, renamingSaveId]);

  const runAction = async (fn: () => Promise<string | null>): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    try {
      const err = await fn();
      if (err !== null) {
        setActionError(err);
        return false;
      }
      return true;
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submitName = (
    raw: string,
    setErr: (k: SaveErrorKey | null) => void,
    action: (trimmed: string) => Promise<string | null>,
    onSuccess: () => void,
  ): void => {
    if (busy) return;
    const trimmed = raw.trim();
    const err = nameErrorKey(trimmed);
    if (err !== null) {
      setErr(err);
      return;
    }
    setErr(null);
    void runAction(() => action(trimmed)).then((ok) => {
      if (ok) onSuccess();
    });
  };

  const handleCreate = (e: SyntheticEvent<HTMLFormElement>): void => {
    e.preventDefault();
    submitName(newName, setFormErrorKey, props.onCreateSave, () => {
      setNewName('');
    });
  };

  const handleRenameSubmit = (saveId: string): void => {
    submitName(
      renameDraft,
      setRenameErrorKey,
      (name) => props.onRenameSave(saveId, name),
      () => {
        setRenamingSaveId(null);
      },
    );
  };

  const toggleBackups = (saveId: string): void => {
    if (expandedSaveId === saveId) {
      setExpandedSaveId(null);
      return;
    }
    setExpandedSaveId(saveId);
    if (props.onRequestBackups !== undefined) {
      void Promise.resolve(props.onRequestBackups(saveId)).catch((err: unknown) => {
        setActionError(err instanceof Error ? err.message : String(err));
      });
    }
  };

  const act = (fn: () => Promise<string | null>) => (): void => {
    void runAction(fn);
  };
  const startRename = (id: string, name: string) => (): void => {
    setRenamingSaveId(id);
    setRenameDraft(name);
    setRenameErrorKey(null);
  };
  const cancelConfirmDelete = (): void => {
    setConfirmDeleteId(null);
  };
  const cancelRename = (): void => {
    setRenamingSaveId(null);
    setRenameErrorKey(null);
  };
  const restoreBackup = (id: string, backupId: string): void => {
    void runAction(() => props.onRestoreBackup(id, backupId));
  };
  const clearConfirmRestore = (): void => {
    setConfirmRestoreKey(null);
  };
  const renderBackups = (saveId: string, backups: readonly BackupRecord[]) =>
    backups.length === 0 ? (
      <p className={styles['empty']}>{t('hub.save.no_backups')}</p>
    ) : (
      backups.map((b) => {
        const key = `${saveId}:${b.backupId}`;
        return (
          <div key={b.backupId} className={styles['backupRow']}>
            <div className={styles['backupInfo']}>
              <span>{b.createdAt}</span>
              <span className={styles['reasonBadge']}>
                {t(`hub.save.backup_reason.${b.reason}`)}
              </span>
              <span>{t('hub.save.revision', { rev: b.revision })}</span>
            </div>
            {confirmRestoreKey === key ? (
              <div className={styles['inlineBtns']}>
                <ActionButton variant="ghost" size="sm" onClick={clearConfirmRestore}>
                  {t('menu.cancel')}
                </ActionButton>
                <ActionButton
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    clearConfirmRestore();
                    restoreBackup(saveId, b.backupId);
                  }}
                >
                  {t('hub.save.restore_confirm_btn')}
                </ActionButton>
              </div>
            ) : (
              <ActionButton
                variant="default"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setConfirmRestoreKey(key);
                }}
              >
                {t('hub.save.restore_btn')}
              </ActionButton>
            )}
          </div>
        );
      })
    );
  const confirmDelete = (id: string) => (): void => {
    setConfirmDeleteId(null);
    void runAction(() => props.onDeleteSave(id));
  };
  const displayedError = actionError ?? props.storageError ?? null;
  const activeReadOnly =
    props.readOnlyReason === 'future_version' || props.readOnlyReason === 'corrupted';
  const backendBadgeKey =
    props.storageBackend === 'noop' ? 'hub.save.noop_badge' : 'hub.save.ephemeral_badge';

  return (
    <div
      className={styles['backdrop']}
      role="dialog"
      aria-modal="true"
      aria-label={t('hub.save.manager_title')}
      data-testid="hub-save-manager-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div ref={dialogRef} className={styles['dialog']}>
        <header className={styles['header']}>
          <div className={styles['titleGroup']}>
            <h2 className={styles['title']}>{t('hub.save.manager_title')}</h2>
            {props.isEphemeralBackend && (
              <span className={styles['noopBadge']}>{t(backendBadgeKey)}</span>
            )}
          </div>
          <ActionButton
            variant="ghost"
            size="sm"
            onClick={props.onClose}
            title={t('hub.save.close')}
          >
            <IconClose size={14} />
          </ActionButton>
        </header>

        <form className={styles['createForm']} onSubmit={handleCreate}>
          <input
            type="text"
            className={styles['input']}
            value={newName}
            maxLength={MAX_DISPLAY_NAME_LEN + 8}
            placeholder={t('hub.save.new_placeholder')}
            aria-label={t('hub.save.new_placeholder')}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && isIme(e)) e.preventDefault();
            }}
            onChange={(e) => {
              setNewName(e.target.value);
              if (formErrorKey !== null) setFormErrorKey(null);
            }}
          />
          <ActionButton type="submit" variant="primary" size="md" disabled={busy}>
            {t('hub.save.create_btn')}
          </ActionButton>
          {formErrorKey !== null && (
            <p className={styles['errorText']} role="alert">
              {t(formErrorKey)}
            </p>
          )}
        </form>

        {displayedError !== null && displayedError.length > 0 && (
          <div
            className={styles['storageErrorAlert']}
            role="alert"
            data-testid="save-storage-error"
          >
            {t(displayedError, { defaultValue: displayedError })}
          </div>
        )}

        <div className={styles['body']}>
          {props.saves.length === 0 ? (
            <p className={styles['empty']}>{t('hub.save.empty_slots')}</p>
          ) : (
            props.saves.map(({ meta, backupCount }) => {
              const isActive = meta.saveId === props.activeSaveId;
              const isSlotReadOnly = meta.schemaVersion > 1 || (isActive && activeReadOnly);
              const isExpanded = expandedSaveId === meta.saveId;
              const backups = props.backupsBySaveId[meta.saveId] ?? [];

              return (
                <article
                  key={meta.saveId}
                  className={cx(styles['slotCard'], isActive && styles['slotCardActive'])}
                >
                  <div className={styles['slotTop']}>
                    <div className={styles['slotMeta']}>
                      <div className={styles['slotTitleRow']}>
                        <span className={styles['slotName']}>{meta.displayName}</span>
                        {isActive && (
                          <span className={styles['activeTag']}>{t('hub.save.active_badge')}</span>
                        )}
                        {isSlotReadOnly && (
                          <span className={styles['readonlyTag']}>
                            {t('hub.save.readonly_badge')}
                          </span>
                        )}
                      </div>
                      <span className={styles['slotSub']}>
                        {t('hub.save.slot_summary', {
                          id: meta.saveId,
                          rev: meta.revision,
                          wins: meta.summary.matchesWon,
                          conquered: meta.summary.conqueredCount,
                        })}
                      </span>
                    </div>

                    <div className={styles['slotActions']}>
                      {!isActive && (
                        <ActionButton
                          variant="primary"
                          size="sm"
                          disabled={busy}
                          onClick={act(() => props.onSwitchSave(meta.saveId))}
                        >
                          {t('hub.save.switch_btn')}
                        </ActionButton>
                      )}
                      <ActionButton
                        variant="default"
                        size="sm"
                        disabled={busy || isSlotReadOnly}
                        onClick={startRename(meta.saveId, meta.displayName)}
                      >
                        {t('hub.save.rename_btn')}
                      </ActionButton>
                      <ActionButton
                        variant="default"
                        size="sm"
                        disabled={busy || isSlotReadOnly}
                        onClick={act(() => props.onCreateBackup(meta.saveId))}
                      >
                        {t('hub.save.backup_now_btn')}
                      </ActionButton>
                      <ActionButton
                        variant="ghost"
                        size="sm"
                        aria-pressed={isExpanded}
                        onClick={() => {
                          toggleBackups(meta.saveId);
                        }}
                      >
                        {t('hub.save.backups_toggle', {
                          count: Math.max(backupCount, backups.length),
                        })}
                      </ActionButton>
                      <ActionButton
                        variant="danger"
                        size="sm"
                        disabled={busy || props.saves.length <= 1}
                        onClick={() => {
                          setConfirmDeleteId(meta.saveId);
                        }}
                      >
                        {t('hub.save.delete_btn')}
                      </ActionButton>
                    </div>
                  </div>

                  {renamingSaveId === meta.saveId && (
                    <div className={styles['renameRow']}>
                      <input
                        ref={renameInputRef}
                        type="text"
                        className={styles['input']}
                        value={renameDraft}
                        maxLength={MAX_DISPLAY_NAME_LEN + 8}
                        aria-label={t('hub.save.rename_input_aria')}
                        onKeyDown={(e) => {
                          if (!isIme(e) && e.key === 'Enter') {
                            e.preventDefault();
                            handleRenameSubmit(meta.saveId);
                          }
                        }}
                        onChange={(e) => {
                          setRenameDraft(e.target.value);
                          if (renameErrorKey !== null) setRenameErrorKey(null);
                        }}
                      />
                      <ActionButton
                        variant="primary"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          handleRenameSubmit(meta.saveId);
                        }}
                      >
                        {t('hub.save.save_name_btn')}
                      </ActionButton>
                      <ActionButton variant="ghost" size="sm" onClick={cancelRename}>
                        {t('menu.cancel')}
                      </ActionButton>
                      {renameErrorKey !== null && (
                        <p className={styles['errorText']} role="alert">
                          {t(renameErrorKey)}
                        </p>
                      )}
                    </div>
                  )}

                  {confirmDeleteId === meta.saveId && (
                    <div className={styles['inlineConfirm']} role="alert">
                      <span>{t('hub.save.delete_confirm', { name: meta.displayName })}</span>
                      <div className={styles['inlineBtns']}>
                        <ActionButton variant="ghost" size="sm" onClick={cancelConfirmDelete}>
                          {t('menu.cancel')}
                        </ActionButton>
                        <ActionButton
                          variant="danger"
                          size="sm"
                          disabled={busy}
                          onClick={confirmDelete(meta.saveId)}
                        >
                          {t('hub.save.delete_confirm_btn')}
                        </ActionButton>
                      </div>
                    </div>
                  )}

                  {isExpanded && (
                    <div className={styles['backupsPanel']}>
                      {renderBackups(meta.saveId, backups)}
                    </div>
                  )}
                </article>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
