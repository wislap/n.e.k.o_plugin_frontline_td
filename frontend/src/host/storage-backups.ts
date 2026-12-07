// Low-level localStorage codec, save-index discovery, and rolling backup helpers
// shared by host/storage.ts (ADR 0070 / ARCH-02).

export type BackupReason = 'match_end' | 'campaign_end' | 'pre_migrate' | 'pre_restore' | 'manual';

export interface SaveSummarySnapshot {
  readonly activeProjectId: string | null;
  readonly conqueredCount: number;
  readonly matchesWon: number;
  readonly totalTicksPlayed: number;
}

export interface SaveMetaRecord {
  readonly storageFormat: 1;
  readonly saveId: string;
  readonly displayName: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly schemaVersion: number;
  readonly summary: SaveSummarySnapshot;
}

export interface BackupRecord {
  readonly backupId: string; // e.g. slot_1-20261203T140500Z-match_end
  readonly saveId: string;
  readonly createdAt: string;
  readonly reason: BackupReason;
  readonly revision: number;
}

export interface StoredBackup {
  readonly record: BackupRecord;
  readonly meta: SaveMetaRecord;
  readonly profile: unknown;
}

export const LEGACY_PREFS_KEY = 'frontline_td.prefs.v1';
export const V2_PREFS_KEY = 'frontline_td.v2.prefs';
const V2_SAVES_KEY = 'frontline_td.v2.saves';
export const V2_ACTIVE_SAVE_KEY = 'frontline_td.v2.active_save';
const MAX_BACKUPS_PER_SAVE = 10;
export const SAVE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const SLOT_KEY_RE =
  /^frontline_td\.v2\.save\.([a-z0-9][a-z0-9_-]{0,31})\.(?:meta|profile|backups)$/;
const BACKUP_REASONS: ReadonlySet<string> = new Set<BackupReason>([
  'match_end',
  'campaign_end',
  'pre_migrate',
  'pre_restore',
  'manual',
]);

export const metaKey = (id: string): string => `frontline_td.v2.save.${id}.meta`;
export const profileKey = (id: string): string => `frontline_td.v2.save.${id}.profile`;
export const backupsKey = (id: string): string => `frontline_td.v2.save.${id}.backups`;

export function isValidSaveId(saveId: string): boolean {
  return SAVE_ID_RE.test(saveId);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isBackupReason = (v: unknown): v is BackupReason =>
  typeof v === 'string' && BACKUP_REASONS.has(v);

export const safeGet = (s: Storage, k: string): string | null => {
  try {
    return s.getItem(k);
  } catch {
    return null;
  }
};

export const safeSet = (s: Storage, k: string, v: string): boolean => {
  try {
    s.setItem(k, v);
    return true;
  } catch {
    return false;
  }
};

export const safeRemove = (s: Storage, k: string): void => {
  try {
    s.removeItem(k);
  } catch {
    /* Restricted contexts may block removal. */
  }
};

export const restoreKeyValue = (s: Storage, k: string, prev: string | null): void => {
  if (prev !== null) {
    safeSet(s, k, prev);
  } else {
    safeRemove(s, k);
  }
};

export const safeStringify = (v: unknown): string | null => {
  try {
    const encoded: unknown = JSON.stringify(v);
    return typeof encoded === 'string' ? encoded : null;
  } catch {
    return null;
  }
};

export const safeParse = (raw: string | null): { ok: true; value: unknown } | { ok: false } => {
  if (raw === null) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
};

export function hasFutureStorageFormat(raw: unknown): boolean {
  return isRecord(raw) && isFiniteNum(raw['storageFormat']) && raw['storageFormat'] > 1;
}

export function parseMeta(raw: unknown, expectedSaveId: string): SaveMetaRecord | null {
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

export function synthesizeCorruptedMeta(saveId: string): SaveMetaRecord {
  return {
    storageFormat: 1,
    saveId,
    displayName: saveId,
    revision: 0,
    createdAt: '',
    updatedAt: '',
    schemaVersion: 1,
    summary: {
      activeProjectId: null,
      conqueredCount: 0,
      matchesWon: 0,
      totalTicksPlayed: 0,
    },
  };
}

export function readSaveIndex(store: Storage): string[] {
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

export function discoverSaveIds(store: Storage): string[] {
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

export function writeSaveIndex(store: Storage, ids: readonly string[]): boolean {
  const encoded = safeStringify([...new Set(ids.filter(isValidSaveId))]);
  return encoded !== null && safeSet(store, V2_SAVES_KEY, encoded);
}

export function readStoredBackups(store: Storage, saveId: string): StoredBackup[] {
  const parsed = safeParse(safeGet(store, backupsKey(saveId)));
  if (!parsed.ok || !Array.isArray(parsed.value)) return [];
  const out: StoredBackup[] = [];
  for (const item of parsed.value) {
    if (!isRecord(item) || !isRecord(item['record'])) continue;
    const rec = item['record'];
    const meta = parseMeta(item['meta'], saveId);
    if (
      meta === null ||
      !isRecord(item['profile']) ||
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

export function appendBackup(
  store: Storage,
  saveId: string,
  reason: BackupReason,
  createdAt: string,
  meta: SaveMetaRecord,
  profile: unknown,
): BackupRecord | null {
  if (!isRecord(profile) || safeStringify(profile) === null) return null;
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
