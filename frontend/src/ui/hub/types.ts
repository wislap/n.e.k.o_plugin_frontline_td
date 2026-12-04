// Hub & Meta UI contracts (ADR 0071): pure view-model types for the
// Command Hub, Directive Offer modal, Save Manager, and Audit Mail drawer.
// Strictly decoupled from src/meta/* and src/modes/* per depcruise shell rules.
import type { ContentId } from '../../core/index';
import type { MapPreviewData } from '../../client/map-preview';
import type { BackupRecord, SaveSlotInfo, StorageBackendKind } from '../../host/storage';

export type HubReadOnlyReason = 'future_version' | 'corrupted';

export interface HubPackView {
  readonly id: ContentId;
  readonly localName: string;
  readonly kind: 'doctrine' | 'directive' | 'border_bonus';
  readonly titleKey: string;
  readonly descKey: string;
  readonly exclusiveGroup?: ContentId | undefined;
}

export interface HubDoctrineGroupView {
  readonly groupId: ContentId;
  readonly titleKey: string;
  readonly equippedId: ContentId | null;
  readonly options: readonly HubPackView[];
}

interface HubSectorRecordView {
  readonly attempts: number;
  readonly wins: number;
  readonly bestTicks: number | null;
}

export interface HubSectorView {
  readonly scenarioId: ContentId;
  /** Map/sector local name used for data-testid="hub-sector-<localName>" (e.g. "proto_01", "canyon_02"). */
  readonly localName: string;
  readonly titleKey: string;
  readonly descKey: string;
  readonly difficulty: 'standard' | 'elevated';
  readonly preview: MapPreviewData;
  readonly unlocked: boolean;
  readonly conquered: boolean;
  readonly lockedReasonKey?: string | undefined;
  readonly borderBonuses: readonly HubPackView[];
  readonly record?: HubSectorRecordView | undefined;
}

export interface HubProjectView {
  readonly projectId: ContentId;
  readonly titleKey: string;
  readonly descKey: string;
  readonly conqueredCount: number;
  readonly totalSectors: number;
  readonly completed: boolean;
  readonly sectorRewardCredits: number;
  readonly completionRewardCredits: number;
}

export interface HubDirectiveOfferView {
  readonly scenarioId: ContentId;
  readonly choices: readonly HubPackView[];
}

export interface MailInstanceView {
  readonly instanceId: string;
  readonly mailId: ContentId;
  readonly subjectKey: string;
  readonly bodyKey: string;
  readonly senderKey: string;
  readonly params?: Readonly<Record<string, string | number>> | undefined;
  readonly read: boolean;
  readonly receivedAt: string;
}

export interface HubIncompatibleSaveWarning {
  readonly saveId: string;
  readonly version: number;
}

export interface EndSettlementSummary {
  readonly rewardCredits: number;
  readonly offerGenerated: boolean;
  readonly campaignCompleted: boolean;
}

export interface HubScreenProps {
  readonly activeSaveId: string | null;
  readonly saveDisplayName: string;
  readonly storageBackend: StorageBackendKind;
  readonly isEphemeralBackend: boolean;
  readonly saves: readonly SaveSlotInfo[];
  readonly backupsBySaveId: Readonly<Record<string, readonly BackupRecord[]>>;
  readonly incompatibleSaveWarning?: HubIncompatibleSaveWarning | undefined;
  readonly readOnlyReason?: HubReadOnlyReason | null | undefined;
  readonly storageError?: string | null | undefined;

  readonly activeProject: HubProjectView | null;
  readonly credits: number;
  readonly sectors: readonly HubSectorView[];
  readonly selectedScenarioId: ContentId | null;
  readonly activeDirectives: readonly HubPackView[];
  readonly doctrineGroups: readonly HubDoctrineGroupView[];
  readonly pendingOffer: HubDirectiveOfferView | null;
  readonly mails: readonly MailInstanceView[];
  readonly unreadMailCount: number;

  readonly onSelectSector: (scenarioId: ContentId) => void;
  readonly onDeploy: (scenarioId: ContentId) => void;
  readonly onEquipDoctrine: (doctrineId: ContentId) => void;
  readonly onChooseDirective: (directiveId: ContentId) => void;
  readonly onAbandonProject: () => void;
  readonly onStartProject: () => void;
  readonly onStartNewProject: () => void;
  readonly onMarkMailRead: (instanceId: string) => void;
  readonly onOpenSettings: () => void;

  readonly onCreateSave: (displayName: string) => Promise<string | null>;
  readonly onSwitchSave: (saveId: string) => Promise<string | null>;
  readonly onRenameSave: (saveId: string, displayName: string) => Promise<string | null>;
  readonly onCreateBackup: (saveId: string) => Promise<string | null>;
  readonly onRestoreBackup: (saveId: string, backupId: string) => Promise<string | null>;
  readonly onDeleteSave: (saveId: string) => Promise<string | null>;
  readonly onRequestBackups?: ((saveId: string) => void | Promise<void>) | undefined;
}

export interface SaveManagerModalProps {
  readonly saves: readonly SaveSlotInfo[];
  readonly activeSaveId: string | null;
  readonly storageBackend: StorageBackendKind;
  readonly isEphemeralBackend: boolean;
  readonly readOnlyReason?: HubReadOnlyReason | null | undefined;
  readonly storageError?: string | null | undefined;
  readonly backupsBySaveId: Readonly<Record<string, readonly BackupRecord[]>>;
  readonly onCreateSave: (displayName: string) => Promise<string | null>;
  readonly onSwitchSave: (saveId: string) => Promise<string | null>;
  readonly onRenameSave: (saveId: string, displayName: string) => Promise<string | null>;
  readonly onCreateBackup: (saveId: string) => Promise<string | null>;
  readonly onRestoreBackup: (saveId: string, backupId: string) => Promise<string | null>;
  readonly onDeleteSave: (saveId: string) => Promise<string | null>;
  readonly onRequestBackups?: ((saveId: string) => void | Promise<void>) | undefined;
  readonly onClose: () => void;
  readonly zIndex?: number | undefined;
  readonly isTopMost?: boolean | undefined;
  readonly inert?: boolean | undefined;
}
