// Persistence adapter (ADR 0070 / ARCH-02): isolates browser localStorage
// behind an async SaveStorage interface with strict saveId validation,
// one-way v1->v2 prefs read migration, anti-torn-write saves, rolling backups,
// atomic restore rollback, and corrupted-slot surfacing for recovery.
import {
  LEGACY_PREFS_KEY,
  SAVE_ID_RE,
  V2_ACTIVE_SAVE_KEY,
  V2_PREFS_KEY,
  appendBackup,
  backupsKey,
  discoverSaveIds,
  hasFutureStorageFormat,
  isValidSaveId,
  metaKey,
  parseMeta,
  profileKey,
  readSaveIndex,
  readStoredBackups,
  restoreKeyValue,
  safeGet,
  safeParse,
  safeRemove,
  safeSet,
  safeStringify,
  synthesizeCorruptedMeta,
  writeSaveIndex,
  type BackupReason,
  type BackupRecord,
  type SaveMetaRecord,
  type SaveSummarySnapshot,
} from './storage-backups';

export { isValidSaveId };
export type { BackupReason, BackupRecord, SaveSummarySnapshot };

export type StorageBackendKind = 'local' | 'ephemeral' | 'noop' | (string & {});

export interface SaveMetaWriteInput {
  readonly displayName: string;
  readonly schemaVersion: number;
  readonly summary: SaveSummarySnapshot;
}

type SaveWriteResult =
  | { readonly ok: true; readonly meta: SaveMetaRecord; readonly backupFailed?: boolean }
  | {
      readonly ok: false;
      readonly reason: 'conflict' | 'quota' | 'downgrade' | 'unavailable';
      readonly currentRevision?: number;
    };

export interface SaveSlotInfo {
  readonly meta: SaveMetaRecord;
  readonly backupCount: number;
  readonly corrupted: boolean;
}

export interface SaveReadResult {
  readonly exists: boolean;
  readonly meta: SaveMetaRecord | null;
  readonly profile: unknown;
  readonly corrupted: boolean;
  readonly backups: readonly BackupRecord[];
  readonly error?: 'quota' | 'unavailable';
}

export interface StorageBootstrap {
  readonly backend: StorageBackendKind;
  readonly prefs: unknown;
  readonly saves: readonly SaveSlotInfo[]; // sorted by updatedAt desc
  readonly activeSaveId: string | null;
  readonly activeMeta: SaveMetaRecord | null;
  readonly activeProfile: unknown;
  readonly activeCorrupted: boolean;
  readonly activeBackups: readonly BackupRecord[];
  readonly corruptedSaveIds: readonly string[];
}

export interface SaveStorage {
  bootstrap(): Promise<StorageBootstrap>;
  writePrefs(value: unknown): Promise<void>;
  listSaves(): Promise<readonly SaveSlotInfo[]>;
  readSave(saveId: string): Promise<SaveReadResult>;
  writeSave(
    saveId: string,
    profile: unknown,
    metaInput: SaveMetaWriteInput,
    opts?: { readonly expectedRevision?: number; readonly backupReason?: BackupReason },
  ): Promise<SaveWriteResult>;
  renameSave(
    saveId: string,
    displayName: string,
    expectedRevision?: number,
  ): Promise<SaveWriteResult>;
  setActiveSave(saveId: string | null): Promise<void>;
  deleteSave(saveId: string): Promise<void>;
  listBackups(saveId: string): Promise<readonly BackupRecord[]>;
  createBackup(saveId: string, reason: BackupReason): Promise<BackupRecord | null>;
  restoreBackup(saveId: string, backupId: string): Promise<SaveReadResult>;
}

const EMPTY_READ: SaveReadResult = {
  exists: false,
  meta: null,
  profile: null,
  corrupted: false,
  backups: [],
};

function withValidSaveId<T>(saveId: string, fn: () => T): Promise<T> {
  if (!isValidSaveId(saveId)) {
    return Promise.reject(new Error(`Invalid saveId '${saveId}': must match ${SAVE_ID_RE.source}`));
  }
  try {
    return Promise.resolve(fn());
  } catch (err) {
    return Promise.reject(err instanceof Error ? err : new Error(String(err)));
  }
}

function browserLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // Sandboxed iframes can throw on accessing localStorage.
  }
}

function emptyBootstrap(backend: StorageBackendKind): StorageBootstrap {
  return {
    backend,
    prefs: null,
    saves: [],
    activeSaveId: null,
    activeMeta: null,
    activeProfile: null,
    activeCorrupted: false,
    activeBackups: [],
    corruptedSaveIds: [],
  };
}

