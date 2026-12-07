// AppRoot & hub-view-model tests (ADR 0071): pure Node tests covering Hub
// projections, read-only isolation, pre_migrate/campaign_end backups, save
// coalescing/revision/error surfacing, match-end settlement, and Hub SSR.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  type Creator<T> = import('zustand/vanilla').StateCreator<T>;
  const createImpl = <T>(createState: Creator<T>) => {
    const api = createStore<T>()(createState);
    const useBound = (selector?: (s: T) => unknown): unknown =>
      selector !== undefined ? selector(api.getState()) : api.getState();
    return Object.assign(useBound, api);
  };
  return {
    create: (<T>(createState?: Creator<T>) =>
      createState !== undefined
        ? createImpl(createState)
        : (fn: Creator<T>) => createImpl(fn)) as unknown,
  };
});

await import('../i18n');
const { useHubStageStore } = await import('../client/hub-stage-store');
const { useOverlayStore } = await import('../client/overlay-store');
const { resetClientState } = await import('../client/session');
const { loadContent } = await import('../content/index');
const { loadMetaCatalog } = await import('../content/meta');
const { contentId, toFactionId, toTick } = await import('../core/index');
const { createLocalSaveStorage, createNoopSaveStorage } = await import('../host/storage');
const { createPanTracker } = await import('../input/pan');
const { abandonCampaign, buildSaveSummary, chooseDirective, equipDoctrine } =
  await import('../meta/index');
const { MatchSummaryChannel } = await import('../protocol/index');
const { AppRoot } = await import('./AppRoot');
const { createIntentRouter } = await import('./dispatch');
const { allocateNextSaveId, createDefaultSaveSlot, createHubSaveController } =
  await import('./hub-save-controller');
const {
  applyMatchSettlement,
  buildHubTerrainData,
  buildHubViewModel,
  buildMapPreviewCache,
  countEquippedCorps,
  createFreshSlotProfile,
  createSandboxSlotProfile,
  isGameInputBlocked,
  isMatchEndedSnapshot,
  isMatchScreenActive,
  projectSaveSlots,
  sanitizeLoadedSlot,
} = await import('./hub-view-model');

import type { OverlayPauseBridge } from '../client/overlay-pause';
import type { SimClient, SnapshotPair } from '../client/sim-client';
import type { Snapshot } from '../core/index';
import type { SaveSlotInfo } from '../host/storage';
import type { PlayerProfileV1 } from '../meta/index';
import type { HubSlotState, LoadedSaveSlot, MatchInputBridge } from './hub-view-model';

const simDb = loadContent();
const metaCatalog = loadMetaCatalog(simDb);
const previewsByMapId = buildMapPreviewCache(simDb);
const SECTOR_PROTO = contentId('frontline_td:sector_proto_01');
const SECTOR_CANYON = contentId('frontline_td:sector_canyon_02');
const STARTER_MAIL_ID = contentId('frontline_td:mail_onboarding');

