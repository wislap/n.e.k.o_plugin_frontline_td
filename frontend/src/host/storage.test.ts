// SaveStorage contract tests: saveId validation, v1->v2 prefs migration,
// anti-torn-write quota handling, expectedRevision conflicts, downgrade guards,
// renameSave, explicit activeSaveId, corrupted slot detection, ephemeral/noop backends.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLocalSaveStorage,
  createNoopSaveStorage,
  isValidSaveId,
  type BackupReason,
  type BackupRecord,
  type SaveMetaWriteInput,
  type SaveReadResult,
  type SaveSlotInfo,
  type SaveStorage,
  type SaveSummarySnapshot,
  type StorageBootstrap,
} from './storage';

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

function makeMetaInput(displayName = 'Slot 1', schemaVersion = 1): SaveMetaWriteInput {
  const summary: SaveSummarySnapshot = {
    activeProjectId: 'frontline_td:project_red_ridge',
    conqueredCount: 1,
    matchesWon: 2,
    totalTicksPlayed: 4200,
  };
  return {
    displayName,
    schemaVersion,
    summary,
  };
}

function makeClock(startSec = 0): () => string {
  let tick = startSec;
  return () => {
    tick += 1;
    const sec = String(tick % 60).padStart(2, '0');
    const min = String(Math.floor(tick / 60) % 60).padStart(2, '0');
    return `2026-12-03T14:${min}:${sec}Z`;
  };
}

describe('isValidSaveId', () => {
  it('accepts safe lowercase ASCII save IDs and rejects unsafe/invalid ones', () => {
    expect(isValidSaveId('slot_1')).toBe(true);
    expect(isValidSaveId('a')).toBe(true);
    expect(isValidSaveId('campaign-01_alpha')).toBe(true);
    expect(isValidSaveId('a'.repeat(32))).toBe(true);

    expect(isValidSaveId('')).toBe(false);
    expect(isValidSaveId('a'.repeat(33))).toBe(false);
    expect(isValidSaveId('Slot_1')).toBe(false);
    expect(isValidSaveId('-slot')).toBe(false);
    expect(isValidSaveId('_slot')).toBe(false);
    expect(isValidSaveId('../evil')).toBe(false);
    expect(isValidSaveId('slot/1')).toBe(false);
    expect(isValidSaveId('slot 1')).toBe(false);
    expect(isValidSaveId('存档1')).toBe(false);
  });
});

