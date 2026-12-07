// Focused concurrency & failure-recovery regression tests for hub-save-controller:
// queued write-conflict invalidation, rollbackProfile precedence, stale .catch guard,
// backupFailed quota surfacing, and deleteSave fallback load failure activeSaveId clearing.
import { describe, expect, it, vi } from 'vitest';
import { loadContent } from '../content/index';
import { loadMetaCatalog } from '../content/meta';
import { contentId } from '../core/index';
import { createLocalSaveStorage, type SaveSlotInfo, type SaveStorage } from '../host/storage';
import {
  abandonCampaign,
  buildSaveSummary,
  equipDoctrine,
  type PlayerProfileV1,
} from '../meta/index';
import { createDefaultSaveSlot, createHubSaveController } from './hub-save-controller';
import type { HubSlotState, LoadedSaveSlot } from './hub-view-model';

const simDb = loadContent();
const metaCatalog = loadMetaCatalog(simDb);
const DOC_HEAVY = contentId('frontline_td:doctrine_heavy_hub');
const DOC_FORTIFIED = contentId('frontline_td:doctrine_fortified_line');
const DOC_SKY = contentId('frontline_td:doctrine_sky_shield');

function makeMemStorage(): { storage: Storage; map: Map<string, string> } {
  const map = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return map.size;
    },
    clear: () => {
      map.clear();
    },
    getItem: (k) => map.get(k) ?? null,
    key: (i) => Array.from(map.keys())[i] ?? null,
    removeItem: (k) => {
      map.delete(k);
    },
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
  return { storage, map };
}

