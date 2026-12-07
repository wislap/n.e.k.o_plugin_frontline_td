// Pure-Node Hub UI tests (ADR 0065 / 0071): verifies active HubOverlay, TitleOverlay,
// WardrobeModal, HubModalShell-backed modals (DirectiveOffer, SaveManager, MailDrawer,
// Foundry, Academy, Contracts), cold-boot LoadingOverlay focus isolation, and locale parity.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMapPreview } from '../../client/map-preview';
import { loadContent, localName } from '../../content/index';
import { loadMetaCatalog } from '../../content/meta';
import { contentId } from '../../core/index';
import type { BackupRecord, SaveSlotInfo } from '../../host/storage';
import en from '../../i18n/locales/en.json';
import zhCN from '../../i18n/locales/zh-CN.json';
import type { HubOverlayProps } from './HubOverlay';
import type { MailInstanceView } from './types';

vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  type Creator<T> = import('zustand/vanilla').StateCreator<T>;
  const createImpl = <T,>(createState: Creator<T>) => {
    const api = createStore<T>()(createState);
    const useBound = (selector?: (s: T) => unknown): unknown =>
      selector !== undefined ? selector(api.getState()) : api.getState();
    return Object.assign(useBound, api);
  };
  return {
    create: (<T,>(createState?: Creator<T>) =>
      createState !== undefined
        ? createImpl(createState)
        : (fn: Creator<T>) => createImpl(fn)) as unknown,
  };
});

await import('../../i18n');
const { openWardrobeOverlay, useHubStageStore } = await import('../../client/hub-stage-store');
const { useOverlayStore } = await import('../../client/overlay-store');
const { usePreloadStore } = await import('../../client/preload-store');
const { useWarTableStore } = await import('../../client/war-table-store');
const { DirectiveOfferModal } = await import('./DirectiveOfferModal');
const { HubOverlay } = await import('./HubOverlay');
const { MailDrawer } = await import('./MailDrawer');
const { SaveManagerModal } = await import('./SaveManagerModal');
const { TitleOverlay } = await import('./TitleOverlay');
const { WardrobeModal } = await import('./WardrobeModal');

function collectLeafKeys(node: unknown, prefix = ''): string[] {
  if (typeof node !== 'object' || node === null || Array.isArray(node)) {
    return prefix.length > 0 ? [prefix] : [];
  }
  const out: string[] = [];
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    const next = prefix.length > 0 ? `${prefix}.${k}` : k;
    out.push(...collectLeafKeys(v, next));
  }
  return out.sort();
}

