// Persistence adapter (ADR 0070, Contract C): isolates browser localStorage
// behind an async SaveStorage interface with strict saveId validation,
// silent v1->v2 prefs migration, anti-torn-write saves, rolling backups, and corruption recovery.

export type StorageBackendKind = 'local' | 'ephemeral' | 'noop' | (string & {});
export type BackupReason = 'match_end' | 'campaign_end' | 'pre_migrate' | 'pre_restore' | 'manual';

export interface SaveSummarySnapshot {
  readonly activeProjectId: string | null;
  readonly conqueredCount: number;
  readonly matchesWon: number;
  readonly totalTicksPlayed: number;
}

interface SaveMetaRecord {
  readonly storageFormat: 1;
  readonly saveId: string;
  readonly displayName: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly schemaVersion: number;
  readonly summary: SaveSummarySnapshot;
}

export interface SaveMetaWriteInput {
  readonly displayName: string;
  readonly schemaVersion: number;
  readonly summary: SaveSummarySnapshot;
}

type SaveWriteResult =
  | { readonly ok: true; readonly meta: SaveMetaRecord }
  | {
      readonly ok: false;
      readonly reason: 'conflict' | 'quota' | 'downgrade' | 'unavailable';
      readonly currentRevision?: number;
    };

export interface SaveSlotInfo {
  readonly meta: SaveMetaRecord;
  readonly backupCount: number;
}

