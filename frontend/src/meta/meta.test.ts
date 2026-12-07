import { describe, expect, it } from 'vitest';
import { contentId, evaluateStat, getStatDef, toFactionId } from '../core/index';
import type { StatDef } from '../core/index';
import { loadContent } from '../content/index';
import type { ContentDb, ResolvedMap } from '../content/index';
import { loadMetaCatalog } from '../content/meta';
import type {
  CampaignProjectDef,
  MetaCatalog,
  ModifierPackDef,
  ScenarioDef,
} from '../content/meta';
import { parseMatchSetup } from '../protocol/index';
import type { MatchSummary } from '../protocol/index';
import {
  abandonCampaign,
  buildSaveSummary,
  chooseDirective,
  composeMatchSetup,
  createDefaultProfile,
  CREDITS_CURRENCY_KEY,
  drawDirectiveChoices,
  equipDoctrine,
  evaluateContractKpis,
  markMailRead,
  MAX_MAIL_INBOX,
  MAX_SECTOR_HISTORY,
  PRACTICE_CURRENCY_KEY,
  RESEARCH_CURRENCY_KEY,
  resolveAvailableSectors,
  resolveBorderBonusesForSector,
  resolveDoctrineGroups,
  resolveFoundryNodes,
  sanitizeProfile,
  settleMatch,
  startCampaign,
  unlockAcademyDoctrine,
  unlockFoundryNode,
  validateEquippedDoctrines,
} from './index';
import type {
  ActiveCampaignV1,
  AvailableSectorsResult,
  DefaultProfileOptions,
  DirectiveOfferV1,
  KpiEvaluationResult,
  MailInstanceV1,
  PermanentProfileV1,
  PlayerProfileV1,
  ProfileSaveSummary,
  ProfileStatsV1,
  ResolvedDoctrineGroup,
  ResolvedFoundryNode,
  SanitizeProfileResult,
  ScenarioRecord,
  SectorOutcomeV1,
  SettleMatchContext,
  SettleMatchResult,
  StartCampaignParams,
} from './index';

function makeRegistry<T extends { readonly id: string; readonly index?: number }>(
  items: readonly T[],
) {
  const byId = new Map(items.map((item) => [item.id, item]));
  return {
    byId: (id: string) => byId.get(id),
    byIndex: (index: number) => items[index],
    list: items,
  };
}

function makeSummary(winner: number, tick: number, ended = true): MatchSummary {
  const f = {
    unitsAlive: 0,
    structuresAlive: 0,
    wavesLaunched: 0,
    capturesCompleted: 0,
    constructionsCompleted: 0,
    roadSegmentsCompleted: 0,
    lowestCoreHpBp: 0,
    powerOutEntityTicks: 0,
    interceptedCycles: 0,
    peakUnitsAlive: 0,
    stock: {},
    lossesByTag: {},
    capturesByTag: {},
  };
  return {
    ended,
    winner,
    tick: tick as MatchSummary['tick'],
    factions: [
      { ...f, faction: toFactionId(1), unitsAlive: 5, structuresAlive: 1, lowestCoreHpBp: 9000 },
      { ...f, faction: toFactionId(2), wavesLaunched: 2 },
    ],
  };
}

function loadFixtures() {
  const simDb = loadContent();
  const meta = loadMetaCatalog(simDb);
  const project = meta.projects.list[0];
  const [s0, s1] = meta.scenarios.list;
  const mail = meta.mails.list[0];
  const doctrines = meta.modifierPacks.list.filter(
    (p) => p.kind === 'doctrine' && (p.unlockCostPractice ?? 0) <= 0,
  );
  const directives = meta.modifierPacks.list.filter((p) => p.kind === 'directive');
  const docA = doctrines[0];
  const docB = doctrines.find(
    (d) => d.id !== docA?.id && d.exclusiveGroup === docA?.exclusiveGroup,
  );
  if (!project || !s0 || !s1 || !mail || !docA || !docB || directives.length < 2)
    throw new Error('missing fixture');
  return { simDb, meta, project, s0, s1, mail, docA, docB, directives };
}