function buildHubProps(): HubOverlayProps & {
  meta: ReturnType<typeof loadMetaCatalog>;
} {
  const db = loadContent();
  const meta = loadMetaCatalog(db);
  const project = meta.projects.list[0];
  if (project === undefined) {
    throw new Error('expected at least one campaign project');
  }
  const sectors = project.sectors.map((node, index) => {
    const scenario = meta.scenarios.byId(node.scenarioId);
    if (scenario === undefined) {
      throw new Error(`missing scenario ${node.scenarioId}`);
    }
    const map = db.maps.byId(scenario.mapId);
    if (map === undefined) {
      throw new Error(`missing map ${scenario.mapId}`);
    }
    return {
      scenarioId: scenario.id,
      localName: localName(scenario.mapId),
      titleKey: scenario.titleKey,
      descKey: scenario.descKey,
      difficulty: scenario.difficulty,
      preview: buildMapPreview(map, db),
      unlocked: index === 0,
      conquered: false,
      borderBonuses:
        index === 1
          ? [
              {
                id: contentId('frontline_td:bonus_proto_to_canyon'),
                localName: 'bonus_proto_to_canyon',
                kind: 'border_bonus' as const,
                titleKey: 'hub.pack.bonus_proto_to_canyon.title',
                descKey: 'hub.pack.bonus_proto_to_canyon.desc',
              },
            ]
          : [],
      record: { attempts: 2, wins: 1, bestTicks: 1800 },
    };
  });

  const doctrineOptions = meta.modifierPacks.list.filter((p) => p.kind === 'doctrine');
  const doctrineGroups = meta.doctrineGroups.list.map((group) => {
    const opts = doctrineOptions.filter((d) => d.exclusiveGroup === group.id);
    return {
      groupId: group.id,
      titleKey: group.titleKey,
      equippedId: opts[0]?.id ?? null,
      options: opts.map((o) => ({
        id: o.id,
        localName: localName(o.id),
        kind: 'doctrine' as const,
        titleKey: o.titleKey,
        descKey: o.descKey,
        exclusiveGroup: o.exclusiveGroup,
      })),
    };
  });

  const saves: SaveSlotInfo[] = [
    {
      meta: {
        storageFormat: 1,
        saveId: 'slot_1',
        displayName: 'Commander Alpha',
        revision: 4,
        createdAt: '2026-12-03T10:00:00.000Z',
        updatedAt: '2026-12-03T12:00:00.000Z',
        schemaVersion: 1,
        summary: {
          activeProjectId: project.id,
          conqueredCount: 1,
          matchesWon: 2,
          totalTicksPlayed: 3600,
        },
      },
      backupCount: 1,
      corrupted: false,
    },
  ];

  const backupsBySaveId: Record<string, BackupRecord[]> = {
    slot_1: [
      {
        backupId: 'slot_1-20261203T120000Z-match_end',
        saveId: 'slot_1',
        createdAt: '2026-12-03T12:00:00.000Z',
        reason: 'match_end',
        revision: 4,
      },
    ],
  };

  const mails: MailInstanceView[] = [
    {
      instanceId: 'frontline_td:mail_onboarding:2026-12-03T10:00:00.000Z:0',
      mailId: contentId('frontline_td:mail_onboarding'),
      subjectKey: 'hub.mail.items.onboarding.subject',
      bodyKey: 'hub.mail.items.onboarding.body',
      senderKey: 'hub.mail.items.onboarding.sender',
      read: false,
      receivedAt: '2026-12-03T10:00:00.000Z',
    },
  ];

  const okAsync = vi.fn((): Promise<string | null> => Promise.resolve(null));

  return {
    meta,
    activeSaveId: 'slot_1',
    saveDisplayName: 'Commander Alpha',
    storageBackend: 'local',
    isEphemeralBackend: false,
    saves,
    backupsBySaveId,
    activeProject: {
      projectId: project.id,
      titleKey: project.titleKey,
      descKey: project.descKey,
      tier: 'multi_sector',
      conqueredCount: 0,
      totalSectors: project.sectors.length,
      completed: false,
      sectorRewardCredits: project.sectorRewardCredits,
      completionRewardCredits: project.completionRewardCredits,
      kpis: [],
    },
    availableProjects: meta.projects.list.map((p) => {
      const sectorCount = p.sectors.length;
      const sectorRewardResearch = p.sectorRewardResearch ?? 0;
      const sectorRewardPractice = p.sectorRewardPractice ?? 0;
      const completionRewardResearch = p.completionRewardResearch ?? 0;
      const completionRewardPractice = p.completionRewardPractice ?? 0;
      return {
        id: p.id,
        titleKey: p.titleKey,
        descKey: p.descKey,
        tier: p.tier ?? 'multi_sector',
        sectorCount,
        sectorTitleKeys: [],
        kpiCount: p.kpis?.length ?? 0,
        kpis: (p.kpis ?? []).map((kpi) => ({
          id: kpi.id,
          titleKey: kpi.titleKey,
          descKey: kpi.descKey,
          threshold: kpi.threshold,
          rewardCredits: kpi.rewardCredits,
          rewardResearch: kpi.rewardResearch,
          rewardPractice: kpi.rewardPractice,
        })),
        sectorRewardCredits: p.sectorRewardCredits,
        sectorRewardResearch,
        sectorRewardPractice,
        completionRewardCredits: p.completionRewardCredits,
        completionRewardResearch,
        completionRewardPractice,
        totalBaseCredits: sectorCount * p.sectorRewardCredits + p.completionRewardCredits,
        totalBaseResearch: sectorCount * sectorRewardResearch + completionRewardResearch,
        totalBasePractice: sectorCount * sectorRewardPractice + completionRewardPractice,
        active: p.id === project.id,
      };
    }),
    credits: 100,
    researchPoints: 50,
    practicePoints: 45,
    foundryNodes: meta.foundryNodes.list.map((n) => ({
      id: n.id,
      unlockId: n.unlockId,
      branch: n.branch,
      titleKey: n.titleKey,
      descKey: n.descKey,
      costResearch: n.costResearch,
      status: n.prerequisites.length === 0 ? 'available' : 'locked_prereq',
      prerequisiteTitleKeys: [],
      grantsStructureKey: null,
      grantsUnitKey: null,
    })),
    sectors,
    selectedScenarioId: sectors[0]?.scenarioId ?? null,
    activeDirectives: [
      {
        id: contentId('frontline_td:directive_emergency_material'),
        localName: 'directive_emergency_material',
        kind: 'directive',
        titleKey: 'hub.pack.directive_emergency_material.title',
        descKey: 'hub.pack.directive_emergency_material.desc',
      },
    ],
    doctrineGroups,
    pendingOffer: null,
    mails,
    unreadMailCount: 1,
    onSelectSector: vi.fn(),
    onDeploy: vi.fn(),
    onEquipDoctrine: vi.fn(),
    onUnlockDoctrine: vi.fn(),
    onUnlockFoundryNode: vi.fn(),
    onChooseDirective: vi.fn(),
    onAbandonProject: vi.fn(),
    onStartProject: vi.fn(),
    onStartNewProject: vi.fn(),
    onStartProjectById: vi.fn(),
    onMarkMailRead: vi.fn(),
    onOpenSettings: vi.fn(),
    onCreateSave: okAsync,
    onSwitchSave: okAsync,
    onRenameSave: okAsync,
    onCreateBackup: okAsync,
    onRestoreBackup: okAsync,
    onDeleteSave: okAsync,
  };
}

