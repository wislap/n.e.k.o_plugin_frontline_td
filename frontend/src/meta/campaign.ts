import type { ContentId } from '../core/index';
import type { MetaCatalog, ScenarioDef } from '../content/meta';
import type { MatchOutcome, MatchSummary } from '../protocol/index';
import {
  CREDITS_CURRENCY_KEY,
  MAX_SECTOR_HISTORY,
  PRACTICE_CURRENCY_KEY,
  RESEARCH_CURRENCY_KEY,
  appendMailInstance,
  normalizeSeed,
  type ActiveCampaignV1,
  type PlayerProfileV1,
  type ScenarioRecord,
} from './profile';
import { evaluateContractKpis, isDoctrineUnlocked, type KpiEvaluationResult } from './progression';
import { drawDirectiveChoices, resolveAvailableSectors, validateEquippedDoctrines } from './rules';

export interface StartCampaignParams {
  readonly projectId: ContentId;
  readonly campaignId: string;
  readonly seed: number;
  readonly startedAt: string;
  readonly onboardingMailId?: ContentId;
}

export interface SettleMatchContext {
  readonly scenarioId: ContentId;
  readonly summary: MatchSummary;
  readonly nowIso: string;
  readonly offerSeed: number;
}

export interface SettleMatchResult {
  readonly profile: PlayerProfileV1;
  readonly outcome: MatchOutcome;
  readonly rewardCredits: number;
  readonly rewardResearch: number;
  readonly rewardPractice: number;
  readonly kpiResults: readonly KpiEvaluationResult[];
  readonly offerGenerated: boolean;
  readonly campaignCompleted: boolean;
}

export function startCampaign(
  profile: PlayerProfileV1,
  metaCatalog: MetaCatalog,
  params: StartCampaignParams,
): PlayerProfileV1 {
  const project = metaCatalog.projects.byId(params.projectId);
  if (project === undefined) {
    throw new Error(`unknown campaign project '${params.projectId}'`);
  }

  let nextMailInbox = profile.permanent.mailInbox;
  if (
    params.onboardingMailId !== undefined &&
    metaCatalog.mails.byId(params.onboardingMailId) !== undefined
  ) {
    nextMailInbox = appendMailInstance(nextMailInbox, params.onboardingMailId, params.startedAt);
  }

  return {
    ...profile,
    permanent: {
      ...profile.permanent,
      mailInbox: nextMailInbox,
    },
    activeCampaign: {
      campaignId: params.campaignId,
      projectId: project.id,
      seed: normalizeSeed(params.seed),
      startedAt: params.startedAt,
      conqueredSectors: [],
      activeDirectives: [],
      pendingOffer: null,
      sectorHistory: [],
    },
  };
}

export function equipDoctrine(
  profile: PlayerProfileV1,
  metaCatalog: MetaCatalog,
  doctrineId: ContentId,
  options?: { readonly toggle?: boolean },
): PlayerProfileV1 {
  const pack = metaCatalog.modifierPacks.byId(doctrineId);
  if (pack === undefined || pack.kind !== 'doctrine' || !isDoctrineUnlocked(profile, pack)) {
    return profile;
  }

  const clean = validateEquippedDoctrines(
    profile.permanent.equippedDoctrines,
    metaCatalog,
    profile.permanent.metaUnlocks,
  );
  const alreadyEquipped = clean.includes(pack.id);
  if (alreadyEquipped) {
    if (options?.toggle === false) {
      return profile;
    }
    return {
      ...profile,
      permanent: {
        ...profile.permanent,
        equippedDoctrines: clean.filter((id) => id !== pack.id),
      },
    };
  }

  const targetGroup = pack.exclusiveGroup ?? pack.id;
  const remaining = clean.filter((id) => {
    const existing = metaCatalog.modifierPacks.byId(id);
    if (existing === undefined) return false;
    return (existing.exclusiveGroup ?? existing.id) !== targetGroup;
  });

  return {
    ...profile,
    permanent: {
      ...profile.permanent,
      equippedDoctrines: validateEquippedDoctrines(
        [...remaining, pack.id],
        metaCatalog,
        profile.permanent.metaUnlocks,
      ),
    },
  };
}