describe('meta/profile', () => {
  it('creates default profile with optional starter campaign and onboarding mail', () => {
    const { project, mail } = loadFixtures();
    const empty: PlayerProfileV1 = createDefaultProfile();
    expect(empty.schemaVersion).toBe(1);
    expect(empty.activeCampaign).toBeNull();
    expect(empty.permanent.simUnlocks).toEqual([]);
    expect(empty.permanent.metaUnlocks).toEqual([]);
    expect(empty.permanent.equippedDoctrines).toEqual([]);
    expect(empty.permanent.mailInbox).toEqual([]);

    const opts: DefaultProfileOptions = {
      initialProjectId: project.id,
      starterMailId: mail.id,
      nowIso: 't0',
      campaignId: 'camp_init',
      seed: 42,
    };
    const seeded = createDefaultProfile(opts);
    const campaign: ActiveCampaignV1 | null = seeded.activeCampaign;
    const perm: PermanentProfileV1 = seeded.permanent;
    const stats: ProfileStatsV1 = perm.stats;
    const firstMail: MailInstanceV1 | undefined = perm.mailInbox[0];
    expect(campaign?.projectId).toBe(project.id);
    expect(stats.matchesPlayed).toBe(0);
    expect(firstMail).toEqual({
      instanceId: `${mail.id}:t0:1`,
      mailId: mail.id,
      receivedAt: 't0',
      read: false,
    });
    const summary: ProfileSaveSummary = buildSaveSummary(seeded);
    expect(summary).toEqual({
      activeProjectId: project.id,
      conqueredCount: 0,
      matchesWon: 0,
      totalTicksPlayed: 0,
    });
  });

  it('distinguishes future schemaVersion from corrupted inputs', () => {
    const { simDb, meta } = loadFixtures();
    const futureNum: SanitizeProfileResult = sanitizeProfile(
      { schemaVersion: 3, permanent: { currencies: { credits: 999 } } },
      simDb,
      meta,
    );
    expect(futureNum.incompatibleFutureVersion).toBe(3);
    expect(futureNum.corrupted).toBeUndefined();
    expect(futureNum.sanitizedDroppedIds).toBe(false);
    expect(futureNum.profile.permanent.currencies[CREDITS_CURRENCY_KEY]).toBe(0);

    const futureStr = sanitizeProfile({ schemaVersion: '2' }, simDb, meta);
    expect(futureStr.incompatibleFutureVersion).toBe(2);
    expect(futureStr.corrupted).toBeUndefined();

    for (const bad of [
      null,
      [],
      { schemaVersion: '1' },
      { schemaVersion: 0 },
      { schemaVersion: -2 },
      { schemaVersion: Number.NaN },
      { schemaVersion: Number.POSITIVE_INFINITY },
      { schemaVersion: true },
      {},
      { schemaVersion: 1 },
      { schemaVersion: 1, permanent: null },
      { schemaVersion: 1, permanent: [] },
      { schemaVersion: 1, permanent: 'corrupt' },
    ]) {
      const res = sanitizeProfile(bad, simDb, meta);
      expect(res.corrupted).toBe(true);
      expect(res.incompatibleFutureVersion).toBeUndefined();
      expect(res.sanitizedDroppedIds).toBe(false);
    }
  });

  it('separates unlock domains, guards prototype keys, enforces invariants, and caps history/inbox', () => {
    const { simDb, meta, project, s0, mail, docA, docB, directives } = loadFixtures();
    const [dirA, dirB] = directives;
    const firstUnit = simDb.units.list[0];
    const firstStructure = simDb.structures.list[0];
    if (!firstUnit || !firstStructure || !dirA || !dirB) throw new Error('missing fixture');

    const reqUnlock =
      simDb.structures.list.find((s) => s.requiresUnlock)?.requiresUnlock ??
      simDb.units.list.find((u) => u.requiresUnlock)?.requiresUnlock;
    const currenciesRaw = JSON.parse(
      '{"credits":-50,"bonus":12.9,"   ":99,"__proto__":500,"constructor":7,"prototype":8}',
    ) as Record<string, unknown>;
    const manyMails = Array.from({ length: MAX_MAIL_INBOX + 5 }, (_, i) => ({
      instanceId: `${mail.id}:t:${i + 1}`,
      mailId: mail.id,
      receivedAt: `t${i}`,
      read: false,
    }));
    const manyHistory = Array.from({ length: MAX_SECTOR_HISTORY + 4 }, (_, i) => ({
      scenarioId: s0.id,
      outcome: 'victory',
      tick: 100 + i,
      playedAt: `t${i}`,
    }));

    const res = sanitizeProfile(
      {
        schemaVersion: 1,
        permanent: {
          simUnlocks: [firstStructure.id, firstUnit.id, docA.id, ...(reqUnlock ? [reqUnlock] : [])],
          metaUnlocks: [docA.id, project.id, s0.id, firstUnit.id],
          currencies: currenciesRaw,
          equippedDoctrines: [docA.id, docB.id, dirA.id],
          records: {
            [s0.id]: { attempts: 1, wins: 0, bestTicks: 120, lastPlayedAt: 123 },
            'frontline_td:fake': { attempts: 5, wins: 2, bestTicks: 100, lastPlayedAt: null },
          },
          mailInbox: [
            ...manyMails,
            { instanceId: 'bad:1', mailId: 'frontline_td:fake_mail', receivedAt: 'x', read: false },
          ],
          stats: {
            matchesPlayed: -3,
            matchesWon: 4.8,
            campaignsCompleted: Number.NaN,
            totalTicksPlayed: 500,
          },
        },
        activeCampaign: {
          campaignId: 'c1',
          projectId: project.id,
          seed: -7,
          startedAt: 't0',
          conqueredSectors: [s0.id, 'frontline_td:fake_sector', s0.id],
          activeDirectives: [dirA.id, docA.id, dirA.id],
          pendingOffer: { scenarioId: s0.id, choices: [dirA.id, dirB.id, 'frontline_td:fake_dir'] },
          sectorHistory: [
            ...manyHistory,
            { scenarioId: 'frontline_td:fake', outcome: 'victory', tick: 10, playedAt: '' },
          ],
        },
      },
      simDb,
      meta,
    );

    expect(res.sanitizedDroppedIds).toBe(true);
    expect(res.profile.permanent.simUnlocks).toEqual(reqUnlock !== undefined ? [reqUnlock] : []);
    expect(res.profile.permanent.metaUnlocks).toEqual([docA.id, project.id, s0.id].sort());
    expect(res.profile.permanent.currencies).toEqual({
      credits: 0,
      research: 0,
      practice: 0,
      bonus: 12,
    });
    expect(
      Object.prototype.hasOwnProperty.call(res.profile.permanent.currencies, 'constructor'),
    ).toBe(false);
    expect(res.profile.permanent.equippedDoctrines).toEqual([docB.id]);
    expect(res.profile.permanent.records[s0.id]).toEqual({
      attempts: 1,
      wins: 0,
      bestTicks: null,
      lastPlayedAt: null,
    });
    expect(res.profile.permanent.mailInbox).toHaveLength(MAX_MAIL_INBOX);
    expect(res.profile.permanent.mailInbox[0]?.instanceId).toBe(`${mail.id}:t:6`);
    expect(res.profile.permanent.stats).toEqual({
      matchesPlayed: 4,
      matchesWon: 4,
      campaignsCompleted: 0,
      totalTicksPlayed: 500,
    });
    expect(res.profile.activeCampaign?.sectorHistory).toHaveLength(MAX_SECTOR_HISTORY);
    expect(res.profile.activeCampaign?.sectorHistory[0]?.tick).toBe(104);

    const droppedCampaign = sanitizeProfile(
      {
        schemaVersion: 1,
        permanent: {},
        activeCampaign: { projectId: 'frontline_td:unknown_project' },
      },
      simDb,
      meta,
    );
    expect(droppedCampaign.profile.activeCampaign).toBeNull();
    expect(droppedCampaign.sanitizedDroppedIds).toBe(true);
  });
});