function makeGate() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<undefined>((res, rej) => {
    resolve = () => {
      res(undefined);
    };
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function setupController(customStorage?: SaveStorage) {
  const mem = makeMemStorage();
  let clock = 0;
  const now = () => `2026-12-07T10:00:${String(++clock).padStart(2, '0')}Z`;
  const storage = customStorage ?? createLocalSaveStorage({ storage: mem.storage, now });

  const created = await createDefaultSaveSlot(storage, metaCatalog, 'slot_1', 'Alpha', now());
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error('failed to create initial slot');

  let state: HubSlotState = {
    activeSaveId: created.slot.saveId,
    saves: created.saves,
    corruptedSaveIds: [],
    backupsBySaveId: { slot_1: [] },
    profile: created.slot.profile,
    readOnlyReason: null,
    needsPreMigrateBackup: false,
    storageError: null,
  };

  const controller = createHubSaveController(
    { storage, simDb, metaCatalog, captureMode: false, now },
    {
      getHub: () => state,
      commitSlot: (slot: LoadedSaveSlot, saves: readonly SaveSlotInfo[]) => {
        state = {
          activeSaveId: slot.saveId,
          saves,
          corruptedSaveIds: saves.filter((s) => s.corrupted).map((s) => s.meta.saveId),
          backupsBySaveId: { ...state.backupsBySaveId, [slot.saveId]: slot.backups },
          profile: slot.profile,
          readOnlyReason: slot.readOnlyReason,
          incompatibleSaveWarning: slot.warning,
          needsPreMigrateBackup: slot.needsPreMigrateBackup,
          storageError: null,
        };
      },
      updateHub: (fn) => {
        state = fn(state);
      },
      defaultSlotName: () => 'Slot 1',
    },
  );

  return {
    mem,
    storage,
    controller,
    getState: () => state,
    setState: (next: HubSlotState) => {
      state = next;
    },
  };
}

describe('hub-save-controller race & failure guards', () => {
  it('invalidates queued pendingPersist when an in-flight write hits revision conflict so other-tab data is never overwritten', async () => {
    const { storage, controller, getState, setState } = await setupController();
    const initialProfile = getState().profile;

    // Another tab writes revision 2 directly to storage while this tab holds rev 1.
    const remoteProfile = equipDoctrine(initialProfile, metaCatalog, DOC_FORTIFIED);
    const remoteWrite = await storage.writeSave(
      'slot_1',
      remoteProfile,
      {
        displayName: 'Alpha',
        schemaVersion: 1,
        summary: buildSaveSummary(remoteProfile),
      },
      { expectedRevision: 1 },
    );
    expect(remoteWrite.ok).toBe(true);

    // Pause edit 1's writeSave mid-flight so edit 2 queues behind it as a separate pendingPersist.
    const realWriteSave = storage.writeSave.bind(storage);
    const firstWriteStarted = makeGate();
    const releaseFirstWrite = makeGate();
    let writeCount = 0;
    const writeSpy = vi.spyOn(storage, 'writeSave').mockImplementation(async (...args) => {
      writeCount += 1;
      if (writeCount === 1) {
        firstWriteStarted.resolve();
        await releaseFirstWrite.promise;
      }
      return realWriteSave(...args);
    });

    const edit1 = equipDoctrine(initialProfile, metaCatalog, DOC_HEAVY);
    setState({ ...getState(), profile: edit1 });
    const p1 = controller.persistProfile(edit1, { rollbackProfile: initialProfile });

    // Wait until edit 1 is actively inside writeSave (pendingPersist has been cleared to null).
    await firstWriteStarted.promise;

    // Queue edit 2 while edit 1 is still in flight; edit 2 is derived from uncommitted edit1.
    const edit2 = abandonCampaign(edit1);
    setState({ ...getState(), profile: edit2 });
    const p2 = controller.persistProfile(edit2, { rollbackProfile: edit1 });

    // Release edit 1 -> hits conflict against remote rev 2, triggers resyncAfterWriteFailure.
    releaseFirstWrite.resolve();
    const [err1, err2] = await Promise.all([p1, p2]);

    expect(err1).toBe('hub.save.error_conflict');
    expect(err2).toBe('hub.save.error_conflict');
    // Edit 2 must NEVER invoke writeSave with the newly synced rev 2!
    expect(writeSpy).toHaveBeenCalledTimes(1);

    // Memory state and disk state both match remoteProfile (no split-brain, no overwrite).
    const onDisk = await storage.readSave('slot_1');
    expect(onDisk.meta?.revision).toBe(2);
    expect((onDisk.profile as PlayerProfileV1).permanent.equippedDoctrines).toEqual(
      remoteProfile.permanent.equippedDoctrines,
    );
    expect((onDisk.profile as PlayerProfileV1).activeCampaign).not.toBeNull();
    expect(getState().profile.permanent.equippedDoctrines).toEqual(
      remoteProfile.permanent.equippedDoctrines,
    );
    expect(getState().profile.activeCampaign).not.toBeNull();
    expect(getState().storageError).toBe('hub.save.error_conflict');

    // A fresh edit AFTER resync captures the new slotEpoch and commits cleanly as rev 3.
    writeSpy.mockRestore();
    const edit3 = equipDoctrine(getState().profile, metaCatalog, DOC_HEAVY);
    setState({ ...getState(), profile: edit3 });
    expect(await controller.persistProfile(edit3)).toBeNull();
    expect((await storage.readSave('slot_1')).meta?.revision).toBe(3);
  });

  it('prefers lastCommittedProfileBySaveId over uncommitted opts.rollbackProfile when resync cannot read disk', async () => {
    const { storage, controller, getState, setState } = await setupController();

    // Commit a known baseline profile P1 so lastCommittedProfileBySaveId holds P1.
    const committedP1 = equipDoctrine(getState().profile, metaCatalog, DOC_HEAVY);
    setState({ ...getState(), profile: committedP1 });
    expect(await controller.persistProfile(committedP1)).toBeNull();

    // Caller passes an uncommitted intermediate profile as opts.rollbackProfile,
    // and both writeSave and resync readSave fail to provide disk state.
    const uncommittedIntermediate = abandonCampaign(committedP1);
    const optimisticP2 = equipDoctrine(uncommittedIntermediate, metaCatalog, DOC_FORTIFIED);
    setState({ ...getState(), profile: optimisticP2 });

    vi.spyOn(storage, 'writeSave').mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    vi.spyOn(storage, 'readSave').mockResolvedValueOnce({
      exists: false,
      meta: null,
      profile: null,
      corrupted: false,
      backups: [],
      error: 'unavailable',
    });

    const err = await controller.persistProfile(optimisticP2, {
      rollbackProfile: uncommittedIntermediate,
    });
    expect(err).toBe('hub.save.error_unavailable');
    // Must roll back to lastCommittedProfileBySaveId (committedP1 with activeCampaign intact),
    // NOT uncommittedIntermediate!
    expect(getState().profile).toEqual(committedP1);
    expect(getState().profile.activeCampaign).not.toBeNull();
  });

  it('guards .catch against stale entries so rejected writes never pollute a newly switched slot', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { storage, controller, getState, setState } = await setupController();
    expect(await controller.createSave('Bravo')).toBeNull();
    expect(getState().activeSaveId).toBe('slot_2');

    const writeStarted = makeGate();
    const failWrite = makeGate();
    vi.spyOn(storage, 'writeSave').mockImplementationOnce(async () => {
      writeStarted.resolve();
      await failWrite.promise;
      throw new Error('unreachable');
    });

    const edit = equipDoctrine(getState().profile, metaCatalog, DOC_SKY);
    setState({ ...getState(), profile: edit });
    const pendingErr = controller.persistProfile(edit);

    await writeStarted.promise;
    // Switch away to slot_1 while slot_2's writeSave is still in flight.
    const switchPromise = controller.switchSave('slot_1');
    // Now reject slot_2's in-flight writeSave.
    failWrite.reject(new Error('boom-stale-write'));

    const [persistErr, switchErr] = await Promise.all([pendingErr, switchPromise]);
    errorSpy.mockRestore();
    expect(persistErr).toBeNull();
    expect(switchErr).toBeNull();
    expect(getState().activeSaveId).toBe('slot_1');
    expect(getState().storageError).toBeNull();
  });

  it('surfaces hub.save.error_quota when writeSave succeeds with backupFailed: true while keeping revision synced', async () => {
    const { storage, controller, getState, setState } = await setupController();
    const nextProfile = equipDoctrine(getState().profile, metaCatalog, DOC_HEAVY);
    setState({ ...getState(), profile: nextProfile });

    const realWriteSave = storage.writeSave.bind(storage);
    vi.spyOn(storage, 'writeSave').mockImplementationOnce(async (...args) => {
      const res = await realWriteSave(...args);
      return res.ok ? { ...res, backupFailed: true } : res;
    });

    const err = await controller.persistProfile(nextProfile, { backupReason: 'match_end' });
    expect(err).toBe('hub.save.error_quota');
    expect(getState().storageError).toBe('hub.save.error_quota');

    // Revision was still synced to 2, so the next write succeeds cleanly.
    const next2 = equipDoctrine(getState().profile, metaCatalog, DOC_FORTIFIED);
    setState({ ...getState(), profile: next2 });
    expect(await controller.persistProfile(next2)).toBeNull();
    expect(getState().storageError).toBeNull();
    expect((await storage.readSave('slot_1')).meta?.revision).toBe(3);
  });

  it('clears activeSaveId when deleteSave removes the active slot and fallback loadAndApply fails, preventing resurrection', async () => {
    const { storage, controller, getState, setState } = await setupController();
    expect(await controller.createSave('Bravo')).toBeNull();
    expect(getState().activeSaveId).toBe('slot_2');

    // Simulate fallback slot_1 vanishing / failing to read right after slot_2 is deleted.
    vi.spyOn(storage, 'readSave').mockResolvedValueOnce({
      exists: false,
      meta: null,
      profile: null,
      corrupted: false,
      backups: [],
    });

    const deleteErr = await controller.deleteSave('slot_2');
    expect(deleteErr).toBe('hub.save.error_unavailable');
    expect(getState().activeSaveId).toBeNull();
    expect(getState().storageError).toBe('hub.save.error_unavailable');

    // Subsequent edits must NOT resurrect the deleted slot_2.
    const writeSpy = vi.spyOn(storage, 'writeSave');
    const edit = equipDoctrine(getState().profile, metaCatalog, DOC_HEAVY);
    setState({ ...getState(), profile: edit });
    expect(await controller.persistProfile(edit)).toBeNull();
    expect(writeSpy).not.toHaveBeenCalled();
    expect((await storage.readSave('slot_2')).exists).toBe(false);
  });

  it('reloads active slot profile and invalidates queued persist when renameSave hits conflict', async () => {
    const { storage, controller, getState, setState } = await setupController();
    const tabBProfile = equipDoctrine(getState().profile, metaCatalog, DOC_HEAVY);
    const tabBWrite = await storage.writeSave(
      'slot_1',
      tabBProfile,
      {
        displayName: 'Alpha',
        schemaVersion: 1,
        summary: buildSaveSummary(tabBProfile),
      },
      { expectedRevision: 1 },
    );
    expect(tabBWrite.ok).toBe(true);

    // Trigger renameSave first so renameSave hits conflict against Tab B's rev 2,
    // while queuing a stale persistProfile behind it in the controller queue.
    const renamePromise = controller.renameSave('slot_1', 'Conflict Name');
    const tabAEdit = equipDoctrine(getState().profile, metaCatalog, DOC_SKY);
    setState({ ...getState(), profile: tabAEdit });
    const queuedPersist = controller.persistProfile(tabAEdit);

    expect(await renamePromise).toBe('hub.save.error_conflict');
    expect(await queuedPersist).toBe('hub.save.error_conflict');

    // Tab A must reload Tab B's profile instead of writing stale DOC_SKY over rev 2.
    expect(getState().profile.permanent.equippedDoctrines).toContain(DOC_HEAVY);
    expect(getState().profile.permanent.equippedDoctrines).not.toContain(DOC_SKY);
    const onDisk = await storage.readSave('slot_1');
    expect(onDisk.meta?.revision).toBe(2);
    expect((onDisk.profile as PlayerProfileV1).permanent.equippedDoctrines).toContain(DOC_HEAVY);

    // Subsequent edit on Tab A merges cleanly onto Tab B's rev 2 profile -> rev 3.
    const nextEdit = equipDoctrine(getState().profile, metaCatalog, DOC_FORTIFIED);
    setState({ ...getState(), profile: nextEdit });
    expect(await controller.persistProfile(nextEdit)).toBeNull();
    const afterNext = await storage.readSave('slot_1');
    expect(afterNext.meta?.revision).toBe(3);
    expect((afterNext.profile as PlayerProfileV1).permanent.equippedDoctrines).toContain(DOC_HEAVY);
    expect((afterNext.profile as PlayerProfileV1).permanent.equippedDoctrines).toContain(
      DOC_FORTIFIED,
    );
  });
});