function readSaveSync(store: Storage | null, saveId: string): SaveReadResult {
  if (store === null) return EMPTY_READ;
  const backupsRaw = safeGet(store, backupsKey(saveId));
  const backups = readStoredBackups(store, saveId).map((e) => e.record);
  const metaRaw = safeGet(store, metaKey(saveId));
  const profileRaw = safeGet(store, profileKey(saveId));
  if (metaRaw === null && profileRaw === null && backupsRaw === null) return EMPTY_READ;
  const metaParsed = safeParse(metaRaw);
  const meta = metaParsed.ok ? parseMeta(metaParsed.value, saveId) : null;
  const profileParsed = safeParse(profileRaw);
  if (meta === null || !profileParsed.ok) {
    return { exists: true, meta, profile: null, corrupted: true, backups };
  }
  return { exists: true, meta, profile: profileParsed.value, corrupted: false, backups };
}

function toSaveSlotInfo(saveId: string, read: SaveReadResult): SaveSlotInfo {
  return {
    meta: read.meta ?? synthesizeCorruptedMeta(saveId),
    backupCount: read.backups.length,
    corrupted: read.corrupted,
  };
}

function sortSaveSlots(slots: SaveSlotInfo[]): SaveSlotInfo[] {
  return slots.sort((a, b) => {
    if (a.meta.updatedAt !== b.meta.updatedAt) return a.meta.updatedAt > b.meta.updatedAt ? -1 : 1;
    return a.meta.saveId < b.meta.saveId ? -1 : a.meta.saveId > b.meta.saveId ? 1 : 0;
  });
}

function listSavesSync(store: Storage | null): SaveSlotInfo[] {
  if (store === null) return [];
  const slots: SaveSlotInfo[] = [];
  for (const id of discoverSaveIds(store)) {
    const read = readSaveSync(store, id);
    if (read.exists) slots.push(toSaveSlotInfo(id, read));
  }
  return sortSaveSlots(slots);
}

function readPrefsWithMigration(store: Storage): unknown {
  const v2Raw = safeGet(store, V2_PREFS_KEY);
  if (v2Raw !== null) {
    const parsed = safeParse(v2Raw);
    return parsed.ok ? parsed.value : null;
  }
  const legacyParsed = safeParse(safeGet(store, LEGACY_PREFS_KEY));
  if (!legacyParsed.ok) return null;
  const migrated = safeStringify(legacyParsed.value);
  if (migrated !== null) safeSet(store, V2_PREFS_KEY, migrated);
  return legacyParsed.value;
}

function writeSlotFiles(
  store: Storage,
  saveId: string,
  meta: SaveMetaRecord,
  profile: unknown,
): boolean {
  const encodedMeta = safeStringify(meta);
  const encodedProfile = safeStringify(profile);
  if (encodedMeta === null || encodedProfile === null) return false;
  const prevProfile = safeGet(store, profileKey(saveId));
  const prevMeta = safeGet(store, metaKey(saveId));
  // Write larger profile payload first so quota exhaustion never leaves a torn meta record.
  if (!safeSet(store, profileKey(saveId), encodedProfile)) return false;
  if (!safeSet(store, metaKey(saveId), encodedMeta)) {
    restoreKeyValue(store, profileKey(saveId), prevProfile);
    return false;
  }
  const ids = readSaveIndex(store);
  if (!ids.includes(saveId) && !writeSaveIndex(store, [...ids, saveId])) {
    restoreKeyValue(store, metaKey(saveId), prevMeta);
    restoreKeyValue(store, profileKey(saveId), prevProfile);
    return false;
  }
  return true;
}

function resolveBootstrapState(store: Storage): StorageBootstrap {
  const prefs = readPrefsWithMigration(store);
  const ids = discoverSaveIds(store);
  const reads = new Map<string, SaveReadResult>(ids.map((id) => [id, readSaveSync(store, id)]));
  const saves: SaveSlotInfo[] = [];
  const corruptedSaveIds: string[] = [];
  for (const id of ids) {
    const read = reads.get(id);
    if (read === undefined || !read.exists) continue;
    if (read.corrupted) corruptedSaveIds.push(id);
    saves.push(toSaveSlotInfo(id, read));
  }
  sortSaveSlots(saves);
  corruptedSaveIds.sort();

  const rawActive = safeGet(store, V2_ACTIVE_SAVE_KEY);
  const explicitId = rawActive !== null && isValidSaveId(rawActive) ? rawActive : null;
  const explicitRead =
    explicitId !== null ? (reads.get(explicitId) ?? readSaveSync(store, explicitId)) : null;

  let activeSaveId: string | null = null;
  let activeRead: SaveReadResult | null = null;
  if (explicitId !== null && explicitRead?.exists === true) {
    activeSaveId = explicitId;
    activeRead = explicitRead;
  } else {
    const validTop = saves.find((s) => !s.corrupted);
    const fallbackId =
      validTop?.meta.saveId ?? saves[0]?.meta.saveId ?? corruptedSaveIds[0] ?? null;
    if (fallbackId !== null) {
      activeSaveId = fallbackId;
      activeRead = reads.get(fallbackId) ?? null;
    }
  }
  return {
    backend: 'local',
    prefs,
    saves,
    activeSaveId,
    activeMeta: activeRead?.meta ?? null,
    activeProfile: activeRead !== null && !activeRead.corrupted ? activeRead.profile : null,
    activeCorrupted: activeRead?.corrupted ?? false,
    activeBackups: activeRead?.backups ?? [],
    corruptedSaveIds,
  };
}