describe('meta/rules', () => {
  it('validates doctrines, resolves explicit groups, directed borders, and directives', () => {
    const { meta, project, s0, s1, docA, docB, directives } = loadFixtures();
    const directive = directives[0];
    const bonusA = meta.modifierPacks.list.find((p) => p.kind === 'border_bonus');
    if (!directive || !bonusA) throw new Error('missing fixture');

    const validated = validateEquippedDoctrines(
      [docA.id, docB.id, directive.id, 'frontline_td:nope'],
      meta,
    );
    expect(validated).toEqual([docB.id]);

    const groups: ResolvedDoctrineGroup[] = resolveDoctrineGroups(meta, validated);
    expect(groups.map((g) => g.groupId)).toEqual(meta.doctrineGroups.list.map((g) => g.id));
    const matched = groups.find((g) => g.groupId === docB.exclusiveGroup);
    expect(matched?.titleKey).toBe(meta.doctrineGroups.byId(docB.exclusiveGroup ?? '')?.titleKey);
    expect(matched?.equippedId).toBe(docB.id);

    const directed: CampaignProjectDef = {
      ...project,
      sectors: [
        {
          scenarioId: s0.id,
          isStart: true,
          neighbors: [{ targetScenarioId: s1.id, borderBonusPackId: bonusA.id }],
        },
        { scenarioId: s1.id, isStart: false, neighbors: [] },
      ],
    };
    const initial: AvailableSectorsResult = resolveAvailableSectors(directed, []);
    expect(initial.unlocked).toEqual([s0.id]);
    expect(resolveBorderBonusesForSector(directed, s1.id, [])).toEqual([]);
    expect(resolveAvailableSectors(directed, [s0.id]).unlocked).toEqual([s0.id, s1.id]);
    expect(resolveBorderBonusesForSector(directed, s1.id, [s0.id])).toEqual([bonusA.id]);
    expect(resolveBorderBonusesForSector(directed, s0.id, [s1.id])).toEqual([]);
    expect(resolveAvailableSectors(directed, [s0.id, s1.id]).completed).toBe(true);

    const poolFirst = project.directivePool[0];
    if (!poolFirst) throw new Error('missing directive');
    const drawA = drawDirectiveChoices(project.directivePool, [poolFirst], 12345, 3);
    expect(drawA).toEqual(drawDirectiveChoices(project.directivePool, [poolFirst], 12345, 3));
    expect(drawA).toHaveLength(3);
    expect(drawA).not.toContain(poolFirst);
    expect(drawDirectiveChoices(project.directivePool, project.directivePool, 12345, 3)).toEqual(
      [],
    );
  });
});

