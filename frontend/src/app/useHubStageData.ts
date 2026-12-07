// Hub profile, save-slot persistence, War Table single-source-of-truth intel,
// stabilized 3D stage memos, directive-offer overlay sync, and VRM avatar prefs.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHubStageStore } from '../client/hub-stage-store';
import { useOverlayStore } from '../client/overlay-store';
import { useWarTableStore } from '../client/war-table-store';
import { localName, type ContentDb } from '../content/index';
import type { MetaCatalog } from '../content/meta';
import type { ContentId } from '../core/index';
import {
  createSilhouetteGeometries,
  disposeSilhouetteGeometries,
} from '../features/construction/render/index';
import type { BackupReason, SaveSlotInfo, SaveStorage, StorageBackendKind } from '../host/storage';
import {
  clearCustomVrm,
  saveCustomVrm,
  saveVrmAvatarPref,
  type BuiltinVrmId,
} from '../host/vrm-storage';
import {
  abandonCampaign,
  chooseDirective,
  equipDoctrine,
  markMailRead,
  resolveDoctrineGroups,
  unlockAcademyDoctrine,
  unlockFoundryNode,
  type PlayerProfileV1,
} from '../meta/index';
import type { FoundryShowcaseItem } from '../render/hub/HubCommandRoom';
import { VISUAL } from '../render/theme/index';
import { createHubSaveController } from './hub-save-controller';
import {
  buildHubTerrainData,
  buildHubViewModel,
  buildMapPreviewCache,
  projectSaveSlots,
  startDefaultCampaign,
  startProjectCampaign,
  type HubSlotState,
  type LoadedSaveSlot,
} from './hub-view-model';
import { buildWarTableIntel } from './war-table-intel';

export interface UseHubStageDataArgs {
  readonly db: ContentDb;
  readonly metaCatalog: MetaCatalog;
  readonly storage: SaveStorage;
  readonly storageBackend: StorageBackendKind;
  readonly captureMode: boolean;
  readonly initialHub: HubSlotState;
  readonly stageScreen: 'title' | 'hub' | 'match';
  readonly transitionKind: 'idle' | 'title-to-hub' | 'deploy-dive' | 'exit-rise';
  readonly fastTransition: boolean;
}