export function createLocalSaveStorage(opts?: {
  storage?: Storage;
  now?: () => string;
}): SaveStorage {
  const getStore = (): Storage | null => opts?.storage ?? browserLocalStorage();
  const now = opts?.now ?? (() => new Date().toISOString());

  return {
    bootstrap(): Promise<StorageBootstrap> {
      const store = getStore();
      return Promise.resolve(
        store === null ? emptyBootstrap('ephemeral') : resolveBootstrapState(store),
      );
    },
    writePrefs(value: unknown): Promise<void> {
      const store = getStore();
      const encoded = store !== null ? safeStringify(value) : null;
      if (store !== null && encoded !== null) safeSet(store, V2_PREFS_KEY, encoded);
      return Promise.resolve();
    },
    listSaves: () => Promise.resolve(listSavesSync(getStore())),
    readSave: (saveId) => withValidSaveId(saveId, () => readSaveSync(getStore(), saveId)),
    writeSave: (saveId, profile, metaInput, writeOpts) =>
      withValidSaveId(saveId, () => {
        const store = getStore();
        if (store === null) return { ok: false, reason: 'unavailable' };
        const metaRaw = safeGet(store, metaKey(saveId));
        const profileRaw = safeGet(store, profileKey(saveId));
        const backupsRaw = safeGet(store, backupsKey(saveId));
        const existingParsed = safeParse(metaRaw);
        const existingMeta = existingParsed.ok ? parseMeta(existingParsed.value, saveId) : null;
        if (metaRaw !== null && existingMeta === null) {
          if (existingParsed.ok && hasFutureStorageFormat(existingParsed.value)) {
            return { ok: false, reason: 'downgrade' };
          }
          return { ok: false, reason: 'conflict' };
        }
        if (existingMeta === null && (profileRaw !== null || backupsRaw !== null)) {
          return { ok: false, reason: 'conflict' };
        }
        if (existingMeta !== null && existingMeta.schemaVersion > metaInput.schemaVersion) {
          return { ok: false, reason: 'downgrade', currentRevision: existingMeta.revision };
        }
        const prevRev = existingMeta?.revision ?? 0;
        if (writeOpts?.expectedRevision !== undefined && writeOpts.expectedRevision !== prevRev) {
          return { ok: false, reason: 'conflict', currentRevision: prevRev };
        }
        const updatedAt = now();
        const nextMeta: SaveMetaRecord = {
          storageFormat: 1,
          saveId,
          displayName: metaInput.displayName,
          revision: prevRev + 1,
          createdAt: existingMeta?.createdAt ?? updatedAt,
          updatedAt,
          schemaVersion: metaInput.schemaVersion,
          summary: { ...metaInput.summary },
        };
        if (!writeSlotFiles(store, saveId, nextMeta, profile))
          return { ok: false, reason: 'quota' };
        if (writeOpts?.backupReason !== undefined) {
          const backup = appendBackup(
            store,
            saveId,
            writeOpts.backupReason,
            updatedAt,
            nextMeta,
            profile,
          );
          if (backup === null) {
            return { ok: true, meta: nextMeta, backupFailed: true };
          }
        }
        return { ok: true, meta: nextMeta };
      }),
    renameSave: (saveId, displayName, expectedRevision) =>
      withValidSaveId(saveId, () => {
        const store = getStore();
        if (store === null) return { ok: false, reason: 'unavailable' };
        const cur = readSaveSync(store, saveId);
        if (!cur.exists || cur.corrupted || cur.meta === null) {
          return { ok: false, reason: 'unavailable' };
        }
        if (expectedRevision !== undefined && expectedRevision !== cur.meta.revision) {
          return { ok: false, reason: 'conflict', currentRevision: cur.meta.revision };
        }
        const nextMeta: SaveMetaRecord = {
          ...cur.meta,
          displayName,
          revision: cur.meta.revision + 1,
        };
        const encoded = safeStringify(nextMeta);
        return encoded !== null && safeSet(store, metaKey(saveId), encoded)
          ? { ok: true, meta: nextMeta }
          : { ok: false, reason: 'quota' };
      }),
    setActiveSave: (saveId) => {
      if (saveId === null) {
        const store = getStore();
        if (store !== null) safeRemove(store, V2_ACTIVE_SAVE_KEY);
        return Promise.resolve();
      }
      return withValidSaveId(saveId, () => {
        const store = getStore();
        if (store !== null) safeSet(store, V2_ACTIVE_SAVE_KEY, saveId);
      });
    },
    deleteSave: (saveId) =>
      withValidSaveId(saveId, () => {
        const store = getStore();
        if (store === null) return;
        safeRemove(store, metaKey(saveId));
        safeRemove(store, profileKey(saveId));
        safeRemove(store, backupsKey(saveId));
        if (safeGet(store, V2_ACTIVE_SAVE_KEY) === saveId) safeRemove(store, V2_ACTIVE_SAVE_KEY);
        writeSaveIndex(
          store,
          readSaveIndex(store).filter((id) => id !== saveId),
        );
      }),
    listBackups: (saveId) =>
      withValidSaveId(saveId, () => {
        const store = getStore();
        return store === null ? [] : readStoredBackups(store, saveId).map((e) => e.record);
      }),
    createBackup: (saveId, reason) =>
      withValidSaveId(saveId, () => {
        const store = getStore();
        if (store === null) return null;
        const cur = readSaveSync(store, saveId);
        return !cur.exists || cur.corrupted || cur.meta === null
          ? null
          : appendBackup(store, saveId, reason, now(), cur.meta, cur.profile);
      }),
    restoreBackup: (saveId, backupId) =>
      withValidSaveId(saveId, () => {
        const store = getStore();
        if (store === null) return { ...EMPTY_READ, error: 'unavailable' };
        const storedBackups = readStoredBackups(store, saveId);
        const target = storedBackups.find((e) => e.record.backupId === backupId);
        if (target === undefined) {
          throw new Error(`Backup '${backupId}' not found for save '${saveId}'`);
        }
        if (safeStringify(target.profile) === null) {
          throw new Error(`Backup '${backupId}' for save '${saveId}' has an invalid profile`);
        }
        // Why not reject restoreBackup on a future_version read-only slot: per ADR 0071 §4,
        // restoring an older compatible backup onto a future_version slot is an explicit player
        // recovery path.
        const current = readSaveSync(store, saveId);
        let maxRev = target.meta.revision;
        for (const entry of storedBackups) {
          maxRev = Math.max(maxRev, entry.meta.revision);
        }
        if (current.meta !== null) {
          maxRev = Math.max(maxRev, current.meta.revision);
        }
        const prevBackupsRaw = safeGet(store, backupsKey(saveId));
        let wrotePreRestore = false;
        if (current.exists && !current.corrupted && current.meta !== null) {
          const pre = appendBackup(
            store,
            saveId,
            'pre_restore',
            now(),
            current.meta,
            current.profile,
          );
          if (pre === null) return { ...current, error: 'quota' };
          wrotePreRestore = true;
        }
        const restoredMeta: SaveMetaRecord = {
          ...target.meta,
          revision: maxRev + 1,
          updatedAt: now(),
        };
        if (!writeSlotFiles(store, saveId, restoredMeta, target.profile)) {
          if (wrotePreRestore) {
            restoreKeyValue(store, backupsKey(saveId), prevBackupsRaw);
          }
          return { ...readSaveSync(store, saveId), error: 'quota' };
        }
        return readSaveSync(store, saveId);
      }),
  };
}

