// Level-1 Frameless Editorial Title Screen floating over the live 3D Command Room.
import { useTranslation } from 'react-i18next';
import { WARDROBE_OVERLAY_ID } from '../../client/hub-stage-store';
import {
  isOverlayTopMost,
  overlayZIndex,
  useOverlayStore,
  type OverlayEntry,
} from '../../client/overlay-store';
import type { BackupRecord, SaveSlotInfo, StorageBackendKind } from '../../host/storage';
import { SaveManagerModal } from './SaveManagerModal';
import styles from './TitleOverlay.module.css';
import type { HubIncompatibleSaveWarning, HubReadOnlyReason, SaveManagerModalProps } from './types';

export interface TitleOverlayProps {
  readonly activeSaveId: string | null;
  readonly saveDisplayName: string;
  readonly storageBackend: StorageBackendKind;
  readonly isEphemeralBackend: boolean;
  readonly saves: readonly SaveSlotInfo[];
  readonly backupsBySaveId: Readonly<Record<string, readonly BackupRecord[]>>;
  readonly incompatibleSaveWarning?: HubIncompatibleSaveWarning | undefined;
  readonly readOnlyReason?: HubReadOnlyReason | null | undefined;
  readonly storageError?: string | null | undefined;
  readonly conqueredCount?: number | undefined;
  readonly totalSectors?: number | undefined;
  readonly hasActiveProject?: boolean | undefined;
  readonly onEnterHub: () => void;
  readonly onOpenSettings: () => void;
  readonly onCreateSave: SaveManagerModalProps['onCreateSave'];
  readonly onSwitchSave: SaveManagerModalProps['onSwitchSave'];
  readonly onRenameSave: SaveManagerModalProps['onRenameSave'];
  readonly onCreateBackup: SaveManagerModalProps['onCreateBackup'];
  readonly onRestoreBackup: SaveManagerModalProps['onRestoreBackup'];
  readonly onDeleteSave: SaveManagerModalProps['onDeleteSave'];
  readonly onRequestBackups?: SaveManagerModalProps['onRequestBackups'];
}

function resolveHubLayerState(stack: readonly OverlayEntry[], id: string) {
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
  readonly layerProps: {
    readonly zIndex: number;
    readonly isTopMost: boolean;
    readonly inert: boolean;
  };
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
  classes,
}: {
  readonly activeSaveId: string | null;
  readonly readOnlyReason?: HubReadOnlyReason | null | undefined;
  readonly incompatibleSaveWarning?: HubIncompatibleSaveWarning | undefined;
  readonly storageError?: string | null | undefined;
  readonly onOpenRecovery: () => void;
  readonly classes: Readonly<Record<string, string>>;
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
    <div className={classes['bannerStack']}>
      {showRecovery && (
        <div className={classes['warningBar']} role="alert" data-testid="hub-readonly-banner">
          <span>{recoveryMessage}</span>
          <button
            type="button"
            className={classes['recoveryBtn']}
            data-testid="hub-recovery-save-btn"
            onClick={onOpenRecovery}
          >
            {t('hub.save.open_manager_recovery')}
          </button>
        </div>
      )}
      {errText !== null && (
        <div className={classes['errorBar']} role="alert" data-testid="hub-storage-error">
          {t(errText, { defaultValue: errText })}
        </div>
      )}
    </div>
  );
}