function resolveMatchOutcome(scenario: ScenarioDef, summary: MatchSummary): MatchOutcome {
  if (summary.winner < 0) {
    return 'draw';
  }
  const localFaction = scenario.factions.find((f) => f.controller === 'local');
  if (localFaction !== undefined) {
    if (Number(localFaction.id) === summary.winner) {
      return 'victory';
    }
    const alliedWinner = scenario.relations.some(
      (rel) =>
        rel.relation === 'allied' &&
        ((Number(rel.a) === Number(localFaction.id) && Number(rel.b) === summary.winner) ||
          (Number(rel.b) === Number(localFaction.id) && Number(rel.a) === summary.winner)),
    );
    return alliedWinner ? 'victory' : 'defeat';
  }
  const firstFaction = summary.factions[0];
  if (firstFaction !== undefined) {
    return Number(firstFaction.faction) === summary.winner ? 'victory' : 'defeat';
  }
  return 'defeat';
}

export function settleMatch(
  profile: PlayerProfileV1,
  metaCatalog: MetaCatalog,
  ctx: SettleMatchContext,
): SettleMatchResult {
  const scenario = metaCatalog.scenarios.byId(ctx.scenarioId);
  if (!ctx.summary.ended || scenario === undefined) {
    return {
      profile,
      outcome: 'defeat',
      rewardCredits: 0,
      rewardResearch: 0,
      rewardPractice: 0,
      kpiResults: [],
      offerGenerated: false,
      campaignCompleted: false,
    };
  }

  const outcome = resolveMatchOutcome(scenario, ctx.summary);
  const matchTicks = Math.max(0, Math.trunc(ctx.summary.tick));
  const localFactionId = Number(
    scenario.factions.find((f) => f.controller === 'local')?.id ??
      ctx.summary.factions[0]?.faction ??
      0,
  );

  const prevRecord = profile.permanent.records[ctx.scenarioId];
  const nextRecord: ScenarioRecord = {
    attempts: (prevRecord?.attempts ?? 0) + 1,
    wins: (prevRecord?.wins ?? 0) + (outcome === 'victory' ? 1 : 0),
    bestTicks:
      outcome === 'victory'
        ? prevRecord?.bestTicks !== null && prevRecord?.bestTicks !== undefined
          ? Math.min(prevRecord.bestTicks, matchTicks)
          : matchTicks
        : (prevRecord?.bestTicks ?? null),
    lastPlayedAt: ctx.nowIso,
  };

  let rewardCredits = 0;
  let rewardResearch = 0;
  let rewardPractice = 0;
  let kpiResults: KpiEvaluationResult[] = [];
  let offerGenerated = false;
  let campaignCompleted = false;
  let nextCampaign: ActiveCampaignV1 | null = profile.activeCampaign;
  let nextMailInbox = [...profile.permanent.mailInbox];

  if (profile.activeCampaign !== null) {
    const campaign = profile.activeCampaign;
    const project = metaCatalog.projects.byId(campaign.projectId);
    const isProjectSector =
      project !== undefined && project.sectors.some((s) => s.scenarioId === ctx.scenarioId);

    let nextHistory = campaign.sectorHistory;
    if (isProjectSector) {
      const appended = [
        ...campaign.sectorHistory,
        {
          scenarioId: ctx.scenarioId,
          outcome,
          tick: matchTicks,
          playedAt: ctx.nowIso,
        },
      ];
      nextHistory =
        appended.length > MAX_SECTOR_HISTORY
          ? appended.slice(appended.length - MAX_SECTOR_HISTORY)
          : appended;
    }

    let nextConquered = [...campaign.conqueredSectors];
    let nextPendingOffer = campaign.pendingOffer;

    if (project !== undefined && isProjectSector) {
      const before = resolveAvailableSectors(project, campaign.conqueredSectors);
      const isSectorUnlocked = before.unlocked.includes(ctx.scenarioId);
      const alreadyConquered = campaign.conqueredSectors.includes(ctx.scenarioId);

      let sectorCredits = 0;
      let sectorResearch = 0;
      let sectorPractice = 0;
      let kpiCredits = 0;
      let kpiResearch = 0;
      let kpiPractice = 0;
      let completionCredits = 0;
      let completionResearch = 0;
      let completionPractice = 0;

      const won = outcome === 'victory';
      const grantKpis = won && isSectorUnlocked && !alreadyConquered;
      if (project.kpis !== undefined && project.kpis.length > 0) {
        kpiResults = evaluateContractKpis(
          project.kpis,
          ctx.summary,
          localFactionId,
          won,
          grantKpis,
        );
      }

      if (won && isSectorUnlocked) {
        if (!alreadyConquered) {
          nextConquered = [...campaign.conqueredSectors, ctx.scenarioId];
          sectorCredits = Math.max(0, Math.trunc(project.sectorRewardCredits));
          sectorResearch = Math.max(0, Math.trunc(project.sectorRewardResearch ?? 0));
          sectorPractice = Math.max(0, Math.trunc(project.sectorRewardPractice ?? 0));
          for (const kpi of kpiResults) {
            kpiCredits += kpi.rewardCredits;
            kpiResearch += kpi.rewardResearch;
            kpiPractice += kpi.rewardPractice;
          }
        }

        const after = resolveAvailableSectors(project, nextConquered);
        if (!before.completed && after.completed) {
          campaignCompleted = true;
          completionCredits = Math.max(0, Math.trunc(project.completionRewardCredits));
          completionResearch = Math.max(0, Math.trunc(project.completionRewardResearch ?? 0));
          completionPractice = Math.max(0, Math.trunc(project.completionRewardPractice ?? 0));
        }

        rewardCredits += sectorCredits + kpiCredits + completionCredits;
        rewardResearch += sectorResearch + kpiResearch + completionResearch;
        rewardPractice += sectorPractice + kpiPractice + completionPractice;

        if (after.completed) {
          nextPendingOffer = null;
        } else if (!alreadyConquered && campaign.pendingOffer === null) {
          const choices = drawDirectiveChoices(
            project.directivePool,
            campaign.activeDirectives,
            ctx.offerSeed,
            3,
          );
          if (choices.length > 0) {
            nextPendingOffer = {
              scenarioId: ctx.scenarioId,
              choices,
            };
            offerGenerated = true;
          }
        }
      }

      const pushProjectMail = (
        mailId: ContentId,
        params: Readonly<Record<string, string | number>>,
      ): void => {
        if (metaCatalog.mails.byId(mailId) === undefined) {
          return;
        }
        nextMailInbox = appendMailInstance(nextMailInbox, mailId, ctx.nowIso, params);
      };

      const sectorTotalCredits = sectorCredits + kpiCredits;
      const sectorTotalResearch = sectorResearch + kpiResearch;
      const sectorTotalPractice = sectorPractice + kpiPractice;

      if (won) {
        if (sectorTotalCredits > 0 || sectorTotalResearch > 0 || sectorTotalPractice > 0) {
          pushProjectMail(project.mails.sectorCleared, {
            scenarioId: scenario.id,
            scenarioTitleKey: scenario.titleKey,
            credits: sectorTotalCredits,
            research: sectorTotalResearch,
            practice: sectorTotalPractice,
          });
        }
      } else if (!alreadyConquered && isSectorUnlocked) {
        if (outcome === 'draw') {
          pushProjectMail(project.mails.sectorDraw, {
            scenarioId: scenario.id,
            scenarioTitleKey: scenario.titleKey,
          });
        } else {
          pushProjectMail(project.mails.sectorFailed, {
            scenarioId: scenario.id,
            scenarioTitleKey: scenario.titleKey,
          });
        }
      }

      if (campaignCompleted) {
        pushProjectMail(project.mails.projectComplete, {
          projectId: project.id,
          projectTitleKey: project.titleKey,
          scenarioId: scenario.id,
          scenarioTitleKey: scenario.titleKey,
          credits: completionCredits,
          research: completionResearch,
          practice: completionPractice,
        });
      }
    }

    nextCampaign = {
      ...campaign,
      conqueredSectors: nextConquered,
      pendingOffer: nextPendingOffer,
      sectorHistory: nextHistory,
    };
  }

  const prevCredits = profile.permanent.currencies[CREDITS_CURRENCY_KEY] ?? 0;
  const prevResearch = profile.permanent.currencies[RESEARCH_CURRENCY_KEY] ?? 0;
  const prevPractice = profile.permanent.currencies[PRACTICE_CURRENCY_KEY] ?? 0;
  const nextProfile: PlayerProfileV1 = {
    ...profile,
    permanent: {
      ...profile.permanent,
      currencies: {
        ...profile.permanent.currencies,
        [CREDITS_CURRENCY_KEY]: prevCredits + rewardCredits,
        [RESEARCH_CURRENCY_KEY]: prevResearch + rewardResearch,
        [PRACTICE_CURRENCY_KEY]: prevPractice + rewardPractice,
      },
      records: {
        ...profile.permanent.records,
        [ctx.scenarioId]: nextRecord,
      },
      mailInbox: nextMailInbox,
      stats: {
        matchesPlayed: profile.permanent.stats.matchesPlayed + 1,
        matchesWon: profile.permanent.stats.matchesWon + (outcome === 'victory' ? 1 : 0),
        campaignsCompleted:
          profile.permanent.stats.campaignsCompleted + (campaignCompleted ? 1 : 0),
        totalTicksPlayed: profile.permanent.stats.totalTicksPlayed + matchTicks,
      },
    },
    activeCampaign: nextCampaign,
  };

  return {
    profile: nextProfile,
    outcome,
    rewardCredits,
    rewardResearch,
    rewardPractice,
    kpiResults,
    offerGenerated,
    campaignCompleted,
  };
}