describe('createLocalSaveStorage', () => {
  const originalLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalLocalStorageDesc !== undefined) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDesc);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });

  it('rejects invalid saveIds across all slot operations', async () => {
    const { storage } = makeFakeStorage();
    const saveStorage = createLocalSaveStorage({ storage });

    await expect(saveStorage.readSave('../escape')).rejects.toThrow();
    await expect(saveStorage.writeSave('UpperCase', {}, makeMetaInput())).rejects.toThrow();
    await expect(saveStorage.renameSave('UpperCase', 'Name')).rejects.toThrow();
    await expect(saveStorage.setActiveSave('bad/id')).rejects.toThrow();
    await expect(saveStorage.deleteSave('')).rejects.toThrow();
    await expect(saveStorage.listBackups('bad/id')).rejects.toThrow();
    await expect(saveStorage.createBackup('bad id', 'manual')).rejects.toThrow();
    await expect(saveStorage.restoreBackup('_bad', 'any')).rejects.toThrow();
  });

  it('performs one-time silent migration from frontline_td.prefs.v1 to frontline_td.v2.prefs', async () => {
    const legacy = { schemaVersion: 1, language: 'en', graphics: { info2d: false } };
    const { storage, map } = makeFakeStorage({
      'frontline_td.prefs.v1': JSON.stringify(legacy),
    });
    const saveStorage = createLocalSaveStorage({ storage });

    const boot1 = await saveStorage.bootstrap();
    expect(boot1.backend).toBe('local');
    expect(boot1.prefs).toEqual(legacy);
    expect(map.get('frontline_td.v2.prefs')).toBe(JSON.stringify(legacy));

    // Mutate legacy after migration; subsequent bootstrap must read v2 and never re-migrate.
    const updatedV2 = { schemaVersion: 1, language: 'zh-CN' };
    await saveStorage.writePrefs(updatedV2);
    map.set('frontline_td.prefs.v1', JSON.stringify({ schemaVersion: 1, language: 'en' }));

    const boot2 = await saveStorage.bootstrap();
    expect(boot2.prefs).toEqual(updatedV2);
  });

  it('writes, lists sorted by updatedAt desc, supports explicit activeSaveId, and deletes cleanly', async () => {
    const { storage, map } = makeFakeStorage();
    const saveStorage = createLocalSaveStorage({ storage, now: makeClock() });

    const r1 = await saveStorage.writeSave('slot_1', { credits: 10 }, makeMetaInput('Slot 1'));
    expect(r1).toMatchObject({ ok: true, meta: { revision: 1, storageFormat: 1 } });
    const createdAt1 = r1.ok ? r1.meta.createdAt : '';

    const r2 = await saveStorage.writeSave('slot_2', { credits: 50 }, makeMetaInput('Slot 2'));
    expect(r2).toMatchObject({ ok: true, meta: { revision: 1 } });

    // Update slot_1 again: bumps revision + updatedAt while preserving storage-owned createdAt.
    const r1b = await saveStorage.writeSave('slot_1', { credits: 90 }, makeMetaInput('Slot 1'));
    expect(r1b).toMatchObject({ ok: true, meta: { revision: 2, createdAt: createdAt1 } });

    const saves = await saveStorage.listSaves();
    expect(saves.map((s) => s.meta.saveId)).toEqual(['slot_1', 'slot_2']);
    expect(saves[0]?.meta.createdAt).toBe(createdAt1);
    expect(saves[0]?.meta.revision).toBe(2);

    // Explicit activeSaveId overrides most-recently-updated fallback.
    await saveStorage.setActiveSave('slot_2');
    expect(map.get('frontline_td.v2.active_save')).toBe('slot_2');
    const bootExplicit = await saveStorage.bootstrap();
    expect(bootExplicit.activeSaveId).toBe('slot_2');
    expect(bootExplicit.activeProfile).toEqual({ credits: 50 });

    // Clearing or deleting activeSaveId falls back to most recently updated valid slot.
    await saveStorage.setActiveSave(null);
    const bootFallback = await saveStorage.bootstrap();
    expect(bootFallback.activeSaveId).toBe('slot_1');
    expect(bootFallback.activeMeta?.revision).toBe(2);
    expect(bootFallback.activeProfile).toEqual({ credits: 90 });

    await saveStorage.setActiveSave('slot_1');
    await saveStorage.deleteSave('slot_1');
    expect(map.get('frontline_td.v2.active_save')).toBeUndefined();
    const bootAfterDelete = await saveStorage.bootstrap();
    expect(bootAfterDelete.activeSaveId).toBe('slot_2');
    const deletedRead = await saveStorage.readSave('slot_1');
    expect(deletedRead.exists).toBe(false);
    expect(deletedRead.backups).toEqual([]);
  });

  it('rejects expectedRevision conflicts and schemaVersion downgrades', async () => {
    const { storage } = makeFakeStorage();
    const saveStorage = createLocalSaveStorage({ storage, now: makeClock() });

    const first = await saveStorage.writeSave('slot_1', { v: 1 }, makeMetaInput('Alpha', 2), {
      expectedRevision: 0,
    });
    expect(first.ok).toBe(true);

    // Stale expectedRevision rejected cleanly.
    const conflict = await saveStorage.writeSave('slot_1', { v: 2 }, makeMetaInput('Alpha', 2), {
      expectedRevision: 0,
    });
    expect(conflict).toEqual({ ok: false, reason: 'conflict', currentRevision: 1 });
    expect((await saveStorage.readSave('slot_1')).profile).toEqual({ v: 1 });

    // Downgrade schemaVersion rejected cleanly.
    const downgrade = await saveStorage.writeSave('slot_1', { v: 0 }, makeMetaInput('Alpha', 1));
    expect(downgrade).toEqual({ ok: false, reason: 'downgrade', currentRevision: 1 });
    expect((await saveStorage.readSave('slot_1')).profile).toEqual({ v: 1 });
  });

  it('renames displayName without bumping updatedAt or rewriting profile, preserves schemaVersion > 1, and guards corrupted slots', async () => {
    const { storage, map } = makeFakeStorage();
    const saveStorage = createLocalSaveStorage({ storage, now: makeClock() });

    const created = await saveStorage.writeSave(
      'slot_1',
      { credits: 77 },
      makeMetaInput('Old Name'),
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const profileBefore = map.get('frontline_td.v2.save.slot_1.profile');
    const renamed = await saveStorage.renameSave('slot_1', 'New Name', created.meta.revision);
    expect(renamed.ok).toBe(true);
    if (!renamed.ok) return;
    expect(renamed.meta.displayName).toBe('New Name');
    expect(renamed.meta.updatedAt).toBe(created.meta.updatedAt);
    expect(map.get('frontline_td.v2.save.slot_1.profile')).toBe(profileBefore);

    // Conflict check on renameSave.
    expect(await saveStorage.renameSave('slot_1', 'Stale', created.meta.revision)).toEqual({
      ok: false,
      reason: 'conflict',
      currentRevision: renamed.meta.revision,
    });

    // Higher schemaVersion slots (storageFormat 1) can still be renamed without downgrading or touching profile.
    await saveStorage.writeSave('slot_2', { future: true }, makeMetaInput('Future', 2));
    const futureProfileBefore = map.get('frontline_td.v2.save.slot_2.profile');
    const renamedFuture = await saveStorage.renameSave('slot_2', 'Future Renamed', 1);
    expect(renamedFuture).toMatchObject({
      ok: true,
      meta: { displayName: 'Future Renamed', schemaVersion: 2, revision: 2 },
    });
    expect(map.get('frontline_td.v2.save.slot_2.profile')).toBe(futureProfileBefore);

    // Corrupted slot refused.
    map.set('frontline_td.v2.save.slot_1.profile', '{bad-json');
    expect(await saveStorage.renameSave('slot_1', 'Nope')).toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });

  it('caps backups at 10 per save while preserving at least one pre_migrate backup', async () => {
    const { storage } = makeFakeStorage();
    const saveStorage = createLocalSaveStorage({ storage, now: makeClock() });

    await saveStorage.writeSave('slot_1', { step: 0 }, makeMetaInput('Slot 1'), {
      backupReason: 'pre_migrate',
    });

    for (let i = 1; i <= 12; i++) {
      await saveStorage.writeSave('slot_1', { step: i }, makeMetaInput('Slot 1'), {
        backupReason: 'match_end',
      });
    }

    const backups = await saveStorage.listBackups('slot_1');
    expect(backups).toHaveLength(10);
    expect(backups.some((b) => b.reason === 'pre_migrate')).toBe(true);
    const revisions = backups.map((b) => b.revision);
    expect(revisions).toContain(1);
    expect(revisions).toContain(13);
    expect(revisions).not.toContain(2);
    expect(revisions).not.toContain(3);
    expect(revisions).not.toContain(4);
  });

  it('snapshots pre_restore before restoring, aborts on quota, and detects corrupted slots on bootstrap', async () => {
    const { storage, map } = makeFakeStorage();
    const saveStorage = createLocalSaveStorage({ storage, now: makeClock() });

    await saveStorage.writeSave('slot_1', { gold: 100 }, makeMetaInput('Slot 1'), {
      backupReason: 'manual',
    });
    const backupsV1 = await saveStorage.listBackups('slot_1');
    const v1BackupId = backupsV1[0]?.backupId ?? '';

    await saveStorage.writeSave('slot_1', { gold: 250 }, makeMetaInput('Slot 1'));

    const restored = await saveStorage.restoreBackup('slot_1', v1BackupId);
    expect(restored.corrupted).toBe(false);
    expect(restored.profile).toEqual({ gold: 100 });
    expect(restored.meta?.revision).toBe(3);
    expect(restored.backups.some((b) => b.reason === 'pre_restore' && b.revision === 2)).toBe(true);

    // Corrupt live profile JSON and verify bootstrap + listSaves surface corrupted flag + activeBackups.
    map.set('frontline_td.v2.save.slot_1.profile', '{broken-json');
    const corruptedBoot = await saveStorage.bootstrap();
    expect(corruptedBoot.corruptedSaveIds).toEqual(['slot_1']);
    expect(corruptedBoot.activeSaveId).toBe('slot_1');
    expect(corruptedBoot.activeCorrupted).toBe(true);
    expect(corruptedBoot.activeProfile).toBeNull();
    expect(corruptedBoot.activeBackups.length).toBeGreaterThanOrEqual(2);
    expect(corruptedBoot.saves).toHaveLength(1);
    expect(corruptedBoot.saves[0]?.corrupted).toBe(true);
    expect(corruptedBoot.saves[0]?.backupCount).toBe(corruptedBoot.activeBackups.length);
    const corruptedList = await saveStorage.listSaves();
    expect(corruptedList).toHaveLength(1);
    expect(corruptedList[0]?.corrupted).toBe(true);

    // Restoring while live .profile is corrupt (live .meta intact at rev 3) must NOT regress revision!
    const preRestoreCountOnProfileCorrupt = (await saveStorage.listBackups('slot_1')).filter(
      (b) => b.reason === 'pre_restore',
    ).length;
    const recoveredFromProfileCorrupt = await saveStorage.restoreBackup('slot_1', v1BackupId);
    expect(recoveredFromProfileCorrupt.corrupted).toBe(false);
    expect(recoveredFromProfileCorrupt.meta?.revision).toBe(4);
    expect(
      recoveredFromProfileCorrupt.backups.filter((b) => b.reason === 'pre_restore').length,
    ).toBe(preRestoreCountOnProfileCorrupt);

    // Corrupt meta JSON on slot_1 too: must STILL appear in saves + listSaves with corrupted: true & real backupCount!
    map.set('frontline_td.v2.save.slot_1.meta', '{broken-meta');
    const corruptMetaBoot = await saveStorage.bootstrap();
    expect(corruptMetaBoot.corruptedSaveIds).toEqual(['slot_1']);
    expect(corruptMetaBoot.activeSaveId).toBe('slot_1');
    expect(corruptMetaBoot.activeCorrupted).toBe(true);
    expect(corruptMetaBoot.saves).toHaveLength(1);
    expect(corruptMetaBoot.saves[0]).toMatchObject({
      corrupted: true,
      backupCount: corruptMetaBoot.activeBackups.length,
      meta: { saveId: 'slot_1', displayName: 'slot_1', revision: 0, schemaVersion: 1 },
    });
    const corruptMetaList = await saveStorage.listSaves();
    expect(corruptMetaList).toEqual(corruptMetaBoot.saves);

    // Restoring from backup when live meta is corrupt succeeds without creating a corrupt pre_restore
    // and keeps revision strictly greater than all stored backups.
    const preRestoreCountBefore = (await saveStorage.listBackups('slot_1')).filter(
      (b) => b.reason === 'pre_restore',
    ).length;
    const recovered = await saveStorage.restoreBackup('slot_1', v1BackupId);
    expect(recovered.corrupted).toBe(false);
    expect(recovered.profile).toEqual({ gold: 100 });
    expect(recovered.meta?.revision).toBeGreaterThanOrEqual(3);
    expect(recovered.backups.filter((b) => b.reason === 'pre_restore').length).toBe(
      preRestoreCountBefore,
    );

    await expect(saveStorage.restoreBackup('slot_1', 'missing-backup')).rejects.toThrow();
  });

  it('prevents torn writes and aborts restoreBackup on QuotaExceededError', async () => {
    const { storage, map } = makeFakeStorage();
    let failKeyPrefix: string | null = null;
    const quotaAwareStorage: Storage = {
      get length() {
        return storage.length;
      },
      clear: () => {
        storage.clear();
      },
      getItem: (k) => storage.getItem(k),
      key: (i) => storage.key(i),
      removeItem: (k) => {
        storage.removeItem(k);
      },
      setItem: (k, v) => {
        if (failKeyPrefix !== null && k.includes(failKeyPrefix)) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        storage.setItem(k, v);
      },
    };
    const saveStorage = createLocalSaveStorage({ storage: quotaAwareStorage, now: makeClock() });

    await saveStorage.writeSave('slot_1', { gold: 100 }, makeMetaInput('Slot 1'), {
      backupReason: 'manual',
    });
    const backupId = (await saveStorage.listBackups('slot_1'))[0]?.backupId ?? '';
    await saveStorage.writeSave('slot_1', { gold: 200 }, makeMetaInput('Slot 1'));
    const prevProfileRaw = map.get('frontline_td.v2.save.slot_1.profile');
    const prevMetaRaw = map.get('frontline_td.v2.save.slot_1.meta');

    // Fail on metaKey write: profileKey must be rolled back so meta and profile never tear!
    failKeyPrefix = '.meta';
    const tornPrevented = await saveStorage.writeSave(
      'slot_1',
      { gold: 999 },
      makeMetaInput('Slot 1'),
    );
    expect(tornPrevented).toEqual({ ok: false, reason: 'quota' });
    expect(map.get('frontline_td.v2.save.slot_1.profile')).toBe(prevProfileRaw);
    expect(map.get('frontline_td.v2.save.slot_1.meta')).toBe(prevMetaRaw);

    // Fail on profileKey write immediately.
    failKeyPrefix = '.profile';
    expect(await saveStorage.writeSave('slot_1', { gold: 999 }, makeMetaInput('Slot 1'))).toEqual({
      ok: false,
      reason: 'quota',
    });

    // Fail on backupsKey during restoreBackup: must abort with error: 'quota' without overwriting live save!
    failKeyPrefix = '.backups';
    const abortedRestore = await saveStorage.restoreBackup('slot_1', backupId);
    expect(abortedRestore.error).toBe('quota');
    expect(abortedRestore.profile).toEqual({ gold: 200 });
    expect(abortedRestore.meta?.revision).toBe(2);

    // Fill backups to cap (10), then fail on .profile during restoreBackup:
    // pre_restore prune MUST be rolled back so no older backup is lost and no phantom pre_restore remains!
    failKeyPrefix = null;
    for (let i = 0; i < 9; i += 1) {
      await saveStorage.writeSave('slot_1', { gold: 300 + i }, makeMetaInput('Slot 1'), {
        backupReason: 'match_end',
      });
    }
    const backupsBeforeQuota = await saveStorage.listBackups('slot_1');
    expect(backupsBeforeQuota).toHaveLength(10);
    const backupsRawBeforeQuota = map.get('frontline_td.v2.save.slot_1.backups');

    failKeyPrefix = '.profile';
    const rolledBackRestore = await saveStorage.restoreBackup('slot_1', backupId);
    expect(rolledBackRestore.error).toBe('quota');
    expect(rolledBackRestore.profile).toEqual({ gold: 308 });
    expect(map.get('frontline_td.v2.save.slot_1.backups')).toBe(backupsRawBeforeQuota);
    expect(await saveStorage.listBackups('slot_1')).toEqual(backupsBeforeQuota);
  });

  it('returns ephemeral backend on SecurityError and tolerates corrupt index/prefs', async () => {
    const { storage } = makeFakeStorage({
      'frontline_td.v2.prefs': '{corrupt',
      'frontline_td.v2.saves': '{corrupt-index',
    });
    const corruptStorage = createLocalSaveStorage({ storage });
    const boot = await corruptStorage.bootstrap();
    expect(boot.prefs).toBeNull();
    expect(boot.saves).toEqual([]);
    expect(boot.corruptedSaveIds).toEqual([]);

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Blocked', 'SecurityError');
      },
    });
    const blocked = createLocalSaveStorage();
    await expect(blocked.bootstrap()).resolves.toEqual({
      backend: 'ephemeral',
      prefs: null,
      saves: [],
      activeSaveId: null,
      activeMeta: null,
      activeProfile: null,
      activeCorrupted: false,
      activeBackups: [],
      corruptedSaveIds: [],
    });
    await expect(blocked.writePrefs({ a: 1 })).resolves.toBeUndefined();
    await expect(blocked.writeSave('slot_1', {}, makeMetaInput())).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    await expect(blocked.renameSave('slot_1', 'X')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    await expect(blocked.createBackup('slot_1', 'manual')).resolves.toBeNull();
  });

  it('refuses to overwrite corrupted or future-storageFormat slots even with expectedRevision 0 or omitted', async () => {
    const { storage, map } = makeFakeStorage();
    const saveStorage = createLocalSaveStorage({ storage, now: makeClock() });

    // Corrupted .meta JSON must never fold to prevRev = 0.
    map.set('frontline_td.v2.save.slot_corrupt.meta', '{broken-meta');
    map.set('frontline_td.v2.save.slot_corrupt.profile', '{"gold":500}');
    expect(
      await saveStorage.writeSave('slot_corrupt', { gold: 1 }, makeMetaInput('Overwrite'), {
        expectedRevision: 0,
      }),
    ).toEqual({ ok: false, reason: 'conflict' });
    expect(
      await saveStorage.writeSave('slot_corrupt', { gold: 1 }, makeMetaInput('Overwrite')),
    ).toEqual({ ok: false, reason: 'conflict' });
    expect(map.get('frontline_td.v2.save.slot_corrupt.meta')).toBe('{broken-meta');
    expect(map.get('frontline_td.v2.save.slot_corrupt.profile')).toBe('{"gold":500}');

    // Future storageFormat !== 1 must be refused as downgrade and preserved intact.
    const futureMeta = JSON.stringify({
      storageFormat: 2,
      saveId: 'slot_v2',
      displayName: 'Future Format',
      revision: 7,
      createdAt: '2026-12-03T10:00:00Z',
      updatedAt: '2026-12-03T10:00:00Z',
      schemaVersion: 2,
      summary: { activeProjectId: null, conqueredCount: 0, matchesWon: 0, totalTicksPlayed: 0 },
    });
    map.set('frontline_td.v2.save.slot_v2.meta', futureMeta);
    map.set('frontline_td.v2.save.slot_v2.profile', '{"future":true}');
    expect(
      await saveStorage.writeSave('slot_v2', { gold: 1 }, makeMetaInput('Clobber'), {
        expectedRevision: 0,
      }),
    ).toEqual({ ok: false, reason: 'downgrade' });
    expect(await saveStorage.writeSave('slot_v2', { gold: 1 }, makeMetaInput('Clobber'))).toEqual({
      ok: false,
      reason: 'downgrade',
    });
    expect(map.get('frontline_td.v2.save.slot_v2.meta')).toBe(futureMeta);
    expect(map.get('frontline_td.v2.save.slot_v2.profile')).toBe('{"future":true}');

    // Orphaned .profile without .meta must also refuse silent overwrite.
    map.set('frontline_td.v2.save.slot_orphan_p.profile', '{"gold":777}');
    expect(
      await saveStorage.writeSave('slot_orphan_p', { gold: 1 }, makeMetaInput('Clobber'), {
        expectedRevision: 0,
      }),
    ).toEqual({ ok: false, reason: 'conflict' });
    expect(map.get('frontline_td.v2.save.slot_orphan_p.profile')).toBe('{"gold":777}');
  });

  it('surfaces backupFailed: true when writeSave succeeds but appendBackup hits quota', async () => {
    const { storage, map } = makeFakeStorage();
    let blockBackups = false;
    const quotaStorage: Storage = {
      get length() {
        return storage.length;
      },
      clear: () => {
        storage.clear();
      },
      getItem: (k) => storage.getItem(k),
      key: (i) => storage.key(i),
      removeItem: (k) => {
        storage.removeItem(k);
      },
      setItem: (k, v) => {
        if (blockBackups && k.endsWith('.backups')) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        storage.setItem(k, v);
      },
    };
    const saveStorage = createLocalSaveStorage({ storage: quotaStorage, now: makeClock() });

    blockBackups = true;
    const res = await saveStorage.writeSave('slot_1', { gold: 420 }, makeMetaInput('Slot 1'), {
      expectedRevision: 0,
      backupReason: 'match_end',
    });
    expect(res).toMatchObject({
      ok: true,
      meta: { revision: 1, displayName: 'Slot 1' },
      backupFailed: true,
    });
    // Live save is still committed on disk while backup was not written.
    expect((await saveStorage.readSave('slot_1')).profile).toEqual({ gold: 420 });
    expect(map.get('frontline_td.v2.save.slot_1.backups')).toBeUndefined();
  });

  it('discovers orphaned .backups-only slots for recovery or cleanup and rejects backups missing profile', async () => {
    const { storage, map } = makeFakeStorage();
    const saveStorage = createLocalSaveStorage({ storage, now: makeClock() });

    await saveStorage.writeSave('slot_orphan', { gold: 321 }, makeMetaInput('Orphan'), {
      backupReason: 'manual',
    });
    const backupId = (await saveStorage.listBackups('slot_orphan'))[0]?.backupId ?? '';
    expect(backupId).not.toBe('');

    // Delete .meta, .profile, and saves index, leaving only an orphaned .backups key.
    map.delete('frontline_td.v2.save.slot_orphan.meta');
    map.delete('frontline_td.v2.save.slot_orphan.profile');
    map.delete('frontline_td.v2.saves');

    const listed = await saveStorage.listSaves();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      corrupted: true,
      backupCount: 1,
      meta: { saveId: 'slot_orphan' },
    });
    const boot = await saveStorage.bootstrap();
    expect(boot.corruptedSaveIds).toEqual(['slot_orphan']);
    expect(boot.saves[0]?.backupCount).toBe(1);

    // Can recover directly from the orphaned backup or delete to reclaim storage.
    const restored = await saveStorage.restoreBackup('slot_orphan', backupId);
    expect(restored.corrupted).toBe(false);
    expect(restored.profile).toEqual({ gold: 321 });

    // Inject a malformed backup missing `profile`: must be filtered out and rejected on restoreBackup.
    const goodRaw = map.get('frontline_td.v2.save.slot_orphan.backups');
    const existingArr = JSON.parse(goodRaw ?? '[]') as unknown[];
    const badBackupId = 'slot_orphan-missing-profile';
    existingArr.unshift({
      record: {
        backupId: badBackupId,
        saveId: 'slot_orphan',
        createdAt: '2026-12-03T15:00:00Z',
        reason: 'manual',
        revision: 99,
      },
      meta: restored.meta,
    });
    map.set('frontline_td.v2.save.slot_orphan.backups', JSON.stringify(existingArr));

    const visibleBackups = await saveStorage.listBackups('slot_orphan');
    expect(visibleBackups.some((b) => b.backupId === badBackupId)).toBe(false);
    await expect(saveStorage.restoreBackup('slot_orphan', badBackupId)).rejects.toThrow();
    // Live save remains intact and uncorrupted.
    expect((await saveStorage.readSave('slot_orphan')).profile).toEqual({ gold: 321 });

    await saveStorage.deleteSave('slot_orphan');
    expect(map.get('frontline_td.v2.save.slot_orphan.backups')).toBeUndefined();
    expect(await saveStorage.listSaves()).toEqual([]);
  });
});