export function TitleOverlay(props: TitleOverlayProps) {
  const { t } = useTranslation();
  const stack = useOverlayStore((s) => s.stack);
  const anyOverlayOpen = stack.length > 0;
  const saveLayer = resolveHubLayerState(stack, 'hub-save-manager');
  const isReadOnly =
    props.readOnlyReason === 'future_version' || props.readOnlyReason === 'corrupted';

  const openSaveManager = (): void => {
    useOverlayStore.getState().openHubOverlay('hub-save-manager', { dismissible: true });
  };
  const closeSaveManager = (): void => {
    useOverlayStore.getState().closeHubOverlay('hub-save-manager');
  };

  const progressText =
    props.hasActiveProject === true &&
    props.conqueredCount !== undefined &&
    props.totalSectors !== undefined
      ? t('title.progress_chip', { conquered: props.conqueredCount, total: props.totalSectors })
      : t('title.no_project_chip');

  const rawTitle = t('title.display_title').trim();
  const lastSpace = rawTitle.lastIndexOf(' ');
  const titleMain = lastSpace > 0 ? rawTitle.slice(0, lastSpace + 1) : rawTitle;
  const titleAccent = lastSpace > 0 ? rawTitle.slice(lastSpace + 1) : '';

  return (
    <>
      <div
        className={styles['stage']}
        data-testid="title-screen"
        role="region"
        aria-label={t('title.aria_label')}
        inert={anyOverlayOpen}
        aria-hidden={anyOverlayOpen || undefined}
      >
        <div className={styles['scrim']} aria-hidden="true" />
        <div className={styles['gridOverlay']} aria-hidden="true" />
        <div className={styles['editorial']}>
          <header className={styles['brandBlock']}>
            <div className={styles['kickerRow']}>
              <span className={styles['kickerDot']} aria-hidden="true" />
              <span className={styles['kicker']}>{t('title.kicker')}</span>
              <span className={styles['kickerCode']}>{t('title.deck_code')}</span>
            </div>
            <h1 className={styles['displayTitle']}>
              <span>{titleMain}</span>
              {titleAccent.length > 0 && (
                <span className={styles['titleAccent']}>{titleAccent}</span>
              )}
            </h1>
            <div className={styles['subtitleRow']}>
              <span className={styles['subtitleBar']} aria-hidden="true" />
              <p className={styles['subtitle']}>{t('title.subtitle')}</p>
            </div>
          </header>

          <HubRecoveryBanners
            activeSaveId={props.activeSaveId}
            readOnlyReason={props.readOnlyReason}
            incompatibleSaveWarning={props.incompatibleSaveWarning}
            storageError={props.storageError}
            onOpenRecovery={openSaveManager}
            classes={styles}
          />

          <nav className={styles['actions']} aria-label={t('title.aria_label')}>
            <button
              type="button"
              className={styles['enterBtn']}
              data-testid="title-enter-btn"
              disabled={isReadOnly}
              onClick={props.onEnterHub}
            >
              <span className={styles['enterHeader']}>
                <span className={styles['enterLabel']}>{t('title.enter_btn')}</span>
                <span className={styles['enterArrow']} aria-hidden="true">
                  {t('title.launch_tag')}
                </span>
              </span>
              <span className={styles['enterMeta']}>
                <span className={styles['statusPip']} aria-hidden="true" />
                <span className={styles['saveChip']}>
                  {t('title.active_save', { name: props.saveDisplayName })}
                </span>
                <span className={styles['progressChip']}>{progressText}</span>
              </span>
            </button>

            {isReadOnly && <p className={styles['readonlyHint']}>{t('title.readonly_hint')}</p>}

            <HubSaveButton
              saveDisplayName={props.saveDisplayName}
              storageBackend={props.storageBackend}
              isEphemeralBackend={props.isEphemeralBackend}
              onClick={openSaveManager}
              className={styles['secondaryBtn']}
              labelClassName={styles['secondaryBtnLabel']}
              chipClassName={styles['noopChip']}
              tagLabel={t('title.slots_tag')}
              tagClassName={styles['secondaryTag']}
            />

            <button
              type="button"
              className={styles['secondaryBtn']}
              data-testid="hub-settings-btn"
              onClick={props.onOpenSettings}
            >
              <span className={styles['secondaryBtnLabel']}>{t('menu.settings')}</span>
              <span className={styles['secondaryTag']} aria-hidden="true">
                {t('title.settings_tag')}
              </span>
            </button>
          </nav>

          <p className={styles['footStatus']} aria-hidden="true">
            {t('title.foot_status')}
          </p>
        </div>
      </div>

      {saveLayer.open && (
        <HubSaveSlotModal {...props} onClose={closeSaveManager} layerProps={saveLayer.props} />
      )}
    </>
  );
}
