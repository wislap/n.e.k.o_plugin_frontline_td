// Commander Wardrobe modal: switch built-in VRM avatars or import a local .vrm file.
import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useOverlayStore } from '../../client/overlay-store';
import {
  WARDROBE_OVERLAY_ID,
  type VrmAvatarPref,
  type VrmAvatarStatus,
} from '../../client/hub-stage-store';
import { IconClose } from '../icons';
import { ActionButton, cx } from '../kit/index';
import { useModalFocusTrap } from '../use-modal-focus-trap';
import styles from './WardrobeModal.module.css';

export interface WardrobeModalProps {
  readonly avatarPref: VrmAvatarPref;
  readonly avatarStatus: VrmAvatarStatus;
  readonly onSelectBuiltin: (builtinId: 'sensei' | 'sister') => void;
  readonly onUploadCustomVrm: (file: File) => void | Promise<void>;
  readonly onClearCustomVrm: () => void | Promise<void>;
  readonly onClose: () => void;
  readonly zIndex?: number | undefined;
  readonly isTopMost?: boolean | undefined;
  readonly inert?: boolean | undefined;
}

const BUILTIN_AVATARS = [
  {
    id: 'sensei',
    nameKey: 'hub.wardrobe.sensei_name',
    fileKey: 'hub.wardrobe.sensei_file',
  },
  {
    id: 'sister',
    nameKey: 'hub.wardrobe.sister_name',
    fileKey: 'hub.wardrobe.sister_file',
  },
] as const;

const PICK_BTN_TEST_ID = 'wardrobe-pick-btn';
const CLEAR_BTN_TEST_ID = 'wardrobe-clear-btn';

function isValidVrmFile(file: File): boolean {
  return file.name.toLowerCase().endsWith('.vrm');
}

export function WardrobeModal({
  avatarPref,
  avatarStatus,
  onSelectBuiltin,
  onUploadCustomVrm,
  onClearCustomVrm,
  onClose,
  zIndex = 1000,
  isTopMost = true,
  inert = false,
}: WardrobeModalProps) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useModalFocusTrap({ containerRef: dialogRef, active: true, isTopMost });

  useEffect(() => {
    if (!isTopMost || typeof window === 'undefined') {
      return;
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return;
      }
      // When mounted under HubOverlay/AppRoot, main.tsx delegates Escape to consumeEscape().
      const managedByOverlay = useOverlayStore
        .getState()
        .stack.some((entry) => entry.id === WARDROBE_OVERLAY_ID);
      if (!managedByOverlay) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isTopMost, onClose]);

  const handleFile = async (file: File | undefined): Promise<void> => {
    if (file === undefined || busy) {
      return;
    }
    if (!isValidVrmFile(file)) {
      setErrorMsg(t('hub.wardrobe.error_invalid_ext'));
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await onUploadCustomVrm(file);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setErrorMsg(msg.length > 0 ? msg : t('hub.wardrobe.error_upload'));
    } finally {
      setBusy(false);
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    void handleFile(file);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    void handleFile(file);
  };

  const handleClear = async (): Promise<void> => {
    if (busy) {
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      await onClearCustomVrm();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '';
      setErrorMsg(msg.length > 0 ? msg : t('hub.wardrobe.error_upload'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={styles['backdrop']}
      style={{ zIndex }}
      inert={inert}
      aria-hidden={inert || undefined}
      role="dialog"
      aria-modal="true"
      aria-label={t('hub.wardrobe.title')}
      data-testid="hub-wardrobe-modal"
      onClick={(e) => {
        if (isTopMost && e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div ref={dialogRef} className={styles['dialog']}>
        <header className={styles['header']}>
          <div className={styles['titleGroup']}>
            <h2 className={styles['title']}>{t('hub.wardrobe.title')}</h2>
            <span className={styles['statusPill']} data-testid="wardrobe-avatar-status">
              {t(`hub.wardrobe.status.${avatarStatus}`)}
            </span>
          </div>
          <button
            type="button"
            className={styles['closeBtn']}
            onClick={onClose}
            title={t('hub.wardrobe.close')}
            aria-label={t('hub.wardrobe.close')}
            data-testid="wardrobe-close-btn"
          >
            <IconClose size={14} />
          </button>
        </header>

        <div className={styles['body']}>
          <p className={styles['subtitle']}>{t('hub.wardrobe.subtitle')}</p>

          <section className={styles['section']}>
            <h3 className={styles['sectionHeading']}>{t('hub.wardrobe.builtin_heading')}</h3>
            <div className={styles['builtinGrid']}>
              {BUILTIN_AVATARS.map((item) => {
                const isActive =
                  avatarPref.source === 'builtin' && avatarPref.builtinId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={busy}
                    data-testid={`wardrobe-builtin-${item.id}`}
                    aria-pressed={isActive}
                    className={cx(styles['builtinCard'], isActive && styles['builtinCardActive'])}
                    onClick={() => {
                      setErrorMsg(null);
                      onSelectBuiltin(item.id);
                    }}
                  >
                    <div className={styles['cardHeader']}>
                      <span className={styles['cardName']}>{t(item.nameKey)}</span>
                      {isActive && (
                        <span className={styles['activeBadge']}>
                          {t('hub.wardrobe.active_badge')}
                        </span>
                      )}
                    </div>
                    <span className={styles['cardFile']}>{t(item.fileKey)}</span>
                    {!isActive && (
                      <span className={styles['selectLabel']}>{t('hub.wardrobe.select_btn')}</span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          <section className={styles['section']}>
            <h3 className={styles['sectionHeading']}>{t('hub.wardrobe.custom_heading')}</h3>
            <div
              data-testid="wardrobe-dropzone"
              className={cx(styles['dropzone'], dragging && styles['dropzoneDragging'])}
              onDragOver={(e) => {
                e.preventDefault();
                if (!dragging) {
                  setDragging(true);
                }
              }}
              onDragLeave={() => {
                setDragging(false);
              }}
              onDrop={handleDrop}
            >
              <p className={styles['dropHint']}>{t('hub.wardrobe.drop_hint')}</p>
              {avatarPref.source === 'custom' &&
                avatarPref.customName !== undefined &&
                avatarPref.customName.length > 0 && (
                  <span className={styles['customActiveChip']} data-testid="wardrobe-custom-name">
                    {t('hub.wardrobe.custom_active', { name: avatarPref.customName })}
                  </span>
                )}
              <input
                ref={fileInputRef}
                type="file"
                accept=".vrm"
                className={styles['hiddenInput']}
                data-testid="wardrobe-file-input"
                onChange={handleFileChange}
              />
              <div className={styles['dropActions']}>
                <ActionButton
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  data-testid={PICK_BTN_TEST_ID}
                  onClick={() => {
                    fileInputRef.current?.click();
                  }}
                >
                  {t('hub.wardrobe.pick_btn')}
                </ActionButton>
                {avatarPref.source === 'custom' && (
                  <ActionButton
                    variant="danger"
                    size="sm"
                    disabled={busy}
                    data-testid={CLEAR_BTN_TEST_ID}
                    onClick={() => {
                      void handleClear();
                    }}
                  >
                    {t('hub.wardrobe.clear_btn')}
                  </ActionButton>
                )}
              </div>
            </div>
            {errorMsg !== null && (
              <div className={styles['errorBar']} role="alert" data-testid="wardrobe-error">
                {errorMsg}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
