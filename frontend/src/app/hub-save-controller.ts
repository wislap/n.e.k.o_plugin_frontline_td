// Serialized save-slot controller & slot creation helpers for AppRoot (ADR 0071).
import type { ContentDb, MetaCatalog } from '../content/index';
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
  sanitizeLoadedSlot,
  type HubSlotState,
  type LoadedSaveSlot,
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
): Promise<
  | { readonly ok: true; readonly slot: LoadedSaveSlot; readonly saves: readonly SaveSlotInfo[] }
  | { readonly ok: false; readonly errorKey: string }
> {
  const profile = createFreshSlotProfile(metaCatalog, nowIso);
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
  profile: PlayerProfileV1;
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
  const now = deps.now ?? (() => new Date().toISOString());
  let bindings: HubSaveBindings | null = initialBindings ?? null;
  const getB = (): HubSaveBindings => {
    if (bindings === null) throw new Error('HubSaveController used before bindings were attached');
    return bindings;
  };
  const revisionsBySaveId = new Map<string, number>();
  let pendingPersist: PendingPersist | null = null;
  let queue: Promise<void> = Promise.resolve();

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
    return sanitizeLoadedSlot(
      saveId,
      read.profile,
      !read.exists || read.corrupted,
      read.backups,
      simDb,
      metaCatalog,
      rev,
      read.meta?.schemaVersion,
    );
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
      if (!revisionsBySaveId.has(s.meta.saveId))
        revisionsBySaveId.set(s.meta.saveId, s.meta.revision);
    }
    b.updateHub((prev) => ({
      ...prev,
      saves,
      backupsBySaveId:
        backups !== null ? { ...prev.backupsBySaveId, [saveId]: backups } : prev.backupsBySaveId,
      ...(clearError ? { storageError: null } : {}),
    }));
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
    b.commitSlot(toSlot(saveId, read), nextSaves ?? (await storage.listSaves()));
    return null;
  };

  const flushPersist = async (
    b: HubSaveBindings,
    entry: PendingPersist,
  ): Promise<string | null> => {
    const liveHub = b.getHub();
    if (liveHub.activeSaveId !== entry.targetSaveId || liveHub.readOnlyReason !== null) {
      return null;
    }
    let createdBackup = false;
    if (liveHub.needsPreMigrateBackup) {
      if ((await storage.createBackup(entry.targetSaveId, 'pre_migrate')) !== null) {
        createdBackup = true;
      }
      b.updateHub((prev) =>
        prev.activeSaveId === entry.targetSaveId ? { ...prev, needsPreMigrateBackup: false } : prev,
      );
    }
    if (entry.preWriteBackupReason !== undefined) {
      if ((await storage.createBackup(entry.targetSaveId, entry.preWriteBackupReason)) !== null) {
        createdBackup = true;
      }
    }
    const slot = liveHub.saves.find((s) => s.meta.saveId === entry.targetSaveId);
    const expectedRevision = revFor(entry.targetSaveId, liveHub.saves);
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
      b.updateHub((prev) => ({ ...prev, storageError: errKey }));
      return errKey;
    }
    revisionsBySaveId.set(entry.targetSaveId, res.meta.revision);
    await syncSlot(
      b,
      entry.targetSaveId,
      createdBackup || entry.backupReason !== undefined,
      undefined,
      true,
    );
    return null;
  };

  return {
    bind(nextBindings: HubSaveBindings): void {
      bindings = nextBindings;
    },
    persistProfile(
      nextProfile: PlayerProfileV1,
      opts?: { readonly backupReason?: BackupReason; readonly preWriteBackupReason?: BackupReason },
    ): Promise<string | null> {
      const hub = getB().getHub();
      if (captureMode || hub.activeSaveId === null || hub.readOnlyReason !== null) {
        return Promise.resolve(null);
      }
      const targetSaveId = hub.activeSaveId;
      return new Promise<string | null>((resolve) => {
        if (pendingPersist !== null && pendingPersist.targetSaveId === targetSaveId) {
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
          profile: nextProfile,
          ...(opts?.backupReason !== undefined ? { backupReason: opts.backupReason } : {}),
          ...(opts?.preWriteBackupReason !== undefined
            ? { preWriteBackupReason: opts.preWriteBackupReason }
            : {}),
          resolvers: [resolve],
        };
        pendingPersist = entry;
        const resolveAll = (err: string | null) => {
          for (const r of entry.resolvers) r(err);
        };
        void run(async (b) => {
          if (pendingPersist === entry) pendingPersist = null;
          resolveAll(await flushPersist(b, entry));
        }).catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          getB().updateHub((prev) => ({ ...prev, storageError: msg }));
          resolveAll(msg);
        });
      });
    },
    createSave: (displayName: string) =>
      run(async (b) => {
        const hub = b.getHub();
        const saveId = allocateNextSaveId(
          hub.saves,
          hub.activeSaveId !== null ? [hub.activeSaveId] : undefined,
        );
        const created = await createDefaultSaveSlot(
          storage,
          metaCatalog,
          saveId,
          displayName,
          now(),
        );
        if (!created.ok) return created.errorKey;
        revisionsBySaveId.set(saveId, created.slot.revision);
        await storage.setActiveSave(saveId);
        b.commitSlot(created.slot, created.saves);
        return null;
      }),
    switchSave: (saveId: string) => run((b) => loadAndApply(b, saveId)),
    renameSave: (saveId: string, displayName: string) =>
      run(async (b) => {
        const res = await storage.renameSave(saveId, displayName, revFor(saveId, b.getHub().saves));
        if (!res.ok) return saveWriteErrorKey(res.reason);
        revisionsBySaveId.set(saveId, res.meta.revision);
        await syncSlot(b, saveId, false);
        return null;
      }),
    createBackup: (saveId: string) =>
      run(async (b) => {
        const rec = await storage.createBackup(saveId, 'manual');
        if (rec === null) return saveWriteErrorKey('unavailable');
        await syncSlot(b, saveId, true);
        return null;
      }),
    restoreBackup: (saveId: string, backupId: string) =>
      run(async (b) => {
        const restored = await storage.restoreBackup(saveId, backupId);
        if (restored.error !== undefined) return saveWriteErrorKey(restored.error);
        if (!restored.exists) return saveWriteErrorKey('unavailable');
        if (saveId === b.getHub().activeSaveId) {
          await storage.setActiveSave(saveId);
          b.commitSlot(toSlot(saveId, restored), await storage.listSaves());
        } else {
          if (restored.meta !== null) revisionsBySaveId.set(saveId, restored.meta.revision);
          await syncSlot(b, saveId, true, restored.backups);
        }
        return null;
      }),
    deleteSave: (saveId: string) =>
      run(async (b) => {
        if (pendingPersist !== null && pendingPersist.targetSaveId === saveId) {
          const canceled = pendingPersist;
          pendingPersist = null;
          for (const r of canceled.resolvers) r(null);
        }
        await storage.deleteSave(saveId);
        revisionsBySaveId.delete(saveId);
        const saves = await storage.listSaves();
        b.updateHub((prev) => ({
          ...prev,
          saves,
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
          if (!created.ok) return created.errorKey;
          revisionsBySaveId.set('slot_1', created.slot.revision);
          await storage.setActiveSave('slot_1');
          b.commitSlot(created.slot, created.saves);
        } else if (saveId === b.getHub().activeSaveId && saves[0] !== undefined) {
          return loadAndApply(b, saves[0].meta.saveId, saves);
        }
        return null;
      }),
    requestBackups: (saveId: string) => run((b) => syncSlot(b, saveId, true)),
  };
}