export function chooseDirective(
  profile: PlayerProfileV1,
  metaCatalog: MetaCatalog,
  directiveId: ContentId,
): PlayerProfileV1 {
  const campaign = profile.activeCampaign;
  if (campaign === null || campaign.pendingOffer === null) {
    return profile;
  }
  if (!campaign.pendingOffer.choices.includes(directiveId)) {
    return profile;
  }
  const pack = metaCatalog.modifierPacks.byId(directiveId);
  if (pack === undefined || pack.kind !== 'directive') {
    return profile;
  }

  const nextDirectives = campaign.activeDirectives.includes(directiveId)
    ? campaign.activeDirectives
    : [...campaign.activeDirectives, directiveId];

  return {
    ...profile,
    activeCampaign: {
      ...campaign,
      activeDirectives: nextDirectives,
      pendingOffer: null,
    },
  };
}

export function markMailRead(profile: PlayerProfileV1, instanceId: string): PlayerProfileV1 {
  const idx = profile.permanent.mailInbox.findIndex((entry) => entry.instanceId === instanceId);
  if (idx < 0) {
    return profile;
  }
  const entry = profile.permanent.mailInbox[idx];
  if (entry === undefined || entry.read) {
    return profile;
  }
  return {
    ...profile,
    permanent: {
      ...profile.permanent,
      mailInbox: profile.permanent.mailInbox.map((item, i) =>
        i === idx ? { ...item, read: true } : item,
      ),
    },
  };
}

export function abandonCampaign(profile: PlayerProfileV1): PlayerProfileV1 {
  if (profile.activeCampaign === null) {
    return profile;
  }
  return {
    ...profile,
    activeCampaign: null,
  };
}
