// Multi-save slot & rolling backup manager modal (ADR 0071):
// supports create, switch, inline rename (Enter + IME safe), manual backup,
// timestamped restore, delete, corrupted-slot recovery, and unified focus trap.
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useOverlayStore } from '../../client/overlay-store';
import type { BackupRecord } from '../../host/storage';
import { IconClose } from '../icons';
import { ActionButton, cx } from '../kit/index';
import { useModalFocusTrap } from '../use-modal-focus-trap';
import styles from './SaveManagerModal.module.css';
import type { SaveManagerModalProps } from './types';

const MAX_DISPLAY_NAME_LEN = 40;
type SaveErrorKey = 'hub.save.error_empty_name' | 'hub.save.error_long_name';

type ActiveSlotAction =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'rename';
      readonly saveId: string;
      readonly draft: string;
      readonly errorKey: SaveErrorKey | null;
    }
  | { readonly kind: 'delete'; readonly saveId: string }
  | { readonly kind: 'restore'; readonly saveId: string; readonly backupId: string };

const IDLE_ACTION: ActiveSlotAction = { kind: 'none' };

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
  const mountedRef = useRef(true);
  const [newName, setNewName] = useState('');
  const [formErrorKey, setFormErrorKey] = useState<SaveErrorKey | null>(null);
  const [activeAction, setActiveAction] = useState<ActiveSlotAction>(IDLE_ACTION);
  const [expandedSaveId, setExpandedSaveId] = useState<string | null>(
    () => props.activeSaveId ?? props.saves.find((s) => s.corrupted)?.meta.saveId ?? null,
  );
  const [backupLoadState, setBackupLoadState] = useState<
    Readonly<Record<string, 'loading' | 'loaded'>>
  >({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const stack = useOverlayStore((s) => s.stack);
  const stackIdx = stack.findIndex((e) => e.id === 'hub-save-manager');
  const zIndex = props.zIndex ?? (stackIdx >= 0 ? 1000 + stackIdx * 10 : 1000);
  const isTopMost =
    props.isTopMost ??
    (stackIdx >= 0 ? stack[stack.length - 1]?.id === 'hub-save-manager' : stack.length === 0);
  const isInert = props.inert ?? !isTopMost;

  useModalFocusTrap({ containerRef: dialogRef, active: true, isTopMost });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const renamingSaveId = activeAction.kind === 'rename' ? activeAction.saveId : null;
  useEffect(() => {
    if (renamingSaveId !== null) {
      renameInputRef.current?.focus();
    }
  }, [renamingSaveId]);

  useEffect(() => {
    if (!isTopMost || activeAction.kind === 'none') return;
    return useOverlayStore.getState().registerEscapeInterceptor(() => {
      setActiveAction(IDLE_ACTION);
      return true;
    });
  }, [activeAction.kind, isTopMost]);

  const { onRequestBackups } = props;
  const inflightBackupsRef = useRef<Set<string>>(new Set());
  const fetchBackupsAsync = useCallback(
    (saveId: string): void => {
      if (onRequestBackups === undefined || inflightBackupsRef.current.has(saveId)) return;
      inflightBackupsRef.current.add(saveId);
      void Promise.resolve(onRequestBackups(saveId))
        .catch((err: unknown) => {
          if (mountedRef.current) {
            setActionError(err instanceof Error ? err.message : String(err));
          }
        })
        .finally(() => {
          inflightBackupsRef.current.delete(saveId);
          if (mountedRef.current) {
            setBackupLoadState((prev) =>
              prev[saveId] === 'loaded' ? prev : { ...prev, [saveId]: 'loaded' },
            );
          }
        });
    },
    [onRequestBackups],
  );

  // Hydrate backups for the initially expanded (e.g. active or corrupted) slot when missing.
  const expandedHasBackups =
    expandedSaveId !== null && props.backupsBySaveId[expandedSaveId] !== undefined;
  const expandedLoadState = expandedSaveId !== null ? backupLoadState[expandedSaveId] : undefined;
  useEffect(() => {
    if (
      expandedSaveId !== null &&
      !expandedHasBackups &&
      expandedLoadState === undefined &&
      onRequestBackups !== undefined
    ) {
      fetchBackupsAsync(expandedSaveId);
    }
  }, [expandedHasBackups, expandedLoadState, expandedSaveId, onRequestBackups, fetchBackupsAsync]);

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
      setActiveAction(IDLE_ACTION);
    });
  };

  const handleCreateSandbox = (): void => {
    if (busy) return;
    const trimmed = newName.trim();
    const resolvedName = trimmed.length > 0 ? trimmed : t('hub.save.sandbox_default_name');
    submitName(
      resolvedName,
      setFormErrorKey,
      (name) => props.onCreateSave(name, 'sandbox'),
      () => {
        setNewName('');
        setActiveAction(IDLE_ACTION);
      },
    );
  };

  const handleRenameSubmit = (saveId: string): void => {
    if (activeAction.kind !== 'rename' || activeAction.saveId !== saveId) return;
    submitName(
      activeAction.draft,
      (errorKey) => {
        setActiveAction((prev) =>
          prev.kind === 'rename' && prev.saveId === saveId ? { ...prev, errorKey } : prev,
        );
      },
      (name) => props.onRenameSave(saveId, name),
      () => {
        setActiveAction(IDLE_ACTION);
      },
    );
  };

  const toggleBackups = (saveId: string): void => {
    if (expandedSaveId === saveId) {
      setExpandedSaveId(null);
      if (activeAction.kind === 'restore' && activeAction.saveId === saveId) {
        setActiveAction(IDLE_ACTION);
      }
      return;
    }
    setExpandedSaveId(saveId);
    if (props.backupsBySaveId[saveId] === undefined && onRequestBackups !== undefined) {
      setBackupLoadState((prev) =>
        prev[saveId] === 'loading' ? prev : { ...prev, [saveId]: 'loading' },
      );
    }
    fetchBackupsAsync(saveId);
  };

  const act = (fn: () => Promise<string | null>) => (): void => {
    setActiveAction(IDLE_ACTION);
    void runAction(fn);
  };
  const startRename = (id: string, name: string) => (): void => {
    setActiveAction({ kind: 'rename', saveId: id, draft: name, errorKey: null });
  };
  const clearActiveAction = (): void => {
    setActiveAction(IDLE_ACTION);
  };
  const restoreBackup = (id: string, backupId: string): void => {
    void runAction(() => props.onRestoreBackup(id, backupId));
  };
  const renderBackups = (saveId: string, backupsEntry: readonly BackupRecord[] | undefined) => {
    const loadState = backupLoadState[saveId];
    const isLoading =
      backupsEntry === undefined &&
      (loadState === 'loading' || (loadState !== 'loaded' && onRequestBackups !== undefined));
    if (isLoading) {
      return (
        <p className={styles['empty']} data-testid="save-backups-loading">
          {t('hub.save.backups_loading', { defaultValue: 'Loading backups…' })}
        </p>
      );
    }
    const backups = backupsEntry ?? [];
    if (backups.length === 0) {
      return <p className={styles['empty']}>{t('hub.save.no_backups')}</p>;
    }
    return backups.map((b) => {
      const confirmingRestore =
        activeAction.kind === 'restore' &&
        activeAction.saveId === saveId &&
        activeAction.backupId === b.backupId;
      return (
        <div key={b.backupId} className={styles['backupRow']}>
          <div className={styles['backupInfo']}>
            <span>{b.createdAt}</span>
            <span className={styles['reasonBadge']}>{t(`hub.save.backup_reason.${b.reason}`)}</span>
            <span>{t('hub.save.revision', { rev: b.revision })}</span>
          </div>
          {confirmingRestore ? (
            <div className={styles['inlineBtns']}>
              <ActionButton variant="ghost" size="sm" onClick={clearActiveAction}>
                {t('menu.cancel')}
              </ActionButton>
              <ActionButton
                variant="primary"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setActiveAction(IDLE_ACTION);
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
                setActiveAction({ kind: 'restore', saveId, backupId: b.backupId });
              }}
            >
              {t('hub.save.restore_btn')}
            </ActionButton>
          )}
        </div>
      );
    });
  };
  const confirmDelete = (id: string) => (): void => {
    setActiveAction(IDLE_ACTION);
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
      style={{ zIndex }}
      inert={isInert}
      aria-hidden={isInert || undefined}
      role="dialog"
      aria-modal="true"
      aria-label={t('hub.save.manager_title')}
      data-testid="hub-save-manager-modal"
      onClick={(e) => {
        if (isTopMost && e.target === e.currentTarget) props.onClose();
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
          <button
            type="button"
            className={styles['sandboxBtn']}
            data-testid="create-sandbox-save-btn"
            disabled={busy}
            onClick={handleCreateSandbox}
          >
            {t('hub.save.create_sandbox_btn')}
          </button>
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
            props.saves.map(({ meta, backupCount, corrupted }) => {
              const isActive = meta.saveId === props.activeSaveId;
              const isCorrupted = corrupted || (isActive && props.readOnlyReason === 'corrupted');
              const isSlotReadOnly =
                isCorrupted || meta.schemaVersion > 1 || (isActive && activeReadOnly);
              const isExpanded = expandedSaveId === meta.saveId;
              const backupsEntry = props.backupsBySaveId[meta.saveId];
              const knownBackupCount = Math.max(backupCount, backupsEntry?.length ?? 0);
              const isRenaming =
                activeAction.kind === 'rename' && activeAction.saveId === meta.saveId;
              const isDeleting =
                activeAction.kind === 'delete' && activeAction.saveId === meta.saveId;

              return (
                <article
                  key={meta.saveId}
                  data-save-corrupted={isCorrupted ? 'true' : undefined}
                  className={cx(
                    styles['slotCard'],
                    isActive && styles['slotCardActive'],
                    isCorrupted && styles['slotCardCorrupted'],
                  )}
                >
                  <div className={styles['slotTop']}>
                    <div className={styles['slotMeta']}>
                      <div className={styles['slotTitleRow']}>
                        <span className={styles['slotName']}>{meta.displayName}</span>
                        {isActive && (
                          <span className={styles['activeTag']}>{t('hub.save.active_badge')}</span>
                        )}
                        {isCorrupted && (
                          <span className={styles['corruptedTag']}>
                            {t('hub.save.corrupted_badge', { defaultValue: 'Corrupted' })}
                          </span>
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
                          count: knownBackupCount,
                        })}
                      </ActionButton>
                      <ActionButton
                        variant="danger"
                        size="sm"
                        disabled={busy || (props.saves.length <= 1 && !isCorrupted)}
                        onClick={() => {
                          setActiveAction({ kind: 'delete', saveId: meta.saveId });
                        }}
                      >
                        {t('hub.save.delete_btn')}
                      </ActionButton>
                    </div>
                  </div>

                  {isRenaming && (
                    <div className={styles['renameRow']}>
                      <input
                        ref={renameInputRef}
                        type="text"
                        className={styles['input']}
                        value={activeAction.draft}
                        maxLength={MAX_DISPLAY_NAME_LEN + 8}
                        aria-label={t('hub.save.rename_input_aria')}
                        onKeyDown={(e) => {
                          if (!isIme(e) && e.key === 'Enter') {
                            e.preventDefault();
                            handleRenameSubmit(meta.saveId);
                          }
                        }}
                        onChange={(e) => {
                          const nextDraft = e.target.value;
                          setActiveAction((prev) =>
                            prev.kind === 'rename' && prev.saveId === meta.saveId
                              ? { ...prev, draft: nextDraft, errorKey: null }
                              : prev,
                          );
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
                      <ActionButton variant="ghost" size="sm" onClick={clearActiveAction}>
                        {t('menu.cancel')}
                      </ActionButton>
                      {activeAction.errorKey !== null && (
                        <p className={styles['errorText']} role="alert">
                          {t(activeAction.errorKey)}
                        </p>
                      )}
                    </div>
                  )}

                  {isDeleting && (
                    <div className={styles['inlineConfirm']} role="alert">
                      <span>{t('hub.save.delete_confirm', { name: meta.displayName })}</span>
                      <div className={styles['inlineBtns']}>
                        <ActionButton variant="ghost" size="sm" onClick={clearActiveAction}>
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
                      {renderBackups(meta.saveId, backupsEntry)}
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