describe('createNoopSaveStorage', () => {
  it('returns noop backend with empty state and still validates saveId', async () => {
    const noop: SaveStorage = createNoopSaveStorage();
    const boot: StorageBootstrap = await noop.bootstrap();
    expect(boot).toEqual({
      backend: 'noop',
      prefs: null,
      saves: [] satisfies readonly SaveSlotInfo[],
      activeSaveId: null,
      activeMeta: null,
      activeProfile: null,
      activeCorrupted: false,
      activeBackups: [],
      corruptedSaveIds: [],
    });
    await expect(noop.writePrefs({ a: 1 })).resolves.toBeUndefined();
    await expect(noop.listSaves()).resolves.toEqual([]);
    const emptyRead: SaveReadResult = {
      exists: false,
      meta: null,
      profile: null,
      corrupted: false,
      backups: [] satisfies readonly BackupRecord[],
    };
    await expect(noop.readSave('slot_1')).resolves.toEqual(emptyRead);
    await expect(noop.readSave('../bad')).rejects.toThrow();
    const reason: BackupReason = 'manual';
    await expect(noop.createBackup('slot_1', reason)).resolves.toBeNull();
    await expect(noop.deleteSave('slot_1')).resolves.toBeUndefined();
    await expect(noop.setActiveSave('slot_1')).resolves.toBeUndefined();
    await expect(noop.setActiveSave(null)).resolves.toBeUndefined();
    await expect(noop.renameSave('slot_1', 'X')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    await expect(noop.listBackups('slot_1')).resolves.toEqual([]);
    await expect(noop.restoreBackup('slot_1', 'b1')).resolves.toEqual(emptyRead);
    const written = await noop.writeSave('slot_1', {}, makeMetaInput('Slot 1'), {
      expectedRevision: 1,
    });
    expect(written).toMatchObject({
      ok: true,
      meta: { saveId: 'slot_1', displayName: 'Slot 1', revision: 2 },
    });
  });
});
