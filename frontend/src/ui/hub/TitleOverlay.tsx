// Level-1 Frameless Editorial Title Screen floating over the live 3D Command Room.
import { useTranslation } from 'react-i18next';
import { useOverlayStore } from '../../client/overlay-store';
import { usePreloadStore } from '../../client/preload-store';
import type { BackupRecord, SaveSlotInfo, StorageBackendKind } from '../../host/storage';
import { HubRecoveryBanners, HubSaveButton } from './HubShared';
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

export function TitleOverlay(props: TitleOverlayProps) {
  const { t } = useTranslation();
  const stack = useOverlayStore((s) => s.stack);
  const loadingActive = usePreloadStore((s) => s.phase === 'loading' && s.overlayVisible);
  const anyOverlayOpen = stack.length > 0 || loadingActive;
  const saveOpen = stack.some((e) => e.id === 'hub-save-manager');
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
            stackClassName={styles['bannerStack']}
            stacked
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

      {saveOpen && (
        <SaveManagerModal
          saves={props.saves}
          activeSaveId={props.activeSaveId}
          storageBackend={props.storageBackend}
          isEphemeralBackend={props.isEphemeralBackend}
          readOnlyReason={props.readOnlyReason}
          storageError={props.storageError}
          backupsBySaveId={props.backupsBySaveId}
          onCreateSave={props.onCreateSave}
          onSwitchSave={props.onSwitchSave}
          onRenameSave={props.onRenameSave}
          onCreateBackup={props.onCreateBackup}
          onRestoreBackup={props.onRestoreBackup}
          onDeleteSave={props.onDeleteSave}
          onRequestBackups={props.onRequestBackups}
          onClose={closeSaveManager}
        />
      )}
    </>
  );
}
