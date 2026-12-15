// Hub profile, save-slot persistence, War Table single-source-of-truth intel,
// stabilized 3D stage memos, directive-offer overlay sync, and VRM avatar prefs.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { emitUiAudioCue } from '../client/audio-events';
import { useHubStageStore } from '../client/hub-stage-store';
import { useOverlayStore } from '../client/overlay-store';
import { useWarTableStore } from '../client/war-table-store';
import type { ContentDb } from '../content/index';
import type { MetaCatalog } from '../content/meta';
import type { ContentId } from '../core/index';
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
import { createHubSaveController } from './hub-save-controller';
import {
  buildHubTerrainData,
  buildHubViewModel,
  countEquippedCorps,
  projectSaveSlots,
  startDefaultCampaign,
  startProjectCampaign,
  type HubSlotState,
  type LoadedSaveSlot,
} from './hub-view-model';
import { buildWarTableIntel, buildWarTableTacticalIntel } from './war-table-intel';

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
      persistOpts?: {
        readonly preWriteBackupReason?: BackupReason;
        readonly onApplied?: (next: PlayerProfileV1) => void;
      },
    ): void => {
      const current = hubRef.current;
      if (current.readOnlyReason !== null) return;
      const next = updater(current.profile);
      if (next === current.profile) return;
      if (!captureMode) {
        persistOpts?.onApplied?.(next);
      }
      applyHubUpdate((prev) =>
        prev.readOnlyReason !== null ? prev : { ...prev, profile: next, storageError: null },
      );
      void saveController.persistProfile(next, {
        ...(persistOpts?.preWriteBackupReason !== undefined
          ? { preWriteBackupReason: persistOpts.preWriteBackupReason }
          : {}),
        rollbackProfile: current.profile,
      });
    },
    [applyHubUpdate, captureMode, saveController],
  );

  const hubModel = useMemo(
    () => buildHubViewModel(metaCatalog, hub.profile, selectedPlanetId),
    [hub.profile, metaCatalog, selectedPlanetId],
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

  // Depend only on primitive scenario IDs so non-terrain profile changes
  // (mail reads, doctrine edits) never rebuild the 2x hologram terrain mesh.
  const fallbackScenarioId = hubModel.sectors[0]?.scenarioId ?? null;
  const selectedScenarioId = hubModel.selectedScenarioId;
  const terrainData = useMemo(
    () => buildHubTerrainData(db, metaCatalog, selectedScenarioId, fallbackScenarioId),
    [db, fallbackScenarioId, metaCatalog, selectedScenarioId],
  );

  // Decouple War Table intel from the full hubModel / hub.profile so unrelated
  // profile edits (mail reads, doctrine toggles, currency changes) neither
  // rescan map grids nor push redundant objects into useWarTableStore (#16 C2).
  const tacticalScenarioId = selectedScenarioId ?? fallbackScenarioId;
  const warTableTactical = useMemo(
    () => buildWarTableTacticalIntel(db, metaCatalog, tacticalScenarioId),
    [db, metaCatalog, tacticalScenarioId],
  );
  const activeProjectId = hub.profile.activeCampaign?.projectId ?? null;
  const conqueredSectorsKey = hub.profile.activeCampaign?.conqueredSectors.join('\0') ?? '';
  const bestTicksKey = metaCatalog.scenarios.list
    .map((sc) => `${sc.id}=${hub.profile.permanent.records[sc.id]?.bestTicks ?? ''}`)
    .join('\0');
  const warTableIntel = useMemo(() => {
    const conqueredSectors = (
      conqueredSectorsKey === '' ? [] : conqueredSectorsKey.split('\0')
    ) as ContentId[];
    const bestTicksByScenario: Record<string, number | null> = {};
    for (const entry of bestTicksKey === '' ? [] : bestTicksKey.split('\0')) {
      const sep = entry.indexOf('=');
      if (sep <= 0) continue;
      const id = entry.slice(0, sep);
      const raw = entry.slice(sep + 1);
      bestTicksByScenario[id] = raw === '' ? null : Number(raw);
    }
    return buildWarTableIntel(db, metaCatalog, {
      activeProjectId,
      conqueredSectors,
      bestTicksByScenario,
      selectedScenarioId,
      tactical: warTableTactical,
    });
  }, [
    activeProjectId,
    bestTicksKey,
    conqueredSectorsKey,
    db,
    metaCatalog,
    selectedScenarioId,
    warTableTactical,
  ]);
  useEffect(() => {
    useWarTableStore.getState().setIntel(warTableIntel);
  }, [warTableIntel]);

  // Keyed on primitive unlock string so planet clicks / mail reads never
  // rebuild Foundry 3D showcase descriptors (GPU geometries live in render/).
  const simUnlocksKey = hub.profile.permanent.simUnlocks.join('\0');
  const foundryShowcase = useMemo(() => {
    const unlockedSet = new Set(simUnlocksKey === '' ? [] : simUnlocksKey.split('\0'));
    return metaCatalog.foundryNodes.list.map((node) => {
      const structure =
        node.grantsStructureId !== undefined
          ? db.structures.byId(node.grantsStructureId)
          : undefined;
      return {
        id: node.id,
        unlocked: unlockedSet.has(node.unlockId),
        silhouette: structure?.visual.silhouette ?? 'block',
      };
    });
  }, [db.structures, metaCatalog.foundryNodes, simUnlocksKey]);

  const equippedDoctrinesKey = hub.profile.permanent.equippedDoctrines.join('\0');
  const metaUnlocksKey = hub.profile.permanent.metaUnlocks.join('\0');
  const equippedCorpsCounts = useMemo(() => {
    const equippedIds = (
      equippedDoctrinesKey === '' ? [] : equippedDoctrinesKey.split('\0')
    ) as ContentId[];
    const unlockedMetaIds = (
      metaUnlocksKey === '' ? [] : metaUnlocksKey.split('\0')
    ) as ContentId[];
    return countEquippedCorps(resolveDoctrineGroups(metaCatalog, equippedIds, unlockedMetaIds));
  }, [equippedDoctrinesKey, metaCatalog, metaUnlocksKey]);

  const handleSelectSector = useCallback((scenarioId: ContentId): void => {
    useWarTableStore.getState().selectPlanet(scenarioId);
  }, []);

  const handleStartProject = useCallback((): void => {
    useWarTableStore.getState().reset({ preserveBindings: true });
    updateProfile(
      (prev) => startDefaultCampaign(prev, metaCatalog, new Date().toISOString(), Date.now() >>> 0),
      {
        onApplied: () => {
          emitUiAudioCue('hub.unlock');
        },
      },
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
        {
          ...(hasPrev ? { preWriteBackupReason: 'campaign_end' as const } : {}),
          onApplied: () => {
            emitUiAudioCue('hub.unlock');
          },
        },
      );
    },
    [metaCatalog, updateProfile],
  );

  const handleAbandonProject = useCallback((): void => {
    useWarTableStore.getState().reset({ preserveBindings: true });
    updateProfile((prev) => abandonCampaign(prev), {
      preWriteBackupReason: 'campaign_end',
      onApplied: () => {
        emitUiAudioCue('build.demolish');
      },
    });
  }, [updateProfile]);

  const handleEquipDoctrine = useCallback(
    (id: ContentId): void => {
      updateProfile((prev) => equipDoctrine(prev, metaCatalog, id, { toggle: true }), {
        onApplied: (next) => {
          emitUiAudioCue(
            next.permanent.equippedDoctrines.includes(id) ? 'ui.toggle_on' : 'ui.toggle_off',
          );
        },
      });
    },
    [metaCatalog, updateProfile],
  );

  const handleUnlockDoctrine = useCallback(
    (id: ContentId): void => {
      updateProfile((prev) => unlockAcademyDoctrine(prev, metaCatalog, id), {
        onApplied: () => {
          emitUiAudioCue('hub.unlock');
        },
      });
    },
    [metaCatalog, updateProfile],
  );

  const handleUnlockFoundryNode = useCallback(
    (nodeId: ContentId): void => {
      updateProfile((prev) => unlockFoundryNode(prev, metaCatalog, nodeId), {
        onApplied: () => {
          emitUiAudioCue('hub.unlock');
        },
      });
    },
    [metaCatalog, updateProfile],
  );

  const handleChooseDirective = useCallback(
    (id: ContentId): void => {
      updateProfile((prev) => chooseDirective(prev, metaCatalog, id), {
        onApplied: () => {
          emitUiAudioCue('hub.unlock');
        },
      });
    },
    [metaCatalog, updateProfile],
  );

  const handleMarkMailRead = useCallback(
    (instanceId: string): void => {
      updateProfile((prev) => markMailRead(prev, instanceId), {
        onApplied: () => {
          emitUiAudioCue('ui.select');
        },
      });
    },
    [updateProfile],
  );

  const handleEnterHub = useCallback((): void => {
    useHubStageStore.getState().enterHub(fastTransition);
  }, [fastTransition]);

  const handleBackToTitle = useCallback((): void => {
    useOverlayStore.getState().closeAll(false);
    useWarTableStore.getState().reset({ preserveBindings: true });
    useHubStageStore.getState().returnToTitle();
  }, []);

  const handleOpenSettings = useCallback((): void => {
    useOverlayStore.getState().openSettings(undefined, { standalone: true });
  }, []);

  const applyAvatarPref = useCallback(
    (pref: Parameters<typeof saveVrmAvatarPref>[0]): void => {
      saveVrmAvatarPref(pref);
      const stage = useHubStageStore.getState();
      stage.setAvatarPref(pref);
      stage.bumpAvatarVersion();
      if (!captureMode) emitUiAudioCue('ui.confirm');
    },
    [captureMode],
  );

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
        if (!captureMode) emitUiAudioCue('ui.reject');
        throw new Error(
          t('hub.wardrobe.error_upload', { defaultValue: 'Failed to store VRM in IndexedDB' }),
        );
      }
      const { builtinId } = useHubStageStore.getState().avatarPref;
      applyAvatarPref({ source: 'custom', builtinId, customName: file.name });
    },
    [applyAvatarPref, captureMode, t],
  );

  const handleClearCustomVrm = useCallback(async (): Promise<void> => {
    await clearCustomVrm();
    const { builtinId } = useHubStageStore.getState().avatarPref;
    applyAvatarPref({ source: 'builtin', builtinId });
  }, [applyAvatarPref]);

  const activeSlot = hub.saves.find((s) => s.meta.saveId === hub.activeSaveId);
  const saveDisplayName = activeSlot?.meta.displayName ?? hub.activeSaveId ?? '';
  const isEphemeralBackend = storageBackend === 'ephemeral' || storageBackend === 'noop';

  const sharedSaveOverlayProps = useMemo(
    () => ({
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
    }),
    [
      handleOpenSettings,
      hub.activeSaveId,
      hub.backupsBySaveId,
      hub.incompatibleSaveWarning,
      hub.readOnlyReason,
      hub.saves,
      hub.storageError,
      isEphemeralBackend,
      saveController,
      saveDisplayName,
      storageBackend,
    ],
  );

  return {
    hubRef,
    applyHubUpdate,
    saveController,
    hubModel,
    hasPendingOffer,
    terrainData,
    foundryShowcase,
    equippedCorpsCounts,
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