export interface BackupRecord {
  readonly backupId: string; // e.g. slot_1-20261203T140500Z-match_end
  readonly saveId: string;
  readonly createdAt: string;
  readonly reason: BackupReason;
  readonly revision: number;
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

export interface PreferencesStorage {
  load(): unknown;
  save(value: unknown): void;
}

const LEGACY_PREFS_KEY = 'frontline_td.prefs.v1';
const V2_PREFS_KEY = 'frontline_td.v2.prefs';
const V2_SAVES_KEY = 'frontline_td.v2.saves';
const V2_ACTIVE_SAVE_KEY = 'frontline_td.v2.active_save';
const MAX_BACKUPS_PER_SAVE = 10;
const SAVE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const SLOT_KEY_RE = /^frontline_td\.v2\.save\.([a-z0-9][a-z0-9_-]{0,31})\.(?:meta|profile)$/;
const BACKUP_REASONS: ReadonlySet<string> = new Set<BackupReason>([
  'match_end',
  'campaign_end',
  'pre_migrate',
  'pre_restore',
  'manual',
]);
const EMPTY_READ: SaveReadResult = {
  exists: false,
  meta: null,
  profile: null,
  corrupted: false,
  backups: [],
};

interface StoredBackup {
  readonly record: BackupRecord;
  readonly meta: SaveMetaRecord;
  readonly profile: unknown;
}

const metaKey = (id: string) => `frontline_td.v2.save.${id}.meta`;
const profileKey = (id: string) => `frontline_td.v2.save.${id}.profile`;
const backupsKey = (id: string) => `frontline_td.v2.save.${id}.backups`;

export function isValidSaveId(saveId: string): boolean {
  return SAVE_ID_RE.test(saveId);
}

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

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isBackupReason = (v: unknown): v is BackupReason =>
  typeof v === 'string' && BACKUP_REASONS.has(v);

const safeGet = (s: Storage, k: string): string | null => {
  try {
    return s.getItem(k);
  } catch {
    return null;
  }
};
const safeSet = (s: Storage, k: string, v: string): boolean => {
  try {
    s.setItem(k, v);
    return true;
  } catch {
    return false;
  }
};
const safeRemove = (s: Storage, k: string): void => {
  try {
    s.removeItem(k);
  } catch {
    /* Restricted contexts may block removal. */
  }
};
const safeStringify = (v: unknown): string | null => {
  try {
    return JSON.stringify(v);
  } catch {
    return null;
  }
};
const safeParse = (raw: string | null): { ok: true; value: unknown } | { ok: false } => {
  if (raw === null) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
};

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

function parseMeta(raw: unknown, expectedSaveId: string): SaveMetaRecord | null {
  if (!isRecord(raw) || raw['storageFormat'] !== 1 || raw['saveId'] !== expectedSaveId) {
    return null;
  }
  const s = raw['summary'];
  if (
    typeof raw['displayName'] !== 'string' ||
    !isFiniteNum(raw['revision']) ||
    typeof raw['createdAt'] !== 'string' ||
    typeof raw['updatedAt'] !== 'string' ||
    !isFiniteNum(raw['schemaVersion']) ||
    !isRecord(s) ||
    (s['activeProjectId'] !== null && typeof s['activeProjectId'] !== 'string') ||
    !isFiniteNum(s['conqueredCount']) ||
    !isFiniteNum(s['matchesWon']) ||
    !isFiniteNum(s['totalTicksPlayed'])
  ) {
    return null;
  }
  return {
    storageFormat: 1,
    saveId: expectedSaveId,
    displayName: raw['displayName'],
    revision: raw['revision'],
    createdAt: raw['createdAt'],
    updatedAt: raw['updatedAt'],
    schemaVersion: raw['schemaVersion'],
    summary: {
      activeProjectId: s['activeProjectId'],
      conqueredCount: s['conqueredCount'],
      matchesWon: s['matchesWon'],
      totalTicksPlayed: s['totalTicksPlayed'],
    },
  };
}

function readSaveIndex(store: Storage): string[] {
  const parsed = safeParse(safeGet(store, V2_SAVES_KEY));
  if (!parsed.ok || !Array.isArray(parsed.value)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of parsed.value) {
    if (typeof item === 'string' && isValidSaveId(item) && !seen.has(item)) {
      seen.add(item);
      ids.push(item);
    }
  }
  return ids;
}

function discoverSaveIds(store: Storage): string[] {
  const seen = new Set<string>(readSaveIndex(store));
  try {
    for (let i = 0; i < store.length; i += 1) {
      const k = store.key(i);
      const m = k !== null ? SLOT_KEY_RE.exec(k) : null;
      if (m?.[1] !== undefined && isValidSaveId(m[1])) seen.add(m[1]);
    }
  } catch {
    // Ignore storage enumeration failures in restricted contexts.
  }
  return [...seen];
}

function writeSaveIndex(store: Storage, ids: readonly string[]): boolean {
  const encoded = safeStringify([...new Set(ids.filter(isValidSaveId))]);
  return encoded !== null && safeSet(store, V2_SAVES_KEY, encoded);
}

function readStoredBackups(store: Storage, saveId: string): StoredBackup[] {
  const parsed = safeParse(safeGet(store, backupsKey(saveId)));
  if (!parsed.ok || !Array.isArray(parsed.value)) return [];
  const out: StoredBackup[] = [];
  for (const item of parsed.value) {
    if (!isRecord(item) || !isRecord(item['record'])) continue;
    const rec = item['record'];
    const meta = parseMeta(item['meta'], saveId);
    if (
      meta === null ||
      typeof rec['backupId'] !== 'string' ||
      rec['saveId'] !== saveId ||
      typeof rec['createdAt'] !== 'string' ||
      !isBackupReason(rec['reason']) ||
      !isFiniteNum(rec['revision'])
    ) {
      continue;
    }
    out.push({
      record: {
        backupId: rec['backupId'],
        saveId,
        createdAt: rec['createdAt'],
        reason: rec['reason'],
        revision: rec['revision'],
      },
      meta,
      profile: item['profile'],
    });
  }
  return out;
}

function makeUniqueBackupId(
  saveId: string,
  iso: string,
  reason: BackupReason,
  existing: readonly StoredBackup[],
): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(iso);
  const stamp = m !== null ? `${m[1]}${m[2]}${m[3]}T${m[4]}${m[5]}${m[6]}Z` : '0';
  const base = `${saveId}-${stamp}-${reason}`;
  if (!existing.some((e) => e.record.backupId === base)) return base;
  let suffix = 2;
  while (existing.some((e) => e.record.backupId === `${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

function pruneBackups(entries: StoredBackup[]): StoredBackup[] {
  const next = entries.slice();
  while (next.length > MAX_BACKUPS_PER_SAVE) {
    const preMigrateCount = next.filter((e) => e.record.reason === 'pre_migrate').length;
    let removed = false;
    for (let i = next.length - 1; i >= 0; i--) {
      if (next[i]?.record.reason === 'pre_migrate' && preMigrateCount <= 1) continue;
      next.splice(i, 1);
      removed = true;
      break;
    }
    if (!removed) next.pop();
  }
  return next;
}

function appendBackup(
  store: Storage,
  saveId: string,
  reason: BackupReason,
  createdAt: string,
  meta: SaveMetaRecord,
  profile: unknown,
): BackupRecord | null {
  const existing = readStoredBackups(store, saveId);
  const record: BackupRecord = {
    backupId: makeUniqueBackupId(saveId, createdAt, reason, existing),
    saveId,
    createdAt,
    reason,
    revision: meta.revision,
  };
  const encoded = safeStringify(pruneBackups([{ record, meta, profile }, ...existing]));
  return encoded !== null && safeSet(store, backupsKey(saveId), encoded) ? record : null;
}

function readSaveSync(store: Storage | null, saveId: string): SaveReadResult {
  if (store === null) return EMPTY_READ;
  const backups = readStoredBackups(store, saveId).map((e) => e.record);
  const metaRaw = safeGet(store, metaKey(saveId));
  const profileRaw = safeGet(store, profileKey(saveId));
  if (metaRaw === null && profileRaw === null) return { ...EMPTY_READ, backups };
  const metaParsed = safeParse(metaRaw);
  const meta = metaParsed.ok ? parseMeta(metaParsed.value, saveId) : null;
  const profileParsed = safeParse(profileRaw);
  if (meta === null || !profileParsed.ok) {
    return { exists: true, meta, profile: null, corrupted: true, backups };
  }
  return { exists: true, meta, profile: profileParsed.value, corrupted: false, backups };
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
    const parsed = safeParse(safeGet(store, metaKey(id)));
    const meta = parsed.ok ? parseMeta(parsed.value, id) : null;
    if (meta !== null) slots.push({ meta, backupCount: readStoredBackups(store, id).length });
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
  const restore = (k: string, prev: string | null) => {
    if (prev !== null) safeSet(store, k, prev);
    else safeRemove(store, k);
  };
  // Write larger profile payload first so quota exhaustion never leaves a torn meta record.
  if (!safeSet(store, profileKey(saveId), encodedProfile)) return false;
  if (!safeSet(store, metaKey(saveId), encodedMeta)) {
    restore(profileKey(saveId), prevProfile);
    return false;
  }
  const ids = readSaveIndex(store);
  if (!ids.includes(saveId) && !writeSaveIndex(store, [...ids, saveId])) {
    restore(metaKey(saveId), prevMeta);
    restore(profileKey(saveId), prevProfile);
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
    if (read.meta !== null) saves.push({ meta: read.meta, backupCount: read.backups.length });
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
    const validTop = saves.find((s) => reads.get(s.meta.saveId)?.corrupted === false);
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
        const existingParsed = safeParse(safeGet(store, metaKey(saveId)));
        const existingMeta = existingParsed.ok ? parseMeta(existingParsed.value, saveId) : null;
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
          appendBackup(store, saveId, writeOpts.backupReason, updatedAt, nextMeta, profile);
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
        if (cur.meta.schemaVersion > 1) {
          return { ok: false, reason: 'downgrade', currentRevision: cur.meta.revision };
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
        const target = readStoredBackups(store, saveId).find((e) => e.record.backupId === backupId);
        if (target === undefined) {
          throw new Error(`Backup '${backupId}' not found for save '${saveId}'`);
        }
        // Why not reject restoreBackup on a future_version read-only slot: per ADR 0071 §4,
        // restoring an older compatible backup onto a future_version slot is an explicit player
        // recovery path.
        const current = readSaveSync(store, saveId);
        let maxRev = target.meta.revision;
        if (current.exists && !current.corrupted && current.meta !== null) {
          maxRev = Math.max(maxRev, current.meta.revision);
          const pre = appendBackup(
            store,
            saveId,
            'pre_restore',
            now(),
            current.meta,
            current.profile,
          );
          if (pre === null) return { ...current, error: 'quota' };
        }
        const restoredMeta: SaveMetaRecord = {
          ...target.meta,
          revision: maxRev + 1,
          updatedAt: now(),
        };
        if (!writeSlotFiles(store, saveId, restoredMeta, target.profile)) {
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

export function createLocalPreferencesStorage(key: string = LEGACY_PREFS_KEY): PreferencesStorage {
  return {
    load(): unknown {
      const store = browserLocalStorage();
      const parsed = store !== null ? safeParse(safeGet(store, key)) : null;
      return parsed?.ok ? parsed.value : null;
    },
    save(value: unknown): void {
      const store = browserLocalStorage();
      const encoded = store !== null ? safeStringify(value) : null;
      if (store !== null && encoded !== null) safeSet(store, key, encoded);
    },
  };
}
