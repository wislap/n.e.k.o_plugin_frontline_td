// Serialized save-slot controller & slot creation helpers for AppRoot (ADR 0071 / ARCH-02).
import type { AudioCueId } from '../audio/index';
import { emitUiAudioCue } from '../client/audio-events';
import type { ContentDb } from '../content/index';
import type { MetaCatalog } from '../content/meta';
import {
  isValidSaveId,
  type BackupReason,
  type BackupRecord,
  type SaveMetaWriteInput,
  type SaveReadResult,
  type SaveSlotInfo,
  type SaveStorage,
} from '../host/storage';
import { buildSaveSummary, type PlayerProfileV1 } from '../meta/index';
import {
  createFreshSlotProfile,
  createSandboxSlotProfile,
  projectSaveSlots,
  sanitizeLoadedSlot,
  type HubSlotState,
  type LoadedSaveSlot,
  type SaveSlotPreset,
} from './hub-view-model';

export function allocateNextSaveId(
  saves: readonly SaveSlotInfo[],
  extraTakenIds?: readonly string[],
): string {
  const taken = new Set(saves.map((s) => s.meta.saveId));
  for (const id of extraTakenIds ?? []) {
    taken.add(id);
  }
  for (let i = 1; i < 10_000; i += 1) {
    const candidate = `slot_${i}`;
    if (!taken.has(candidate) && isValidSaveId(candidate)) return candidate;
  }
  return `slot_${Date.now()}`;
}

function saveWriteErrorKey(reason: 'conflict' | 'quota' | 'downgrade' | 'unavailable'): string {
  return `hub.save.error_${reason}`;
}

function buildSaveMetaWriteInput(
  displayName: string,
  profile: PlayerProfileV1,
): SaveMetaWriteInput {
  return {
    displayName,
    schemaVersion: profile.schemaVersion,
    summary: buildSaveSummary(profile),
  };
}

export async function createDefaultSaveSlot(
  storage: SaveStorage,
  metaCatalog: MetaCatalog,
  saveId: string,
  displayName: string,
  nowIso: string,
  preset: SaveSlotPreset = 'standard',
): Promise<
  | { readonly ok: true; readonly slot: LoadedSaveSlot; readonly saves: readonly SaveSlotInfo[] }
  | { readonly ok: false; readonly errorKey: string }
> {
  const profile =
    preset === 'sandbox'
      ? createSandboxSlotProfile(metaCatalog, nowIso)
      : createFreshSlotProfile(metaCatalog, nowIso);
  const res = await storage.writeSave(
    saveId,
    profile,
    buildSaveMetaWriteInput(displayName, profile),
    { expectedRevision: 0 },
  );
  if (!res.ok) {
    return { ok: false, errorKey: saveWriteErrorKey(res.reason) };
  }
  return {
    ok: true,
    slot: {
      saveId,
      profile,
      readOnlyReason: null,
      warning: undefined,
      needsPreMigrateBackup: false,
      backups: [],
      revision: res.meta.revision,
    },
    saves: await storage.listSaves(),
  };
}

export interface HubSaveBindings {
  readonly getHub: () => HubSlotState;
  readonly commitSlot: (slot: LoadedSaveSlot, saves: readonly SaveSlotInfo[]) => void;
  readonly updateHub: (fn: (prev: HubSlotState) => HubSlotState) => void;
  readonly defaultSlotName: () => string;
}

interface PendingPersist {
  readonly targetSaveId: string;
  readonly slotEpoch: number;
  canceled: boolean;
  profile: PlayerProfileV1;
  readonly rollbackProfile?: PlayerProfileV1 | undefined;
  backupReason?: BackupReason;
  preWriteBackupReason?: BackupReason;
  readonly resolvers: ((err: string | null) => void)[];
}