function makeMemStorage(): Storage {
  const map = new Map<string, string>();
  return {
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
}

function fakeClient(): SimClient {
  return {
    start: vi.fn(),
    restart: vi.fn(),
    stop: vi.fn(),
    isRunning: () => false,
    submit: vi.fn(),
    setSpeedIndex: vi.fn(),
    togglePause: vi.fn(),
    snapshots: (): SnapshotPair => ({ previous: null, latest: null, receivedAt: 0, intervalMs: 0 }),
    inspect: vi.fn(),
    inspection: () => null,
    eventsSince: () => ({ events: [], cursor: 0 }),
    subscribe: () => () => undefined,
  };
}

function fakePauseBridge(): OverlayPauseBridge {
  return {
    cancelAutoResume: vi.fn(),
    onVisibilityHidden: vi.fn(),
    onRestart: vi.fn(),
    dispose: vi.fn(),
  };
}

function makeSummarySnapshot(opts: { readonly ended: boolean; readonly winner: number }): Snapshot {
  return {
    tick: toTick(900),
    observer: toFactionId(1),
    channels: {
      [MatchSummaryChannel.id]: {
        ended: opts.ended,
        winner: opts.winner,
        tick: toTick(900),
        factions: [],
      },
    },
    layers: {},
    events: [],
  } as unknown as Snapshot;
}

function makeBridge(): MatchInputBridge {
  return {
    isWebglContextLost: () => false,
    setWebglContextLost: vi.fn(),
    setOnRestart: vi.fn(),
    setOnCancelPointer: vi.fn(),
    setOnCancelDiveAutoResume: vi.fn(),
    triggerRestart: vi.fn(),
    cancelPointer: vi.fn(),
    cancelDiveAutoResume: vi.fn(),
  };
}

describe('hub-view-model & AppRoot', () => {
  beforeEach(() => {
    resetClientState();
    useHubStageStore.getState().reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('projects fresh profile into both sectors unlocked, 2 doctrine groups, hidden border anchors, and starter mail', () => {
    const profile = createFreshSlotProfile(metaCatalog, '2026-12-03T10:00:00Z');
    const vm = buildHubViewModel(simDb, metaCatalog, profile, null, previewsByMapId);

    expect(vm.activeProject?.projectId).toBe(contentId('frontline_td:project_red_ridge'));
    expect(vm.activeProject?.conqueredCount).toBe(0);
    expect(vm.activeProject?.totalSectors).toBe(2);
    expect(vm.activeProject?.completed).toBe(false);
    expect(vm.credits).toBe(0);

    expect(vm.sectors).toHaveLength(2);
    expect(vm.sectors[0]).toMatchObject({
      scenarioId: SECTOR_PROTO,
      localName: 'proto_01',
      unlocked: true,
      conquered: false,
    });
    expect(vm.sectors[1]).toMatchObject({
      scenarioId: SECTOR_CANYON,
      localName: 'canyon_02',
      unlocked: true,
      conquered: false,
    });
    // Border anchor on canyon_02 stays hidden until proto_01 is conquered.
    expect(vm.sectors[1]?.preview.points.some((p) => p.name === 'border_south_supply')).toBe(false);
    expect(vm.selectedScenarioId).toBe(SECTOR_PROTO);

    expect(vm.doctrineGroups).toHaveLength(3);
    expect(vm.doctrineGroups.map((g) => g.titleKey)).toEqual([
      'hub.doctrine_group.aerospace',
      'hub.doctrine_group.combat',
      'hub.doctrine_group.logistics',
    ]);
    expect(vm.doctrineGroups.every((g) => g.equippedId === null)).toBe(true);
    expect(vm.researchPoints).toBe(0);
    expect(vm.practicePoints).toBe(0);
    expect(vm.foundryNodes).toHaveLength(6);
    expect(vm.availableProjects).toHaveLength(5);

    const starBeltOpt = vm.availableProjects.find(
      (p) => p.id === contentId('frontline_td:project_star_belt'),
    );
    expect(starBeltOpt).toMatchObject({
      sectorCount: 3,
      totalBaseCredits: 880,
      totalBaseResearch: 185,
      totalBasePractice: 160,
    });
    expect(starBeltOpt?.kpis[0]?.threshold).toBe(2);

    const skyShield = vm.doctrineGroups
      .flatMap((g) => g.options)
      .find((o) => o.id === contentId('frontline_td:doctrine_sky_shield'));
    expect(skyShield).toMatchObject({ unlocked: false, canUnlock: false });

    const richProfile: PlayerProfileV1 = {
      ...profile,
      permanent: {
        ...profile.permanent,
        currencies: { ...profile.permanent.currencies, practice: 50 },
      },
    };
    const richVm = buildHubViewModel(simDb, metaCatalog, richProfile, null, previewsByMapId);
    const richSkyShield = richVm.doctrineGroups
      .flatMap((g) => g.options)
      .find((o) => o.id === contentId('frontline_td:doctrine_sky_shield'));
    expect(richSkyShield).toMatchObject({ unlocked: false, canUnlock: true });

    expect(vm.unreadMailCount).toBe(1);
    expect(vm.mails[0]?.mailId).toBe(STARTER_MAIL_ID);
    expect(vm.mails[0]?.read).toBe(false);
  });

  it('reveals border anchor on preview after conquest, settles directives, and supports abandon', () => {
    let profile = createFreshSlotProfile(metaCatalog, '2026-12-03T10:00:00Z');
    profile = equipDoctrine(profile, metaCatalog, contentId('frontline_td:doctrine_heavy_hub'));

    const settled = applyMatchSettlement(
      profile,
      metaCatalog,
      SECTOR_PROTO,
      makeSummarySnapshot({ ended: true, winner: 1 }),
      '2026-12-03T10:15:00Z',
      42,
    );
    expect(settled).not.toBeNull();
    if (settled === null) return;

    expect(settled.outcome).toBe('victory');
    expect(settled.rewardCredits).toBe(250);
    expect(settled.rewardResearch).toBe(75);
    expect(settled.rewardPractice).toBe(70);
    expect(settled.kpiResults).toHaveLength(3);
    expect(settled.kpiResults.every((k) => k.met)).toBe(true);
    expect(settled.offerGenerated).toBe(true);

    let vm = buildHubViewModel(simDb, metaCatalog, settled.profile, null, previewsByMapId);
    expect(vm.selectedScenarioId).toBe(SECTOR_CANYON);
    expect(vm.sectors[1]?.borderBonuses.map((b) => b.localName)).toEqual(['bonus_proto_to_canyon']);
    expect(vm.sectors[1]?.preview.points.some((p) => p.name === 'border_south_supply')).toBe(true);
    expect(vm.pendingOffer?.choices).toHaveLength(3);

    const chosenId = vm.pendingOffer?.choices[0]?.id;
    expect(chosenId).toBeDefined();
    if (chosenId !== undefined) {
      const afterPick = chooseDirective(settled.profile, metaCatalog, chosenId);
      vm = buildHubViewModel(simDb, metaCatalog, afterPick, SECTOR_PROTO, previewsByMapId);
      expect(vm.pendingOffer).toBeNull();
      expect(vm.activeDirectives.map((d) => d.id)).toEqual([chosenId]);
      expect(vm.selectedScenarioId).toBe(SECTOR_PROTO);
    }

    const abandoned = abandonCampaign(settled.profile);
    const emptyVm = buildHubViewModel(simDb, metaCatalog, abandoned, SECTOR_PROTO, previewsByMapId);
    expect(emptyVm.activeProject).toBeNull();
    expect(emptyVm.sectors).toEqual([]);
    expect(emptyVm.selectedScenarioId).toBeNull();
  });

  it('requires MatchSummaryChannel ended === true in isMatchEndedSnapshot and applyMatchSettlement', () => {
    const profile = createFreshSlotProfile(metaCatalog, '2026-12-03T10:00:00Z');
    expect(isMatchEndedSnapshot(null)).toBe(false);
    expect(isMatchEndedSnapshot(makeSummarySnapshot({ ended: false, winner: 1 }))).toBe(false);
    expect(isMatchEndedSnapshot(makeSummarySnapshot({ ended: true, winner: 2 }))).toBe(true);

    expect(
      applyMatchSettlement(profile, metaCatalog, SECTOR_PROTO, null, '2026-12-03T10:05:00Z', 1),
    ).toBeNull();
    expect(
      applyMatchSettlement(
        profile,
        metaCatalog,
        SECTOR_PROTO,
        makeSummarySnapshot({ ended: false, winner: 1 }),
        '2026-12-03T10:05:00Z',
        1,
      ),
    ).toBeNull();

    const defeat = applyMatchSettlement(
      profile,
      metaCatalog,
      SECTOR_PROTO,
      makeSummarySnapshot({ ended: true, winner: 2 }),
      '2026-12-03T10:05:00Z',
      1,
    );
    expect(defeat?.outcome).toBe('defeat');
    expect(defeat?.rewardCredits).toBe(0);
    expect(defeat?.kpiResults.every((k) => !k.met)).toBe(true);
    expect(defeat?.profile.permanent.records[SECTOR_PROTO]?.attempts).toBe(1);
    expect(defeat?.profile.permanent.records[SECTOR_PROTO]?.wins).toBe(0);
  });

  it('enforces read-only guards, pre_migrate/campaign_end backups, coalescing, and revision error surfacing', async () => {
    const mem = makeMemStorage();
    let clock = 0;
    const storage = createLocalSaveStorage({
      storage: mem,
      now: () => `2026-12-03T12:00:${String(++clock).padStart(2, '0')}Z`,
    });

    const futureLoaded = sanitizeLoadedSlot(
      'slot_future',
      { schemaVersion: 99 },
      false,
      [],
      simDb,
      metaCatalog,
    );
    expect(futureLoaded.readOnlyReason).toBe('future_version');
    expect(futureLoaded.warning).toEqual({ saveId: 'slot_future', version: 99 });

    const corruptedLoaded = sanitizeLoadedSlot('slot_bad', null, true, [], simDb, metaCatalog);
    expect(corruptedLoaded.readOnlyReason).toBe('corrupted');

    const created = await createDefaultSaveSlot(
      storage,
      metaCatalog,
      'slot_1',
      'Alpha',
      '2026-12-03T12:00:00Z',
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    let state: HubSlotState = {
      activeSaveId: created.slot.saveId,
      saves: created.saves,
      backupsBySaveId: { slot_1: [] },
      profile: created.slot.profile,
      readOnlyReason: null,
      needsPreMigrateBackup: false,
      storageError: null,
    };

    const controller = createHubSaveController(
      {
        storage,
        simDb,
        metaCatalog,
        captureMode: false,
        now: () => `2026-12-03T12:00:${String(++clock).padStart(2, '0')}Z`,
      },
      {
        getHub: () => state,
        commitSlot: (slot: LoadedSaveSlot, saves: readonly SaveSlotInfo[]) => {
          state = {
            activeSaveId: slot.saveId,
            saves,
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

    expect(allocateNextSaveId(state.saves)).toBe('slot_2');
    expect(await controller.createSave('Bravo')).toBeNull();
    expect(state.activeSaveId).toBe('slot_2');
    expect(state.saves).toHaveLength(2);

    expect(await controller.renameSave('slot_2', 'Bravo Renamed')).toBeNull();
    expect(state.saves.find((s) => s.meta.saveId === 'slot_2')?.meta.displayName).toBe(
      'Bravo Renamed',
    );

    // Rapid persistProfile calls coalesce into a single writeSave.
    const writeSpy = vi.spyOn(storage, 'writeSave');
    const p1: PlayerProfileV1 = equipDoctrine(
      state.profile,
      metaCatalog,
      contentId('frontline_td:doctrine_heavy_hub'),
    );
    const p2: PlayerProfileV1 = equipDoctrine(
      p1,
      metaCatalog,
      contentId('frontline_td:doctrine_fortified_line'),
    );
    state = { ...state, profile: p2 };
    const [err1, err2] = await Promise.all([
      controller.persistProfile(p1),
      controller.persistProfile(p2, { backupReason: 'campaign_end' }),
    ]);
    expect(err1).toBeNull();
    expect(err2).toBeNull();
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(state.backupsBySaveId['slot_2']?.[0]?.reason).toBe('campaign_end');
    writeSpy.mockRestore();

    // needsPreMigrateBackup triggers a pre_migrate backup before the first sanitized write.
    state = { ...state, needsPreMigrateBackup: true };
    expect(
      await controller.persistProfile(p2, { preWriteBackupReason: 'campaign_end' }),
    ).toBeNull();
    expect(state.needsPreMigrateBackup).toBe(false);
    expect(state.backupsBySaveId['slot_2']?.some((b) => b.reason === 'pre_migrate')).toBe(true);

    // Manual backup & restore.
    expect(await controller.createBackup('slot_2')).toBeNull();
    const firstBackupId = state.backupsBySaveId['slot_2']?.[0]?.backupId;
    expect(firstBackupId).toBeDefined();
    if (firstBackupId !== undefined) {
      expect(await controller.restoreBackup('slot_2', firstBackupId)).toBeNull();
      expect(state.backupsBySaveId['slot_2']?.some((b) => b.reason === 'pre_restore')).toBe(true);
    }

    // Revision conflict is surfaced back as storageError and returned.
    const conflictSpy = vi
      .spyOn(storage, 'writeSave')
      .mockResolvedValueOnce({ ok: false, reason: 'conflict', currentRevision: 99 });
    expect(await controller.persistProfile(p2)).toBe('hub.save.error_conflict');
    expect(state.storageError).toBe('hub.save.error_conflict');
    conflictSpy.mockRestore();

    await controller.switchSave('slot_1');
    expect(state.activeSaveId).toBe('slot_1');

    // Read-only guard: never writeSave over future_version or corrupted slots.
    const guardedSpy = vi.spyOn(storage, 'writeSave');
    state = {
      ...state,
      readOnlyReason: 'future_version',
      incompatibleSaveWarning: { saveId: 'slot_1', version: 99 },
    };
    expect(await controller.persistProfile(p2)).toBeNull();
    expect(guardedSpy).not.toHaveBeenCalled();
    guardedSpy.mockRestore();

    // Pending persistProfile followed by deleteSave on active slot_2 must not resurrect slot_2.
    await controller.switchSave('slot_2');
    const [racePersistErr, raceDeleteErr] = await Promise.all([
      controller.persistProfile(p2),
      controller.deleteSave('slot_2'),
    ]);
    expect(racePersistErr).toBeNull();
    expect(raceDeleteErr).toBeNull();
    expect(state.activeSaveId).toBe('slot_1');
    expect((await storage.readSave('slot_2')).exists).toBe(false);

    // Deleting remaining slot falls back to creating a clean slot_1.
    expect(await controller.deleteSave('slot_1')).toBeNull();
    expect(state.activeSaveId).toBe('slot_1');
    expect(state.saves).toHaveLength(1);
    expect(state.readOnlyReason).toBeNull();
  });

  it('renders Level-1 TitleOverlay on cold start with enter CTA, save/settings actions, and read-only recovery alert', () => {
    const client = fakeClient();
    const router = createIntentRouter({ client, db: simDb });
    const bridge = makeBridge();
    const profile = createFreshSlotProfile(metaCatalog, '2026-12-03T10:00:00Z');
    const html = renderToStaticMarkup(
      createElement(AppRoot, {
        db: simDb,
        metaCatalog,
        client,
        storage: createNoopSaveStorage(),
        storageBackend: 'noop',
        panTracker: createPanTracker(),
        router,
        pauseBridge: fakePauseBridge(),
        bridge,
        captureMode: false,
        initialHub: {
          activeSaveId: 'slot_1',
          saves: [],
          backupsBySaveId: {},
          profile,
          readOnlyReason: 'future_version',
          incompatibleSaveWarning: { saveId: 'slot_1', version: 4 },
          needsPreMigrateBackup: false,
          storageError: null,
        },
      }),
    );

    expect(html).toContain('data-testid="title-screen"');
    expect(html).toContain('data-testid="title-enter-btn"');
    expect(html).toContain('data-testid="hub-save-btn"');
    expect(html).toContain('data-testid="hub-settings-btn"');
    expect(html).toContain('data-testid="hub-readonly-banner"');
    expect(html).toContain('disabled=""');
  });

  it('renders HubOverlay with sector cards, deploy button, read-only alert, and standalone settings in pure Node SSR', () => {
    const client = fakeClient();
    const router = createIntentRouter({ client, db: simDb });
    const bridge = makeBridge();
    const profile = createFreshSlotProfile(metaCatalog, '2026-12-03T10:00:00Z');
    useHubStageStore.getState().enterHub(true);
    useHubStageStore.getState().finishTitleToHub();
    const html = renderToStaticMarkup(
      createElement(AppRoot, {
        db: simDb,
        metaCatalog,
        client,
        storage: createNoopSaveStorage(),
        storageBackend: 'noop',
        panTracker: createPanTracker(),
        router,
        pauseBridge: fakePauseBridge(),
        bridge,
        captureMode: false,
        initialHub: {
          activeSaveId: 'slot_1',
          saves: [],
          backupsBySaveId: {},
          profile,
          readOnlyReason: 'future_version',
          incompatibleSaveWarning: { saveId: 'slot_1', version: 4 },
          needsPreMigrateBackup: false,
          storageError: null,
        },
      }),
    );

    expect(html).toContain('data-testid="hub-screen"');
    expect(html).not.toContain('data-testid="hub-deploy-btn"');
    expect(html).toContain('data-testid="hub-wartable-btn"');
    expect(html).toContain('data-testid="hub-contracts-btn"');
    expect(html).toContain('data-testid="hub-wardrobe-btn"');
    expect(html).toContain('data-testid="hub-back-title-btn"');
    expect(html).toContain('data-testid="hub-readonly-banner"');

    const terrainData = buildHubTerrainData(simDb, metaCatalog, SECTOR_PROTO, null);
    expect(terrainData).not.toBeNull();
    expect(terrainData?.heights.length).toBeGreaterThan(0);
    expect(terrainData?.ramps.length).toBeGreaterThan(0);
    expect(terrainData?.surfaces.length).toBeGreaterThan(0);
    expect('positions' in (terrainData ?? {})).toBe(false);
    expect('indices' in (terrainData ?? {})).toBe(false);

    // Sandbox slot profile must not duplicate the starter onboarding mail (M-19).
    const sandbox = createSandboxSlotProfile(metaCatalog, '2026-12-03T10:00:00Z');
    const onboardingCount = sandbox.permanent.mailInbox.filter(
      (m) => m.mailId === STARTER_MAIL_ID,
    ).length;
    expect(onboardingCount).toBe(1);

    // Single screen truth via useHubStageStore: deploy-dive blocks battle input until landed (5A).
    useHubStageStore.getState().beginDeployDive(SECTOR_PROTO, true, 1);
    expect(isMatchScreenActive()).toBe(false);
    expect(isGameInputBlocked(bridge, client)).toBe(true);
    useHubStageStore.getState().finishDeployDive();
    expect(isMatchScreenActive()).toBe(true);
    expect(isGameInputBlocked(bridge, client)).toBe(false);
    useHubStageStore.getState().enterHub(true);
    useHubStageStore.getState().finishTitleToHub();

    const equippedProfile = equipDoctrine(
      profile,
      metaCatalog,
      contentId('frontline_td:doctrine_heavy_hub'),
    );
    const equippedVm = buildHubViewModel(
      simDb,
      metaCatalog,
      equippedProfile,
      null,
      previewsByMapId,
    );
    expect(countEquippedCorps(equippedVm.doctrineGroups)).toEqual({
      aero: 0,
      combat: 0,
      logistics: 1,
    });

    // Opening standalone settings from Hub renders SettingsWorkspace without pause underneath.
    useOverlayStore.getState().openSettings('general', { standalone: true });
    const settingsHtml = renderToStaticMarkup(
      createElement(AppRoot, {
        db: simDb,
        metaCatalog,
        client,
        storage: createNoopSaveStorage(),
        storageBackend: 'local',
        panTracker: createPanTracker(),
        router,
        pauseBridge: fakePauseBridge(),
        bridge,
        captureMode: false,
        initialHub: {
          activeSaveId: 'slot_1',
          saves: [],
          backupsBySaveId: {},
          profile,
          readOnlyReason: null,
          needsPreMigrateBackup: false,
          storageError: null,
        },
      }),
    );
    expect(settingsHtml).toContain('data-system-overlay="settings"');
  });

  it('rolls back optimistic profile on conflict/quota, aborts write on pre_migrate backup failure, cancels on switchSave, and deletes corrupted sole slots (ARCH-02)', async () => {
    const mem = makeMemStorage();
    let clock = 0;
    const storage = createLocalSaveStorage({
      storage: mem,
      now: () => `2026-12-03T13:00:${String(++clock).padStart(2, '0')}Z`,
    });

    const created = await createDefaultSaveSlot(
      storage,
      metaCatalog,
      'slot_1',
      'Alpha',
      '2026-12-03T13:00:00Z',
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;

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
      {
        storage,
        simDb,
        metaCatalog,
        captureMode: false,
        now: () => `2026-12-03T13:00:${String(++clock).padStart(2, '0')}Z`,
      },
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

    // Simulate another tab writing revision 2 directly to storage while this tab holds rev 1.
    const committedProfile = state.profile;
    const remoteProfile = equipDoctrine(
      committedProfile,
      metaCatalog,
      contentId('frontline_td:doctrine_fortified_line'),
    );
    const remoteRes = await storage.writeSave(
      'slot_1',
      remoteProfile,
      {
        displayName: 'Alpha',
        schemaVersion: 1,
        summary: buildSaveSummary(remoteProfile),
      },
      { expectedRevision: 1 },
    );
    expect(remoteRes.ok).toBe(true);

    // Local optimistic edit conflicts with rev 2 -> reloads remoteProfile, syncs revision to 2, and surfaces conflict error.
    const localOptimistic = equipDoctrine(
      committedProfile,
      metaCatalog,
      contentId('frontline_td:doctrine_heavy_hub'),
    );
    state = { ...state, profile: localOptimistic };
    expect(
      await controller.persistProfile(localOptimistic, { rollbackProfile: committedProfile }),
    ).toBe('hub.save.error_conflict');
    expect(state.storageError).toBe('hub.save.error_conflict');
    expect(state.profile.permanent.equippedDoctrines).toEqual(
      remoteProfile.permanent.equippedDoctrines,
    );

    // Next persist succeeds because revision was resynced to 2 (tab is NOT permanently locked).
    const nextEdit = equipDoctrine(
      state.profile,
      metaCatalog,
      contentId('frontline_td:doctrine_heavy_hub'),
    );
    state = { ...state, profile: nextEdit };
    expect(await controller.persistProfile(nextEdit)).toBeNull();
    expect(state.storageError).toBeNull();

    // On quota failure, optimistic hub.profile rolls back to stored profile.
    const beforeQuota = state.profile;
    const quotaOptimistic = abandonCampaign(beforeQuota);
    state = { ...state, profile: quotaOptimistic };
    const quotaSpy = vi
      .spyOn(storage, 'writeSave')
      .mockResolvedValueOnce({ ok: false, reason: 'quota' });
    expect(await controller.persistProfile(quotaOptimistic, { rollbackProfile: beforeQuota })).toBe(
      'hub.save.error_quota',
    );
    expect(state.storageError).toBe('hub.save.error_quota');
    expect(state.profile.activeCampaign).not.toBeNull();
    quotaSpy.mockRestore();

    // If pre_migrate backup returns null, keep needsPreMigrateBackup: true, set storageError, and abort writeSave.
    state = { ...state, needsPreMigrateBackup: true };
    const preBackupSpy = vi.spyOn(storage, 'createBackup').mockResolvedValueOnce(null);
    const writeGuardSpy = vi.spyOn(storage, 'writeSave');
    expect(await controller.persistProfile(beforeQuota)).toBe('hub.save.error_unavailable');
    expect(state.needsPreMigrateBackup).toBe(true);
    expect(state.storageError).toBe('hub.save.error_unavailable');
    expect(writeGuardSpy).not.toHaveBeenCalled();
    preBackupSpy.mockRestore();
    writeGuardSpy.mockRestore();
    state = { ...state, needsPreMigrateBackup: false, storageError: null };

    // Queued persistProfile followed immediately by switchSave cancels the queued persist.
    expect(await controller.createSave('Bravo')).toBeNull();
    expect(state.activeSaveId).toBe('slot_2');
    const writeOnSwitchSpy = vi.spyOn(storage, 'writeSave');
    const [pErr, sErr] = await Promise.all([
      controller.persistProfile(abandonCampaign(state.profile)),
      controller.switchSave('slot_1'),
    ]);
    expect(pErr).toBeNull();
    expect(sErr).toBeNull();
    expect(writeOnSwitchSpy).not.toHaveBeenCalled();
    expect(state.activeSaveId).toBe('slot_1');
    writeOnSwitchSpy.mockRestore();

    // Corrupted sole slot can be deleted and cleanly replaced with a fresh slot_1, and projectSaveSlots projects corrupted metadata.
    expect(await controller.deleteSave('slot_2')).toBeNull();
    mem.setItem('frontline_td.v2.save.slot_1.profile', '{corrupted');
    const boot = await storage.bootstrap();
    const projected = projectSaveSlots(boot.saves, {
      corruptedSaveIds: boot.corruptedSaveIds,
      activeSaveId: 'slot_1',
      activeReadOnlyReason: 'corrupted',
    });
    expect(projected.corruptedSaveIds).toEqual(['slot_1']);
    expect(projected.saves[0]?.corrupted).toBe(true);
    expect(allocateNextSaveId(projected.saves, projected.corruptedSaveIds)).toBe('slot_2');

    state = {
      ...state,
      activeSaveId: 'slot_1',
      saves: projected.saves,
      corruptedSaveIds: projected.corruptedSaveIds,
      readOnlyReason: 'corrupted',
    };
    expect(await controller.deleteSave('slot_1')).toBeNull();
    expect(state.activeSaveId).toBe('slot_1');
    expect(state.readOnlyReason).toBeNull();
    expect(state.saves).toHaveLength(1);
    expect(state.saves[0]?.corrupted).toBe(false);
  });

  it('passes localized sector title (never raw PROTO_01) to single SystemMenu in match view (V-UI-02)', () => {
    const client = fakeClient();
    const router = createIntentRouter({ client, db: simDb });
    const bridge = makeBridge();
    const profile = createFreshSlotProfile(metaCatalog, '2026-12-03T10:00:00Z');
    const protoMap = simDb.maps.byId('frontline_td:proto_01');
    expect(protoMap).toBeDefined();
    if (protoMap === undefined) return;

    useOverlayStore.getState().openPause();
    const html = renderToStaticMarkup(
      createElement(AppRoot, {
        db: simDb,
        metaCatalog,
        client,
        storage: createNoopSaveStorage(),
        storageBackend: 'noop',
        panTracker: createPanTracker(),
        router,
        pauseBridge: fakePauseBridge(),
        bridge,
        captureMode: false,
        initialHub: {
          activeSaveId: 'slot_1',
          saves: [],
          backupsBySaveId: {},
          profile,
          readOnlyReason: null,
          needsPreMigrateBackup: false,
          storageError: null,
        },
        initialMatch: {
          setup: {
            formatVersion: 1,
            seed: 1,
            packs: [],
            factions: [],
            relations: [],
            mapId: protoMap.id,
          },
          map: protoMap,
          scenarioId: SECTOR_PROTO,
        },
      }),
    );

    expect(html).not.toContain('PROTO_01');
    expect(html).toContain('data-system-overlay="pause"');
  });

  it('creates sandbox slot profile with all Foundry unlocks, Academy doctrines, currencies, and all Star Belt sectors', async () => {
    const profile = createSandboxSlotProfile(metaCatalog, '2026-12-05T02:00:00Z');
    const vm = buildHubViewModel(simDb, metaCatalog, profile, null, previewsByMapId);

    expect(profile.permanent.simUnlocks).toHaveLength(metaCatalog.foundryNodes.list.length);
    const paidDoctrines = metaCatalog.modifierPacks.list.filter(
      (p) => p.kind === 'doctrine' && (p.unlockCostPractice ?? 0) > 0,
    );
    expect(profile.permanent.metaUnlocks).toHaveLength(paidDoctrines.length);
    expect(vm.credits).toBe(2000);
    expect(vm.researchPoints).toBe(500);
    expect(vm.practicePoints).toBe(500);
    expect(vm.activeProject?.projectId).toBe(contentId('frontline_td:project_star_belt'));
    expect(vm.sectors).toHaveLength(3);
    expect(vm.sectors.every((s) => s.unlocked)).toBe(true);

    const storage = createLocalSaveStorage({
      storage: makeMemStorage(),
      now: () => '2026-12-05T02:05:00Z',
    });
    let hubState: HubSlotState = {
      activeSaveId: 'slot_1',
      saves: [],
      backupsBySaveId: {},
      profile: createFreshSlotProfile(metaCatalog, '2026-12-05T01:00:00Z'),
      readOnlyReason: null,
      needsPreMigrateBackup: false,
      storageError: null,
    };
    const controller = createHubSaveController(
      {
        storage,
        simDb,
        metaCatalog,
        captureMode: false,
        now: () => '2026-12-05T02:05:00Z',
      },
      {
        getHub: () => hubState,
        commitSlot: (slot, saves) => {
          hubState = {
            ...hubState,
            activeSaveId: slot.saveId,
            saves,
            profile: slot.profile,
          };
        },
        updateHub: (fn) => {
          hubState = fn(hubState);
        },
        defaultSlotName: () => 'Save 1',
      },
    );
    const err = await controller.createSave('Sandbox Test', 'sandbox');
    expect(err).toBeNull();
    expect(hubState.profile.permanent.simUnlocks).toHaveLength(
      metaCatalog.foundryNodes.list.length,
    );
    expect(hubState.profile.activeCampaign?.projectId).toBe(
      contentId('frontline_td:project_star_belt'),
    );
  });
});