describe('meta/compiler', () => {
  it('validates anchor_structure terrain/deposit, avoids phantom stock 0, and isolates simUnlocks', () => {
    const { simDb: baseSimDb, meta: baseMeta, s0: baseScenario } = loadFixtures();
    const baseMap = baseSimDb.maps.list[0];
    const depot = baseSimDb.structures.list.find(
      (s) => s.footprint.w === 2 && s.footprint.h === 2 && (s.requiresDeposit ?? -1) < 0,
    );
    const miner = baseSimDb.structures.list.find((s) => (s.requiresDeposit ?? -1) >= 0);
    const groundCls = baseSimDb.movementClasses.byId('frontline_td:ground')?.index ?? 0;
    const rock = baseSimDb.surfaces.list.find((s) => (s.costs[groundCls] ?? -1) < 0);
    const shallowWater = baseSimDb.surfaces.list.find((s) => s.visual === 'shallow_water');
    const ground = baseSimDb.surfaces.list.find(
      (s) =>
        (s.costs[groundCls] ?? -1) >= 0 && s.deposit === undefined && s.visual !== 'shallow_water',
    );
    const ore = baseSimDb.surfaces.list.find((s) => s.deposit !== undefined);
    const material = baseSimDb.cargos.byId('frontline_td:material');
    const ammo = baseSimDb.cargos.byId('frontline_td:ammo');
    const docGroup = baseMeta.doctrineGroups.list[0];
    if (
      !baseMap ||
      !depot ||
      !miner ||
      !rock ||
      !shallowWater ||
      !ground ||
      !ore ||
      !material ||
      !ammo ||
      !docGroup
    )
      throw new Error('missing fixture');

    const surfaces = new Uint16Array(baseMap.grid.surfaces);
    const heights = new Uint8Array(baseMap.grid.heights);
    const ramps = new Uint8Array(baseMap.grid.ramps);
    for (const [bx, mode] of [
      [1, 'ok'],
      [5, 'rock'],
      [9, 'uneven'],
      [13, 'ramp'],
      [17, 'ore'],
      [21, 'shallow_water'],
    ] as const) {
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const idx = (1 + dy) * baseMap.width + (bx + dx);
          surfaces[idx] =
            mode === 'rock' && dx === 0 && dy === 0
              ? rock.index
              : mode === 'shallow_water'
                ? shallowWater.index
                : mode === 'ore'
                  ? ore.index
                  : ground.index;
          heights[idx] = mode === 'uneven' && dx === 1 ? 1 : 0;
          ramps[idx] = mode === 'ramp' && dx === 0 && dy === 0 ? 1 : 0;
        }
      }
    }

    const syntheticMap: ResolvedMap = {
      ...baseMap,
      grid: { ...baseMap.grid, surfaces, heights, ramps },
      points: {
        ...baseMap.points,
        valid_ground: { x: 1, y: 1 },
        on_rock: { x: 5, y: 1 },
        on_uneven: { x: 9, y: 1 },
        on_ramp: { x: 13, y: 1 },
        on_ore: { x: 17, y: 1 },
        on_shallow_water: { x: 21, y: 1 },
        oob: { x: baseMap.width - 1, y: baseMap.height - 1 },
        overlap: baseMap.points['player_start'] ?? { x: 4, y: 4 },
      },
    };
    const testScenario: ScenarioDef = {
      ...baseScenario,
      factions: baseScenario.factions.map((f) =>
        f.controller === 'local' ? { ...f, stock: { [material.id]: 50 } } : f,
      ),
    };
    const statId = contentId('frontline_td:unit.speed');
    const syntheticPack: ModifierPackDef = {
      id: contentId('test:synthetic_doctrine'),
      kind: 'doctrine',
      exclusiveGroup: docGroup.id,
      titleKey: 't',
      descKey: 'd',
      effects: [
        { kind: 'unlock', target: 'player', unlockId: contentId('test:unlock.pack') },
        { kind: 'stock_delta', target: 'player', cargo: material.id, delta: -999_999 },
        { kind: 'stock_delta', target: 'player', cargo: ammo.id, delta: -20 },
        ...(
          [
            'valid_ground',
            'on_rock',
            'on_shallow_water',
            'on_uneven',
            'on_ramp',
            'oob',
            'overlap',
          ] as const
        ).map((point) => ({
          kind: 'anchor_structure' as const,
          target: 'player' as const,
          point,
          structure: depot.id,
        })),
        { kind: 'anchor_structure', target: 'player', point: 'valid_ground', structure: miner.id },
        { kind: 'anchor_structure', target: 'player', point: 'on_ore', structure: miner.id },
        { kind: 'modifier', target: 'enemy', stat: statId, op: 'rate_bp', value: -500 },
        { kind: 'modifier', target: 'all', stat: statId, op: 'add', value: 1 },
      ],
    };

    const simDb: ContentDb = { ...baseSimDb, maps: makeRegistry([syntheticMap]) };
    const meta: MetaCatalog = { ...baseMeta, modifierPacks: makeRegistry([syntheticPack]) };
    const baseProfile = createDefaultProfile();
    const profile: PlayerProfileV1 = {
      ...baseProfile,
      permanent: {
        ...baseProfile.permanent,
        equippedDoctrines: [syntheticPack.id],
        simUnlocks: [contentId('test:unlock.sim')],
        metaUnlocks: [contentId('test:unlock.meta_only')],
      },
    };

    const setup = composeMatchSetup(simDb, meta, testScenario, profile, { seed: 99 });
    expect(parseMatchSetup(setup).ok).toBe(true);
    const localFaction = setup.factions.find((f) => f.controller === 'local');
    const enemyFaction = setup.factions.find((f) => f.controller === 'director');
    if (!localFaction || !enemyFaction) throw new Error('missing faction');

    const baseLocalCount =
      testScenario.factions.find((f) => f.controller === 'local')?.structures.length ?? 0;
    expect(localFaction.start?.structures ?? []).toHaveLength(baseLocalCount + 2);
    expect(localFaction.start?.structures?.some((s) => s.x === 1 && s.y === 1)).toBe(true);
    expect(localFaction.start?.structures?.some((s) => s.x === 17 && s.y === 1)).toBe(true);
    expect(localFaction.start?.stock?.[material.id]).toBe(0);
    expect(Object.prototype.hasOwnProperty.call(localFaction.start?.stock ?? {}, ammo.id)).toBe(
      false,
    );
    expect(localFaction.carryIn.unlocks).toEqual([
      contentId('test:unlock.pack'),
      contentId('test:unlock.sim'),
    ]);
    expect(enemyFaction.carryIn.unlocks).toEqual([]);
    expect(localFaction.carryIn.modifiers).toHaveLength(1);
    expect(enemyFaction.carryIn.modifiers).toHaveLength(2);
  });
});