export function createNoopSaveStorage(): SaveStorage {
  return {
    bootstrap: () => Promise.resolve(emptyBootstrap('noop')),
    writePrefs: () => Promise.resolve(),
    listSaves: () => Promise.resolve([]),
    readSave: (saveId) => withValidSaveId(saveId, () => EMPTY_READ),
    writeSave: (saveId, _p, metaInput, opts) =>
      withValidSaveId(saveId, () => ({
        ok: true as const,
        meta: {
          storageFormat: 1 as const,
          saveId,
          displayName: metaInput.displayName,
          revision: (opts?.expectedRevision ?? 0) + 1,
          createdAt: '1970-01-01T00:00:00.000Z',
          updatedAt: '1970-01-01T00:00:00.000Z',
          schemaVersion: metaInput.schemaVersion,
          summary: { ...metaInput.summary },
        },
      })),
    renameSave: (saveId) =>
      withValidSaveId(saveId, () => ({ ok: false as const, reason: 'unavailable' as const })),
    setActiveSave: (saveId) =>
      saveId === null ? Promise.resolve() : withValidSaveId(saveId, () => undefined),
    deleteSave: (saveId) => withValidSaveId(saveId, () => undefined),
    listBackups: (saveId) => withValidSaveId(saveId, () => []),
    createBackup: (saveId) => withValidSaveId(saveId, () => null),
    restoreBackup: (saveId) => withValidSaveId(saveId, () => EMPTY_READ),
  };
}
