// Commander Wardrobe modal: switch built-in VRM avatars or import a local .vrm file.
import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  WARDROBE_OVERLAY_ID,
  type VrmAvatarPref,
  type VrmAvatarStatus,
} from '../../client/hub-stage-store';
import { ActionButton, cx } from '../kit/index';
import { HubModalShell, hubModalShellStyles } from './HubModalShell';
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
    id: 'sister',
    nameKey: 'hub.wardrobe.sister_name',
    fileKey: 'hub.wardrobe.sister_file',
  },
  {
    id: 'sensei',
    nameKey: 'hub.wardrobe.sensei_name',
    fileKey: 'hub.wardrobe.sensei_file',
  },
] as const;

const MODAL_TEST_ID = 'hub-wardrobe-modal';
const PICK_BTN_TEST_ID = 'wardrobe-pick-btn';
const CLEAR_BTN_TEST_ID = 'wardrobe-clear-btn';
const CLOSE_BTN_TEST_ID = 'wardrobe-close-btn';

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
  zIndex,
  isTopMost,
  inert,
}: WardrobeModalProps) {
  const { t } = useTranslation();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(true);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const localizeError = (err: unknown): string => {
    const fallback = t('hub.wardrobe.error_upload');
    if (err instanceof Error && err.message.startsWith('hub.wardrobe.')) {
      return t(err.message, { defaultValue: fallback });
    }
    return fallback;
  };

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
      if (mountedRef.current) {
        setErrorMsg(localizeError(err));
      }
    } finally {
      if (mountedRef.current) {
        setBusy(false);
      }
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
      if (mountedRef.current) {
        setErrorMsg(localizeError(err));
      }
    } finally {
      if (mountedRef.current) {
        setBusy(false);
      }
    }
  };

  return (
    <HubModalShell
      overlayId={WARDROBE_OVERLAY_ID}
      size="sm"
      ariaLabel={t('hub.wardrobe.title')}
      data-testid={MODAL_TEST_ID}
      title={t('hub.wardrobe.title')}
      headerMeta={
        <span className={styles['statusPill']} data-testid="wardrobe-avatar-status">
          {t(`hub.wardrobe.status.${avatarStatus}`)}
        </span>
      }
      closeLabel={t('hub.wardrobe.close')}
      closeTestId={CLOSE_BTN_TEST_ID}
      onClose={onClose}
      zIndex={zIndex}
      isTopMost={isTopMost}
      inert={inert}
    >
      <div className={cx(hubModalShellStyles['body'], styles['body'])}>
        <p className={hubModalShellStyles['subtitle']}>{t('hub.wardrobe.subtitle')}</p>

        <section className={styles['section']}>
          <h3 className={styles['sectionHeading']}>{t('hub.wardrobe.builtin_heading')}</h3>
          <div className={styles['builtinGrid']}>
            {BUILTIN_AVATARS.map((item) => {
              const isActive = avatarPref.source === 'builtin' && avatarPref.builtinId === item.id;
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
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDragging(false);
              }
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
    </HubModalShell>
  );
}
