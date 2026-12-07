// Shared Command Hub & Title overlay primitives:
// breaks the HubOverlay -> TitleOverlay reverse import by centralizing
// overlay layer resolution, save-slot badge/modal wrappers, and recovery banners.
import { useTranslation } from 'react-i18next';
import { WARDROBE_OVERLAY_ID } from '../../client/hub-stage-store';
import { isOverlayTopMost, overlayZIndex, type OverlayEntry } from '../../client/overlay-store';
import type { StorageBackendKind } from '../../host/storage';
import { cx } from '../kit/index';
import sharedStyles from './HubShared.module.css';
import { SaveManagerModal } from './SaveManagerModal';
import type { HubIncompatibleSaveWarning, HubReadOnlyReason, SaveManagerModalProps } from './types';

export interface HubLayerProps {
  readonly zIndex: number;
  readonly isTopMost: boolean;
  readonly inert: boolean;
}

export interface HubLayerState {
  readonly open: boolean;
  readonly props: HubLayerProps;
}

export function resolveHubLayerState(stack: readonly OverlayEntry[], id: string): HubLayerState {
  const open = stack.some((e) => e.id === id);
  const isTopMost = open ? isOverlayTopMost(stack, id) : stack.length === 0;
  return { open, props: { zIndex: overlayZIndex(stack, id), isTopMost, inert: !isTopMost } };
}

export function resolveAllHubLayers(stack: readonly OverlayEntry[]) {
  return {
    offer: resolveHubLayerState(stack, 'hub-directive-offer'),
    save: resolveHubLayerState(stack, 'hub-save-manager'),
    mail: resolveHubLayerState(stack, 'hub-mail'),
    foundry: resolveHubLayerState(stack, 'hub-foundry'),
    academy: resolveHubLayerState(stack, 'hub-academy'),
    contracts: resolveHubLayerState(stack, 'hub-contracts'),
    wardrobe: resolveHubLayerState(stack, WARDROBE_OVERLAY_ID),
  };
}

export function HubSaveButton({
  saveDisplayName,
  storageBackend,
  isEphemeralBackend,
  onClick,
  className,
  labelClassName,
  chipClassName,
  tagLabel,
  tagClassName,
  prefixLabel,
  prefixClassName,
}: {
  readonly saveDisplayName: string;
  readonly storageBackend: StorageBackendKind;
  readonly isEphemeralBackend: boolean;
  readonly onClick: () => void;
  readonly className: string | undefined;
  readonly labelClassName: string | undefined;
  readonly chipClassName: string | undefined;
  readonly tagLabel?: string | undefined;
  readonly tagClassName?: string | undefined;
  readonly prefixLabel?: string | undefined;
  readonly prefixClassName?: string | undefined;
}) {
  const { t } = useTranslation();
  return (
    <button type="button" className={className} data-testid="hub-save-btn" onClick={onClick}>
      <span className={labelClassName}>
        {prefixLabel !== undefined && <span className={prefixClassName}>{prefixLabel}</span>}
        {t('hub.save.badge_label', { name: saveDisplayName })}
      </span>
      {isEphemeralBackend && (
        <span className={chipClassName}>
          {t(storageBackend === 'noop' ? 'hub.save.noop_badge' : 'hub.save.ephemeral_badge')}
        </span>
      )}
      {tagLabel !== undefined && <span className={tagClassName}>{tagLabel}</span>}
    </button>
  );
}

export function HubSaveSlotModal({
  saves,
  activeSaveId,
  storageBackend,
  isEphemeralBackend,
  readOnlyReason,
  storageError,
  backupsBySaveId,
  onCreateSave,
  onSwitchSave,
  onRenameSave,
  onCreateBackup,
  onRestoreBackup,
  onDeleteSave,
  onRequestBackups,
  onClose,
  layerProps,
}: Pick<
  SaveManagerModalProps,
  | 'saves'
  | 'activeSaveId'
  | 'storageBackend'
  | 'isEphemeralBackend'
  | 'readOnlyReason'
  | 'storageError'
  | 'backupsBySaveId'
  | 'onCreateSave'
  | 'onSwitchSave'
  | 'onRenameSave'
  | 'onCreateBackup'
  | 'onRestoreBackup'
  | 'onDeleteSave'
  | 'onRequestBackups'
  | 'onClose'
> & {
  readonly layerProps: HubLayerProps;
}) {
  return (
    <SaveManagerModal
      saves={saves}
      activeSaveId={activeSaveId}
      storageBackend={storageBackend}
      isEphemeralBackend={isEphemeralBackend}
      readOnlyReason={readOnlyReason}
      storageError={storageError}
      backupsBySaveId={backupsBySaveId}
      onCreateSave={onCreateSave}
      onSwitchSave={onSwitchSave}
      onRenameSave={onRenameSave}
      onCreateBackup={onCreateBackup}
      onRestoreBackup={onRestoreBackup}
      onDeleteSave={onDeleteSave}
      onRequestBackups={onRequestBackups}
      onClose={onClose}
      {...layerProps}
    />
  );
}

export function HubRecoveryBanners({
  activeSaveId,
  readOnlyReason,
  incompatibleSaveWarning,
  storageError,
  onOpenRecovery,
  stackClassName,
  stacked = false,
}: {
  readonly activeSaveId: string | null;
  readonly readOnlyReason?: HubReadOnlyReason | null | undefined;
  readonly incompatibleSaveWarning?: HubIncompatibleSaveWarning | undefined;
  readonly storageError?: string | null | undefined;
  readonly onOpenRecovery: () => void;
  readonly stackClassName?: string | undefined;
  readonly stacked?: boolean | undefined;
}) {
  const { t } = useTranslation();
  const isReadOnly = readOnlyReason === 'future_version' || readOnlyReason === 'corrupted';
  const showRecovery = isReadOnly || incompatibleSaveWarning !== undefined;
  const errText =
    storageError !== undefined && storageError !== null && storageError.length > 0
      ? storageError
      : null;
  if (!showRecovery && errText === null) return null;

  const saveId = incompatibleSaveWarning?.saveId ?? activeSaveId ?? '';
  const version = incompatibleSaveWarning?.version ?? '?';
  const recoveryMessage =
    readOnlyReason === 'corrupted'
      ? t('hub.save.corrupted_warning', { saveId: activeSaveId ?? '' })
      : readOnlyReason === 'future_version'
        ? t('hub.save.future_version_warning', { saveId, version })
        : t('hub.save.incompatible_warning', { saveId, version });

  return (
    <div className={cx(sharedStyles['bannerStack'], stackClassName)}>
      {showRecovery && (
        <div
          className={cx(sharedStyles['warningBar'], stacked && sharedStyles['warningBarStacked'])}
          role="alert"
          data-testid="hub-readonly-banner"
        >
          <span>{recoveryMessage}</span>
          <button
            type="button"
            className={cx(sharedStyles['recoveryBtn'], stacked && sharedStyles['recoveryBtnTall'])}
            data-testid="hub-recovery-save-btn"
            onClick={onOpenRecovery}
          >
            {t('hub.save.open_manager_recovery')}
          </button>
        </div>
      )}
      {errText !== null && (
        <div className={sharedStyles['errorBar']} role="alert" data-testid="hub-storage-error">
          {t(errText, { defaultValue: errText })}
        </div>
      )}
    </div>
  );
}