describe('Active Hub UI (TitleOverlay, HubOverlay, WardrobeModal & Hub modals)', () => {
  beforeEach(() => {
    useOverlayStore.getState().reset();
    useHubStageStore.getState().reset();
    usePreloadStore.getState().reset();
    useWarTableStore.getState().reset();
  });

  it('renders TitleOverlay cleanly and isolates focus via inert while LoadingOverlay is active', () => {
    const props = buildHubProps();
    const idleHtml = renderToStaticMarkup(
      <TitleOverlay
        activeSaveId={props.activeSaveId}
        saveDisplayName={props.saveDisplayName}
        storageBackend={props.storageBackend}
        isEphemeralBackend={props.isEphemeralBackend}
        saves={props.saves}
        backupsBySaveId={props.backupsBySaveId}
        conqueredCount={1}
        totalSectors={3}
        hasActiveProject
        onEnterHub={vi.fn()}
        onOpenSettings={props.onOpenSettings}
        onCreateSave={props.onCreateSave}
        onSwitchSave={props.onSwitchSave}
        onRenameSave={props.onRenameSave}
        onCreateBackup={props.onCreateBackup}
        onRestoreBackup={props.onRestoreBackup}
        onDeleteSave={props.onDeleteSave}
      />,
    );
    expect(idleHtml).toContain('data-testid="title-screen"');
    expect(idleHtml).toContain('data-testid="title-enter-btn"');
    expect(idleHtml).toContain('Commander Alpha');
    expect(idleHtml).not.toContain('inert=""');

    usePreloadStore.getState().beginBoot(false);
    const loadingHtml = renderToStaticMarkup(
      <TitleOverlay
        activeSaveId={props.activeSaveId}
        saveDisplayName={props.saveDisplayName}
        storageBackend="ephemeral"
        isEphemeralBackend
        readOnlyReason="future_version"
        incompatibleSaveWarning={{ saveId: 'slot_future', version: 99 }}
        saves={props.saves}
        backupsBySaveId={props.backupsBySaveId}
        onEnterHub={vi.fn()}
        onOpenSettings={props.onOpenSettings}
        onCreateSave={props.onCreateSave}
        onSwitchSave={props.onSwitchSave}
        onRenameSave={props.onRenameSave}
        onCreateBackup={props.onCreateBackup}
        onRestoreBackup={props.onRestoreBackup}
        onDeleteSave={props.onDeleteSave}
      />,
    );
    expect(loadingHtml).toContain('inert=""');
    expect(loadingHtml).toContain('aria-hidden="true"');
    expect(loadingHtml).toMatch(/data-testid="title-enter-btn"[^>]*disabled/);
    expect(loadingHtml).toContain('data-testid="hub-readonly-banner"');
    expect(loadingHtml).toContain(en.hub.save.ephemeral_badge);
  });

  it('renders HubOverlay free-roam HUD, station bar, interact prompt, and read-only banners', () => {
    const props = buildHubProps();
    useHubStageStore.getState().setNearbyStation('foundry');
    const html = renderToStaticMarkup(<HubOverlay {...props} />);

    expect(html).toContain('data-testid="hub-screen"');
    expect(html).toContain('data-testid="hub-station-bar"');
    expect(html).toContain('data-testid="hub-wartable-btn"');
    expect(html).toContain('data-testid="hub-contracts-btn"');
    expect(html).toContain('data-testid="hub-foundry-btn"');
    expect(html).toContain('data-testid="hub-academy-btn"');
    expect(html).toContain('data-testid="hub-wardrobe-btn"');
    expect(html).toContain('data-testid="hub-interact-prompt"');
    expect(html).toContain('Commander Alpha');
    expect(html).not.toContain('inert=""');

    const corruptedHtml = renderToStaticMarkup(
      <HubOverlay {...props} readOnlyReason="corrupted" storageError="hub.save.error_quota" />,
    );
    expect(corruptedHtml).toContain('data-testid="hub-readonly-banner"');
    expect(corruptedHtml).toContain('data-testid="hub-storage-error"');
    expect(corruptedHtml).toContain('data-testid="hub-recovery-save-btn"');
  });

  it('marks HubOverlay inert during overlays or cold boot and assigns stack-ordered zIndex', () => {
    const props = buildHubProps();
    usePreloadStore.getState().beginBoot(false);
    const bootHtml = renderToStaticMarkup(<HubOverlay {...props} />);
    expect(bootHtml).toContain('data-testid="hub-screen" inert="" aria-hidden="true"');

    usePreloadStore.getState().reset();
    useOverlayStore.getState().openHubOverlay('hub-save-manager', { dismissible: true });
    useOverlayStore.getState().openHubOverlay('hub-mail', { dismissible: true });
    const stackedHtml = renderToStaticMarkup(<HubOverlay {...props} />);
    expect(stackedHtml).toContain('data-testid="hub-screen" inert="" aria-hidden="true"');
    expect(stackedHtml).toMatch(
      /style="z-index:1000"[^>]*inert=""[^>]*data-testid="hub-save-manager-modal"/,
    );
    expect(stackedHtml).toMatch(/style="z-index:1010"[^>]*data-testid="hub-mail-drawer"/);
    expect(stackedHtml).not.toMatch(/inert=""[^>]*data-testid="hub-mail-drawer"/);
  });

  it('renders WardrobeModal for built-in and custom VRM avatars and via HubOverlay stack', () => {
    const builtinHtml = renderToStaticMarkup(
      <WardrobeModal
        avatarPref={{ source: 'builtin', builtinId: 'sensei' }}
        avatarStatus="loaded"
        onSelectBuiltin={vi.fn()}
        onUploadCustomVrm={vi.fn()}
        onClearCustomVrm={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(builtinHtml).toContain('data-testid="hub-wardrobe-modal"');
    expect(builtinHtml).toContain('data-testid="wardrobe-close-btn"');
    expect(builtinHtml).toMatch(/data-testid="wardrobe-builtin-sensei"[^>]*aria-pressed="true"/);
    expect(builtinHtml).not.toContain('data-testid="wardrobe-builtin-sister"');
    expect(builtinHtml).not.toContain('data-testid="wardrobe-clear-btn"');

    const customHtml = renderToStaticMarkup(
      <WardrobeModal
        avatarPref={{ source: 'custom', builtinId: 'sensei', customName: 'commander.vrm' }}
        avatarStatus="fallback"
        onSelectBuiltin={vi.fn()}
        onUploadCustomVrm={vi.fn()}
        onClearCustomVrm={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(customHtml).toMatch(/data-testid="wardrobe-builtin-sensei"[^>]*aria-pressed="false"/);
    expect(customHtml).toContain('data-testid="wardrobe-custom-name"');
    expect(customHtml).toContain('commander.vrm');
    expect(customHtml).toContain('data-testid="wardrobe-clear-btn"');

    const props = buildHubProps();
    openWardrobeOverlay();
    const viaHubHtml = renderToStaticMarkup(<HubOverlay {...props} />);
    expect(viaHubHtml).toContain('data-testid="hub-wardrobe-modal"');
  });

  it('renders DirectiveOfferModal, FoundryModal, AcademyModal, ContractsModal, SaveManagerModal, and MailDrawer', () => {
    const props = buildHubProps();
    const directives = props.meta.modifierPacks.list
      .filter((p) => p.kind === 'directive')
      .slice(0, 3)
      .map((p) => ({
        id: p.id,
        localName: localName(p.id),
        kind: 'directive' as const,
        titleKey: p.titleKey,
        descKey: p.descKey,
      }));
    const offer = {
      scenarioId: contentId('frontline_td:sector_proto_01'),
      choices: directives,
    };

    const modalHtml = renderToStaticMarkup(
      <DirectiveOfferModal offer={offer} onChooseDirective={vi.fn()} />,
    );
    expect(modalHtml).toContain('data-testid="hub-directive-offer-modal"');
    expect(modalHtml.match(/<article/g)?.length).toBe(3);

    const extraBranchNode = {
      id: contentId('frontline_td:foundry.orbital_uplink'),
      unlockId: contentId('frontline_td:unlock.orbital_uplink'),
      branch: 'orbital_ops',
      titleKey: 'Orbital Uplink',
      descKey: 'Experimental orbital relay',
      costResearch: 90,
      status: 'available' as const,
      prerequisiteTitleKeys: [],
      grantsStructureKey: null,
      grantsUnitKey: null,
    };
    useOverlayStore.getState().openHubOverlay('hub-foundry', { dismissible: true });
    const foundryHtml = renderToStaticMarkup(
      <HubOverlay {...props} foundryNodes={[...props.foundryNodes, extraBranchNode]} />,
    );
    expect(foundryHtml).toContain('data-testid="hub-foundry-modal"');
    expect(foundryHtml).toContain('data-testid="foundry-research-balance"');
    expect(foundryHtml).toContain('data-testid="foundry-node-frontline_td:foundry.aa_battery"');
    expect(foundryHtml).toContain('data-testid="foundry-node-frontline_td:foundry.orbital_uplink"');

    useOverlayStore.getState().reset();
    useOverlayStore.getState().openHubOverlay('hub-academy', { dismissible: true });
    const academyHtml = renderToStaticMarkup(<HubOverlay {...props} />);
    expect(academyHtml).toContain('data-testid="hub-academy-modal"');
    expect(academyHtml).toContain('data-testid="academy-practice-balance"');
    expect(academyHtml).toContain(
      'data-testid="academy-doctrine-frontline_td:doctrine_sky_shield"',
    );

    useOverlayStore.getState().reset();
    useOverlayStore.getState().openHubOverlay('hub-contracts', { dismissible: true });
    const contractsHtml = renderToStaticMarkup(<HubOverlay {...props} />);
    expect(contractsHtml).toContain('data-testid="hub-contracts-modal"');
    expect(contractsHtml).toContain('data-testid="contracts-close-btn"');
    expect(contractsHtml).toContain('data-testid="contract-card-frontline_td:project_star_belt"');
    expect(contractsHtml).toContain('880 Credits');
    expect(contractsHtml).toContain('185 Research');
    expect(contractsHtml).toContain('160 Practice');
    expect(contractsHtml).not.toContain('{{threshold}}');

    const firstSave = props.saves[0];
    if (firstSave === undefined) throw new Error('missing save fixture');
    const corruptedSaveHtml = renderToStaticMarkup(
      <SaveManagerModal
        saves={[{ ...firstSave, corrupted: true }]}
        activeSaveId={props.activeSaveId}
        storageBackend="local"
        isEphemeralBackend={false}
        readOnlyReason="corrupted"
        storageError="hub.save.error_quota"
        backupsBySaveId={{}}
        onCreateSave={props.onCreateSave}
        onSwitchSave={props.onSwitchSave}
        onRenameSave={props.onRenameSave}
        onCreateBackup={props.onCreateBackup}
        onRestoreBackup={props.onRestoreBackup}
        onDeleteSave={props.onDeleteSave}
        onRequestBackups={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(corruptedSaveHtml).toContain('data-testid="hub-save-manager-modal"');
    expect(corruptedSaveHtml).toContain('data-testid="create-sandbox-save-btn"');
    expect(corruptedSaveHtml).toContain('data-save-corrupted="true"');
    expect(corruptedSaveHtml).toContain('data-testid="save-backups-loading"');
    expect(corruptedSaveHtml).not.toMatch(/disabled=""[^>]*>Delete<\/button>/);

    const mailHtml = renderToStaticMarkup(
      <MailDrawer
        mails={[
          ...props.mails,
          {
            instanceId: 'frontline_td:mail_sector_cleared:2026-12-03T11:00:00.000Z:1',
            mailId: contentId('frontline_td:mail_sector_cleared'),
            subjectKey: 'hub.mail.items.sector_cleared.subject',
            bodyKey: 'hub.mail.items.sector_cleared.body',
            senderKey: 'hub.mail.items.sector_cleared.sender',
            params: { scenario: 'Outpost Ridge · 01', credits: 100 },
            read: false,
            receivedAt: '2026-12-03T11:00:00.000Z',
          },
        ]}
        unreadCount={2}
        onMarkMailRead={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(mailHtml).toContain('data-testid="hub-mail-drawer"');
    expect(mailHtml).toContain('Outpost Ridge · 01');
    expect(mailHtml).not.toContain('{{research}}');
    expect(mailHtml).not.toContain('aria-pressed');
  });

  it('keeps 100% key parity between zh-CN and en locales and covers all meta content keys', () => {
    const zhKeys = collectLeafKeys(zhCN);
    const enKeys = collectLeafKeys(en);
    expect(zhKeys).toEqual(enKeys);

    const keySet = new Set(enKeys);
    const db = loadContent();
    const meta = loadMetaCatalog(db);
    for (const scenario of meta.scenarios.list) {
      expect(keySet.has(scenario.titleKey), scenario.titleKey).toBe(true);
      expect(keySet.has(scenario.descKey), scenario.descKey).toBe(true);
    }
    for (const group of meta.doctrineGroups.list) {
      expect(keySet.has(group.titleKey), group.titleKey).toBe(true);
    }
    for (const pack of meta.modifierPacks.list) {
      expect(keySet.has(pack.titleKey), pack.titleKey).toBe(true);
      expect(keySet.has(pack.descKey), pack.descKey).toBe(true);
    }
    for (const project of meta.projects.list) {
      expect(keySet.has(project.titleKey), project.titleKey).toBe(true);
      expect(keySet.has(project.descKey), project.descKey).toBe(true);
      for (const kpi of project.kpis ?? []) {
        expect(keySet.has(kpi.titleKey), kpi.titleKey).toBe(true);
        expect(keySet.has(kpi.descKey), kpi.descKey).toBe(true);
      }
    }
    for (const node of meta.foundryNodes.list) {
      expect(keySet.has(node.titleKey), node.titleKey).toBe(true);
      expect(keySet.has(node.descKey), node.descKey).toBe(true);
    }
    for (const mail of meta.mails.list) {
      expect(keySet.has(mail.subjectKey), mail.subjectKey).toBe(true);
      expect(keySet.has(mail.bodyKey), mail.bodyKey).toBe(true);
      expect(keySet.has(mail.senderKey), mail.senderKey).toBe(true);
    }
  });
});