describe('meta/campaign', () => {
  it('handles start, equip/toggle, settle (allied/draw/defeat/locked/replay/complete), and mail read', () => {
    const { meta, project: baseProject, s0, s1, docA, docB } = loadFixtures();
    const project: CampaignProjectDef = {
      ...baseProject,
      sectorRewardResearch: 0,
      sectorRewardPractice: 0,
      completionRewardResearch: 0,
      completionRewardPractice: 0,
      kpis: [],
      sectors: [
        { scenarioId: s0.id, isStart: true, neighbors: [{ targetScenarioId: s1.id }] },
        { scenarioId: s1.id, isStart: false, neighbors: [] },
      ],
    };
    const alliedScenario: ScenarioDef = {
      ...s0,
      factions: [
        ...s0.factions,
        { id: toFactionId(3), controller: 'none', structures: [], units: [] },
      ],
      relations: [...s0.relations, { a: toFactionId(1), b: toFactionId(3), relation: 'allied' }],
    };
    const testMeta: MetaCatalog = {
      ...meta,
      projects: makeRegistry([project]),
      scenarios: makeRegistry([alliedScenario, s1]),
    };

    const startParams: StartCampaignParams = {
      projectId: project.id,
      campaignId: 'run_1',
      seed: 101,
      startedAt: 't0',
      onboardingMailId: project.mails.onboarding,
    };
    let profile = startCampaign(createDefaultProfile(), testMeta, startParams);
    const onboardMail = profile.permanent.mailInbox[0];
    if (onboardMail) profile = markMailRead(profile, onboardMail.instanceId);
    expect(profile.permanent.mailInbox[0]?.read).toBe(true);

    profile = equipDoctrine(profile, testMeta, docA.id);
    expect(profile.permanent.equippedDoctrines).toEqual([docA.id]);
    profile = equipDoctrine(profile, testMeta, docB.id);
    expect(profile.permanent.equippedDoctrines).toEqual([docB.id]);
    profile = equipDoctrine(profile, testMeta, docB.id);
    expect(profile.permanent.equippedDoctrines).toEqual([]);

    expect(
      settleMatch(profile, testMeta, {
        scenarioId: s0.id,
        summary: makeSummary(1, 50, false),
        nowIso: 't0',
        offerSeed: 1,
      }).profile,
    ).toBe(profile);

    const lockedWin = settleMatch(profile, testMeta, {
      scenarioId: s1.id,
      summary: makeSummary(1, 200),
      nowIso: 't1',
      offerSeed: 2,
    });
    profile = lockedWin.profile;
    expect(lockedWin.rewardCredits).toBe(0);
    expect(profile.activeCampaign?.conqueredSectors).toEqual([]);

    profile = settleMatch(profile, testMeta, {
      scenarioId: s0.id,
      summary: makeSummary(-1, 150),
      nowIso: 't2',
      offerSeed: 3,
    }).profile;
    expect(profile.permanent.mailInbox.at(-1)?.mailId).toBe(project.mails.sectorDraw);
    expect(profile.permanent.mailInbox.at(-1)?.params).toEqual({
      scenarioId: s0.id,
      scenarioTitleKey: s0.titleKey,
    });

    const defeatCtx: SettleMatchContext = {
      scenarioId: s0.id,
      summary: makeSummary(2, 400),
      nowIso: 't3',
      offerSeed: 4,
    };
    const defeatRes: SettleMatchResult = settleMatch(profile, testMeta, defeatCtx);
    profile = defeatRes.profile;
    expect(defeatRes.outcome).toBe('defeat');
    expect(profile.permanent.mailInbox.at(-1)?.mailId).toBe(project.mails.sectorFailed);
    expect(profile.permanent.mailInbox.at(-1)?.params).toEqual({
      scenarioId: s0.id,
      scenarioTitleKey: s0.titleKey,
    });

    const win1 = settleMatch(profile, testMeta, {
      scenarioId: s0.id,
      summary: makeSummary(3, 300),
      nowIso: 't4',
      offerSeed: 5,
    });
    profile = win1.profile;
    expect(win1.outcome).toBe('victory');
    expect(win1.rewardCredits).toBe(project.sectorRewardCredits);
    expect(win1.offerGenerated).toBe(true);
    expect(profile.permanent.mailInbox.at(-1)?.mailId).toBe(project.mails.sectorCleared);
    expect(profile.permanent.mailInbox.at(-1)?.params).toEqual({
      scenarioId: s0.id,
      scenarioTitleKey: s0.titleKey,
      credits: project.sectorRewardCredits,
      research: 0,
      practice: 0,
    });

    const mailCountBeforeReplay = profile.permanent.mailInbox.length;
    const offerBeforeReplay: DirectiveOfferV1 | null = profile.activeCampaign?.pendingOffer ?? null;
    const replay = settleMatch(profile, testMeta, {
      scenarioId: s0.id,
      summary: makeSummary(1, 220),
      nowIso: 't5',
      offerSeed: 6,
    });
    profile = replay.profile;
    expect(replay.rewardCredits).toBe(0);
    expect(profile.permanent.mailInbox).toHaveLength(mailCountBeforeReplay);
    expect(profile.activeCampaign?.pendingOffer).toEqual(offerBeforeReplay);

    const choice = offerBeforeReplay?.choices[0];
    if (choice) profile = chooseDirective(profile, testMeta, choice);
    const complete = settleMatch(profile, testMeta, {
      scenarioId: s1.id,
      summary: makeSummary(1, 280),
      nowIso: 't6',
      offerSeed: 7,
    });
    profile = complete.profile;
    expect(complete.campaignCompleted).toBe(true);
    expect(complete.rewardCredits).toBe(
      project.sectorRewardCredits + project.completionRewardCredits,
    );
    expect(profile.activeCampaign?.pendingOffer).toBeNull();
    // P2-10: sectorCleared and projectComplete mails carry separate non-double-counted credit amounts.
    expect(profile.permanent.mailInbox.at(-2)?.mailId).toBe(project.mails.sectorCleared);
    expect(profile.permanent.mailInbox.at(-2)?.params).toEqual({
      scenarioId: s1.id,
      scenarioTitleKey: s1.titleKey,
      credits: project.sectorRewardCredits,
      research: 0,
      practice: 0,
    });
    expect(profile.permanent.mailInbox.at(-1)?.mailId).toBe(project.mails.projectComplete);
    expect(profile.permanent.mailInbox.at(-1)?.params).toEqual({
      projectId: project.id,
      projectTitleKey: project.titleKey,
      scenarioId: s1.id,
      scenarioTitleKey: s1.titleKey,
      credits: project.completionRewardCredits,
      research: 0,
      practice: 0,
    });
    const rec: ScenarioRecord | undefined = profile.permanent.records[s0.id];
    const hist: SectorOutcomeV1 | undefined = profile.activeCampaign?.sectorHistory.at(-1);
    expect(rec?.bestTicks).toBe(220);
    expect(hist?.scenarioId).toBe(s1.id);
    expect(abandonCampaign(profile).activeCampaign).toBeNull();
  });
});