export function createHubSaveController(
  deps: {
    readonly storage: SaveStorage;
    readonly simDb: ContentDb;
    readonly metaCatalog: MetaCatalog;
    readonly captureMode: boolean;
    readonly now?: () => string;
  },
  initialBindings?: HubSaveBindings,
) {
  const { storage, simDb, metaCatalog, captureMode } = deps;
  const emitSlotCue = (cue: AudioCueId): void => {
    if (!captureMode) emitUiAudioCue(cue);
  };
  const now = deps.now ?? (() => new Date().toISOString());
  let bindings: HubSaveBindings | null = initialBindings ?? null;
  const getB = (): HubSaveBindings => {
    if (bindings === null) throw new Error('HubSaveController used before bindings were attached');
    return bindings;
  };
  const revisionsBySaveId = new Map<string, number>();
  const lastCommittedProfileBySaveId = new Map<string, PlayerProfileV1>();
  let slotEpoch = 0;
  let pendingPersist: PendingPersist | null = null;
  let queue: Promise<void> = Promise.resolve();

  const resolvePendingEntry = (entry: PendingPersist, err: string | null): void => {
    const resolvers = entry.resolvers.splice(0);
    for (const r of resolvers) r(err);
  };

  const isStaleEntry = (entry: PendingPersist): boolean =>
    entry.canceled || entry.slotEpoch !== slotEpoch;

  const cancelPendingPersist = (targetSaveId?: string, err: string | null = null): void => {
    if (pendingPersist === null) return;
    if (targetSaveId !== undefined && pendingPersist.targetSaveId !== targetSaveId) return;
    const canceled = pendingPersist;
    canceled.canceled = true;
    pendingPersist = null;
    resolvePendingEntry(canceled, err);
  };

  const run = <T>(task: (b: HubSaveBindings) => Promise<T>): Promise<T> => {
    const invoke = () => task(getB());
    const next = queue.then(invoke, invoke);
    queue = next.then(
      () => undefined,
      (err: unknown) => {
        console.error('save storage operation failed:', err);
      },
    );
    return next;
  };

  const revFor = (saveId: string, saves: readonly SaveSlotInfo[]): number | undefined =>
    revisionsBySaveId.get(saveId) ?? saves.find((s) => s.meta.saveId === saveId)?.meta.revision;

  const toSlot = (saveId: string, read: SaveReadResult): LoadedSaveSlot => {
    const rev = read.meta?.revision ?? 0;
    revisionsBySaveId.set(saveId, rev);
    const slot = sanitizeLoadedSlot(
      saveId,
      read.profile,
      !read.exists || read.corrupted,
      read.backups,
      simDb,
      metaCatalog,
      rev,
      read.meta?.schemaVersion,
    );
    if (slot.readOnlyReason === null) {
      lastCommittedProfileBySaveId.set(saveId, slot.profile);
    }
    return slot;
  };

  const syncSlot = async (
    b: HubSaveBindings,
    saveId: string,
    withBackups: boolean,
    given?: readonly BackupRecord[],
    clearError = false,
  ) => {
    const [saves, backups] = await Promise.all([
      storage.listSaves(),
      given ?? (withBackups ? storage.listBackups(saveId) : Promise.resolve(null)),
    ]);
    for (const s of saves) {
      if (!revisionsBySaveId.has(s.meta.saveId)) {
        revisionsBySaveId.set(s.meta.saveId, s.meta.revision);
      }
    }
    b.updateHub((prev) => {
      const nextBackups =
        backups !== null ? { ...prev.backupsBySaveId, [saveId]: backups } : prev.backupsBySaveId;
      const projected = projectSaveSlots(saves, {
        corruptedSaveIds: saves.filter((s) => s.corrupted).map((s) => s.meta.saveId),
        activeSaveId: prev.activeSaveId,
        activeReadOnlyReason: prev.readOnlyReason,
        backupsBySaveId: nextBackups,
      });
      return {
        ...prev,
        saves: projected.saves,
        corruptedSaveIds: projected.corruptedSaveIds,
        backupsBySaveId: nextBackups,
        ...(clearError ? { storageError: null } : {}),
      };
    });
  };

  const loadAndApply = async (
    b: HubSaveBindings,
    saveId: string,
    nextSaves?: readonly SaveSlotInfo[],
  ): Promise<string | null> => {
    const read = await storage.readSave(saveId);
    if (read.error !== undefined) return saveWriteErrorKey(read.error);
    if (!read.exists) return saveWriteErrorKey('unavailable');
    await storage.setActiveSave(saveId);
    slotEpoch += 1;
    const slot = toSlot(saveId, read);
    const rawSaves = nextSaves ?? (await storage.listSaves());
    const projected = projectSaveSlots(rawSaves, {
      corruptedSaveIds: rawSaves.filter((s) => s.corrupted).map((s) => s.meta.saveId),
      activeSaveId: slot.saveId,
      activeReadOnlyReason: slot.readOnlyReason,
      backupsBySaveId: { [slot.saveId]: slot.backups },
    });
    b.commitSlot(slot, projected.saves);
    return null;
  };

  const resyncActiveSlot = async (
    b: HubSaveBindings,
    targetSaveId: string,
    errKey: string,
    opts?: {
      readonly conflictCurrentRevision?: number | undefined;
      readonly keepNeedsPreMigrateBackup?: boolean | undefined;
      readonly rollbackProfile?: PlayerProfileV1 | undefined;
      readonly isStale?: (() => boolean) | undefined;
    },
  ): Promise<void> => {
    if (opts?.isStale?.() === true) {
      return;
    }
    if (opts?.conflictCurrentRevision !== undefined) {
      revisionsBySaveId.set(targetSaveId, opts.conflictCurrentRevision);
    }
    const [read, saves] = await Promise.all([storage.readSave(targetSaveId), storage.listSaves()]);
    if (opts?.isStale?.() === true) {
      return;
    }
    if (read.exists && read.error === undefined) {
      const reloaded = toSlot(targetSaveId, read);
      const syncedRev =
        opts?.conflictCurrentRevision !== undefined
          ? Math.max(reloaded.revision, opts.conflictCurrentRevision)
          : reloaded.revision;
      revisionsBySaveId.set(targetSaveId, syncedRev);
      b.updateHub((prev) => {
        if (prev.activeSaveId !== targetSaveId) return prev;
        const nextBackups = { ...prev.backupsBySaveId, [reloaded.saveId]: reloaded.backups };
        const projected = projectSaveSlots(saves, {
          corruptedSaveIds: saves.filter((s) => s.corrupted).map((s) => s.meta.saveId),
          activeSaveId: reloaded.saveId,
          activeReadOnlyReason: reloaded.readOnlyReason,
          backupsBySaveId: nextBackups,
        });
        return {
          ...prev,
          saves: projected.saves,
          corruptedSaveIds: projected.corruptedSaveIds,
          backupsBySaveId: nextBackups,
          profile: reloaded.profile,
          readOnlyReason: reloaded.readOnlyReason,
          incompatibleSaveWarning: reloaded.warning,
          needsPreMigrateBackup:
            opts?.keepNeedsPreMigrateBackup === true ? true : reloaded.needsPreMigrateBackup,
          storageError: errKey,
        };
      });
      slotEpoch += 1;
      cancelPendingPersist(targetSaveId, errKey);
      return;
    }
    const fallbackProfile = lastCommittedProfileBySaveId.get(targetSaveId) ?? opts?.rollbackProfile;
    b.updateHub((prev) =>
      prev.activeSaveId !== targetSaveId
        ? prev
        : {
            ...prev,
            saves,
            ...(fallbackProfile !== undefined ? { profile: fallbackProfile } : {}),
            ...(opts?.keepNeedsPreMigrateBackup === true ? { needsPreMigrateBackup: true } : {}),
            storageError: errKey,
          },
    );
    slotEpoch += 1;
    cancelPendingPersist(targetSaveId, errKey);
  };

  const resyncAfterWriteFailure = async (
    b: HubSaveBindings,
    entry: PendingPersist,
    errKey: string,
    opts?: {
      readonly conflictCurrentRevision?: number | undefined;
      readonly keepNeedsPreMigrateBackup?: boolean | undefined;
    },
  ): Promise<void> =>
    resyncActiveSlot(b, entry.targetSaveId, errKey, {
      ...opts,
      rollbackProfile: entry.rollbackProfile,
      isStale: () => isStaleEntry(entry),
    });

  const flushPersist = async (
    b: HubSaveBindings,
    entry: PendingPersist,
  ): Promise<string | null> => {
    if (isStaleEntry(entry)) {
      return null;
    }
    const liveHub = b.getHub();
    if (liveHub.activeSaveId !== entry.targetSaveId || liveHub.readOnlyReason !== null) {
      return null;
    }
    let createdBackup = false;
    if (liveHub.needsPreMigrateBackup) {
      const preMigrate = await storage.createBackup(entry.targetSaveId, 'pre_migrate');
      if (isStaleEntry(entry)) {
        return null;
      }
      if (preMigrate === null) {
        const errKey = saveWriteErrorKey('unavailable');
        await resyncAfterWriteFailure(b, entry, errKey, { keepNeedsPreMigrateBackup: true });
        return errKey;
      }
      createdBackup = true;
      b.updateHub((prev) =>
        prev.activeSaveId === entry.targetSaveId ? { ...prev, needsPreMigrateBackup: false } : prev,
      );
    }
    if (entry.preWriteBackupReason !== undefined) {
      const preWrite = await storage.createBackup(entry.targetSaveId, entry.preWriteBackupReason);
      if (isStaleEntry(entry)) {
        return null;
      }
      if (preWrite !== null) {
        createdBackup = true;
      }
    }
    const latestHub = b.getHub();
    if (
      isStaleEntry(entry) ||
      latestHub.activeSaveId !== entry.targetSaveId ||
      latestHub.readOnlyReason !== null
    ) {
      return null;
    }
    const slot = latestHub.saves.find((s) => s.meta.saveId === entry.targetSaveId);
    const expectedRevision = revFor(entry.targetSaveId, latestHub.saves);
    const res = await storage.writeSave(
      entry.targetSaveId,
      entry.profile,
      buildSaveMetaWriteInput(slot?.meta.displayName ?? entry.targetSaveId, entry.profile),
      {
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        ...(entry.backupReason !== undefined ? { backupReason: entry.backupReason } : {}),
      },
    );
    if (!res.ok) {
      const errKey = saveWriteErrorKey(res.reason);
      await resyncAfterWriteFailure(b, entry, errKey, {
        ...(res.reason === 'conflict' && res.currentRevision !== undefined
          ? { conflictCurrentRevision: res.currentRevision }
          : {}),
      });
      return errKey;
    }
    revisionsBySaveId.set(entry.targetSaveId, res.meta.revision);
    lastCommittedProfileBySaveId.set(entry.targetSaveId, entry.profile);
    if (isStaleEntry(entry)) {
      return null;
    }
    const backupFailed = res.backupFailed === true;
    await syncSlot(
      b,
      entry.targetSaveId,
      createdBackup || entry.backupReason !== undefined,
      undefined,
      !backupFailed,
    );
    if (backupFailed) {
      if (isStaleEntry(entry)) {
        return null;
      }
      const errKey = saveWriteErrorKey('quota');
      b.updateHub((prev) =>
        prev.activeSaveId === entry.targetSaveId ? { ...prev, storageError: errKey } : prev,
      );
      return errKey;
    }
    return null;
  };

  return {
    bind(nextBindings: HubSaveBindings): void {
      bindings = nextBindings;
    },
    persistProfile(
      nextProfile: PlayerProfileV1,
      opts?: {
        readonly backupReason?: BackupReason;
        readonly preWriteBackupReason?: BackupReason;
        readonly rollbackProfile?: PlayerProfileV1;
      },
    ): Promise<string | null> {
      const hub = getB().getHub();
      if (captureMode || hub.activeSaveId === null || hub.readOnlyReason !== null) {
        return Promise.resolve(null);
      }
      const targetSaveId = hub.activeSaveId;
      const captureEpoch = slotEpoch;
      return new Promise<string | null>((resolve) => {
        if (
          pendingPersist !== null &&
          !pendingPersist.canceled &&
          pendingPersist.targetSaveId === targetSaveId &&
          pendingPersist.slotEpoch === captureEpoch
        ) {
          pendingPersist.profile = nextProfile;
          if (opts?.backupReason !== undefined && pendingPersist.backupReason !== 'campaign_end') {
            pendingPersist.backupReason = opts.backupReason;
          }
          if (opts?.preWriteBackupReason !== undefined) {
            pendingPersist.preWriteBackupReason = opts.preWriteBackupReason;
          }
          pendingPersist.resolvers.push(resolve);
          return;
        }
        const entry: PendingPersist = {
          targetSaveId,
          slotEpoch: captureEpoch,
          canceled: false,
          profile: nextProfile,
          rollbackProfile:
            lastCommittedProfileBySaveId.get(targetSaveId) ?? opts?.rollbackProfile ?? hub.profile,
          ...(opts?.backupReason !== undefined ? { backupReason: opts.backupReason } : {}),
          ...(opts?.preWriteBackupReason !== undefined
            ? { preWriteBackupReason: opts.preWriteBackupReason }
            : {}),
          resolvers: [resolve],
        };
        pendingPersist = entry;
        void run(async (b) => {
          if (pendingPersist === entry) pendingPersist = null;
          if (isStaleEntry(entry)) {
            resolvePendingEntry(entry, null);
            return;
          }
          resolvePendingEntry(entry, await flushPersist(b, entry));
        }).catch((err: unknown) => {
          if (isStaleEntry(entry)) {
            resolvePendingEntry(entry, null);
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          getB().updateHub((prev) =>
            prev.activeSaveId === entry.targetSaveId ? { ...prev, storageError: msg } : prev,
          );
          slotEpoch += 1;
          cancelPendingPersist(entry.targetSaveId, msg);
          resolvePendingEntry(entry, msg);
        });
      });
    },
    createSave: (displayName: string, preset: SaveSlotPreset = 'standard') => {
      cancelPendingPersist();
      return run(async (b) => {
        const hub = b.getHub();
        const extraTakenIds = [
          ...(hub.activeSaveId !== null ? [hub.activeSaveId] : []),
          ...(hub.corruptedSaveIds ?? []),
        ];
        const saveId = allocateNextSaveId(
          hub.saves,
          extraTakenIds.length > 0 ? extraTakenIds : undefined,
        );
        const created = await createDefaultSaveSlot(
          storage,
          metaCatalog,
          saveId,
          displayName,
          now(),
          preset,
        );
        if (!created.ok) {
          emitSlotCue('ui.reject');
          return created.errorKey;
        }
        slotEpoch += 1;
        revisionsBySaveId.set(saveId, created.slot.revision);
        lastCommittedProfileBySaveId.set(saveId, created.slot.profile);
        await storage.setActiveSave(saveId);
        b.commitSlot(created.slot, created.saves);
        emitSlotCue('ui.confirm');
        return null;
      });
    },
    switchSave: (saveId: string) => {
      cancelPendingPersist();
      slotEpoch += 1;
      return run(async (b) => {
        const err = await loadAndApply(b, saveId);
        emitSlotCue(err === null ? 'ui.confirm' : 'ui.reject');
        return err;
      });
    },
    renameSave: (saveId: string, displayName: string) =>
      run(async (b) => {
        const res = await storage.renameSave(saveId, displayName, revFor(saveId, b.getHub().saves));
        if (!res.ok) {
          if (res.reason === 'conflict' && res.currentRevision !== undefined) {
            const errKey = saveWriteErrorKey(res.reason);
            if (b.getHub().activeSaveId === saveId) {
              await resyncActiveSlot(b, saveId, errKey, {
                conflictCurrentRevision: res.currentRevision,
              });
            } else {
              revisionsBySaveId.set(saveId, res.currentRevision);
              await syncSlot(b, saveId, false);
            }
            emitSlotCue('ui.reject');
            return errKey;
          }
          emitSlotCue('ui.reject');
          return saveWriteErrorKey(res.reason);
        }
        revisionsBySaveId.set(saveId, res.meta.revision);
        await syncSlot(b, saveId, false);
        emitSlotCue('ui.confirm');
        return null;
      }),
    createBackup: (saveId: string) =>
      run(async (b) => {
        const rec = await storage.createBackup(saveId, 'manual');
        if (rec === null) {
          emitSlotCue('ui.reject');
          return saveWriteErrorKey('unavailable');
        }
        await syncSlot(b, saveId, true);
        emitSlotCue('ui.confirm');
        return null;
      }),
    restoreBackup: (saveId: string, backupId: string) => {
      if (bindings?.getHub().activeSaveId === saveId) {
        cancelPendingPersist(saveId);
        slotEpoch += 1;
      }
      return run(async (b) => {
        const restored = await storage.restoreBackup(saveId, backupId);
        if (restored.error !== undefined) {
          emitSlotCue('ui.reject');
          return saveWriteErrorKey(restored.error);
        }
        if (!restored.exists) {
          emitSlotCue('ui.reject');
          return saveWriteErrorKey('unavailable');
        }
        if (saveId === b.getHub().activeSaveId) {
          cancelPendingPersist(saveId);
          slotEpoch += 1;
          await storage.setActiveSave(saveId);
          const slot = toSlot(saveId, restored);
          const saves = await storage.listSaves();
          const projected = projectSaveSlots(saves, {
            corruptedSaveIds: saves.filter((s) => s.corrupted).map((s) => s.meta.saveId),
            activeSaveId: slot.saveId,
            activeReadOnlyReason: slot.readOnlyReason,
            backupsBySaveId: { [slot.saveId]: slot.backups },
          });
          b.commitSlot(slot, projected.saves);
        } else {
          if (restored.meta !== null) revisionsBySaveId.set(saveId, restored.meta.revision);
          await syncSlot(b, saveId, true, restored.backups);
        }
        emitSlotCue('ui.confirm');
        return null;
      });
    },
    deleteSave: (saveId: string) => {
      cancelPendingPersist(saveId);
      if (bindings?.getHub().activeSaveId === saveId) {
        slotEpoch += 1;
      }
      return run(async (b) => {
        cancelPendingPersist(saveId);
        const wasActive = saveId === b.getHub().activeSaveId;
        if (wasActive) {
          slotEpoch += 1;
        }
        await storage.deleteSave(saveId);
        revisionsBySaveId.delete(saveId);
        lastCommittedProfileBySaveId.delete(saveId);
        const saves = await storage.listSaves();
        const remainingCorruptedIds = saves.filter((s) => s.corrupted).map((s) => s.meta.saveId);
        b.updateHub((prev) => ({
          ...prev,
          ...(wasActive ? { activeSaveId: null } : {}),
          saves,
          corruptedSaveIds: remainingCorruptedIds,
          backupsBySaveId: Object.fromEntries(
            Object.entries(prev.backupsBySaveId).filter(([id]) => id !== saveId),
          ),
        }));
        if (saves.length === 0) {
          const created = await createDefaultSaveSlot(
            storage,
            metaCatalog,
            'slot_1',
            b.defaultSlotName(),
            now(),
          );
          if (!created.ok) {
            slotEpoch += 1;
            const fallbackProfile = createFreshSlotProfile(metaCatalog, now());
            b.updateHub((prev) => ({
              ...prev,
              activeSaveId: null,
              saves: [],
              corruptedSaveIds: [],
              backupsBySaveId: {},
              profile: fallbackProfile,
              readOnlyReason: null,
              incompatibleSaveWarning: undefined,
              needsPreMigrateBackup: false,
              storageError: created.errorKey,
            }));
            emitSlotCue('ui.reject');
            return created.errorKey;
          }
          slotEpoch += 1;
          revisionsBySaveId.set('slot_1', created.slot.revision);
          lastCommittedProfileBySaveId.set('slot_1', created.slot.profile);
          await storage.setActiveSave('slot_1');
          b.commitSlot(created.slot, created.saves);
        } else if (wasActive) {
          const nextTarget = saves.find((s) => !s.corrupted) ?? saves[0];
          if (nextTarget !== undefined) {
            const err = await loadAndApply(b, nextTarget.meta.saveId, saves);
            if (err !== null) {
              slotEpoch += 1;
              cancelPendingPersist();
              const fallbackProfile = createFreshSlotProfile(metaCatalog, now());
              b.updateHub((prev) => ({
                ...prev,
                activeSaveId: null,
                profile: fallbackProfile,
                readOnlyReason: null,
                incompatibleSaveWarning: undefined,
                needsPreMigrateBackup: false,
                storageError: err,
              }));
              emitSlotCue('ui.reject');
              return err;
            }
            emitSlotCue('build.demolish');
            return null;
          }
        }
        emitSlotCue('build.demolish');
        return null;
      });
    },
    requestBackups: (saveId: string) => run((b) => syncSlot(b, saveId, true)),
  };
}
