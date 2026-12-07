// Low-level storage-backups codec tests: safeStringify undefined/non-JSON guard,
// .backups key discovery in discoverSaveIds, backup profile validation, and future format detection.
import { describe, expect, it } from 'vitest';
import {
  appendBackup,
  backupsKey,
  discoverSaveIds,
  hasFutureStorageFormat,
  readStoredBackups,
  safeStringify,
  type SaveMetaRecord,
} from './storage-backups';

function makeFakeStorage(initial: Record<string, string> = {}): {
  storage: Storage;
  map: Map<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial));
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear: () => {
      map.clear();
    },
    getItem: (key) => map.get(key) ?? null,
    key: (index) => Array.from(map.keys())[index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
  return { storage, map };
}

function makeMeta(saveId = 'slot_1', revision = 1): SaveMetaRecord {
  return {
    storageFormat: 1,
    saveId,
    displayName: 'Alpha',
    revision,
    createdAt: '2026-12-03T10:00:00Z',
    updatedAt: '2026-12-03T10:00:00Z',
    schemaVersion: 1,
    summary: {
      activeProjectId: null,
      conqueredCount: 0,
      matchesWon: 0,
      totalTicksPlayed: 0,
    },
  };
}

describe('storage-backups helpers', () => {
  it('returns null from safeStringify for undefined, functions, symbols, circular objects, and BigInt', () => {
    expect(safeStringify(undefined)).toBeNull();
    expect(safeStringify(() => 1)).toBeNull();
    expect(safeStringify(Symbol('x'))).toBeNull();
    expect(safeStringify(123n)).toBeNull();

    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(safeStringify(circular)).toBeNull();

    expect(safeStringify(null)).toBe('null');
    expect(safeStringify({ ok: true })).toBe('{"ok":true}');
    expect(safeStringify([1, 'a'])).toBe('[1,"a"]');
  });

  it('discovers saveIds from .meta, .profile, and orphaned .backups keys', () => {
    const { storage } = makeFakeStorage({
      'frontline_td.v2.save.slot_m.meta': '{}',
      'frontline_td.v2.save.slot_p.profile': '{}',
      'frontline_td.v2.save.slot_b.backups': '[]',
      'frontline_td.v2.save.InvalidId.backups': '[]',
      'frontline_td.v2.save.slot_x.other': '{}',
    });

    expect(discoverSaveIds(storage).sort()).toEqual(['slot_b', 'slot_m', 'slot_p']);
  });

  it('filters out backup entries missing profile or with non-object profile, and blocks undefined in appendBackup', () => {
    const { storage, map } = makeFakeStorage();
    const meta = makeMeta('slot_1', 2);

    expect(
      appendBackup(storage, 'slot_1', 'manual', '2026-12-03T10:01:00Z', meta, undefined),
    ).toBeNull();
    expect(
      appendBackup(storage, 'slot_1', 'manual', '2026-12-03T10:01:00Z', meta, null),
    ).toBeNull();
    expect(map.has(backupsKey('slot_1'))).toBe(false);

    const validEntry = {
      record: {
        backupId: 'slot_1-good',
        saveId: 'slot_1',
        createdAt: '2026-12-03T10:01:00Z',
        reason: 'manual',
        revision: 2,
      },
      meta,
      profile: { credits: 42 },
    };
    const missingProfileEntry = {
      record: {
        backupId: 'slot_1-missing',
        saveId: 'slot_1',
        createdAt: '2026-12-03T10:02:00Z',
        reason: 'manual',
        revision: 3,
      },
      meta,
    };
    const nullProfileEntry = {
      record: {
        backupId: 'slot_1-null',
        saveId: 'slot_1',
        createdAt: '2026-12-03T10:03:00Z',
        reason: 'manual',
        revision: 4,
      },
      meta,
      profile: null,
    };
    map.set(
      backupsKey('slot_1'),
      JSON.stringify([missingProfileEntry, nullProfileEntry, validEntry]),
    );

    const stored = readStoredBackups(storage, 'slot_1');
    expect(stored).toHaveLength(1);
    expect(stored[0]?.record.backupId).toBe('slot_1-good');
    expect(stored[0]?.profile).toEqual({ credits: 42 });
  });

  it('identifies future storageFormat > 1 records accurately', () => {
    expect(hasFutureStorageFormat({ storageFormat: 2 })).toBe(true);
    expect(hasFutureStorageFormat({ storageFormat: 99 })).toBe(true);
    expect(hasFutureStorageFormat({ storageFormat: 1 })).toBe(false);
    expect(hasFutureStorageFormat({ storageFormat: 0 })).toBe(false);
    expect(hasFutureStorageFormat({ storageFormat: Number.NaN })).toBe(false);
    expect(hasFutureStorageFormat({ storageFormat: '2' })).toBe(false);
    expect(hasFutureStorageFormat(null)).toBe(false);
    expect(hasFutureStorageFormat([])).toBe(false);
  });
});