describe('meta/progression (Foundry, Academy, Contract KPIs)', () => {
  it('sanitizes legacy v1 saves cleanly and strips locked Academy doctrines', () => {
    const { simDb, meta } = loadFixtures();
    const res = sanitizeProfile(
      {
        schemaVersion: 1,
        permanent: {
          currencies: { credits: 75 },
          equippedDoctrines: [
            contentId('frontline_td:doctrine_heavy_hub'),
            contentId('frontline_td:doctrine_sky_shield'),
          ],
        },
        activeCampaign: null,
      },
      simDb,
      meta,
    );

    expect(res.corrupted).toBeUndefined();
    expect(res.incompatibleFutureVersion).toBeUndefined();
    expect(res.sanitizedDroppedIds).toBe(true);
    expect(res.profile.permanent.currencies).toEqual({
      [CREDITS_CURRENCY_KEY]: 75,
      [RESEARCH_CURRENCY_KEY]: 0,
      [PRACTICE_CURRENCY_KEY]: 0,
    });
    expect(res.profile.permanent.equippedDoctrines).toEqual([
      contentId('frontline_td:doctrine_heavy_hub'),
    ]);
  });

  it('enforces Foundry prerequisites/budget and Academy unlock + zero-cost swap', () => {
    const { simDb, meta, s0 } = loadFixtures();
    const aaNodeId = contentId('frontline_td:foundry.aa_battery');
    const hangarNodeId = contentId('frontline_td:foundry.drone_hangar');
    const skyShieldId = contentId('frontline_td:doctrine_sky_shield');
    const droneSwarmId = contentId('frontline_td:doctrine_drone_swarm');

    let profile: PlayerProfileV1 = {
      ...createDefaultProfile(),
      permanent: {
        ...createDefaultProfile().permanent,
        currencies: { credits: 0, research: 120, practice: 90 },
      },
    };

    // Locked Academy doctrine cannot be equipped before unlock.
    expect(equipDoctrine(profile, meta, skyShieldId).permanent.equippedDoctrines).toEqual([]);

    // Prerequisite must be unlocked before child node.
    expect(unlockFoundryNode(profile, meta, hangarNodeId)).toBe(profile);
    profile = unlockFoundryNode(profile, meta, aaNodeId);
    expect(profile.permanent.simUnlocks).toContain(contentId('frontline_td:unlock.aa_battery'));
    expect(profile.permanent.currencies[RESEARCH_CURRENCY_KEY]).toBe(80);

    profile = unlockFoundryNode(profile, meta, hangarNodeId);
    expect(profile.permanent.simUnlocks).toEqual([
      contentId('frontline_td:unlock.aa_battery'),
      contentId('frontline_td:unlock.drone_hangar'),
    ]);
    expect(profile.permanent.currencies[RESEARCH_CURRENCY_KEY]).toBe(5);

    const nodes: ResolvedFoundryNode[] = resolveFoundryNodes(profile, meta);
    // P1-24: topological order guarantees prerequisites always precede dependents
    // (even when lexicographic IDs invert them, e.g. heavy_bay < tactical_radar).
    const idxOf = (id: string) => nodes.findIndex((n) => n.node.id === id);
    for (const entry of nodes) {
      for (const prereq of entry.node.prerequisites) {
        expect(idxOf(prereq), `${prereq} before ${entry.node.id}`).toBeLessThan(
          idxOf(entry.node.id),
        );
      }
    }
    expect(idxOf('frontline_td:foundry.tactical_radar')).toBeLessThan(
      idxOf('frontline_td:foundry.heavy_bay'),
    );
    expect(nodes.find((n) => n.node.id === hangarNodeId)?.status).toBe('unlocked');
    expect(
      nodes.find((n) => n.node.id === contentId('frontline_td:foundry.cryo_tower'))?.status,
    ).toBe('insufficient_research');

    profile = unlockAcademyDoctrine(profile, meta, skyShieldId);
    profile = unlockAcademyDoctrine(profile, meta, droneSwarmId);
    expect(profile.permanent.currencies[PRACTICE_CURRENCY_KEY]).toBe(5);
    profile = equipDoctrine(profile, meta, skyShieldId);
    expect(profile.permanent.equippedDoctrines).toEqual([skyShieldId]);
    // Zero-cost swap within same exclusive group refunds nothing and preserves unlock.
    profile = equipDoctrine(profile, meta, droneSwarmId);
    expect(profile.permanent.equippedDoctrines).toEqual([droneSwarmId]);
    expect(profile.permanent.currencies[PRACTICE_CURRENCY_KEY]).toBe(5);

    const setup = composeMatchSetup(simDb, meta, s0, profile, { seed: 7 });
    const playerCarry = setup.factions.find((f) => f.controller === 'local')?.carryIn;
    expect(playerCarry?.unlocks).toEqual([
      contentId('frontline_td:unlock.aa_battery'),
      contentId('frontline_td:unlock.drone_hangar'),
    ]);
    expect(playerCarry?.modifiers?.length ?? 0).toBeGreaterThan(0);
  });

  it('evaluates all 5 contract KPI metrics accurately and prevents replay KPI farming', () => {
    const { meta } = loadFixtures();
    const reconProject = meta.projects.byId('frontline_td:project_sector_recon');
    const redRidge = meta.projects.byId('frontline_td:project_red_ridge');
    expect(reconProject).toBeDefined();
    expect(redRidge).toBeDefined();
    if (!reconProject || !redRidge) return;

    const basePass = makeSummary(1, 1500);
    const baseFaction0 = basePass.factions[0];
    const baseFaction1 = basePass.factions[1];
    expect(baseFaction0).toBeDefined();
    expect(baseFaction1).toBeDefined();
    if (!baseFaction0 || !baseFaction1) return;

    const passSummary: MatchSummary = {
      ...basePass,
      factions: [
        {
          ...baseFaction0,
          capturesCompleted: 2,
          peakUnitsAlive: 35,
          powerOutEntityTicks: 50,
          interceptedCycles: 1,
        },
        baseFaction1,
      ],
    };

    const redEval: KpiEvaluationResult[] = evaluateContractKpis(
      redRidge.kpis ?? [],
      passSummary,
      1,
    );
    expect(redEval.every((k) => k.met)).toBe(true);

    // M3: defeat/draw (matchWon=false) must never mark max_* KPIs as met or grant rewards.
    const lossEval = evaluateContractKpis(redRidge.kpis ?? [], passSummary, 1, false);
    expect(lossEval.every((k) => !k.met)).toBe(true);
    expect(
      lossEval.every(
        (k) => k.rewardCredits === 0 && k.rewardResearch === 0 && k.rewardPractice === 0,
      ),
    ).toBe(true);

    const failSummary: MatchSummary = {
      ...passSummary,
      tick: 25000 as MatchSummary['tick'],
      factions: [
        {
          ...baseFaction0,
          capturesCompleted: 0,
          peakUnitsAlive: 10,
          powerOutEntityTicks: 550,
          interceptedCycles: 15,
        },
        baseFaction1,
      ],
    };
    expect(evaluateContractKpis(redRidge.kpis ?? [], failSummary, 1).every((k) => !k.met)).toBe(
      true,
    );
    expect(evaluateContractKpis(reconProject.kpis ?? [], failSummary, 1).every((k) => !k.met)).toBe(
      true,
    );

    let profile = startCampaign(createDefaultProfile(), meta, {
      projectId: reconProject.id,
      campaignId: 'recon_1',
      seed: 11,
      startedAt: 't0',
    });

    // Defeat in campaign settlement also reports every KPI as unmet with zero rewards.
    const defeatSummary: MatchSummary = { ...passSummary, winner: 2 };
    const defeatSettled = settleMatch(profile, meta, {
      scenarioId: contentId('frontline_td:sector_proto_01'),
      summary: defeatSummary,
      nowIso: 't0.5',
      offerSeed: 11,
    });
    expect(defeatSettled.outcome).toBe('defeat');
    expect(defeatSettled.kpiResults.length).toBeGreaterThan(0);
    expect(defeatSettled.kpiResults.every((k) => !k.met)).toBe(true);
    expect(defeatSettled.rewardCredits).toBe(0);
    expect(defeatSettled.rewardResearch).toBe(0);
    expect(defeatSettled.rewardPractice).toBe(0);

    const settled = settleMatch(profile, meta, {
      scenarioId: contentId('frontline_td:sector_proto_01'),
      summary: passSummary,
      nowIso: 't1',
      offerSeed: 12,
    });
    profile = settled.profile;
    expect(settled.campaignCompleted).toBe(true);
    // Base (80 + 100) + KPIs (30 + 30) = 240 credits; (20 + 25) + (15 + 10) = 70 research; (15 + 20) + (10 + 15) = 60 practice
    expect(settled.rewardCredits).toBe(240);
    expect(settled.rewardResearch).toBe(70);
    expect(settled.rewardPractice).toBe(60);

    // M4: sectorCleared mail includes KPI bonuses; projectComplete mail carries completion bonuses.
    const clearedMail = profile.permanent.mailInbox.at(-2);
    const completeMail = profile.permanent.mailInbox.at(-1);
    expect(clearedMail?.mailId).toBe(reconProject.mails.sectorCleared);
    expect(clearedMail?.params).toMatchObject({ credits: 140, research: 45, practice: 40 });
    expect(completeMail?.mailId).toBe(reconProject.mails.projectComplete);
    expect(completeMail?.params).toMatchObject({ credits: 100, research: 25, practice: 20 });

    const replay = settleMatch(profile, meta, {
      scenarioId: contentId('frontline_td:sector_proto_01'),
      summary: passSummary,
      nowIso: 't2',
      offerSeed: 13,
    });
    expect(replay.rewardCredits).toBe(0);
    expect(replay.rewardResearch).toBe(0);
    expect(replay.rewardPractice).toBe(0);
    expect(replay.kpiResults.every((k) => k.rewardCredits === 0)).toBe(true);
  });

  it('sends sectorCleared audit mail when credits are 0 but research or practice is awarded (M4)', () => {
    const { meta } = loadFixtures();
    const recon = meta.projects.byId('frontline_td:project_sector_recon');
    if (!recon) throw new Error('missing recon project');
    const reconSectorId = recon.sectors[0]?.scenarioId;
    if (!reconSectorId) throw new Error('missing recon sector');
    const researchOnlyProject: CampaignProjectDef = {
      ...recon,
      id: contentId('frontline_td:project_research_only'),
      sectorRewardCredits: 0,
      sectorRewardResearch: 30,
      sectorRewardPractice: 0,
      completionRewardCredits: 0,
      completionRewardResearch: 20,
      completionRewardPractice: 10,
      kpis: [],
    };
    const testMeta: MetaCatalog = {
      ...meta,
      projects: makeRegistry([researchOnlyProject]),
    };
    const profile = startCampaign(createDefaultProfile(), testMeta, {
      projectId: researchOnlyProject.id,
      campaignId: 'r_only',
      seed: 1,
      startedAt: 't0',
    });
    const res = settleMatch(profile, testMeta, {
      scenarioId: reconSectorId,
      summary: makeSummary(1, 500),
      nowIso: 't1',
      offerSeed: 2,
    });
    const clearedMail = res.profile.permanent.mailInbox.at(-2);
    expect(clearedMail?.mailId).toBe(researchOnlyProject.mails.sectorCleared);
    expect(clearedMail?.params).toMatchObject({ credits: 0, research: 30, practice: 0 });
  });

  it('calibrates nonlinear rate_bp modifiers within 0.1% of advertised percentages (Mt1)', () => {
    const { simDb, meta } = loadFixtures();
    const weaponRange = getStatDef('frontline_td:combat.weapon_range');
    const visionRange = getStatDef('frontline_td:vision.range');
    const buildCost = getStatDef('frontline_td:construction.build_cost');
    if (weaponRange === undefined || visionRange === undefined || buildCost === undefined) {
      throw new Error('missing registered stat defs');
    }
    const effectiveMulBp = (stat: StatDef, rateBp: number): number =>
      evaluateStat({ ...stat, max: 1_000_000, quantize: 'none' }, 10000, 0, rateBp, []);
    const findMod = (packId: string, statId: string): number => {
      const pack = meta.modifierPacks.byId(packId);
      const eff = pack?.effects.find(
        (e): e is Extract<(typeof pack.effects)[number], { kind: 'modifier' }> =>
          e.kind === 'modifier' && e.stat === statId,
      );
      if (eff === undefined) throw new Error(`missing modifier ${statId} in ${packId}`);
      return eff.value;
    };

    const armorPierceRange = findMod('frontline_td:doctrine_armor_pierce', weaponRange.id);
    expect(Math.abs(effectiveMulBp(weaponRange, armorPierceRange) - 11500)).toBeLessThanOrEqual(10);

    const skyShieldRange = findMod('frontline_td:doctrine_sky_shield', weaponRange.id);
    expect(Math.abs(effectiveMulBp(weaponRange, skyShieldRange) - 12500)).toBeLessThanOrEqual(10);

    const skyShieldCost = findMod('frontline_td:doctrine_sky_shield', buildCost.id);
    expect(Math.abs(effectiveMulBp(buildCost, skyShieldCost) - 10500)).toBeLessThanOrEqual(10);

    const archRange = findMod('frontline_td:bonus_citadel_to_archipelago', weaponRange.id);
    expect(Math.abs(effectiveMulBp(weaponRange, archRange) - 11500)).toBeLessThanOrEqual(10);

    const radar = simDb.structures.byId('frontline_td:tactical_radar');
    const radarVision = radar?.factionGrant?.modifiers.find(
      (m) => m.stat === visionRange.id,
    )?.value;
    const radarRange = radar?.factionGrant?.modifiers.find((m) => m.stat === weaponRange.id)?.value;
    expect(radarVision).toBeDefined();
    expect(radarRange).toBeDefined();
    if (radarVision !== undefined && radarRange !== undefined) {
      expect(Math.abs(effectiveMulBp(visionRange, radarVision) - 11500)).toBeLessThanOrEqual(10);
      expect(Math.abs(effectiveMulBp(weaponRange, radarRange) - 11000)).toBeLessThanOrEqual(10);
    }
  });
});