export function useHubStageData({
  db,
  metaCatalog,
  storage,
  storageBackend,
  captureMode,
  initialHub,
  stageScreen,
  transitionKind,
  fastTransition,
}: UseHubStageDataArgs) {
  const { t } = useTranslation();
  const [hub, setHub] = useState<HubSlotState>(initialHub);
  const hubRef = useRef(hub);
  const selectedPlanetId = useWarTableStore((s) => s.selectedPlanetId);

  const previewsByMapId = useMemo(() => buildMapPreviewCache(db), [db]);

  // Update hubRef synchronously BEFORE React state batching so back-to-back
  // profile mutations in the same tick always read the latest state (P1-12).
  const applyHubUpdate = useCallback((fn: (prev: HubSlotState) => HubSlotState): void => {
    const next = fn(hubRef.current);
    hubRef.current = next;
    setHub(next);
  }, []);

  const commitSlot = useCallback(
    (slot: LoadedSaveSlot, saves: readonly SaveSlotInfo[]): void => {
      const pendingOffer = slot.profile.activeCampaign?.pendingOffer;
      useOverlayStore.getState().closeHubOverlays({
        includeSaveManager: pendingOffer !== null && pendingOffer !== undefined,
      });
      useWarTableStore.getState().reset({ preserveBindings: true });
      applyHubUpdate((prev) => {
        const nextBackups = { ...prev.backupsBySaveId, [slot.saveId]: slot.backups };
        const projected = projectSaveSlots(saves, {
          corruptedSaveIds: saves.filter((s) => s.corrupted).map((s) => s.meta.saveId),
          activeSaveId: slot.saveId,
          activeReadOnlyReason: slot.readOnlyReason,
          backupsBySaveId: nextBackups,
        });
        return {
          activeSaveId: slot.saveId,
          saves: projected.saves,
          corruptedSaveIds: projected.corruptedSaveIds,
          backupsBySaveId: nextBackups,
          profile: slot.profile,
          readOnlyReason: slot.readOnlyReason,
          incompatibleSaveWarning: slot.warning,
          needsPreMigrateBackup: slot.needsPreMigrateBackup,
          storageError: null,
        };
      });
    },
    [applyHubUpdate],
  );

  const saveController = useMemo(
    () => createHubSaveController({ storage, simDb: db, metaCatalog, captureMode }),
    [captureMode, db, metaCatalog, storage],
  );

  useEffect(() => {
    saveController.bind({
      getHub: () => hubRef.current,
      commitSlot,
      updateHub: applyHubUpdate,
      defaultSlotName: () => t('hub.save.default_slot_name', { number: 1, defaultValue: 'Slot 1' }),
    });
  }, [applyHubUpdate, commitSlot, saveController, t]);

  const updateProfile = useCallback(
    (
      updater: (prev: PlayerProfileV1) => PlayerProfileV1,
      persistOpts?: { readonly preWriteBackupReason?: BackupReason },
    ): void => {
      const current = hubRef.current;
      if (current.readOnlyReason !== null) return;
      const next = updater(current.profile);
      if (next === current.profile) return;
      applyHubUpdate((prev) =>
        prev.readOnlyReason !== null ? prev : { ...prev, profile: next, storageError: null },
      );
      void saveController.persistProfile(next, {
        ...persistOpts,
        rollbackProfile: current.profile,
      });
    },
    [applyHubUpdate, saveController],
  );

  const hubModel = useMemo(
    () => buildHubViewModel(db, metaCatalog, hub.profile, selectedPlanetId, previewsByMapId),
    [db, hub.profile, metaCatalog, previewsByMapId, selectedPlanetId],
  );
  const hasPendingOffer = hubModel.pendingOffer !== null;

  useEffect(() => {
    const store = useOverlayStore.getState();
    if (stageScreen === 'hub' && transitionKind !== 'deploy-dive' && hasPendingOffer) {
      if (!store.stack.some((e) => e.id === 'hub-directive-offer')) {
        store.openHubOverlay('hub-directive-offer', { dismissible: false });
      }
    } else if (store.stack.some((e) => e.id === 'hub-directive-offer')) {
      store.closeHubOverlay('hub-directive-offer');
    }
  }, [hasPendingOffer, stageScreen, transitionKind]);

  const silhouetteGeos = useMemo(() => createSilhouetteGeometries(VISUAL.geometry.bevel), []);
  useEffect(
    () => () => {
      disposeSilhouetteGeometries(silhouetteGeos);
    },
    [silhouetteGeos],
  );

  // Depend only on primitive scenario IDs so non-terrain profile changes
  // (mail reads, doctrine edits) never rebuild the 2x hologram terrain mesh.
  const fallbackScenarioId = hubModel.sectors[0]?.scenarioId ?? null;
  const terrainData = useMemo(
    () => buildHubTerrainData(db, metaCatalog, hubModel.selectedScenarioId, fallbackScenarioId),
    [db, fallbackScenarioId, hubModel.selectedScenarioId, metaCatalog],
  );

  const warTableIntel = useMemo(
    () =>
      buildWarTableIntel(
        db,
        metaCatalog,
        hub.profile,
        hubModel.activeProject,
        hubModel.sectors,
        hubModel.selectedScenarioId,
      ),
    [db, hub.profile, hubModel, metaCatalog],
  );
  useEffect(() => {
    useWarTableStore.getState().setIntel(warTableIntel);
  }, [warTableIntel]);

  // Keyed on primitive unlock string so planet clicks / mail reads never
  // rebuild merged Foundry/Academy 3D showcase meshes (P1-30).
  const simUnlocksKey = hub.profile.permanent.simUnlocks.join('\0');
  const foundryShowcase = useMemo((): readonly FoundryShowcaseItem[] => {
    const unlockedSet = new Set(simUnlocksKey === '' ? [] : simUnlocksKey.split('\0'));
    return metaCatalog.foundryNodes.list.map((node) => {
      const structure =
        node.grantsStructureId !== undefined
          ? db.structures.byId(node.grantsStructureId)
          : undefined;
      return {
        id: node.id,
        unlocked: unlockedSet.has(node.unlockId),
        geometry: silhouetteGeos[structure?.visual.silhouette ?? 'block'],
      };
    });
  }, [db.structures, metaCatalog.foundryNodes, silhouetteGeos, simUnlocksKey]);

  const equippedDoctrinesKey = hub.profile.permanent.equippedDoctrines.join('\0');
  const equippedCorpsCounts = useMemo(() => {
    const equippedIds = (
      equippedDoctrinesKey === '' ? [] : equippedDoctrinesKey.split('\0')
    ) as ContentId[];
    const groups = resolveDoctrineGroups(metaCatalog, equippedIds);
    let aero = 0;
    let combat = 0;
    let logistics = 0;
    for (const group of groups) {
      if (group.equippedId === null) continue;
      const name = localName(group.groupId);
      if (name.includes('aero')) aero += 1;
      else if (name.includes('combat')) combat += 1;
      else if (name.includes('logistics')) logistics += 1;
    }
    return { aero, combat, logistics };
  }, [equippedDoctrinesKey, metaCatalog]);
  const doctrinesEquippedCount =
    equippedCorpsCounts.aero + equippedCorpsCounts.combat + equippedCorpsCounts.logistics;

  const handleSelectSector = useCallback((scenarioId: ContentId): void => {
    useWarTableStore.getState().selectPlanet(scenarioId);
  }, []);

  const handleStartProject = useCallback((): void => {
    useWarTableStore.getState().reset({ preserveBindings: true });
    updateProfile((prev) =>
      startDefaultCampaign(prev, metaCatalog, new Date().toISOString(), Date.now() >>> 0),
    );
  }, [metaCatalog, updateProfile]);

  const handleStartProjectById = useCallback(
    (projectId: ContentId): void => {
      const hasPrev = hubRef.current.profile.activeCampaign !== null;
      useWarTableStore.getState().reset({ preserveBindings: true });
      updateProfile(
        (prev) =>
          startProjectCampaign(
            prev,
            metaCatalog,
            projectId,
            new Date().toISOString(),
            Date.now() >>> 0,
          ),
        hasPrev ? { preWriteBackupReason: 'campaign_end' } : undefined,
      );
    },
    [metaCatalog, updateProfile],
  );

  const handleAbandonProject = useCallback((): void => {
    useWarTableStore.getState().reset({ preserveBindings: true });
    updateProfile((prev) => abandonCampaign(prev), { preWriteBackupReason: 'campaign_end' });
  }, [updateProfile]);

  const handleEquipDoctrine = useCallback(
    (id: ContentId): void => {
      updateProfile((prev) => equipDoctrine(prev, metaCatalog, id, { toggle: true }));
    },
    [metaCatalog, updateProfile],
  );

  const handleUnlockDoctrine = useCallback(
    (id: ContentId): void => {
      updateProfile((prev) => unlockAcademyDoctrine(prev, metaCatalog, id));
    },
    [metaCatalog, updateProfile],
  );

  const handleUnlockFoundryNode = useCallback(
    (nodeId: ContentId): void => {
      updateProfile((prev) => unlockFoundryNode(prev, metaCatalog, nodeId));
    },
    [metaCatalog, updateProfile],
  );

  const handleChooseDirective = useCallback(
    (id: ContentId): void => {
      updateProfile((prev) => chooseDirective(prev, metaCatalog, id));
    },
    [metaCatalog, updateProfile],
  );

  const handleMarkMailRead = useCallback(
    (instanceId: string): void => {
      updateProfile((prev) => markMailRead(prev, instanceId));
    },
    [updateProfile],
  );

  const handleEnterHub = useCallback((): void => {
    useHubStageStore.getState().enterHub(fastTransition);
  }, [fastTransition]);

  const handleBackToTitle = useCallback((): void => {
    useOverlayStore.getState().closeAll(true);
    useWarTableStore.getState().reset({ preserveBindings: true });
    useHubStageStore.getState().returnToTitle();
  }, []);

  const handleOpenSettings = useCallback((): void => {
    useOverlayStore.getState().openSettings(undefined, { standalone: true });
  }, []);

  const applyAvatarPref = useCallback((pref: Parameters<typeof saveVrmAvatarPref>[0]): void => {
    saveVrmAvatarPref(pref);
    const stage = useHubStageStore.getState();
    stage.setAvatarPref(pref);
    stage.bumpAvatarVersion();
  }, []);

  const handleSelectBuiltinVrm = useCallback(
    (builtinId: BuiltinVrmId): void => {
      applyAvatarPref({ source: 'builtin', builtinId });
    },
    [applyAvatarPref],
  );

  const handleUploadCustomVrm = useCallback(
    async (file: File): Promise<void> => {
      const bytes = await file.arrayBuffer();
      if (!(await saveCustomVrm(file.name, bytes))) {
        throw new Error(
          t('hub.wardrobe.error_upload', { defaultValue: 'Failed to store VRM in IndexedDB' }),
        );
      }
      const { builtinId } = useHubStageStore.getState().avatarPref;
      applyAvatarPref({ source: 'custom', builtinId, customName: file.name });
    },
    [applyAvatarPref, t],
  );

  const handleClearCustomVrm = useCallback(async (): Promise<void> => {
    await clearCustomVrm();
    const { builtinId } = useHubStageStore.getState().avatarPref;
    applyAvatarPref({ source: 'builtin', builtinId });
  }, [applyAvatarPref]);

  const activeSlot = hub.saves.find((s) => s.meta.saveId === hub.activeSaveId);
  const saveDisplayName = activeSlot?.meta.displayName ?? hub.activeSaveId ?? '';
  const isEphemeralBackend = storageBackend === 'ephemeral' || storageBackend === 'noop';

  const sharedSaveOverlayProps = {
    activeSaveId: hub.activeSaveId,
    saveDisplayName,
    storageBackend,
    isEphemeralBackend,
    saves: hub.saves,
    backupsBySaveId: hub.backupsBySaveId,
    incompatibleSaveWarning: hub.incompatibleSaveWarning,
    readOnlyReason: hub.readOnlyReason,
    storageError: hub.storageError,
    onOpenSettings: handleOpenSettings,
    onCreateSave: saveController.createSave,
    onSwitchSave: saveController.switchSave,
    onRenameSave: saveController.renameSave,
    onCreateBackup: saveController.createBackup,
    onRestoreBackup: saveController.restoreBackup,
    onDeleteSave: saveController.deleteSave,
    onRequestBackups: saveController.requestBackups,
  };

  return {
    hubRef,
    applyHubUpdate,
    saveController,
    hubModel,
    hasPendingOffer,
    terrainData,
    foundryShowcase,
    equippedCorpsCounts,
    doctrinesEquippedCount,
    sharedSaveOverlayProps,
    handleSelectSector,
    handleStartProject,
    handleStartProjectById,
    handleAbandonProject,
    handleEquipDoctrine,
    handleUnlockDoctrine,
    handleUnlockFoundryNode,
    handleChooseDirective,
    handleMarkMailRead,
    handleEnterHub,
    handleBackToTitle,
    handleSelectBuiltinVrm,
    handleUploadCustomVrm,
    handleClearCustomVrm,
  };
}
