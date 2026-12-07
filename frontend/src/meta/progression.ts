import type { ContentId } from '../core/index';
import type {
  CampaignProjectDef,
  ContractKpiDef,
  ContractKpiMetric,
  FoundryNodeDef,
  MetaCatalog,
  ModifierPackDef,
} from '../content/meta';
import type { MatchSummary } from '../protocol/index';
import { PRACTICE_CURRENCY_KEY, RESEARCH_CURRENCY_KEY, type PlayerProfileV1 } from './profile';

export interface KpiEvaluationResult {
  readonly kpiId: ContentId;
  readonly titleKey: string;
  readonly descKey: string;
  readonly metric: ContractKpiMetric;
  readonly threshold: number;
  readonly actual: number;
  readonly met: boolean;
  readonly rewardCredits: number;
  readonly rewardResearch: number;
  readonly rewardPractice: number;
}

type FoundryNodeStatus = 'unlocked' | 'available' | 'insufficient_research' | 'locked_prereq';

export interface ResolvedFoundryNode {
  readonly node: FoundryNodeDef;
  readonly status: FoundryNodeStatus;
  readonly missingPrerequisites: readonly ContentId[];
}

function sortContentIds(ids: Iterable<ContentId>): ContentId[] {
  return [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function readKpiActual(
  metric: ContractKpiMetric,
  summary: MatchSummary,
  localFactionId: number,
): number {
  const factionSummary =
    summary.factions.find((f) => Number(f.faction) === localFactionId) ?? summary.factions[0];
  switch (metric) {
    case 'max_duration_ticks':
      return Math.max(0, Math.trunc(summary.tick));
    case 'max_power_out_ticks':
      return factionSummary?.powerOutEntityTicks ?? 0;
    case 'max_intercepted_cycles':
      return factionSummary?.interceptedCycles ?? 0;
    case 'min_peak_units':
      return factionSummary?.peakUnitsAlive ?? 0;
    case 'min_captures':
      return factionSummary?.capturesCompleted ?? 0;
  }
}

function isKpiThresholdMet(metric: ContractKpiMetric, actual: number, threshold: number): boolean {
  switch (metric) {
    case 'max_duration_ticks':
    case 'max_power_out_ticks':
    case 'max_intercepted_cycles':
      return actual <= threshold;
    case 'min_peak_units':
    case 'min_captures':
      return actual >= threshold;
  }
}

export function evaluateContractKpis(
  kpis: readonly ContractKpiDef[],
  summary: MatchSummary,
  localFactionId: number,
  matchWon = true,
  grantRewards = matchWon,
): KpiEvaluationResult[] {
  return kpis.map((kpi) => {
    const actual = readKpiActual(kpi.metric, summary, localFactionId);
    const met = matchWon && isKpiThresholdMet(kpi.metric, actual, kpi.threshold);
    const rewardFactor = met && grantRewards ? 1 : 0;
    return {
      kpiId: kpi.id,
      titleKey: kpi.titleKey,
      descKey: kpi.descKey,
      metric: kpi.metric,
      threshold: kpi.threshold,
      actual,
      met,
      rewardCredits: Math.max(0, Math.trunc(kpi.rewardCredits)) * rewardFactor,
      rewardResearch: Math.max(0, Math.trunc(kpi.rewardResearch)) * rewardFactor,
      rewardPractice: Math.max(0, Math.trunc(kpi.rewardPractice)) * rewardFactor,
    };
  });
}

export function isDoctrineUnlocked(profile: PlayerProfileV1, pack: ModifierPackDef): boolean {
  const cost = pack.unlockCostPractice ?? 0;
  return cost <= 0 || profile.permanent.metaUnlocks.includes(pack.id);
}

function foundryNodeDepth(
  nodeId: ContentId,
  metaCatalog: MetaCatalog,
  memo: Map<ContentId, number>,
  visiting: Set<ContentId>,
): number {
  const cached = memo.get(nodeId);
  if (cached !== undefined) {
    return cached;
  }
  if (visiting.has(nodeId)) {
    return 0;
  }
  visiting.add(nodeId);
  const node = metaCatalog.foundryNodes.byId(nodeId);
  let depth = 0;
  if (node !== undefined) {
    for (const prereqId of node.prerequisites) {
      if (metaCatalog.foundryNodes.byId(prereqId) !== undefined) {
        depth = Math.max(depth, 1 + foundryNodeDepth(prereqId, metaCatalog, memo, visiting));
      }
    }
  }
  visiting.delete(nodeId);
  memo.set(nodeId, depth);
  return depth;
}

export function resolveFoundryNodes(
  profile: PlayerProfileV1,
  metaCatalog: MetaCatalog,
): ResolvedFoundryNode[] {
  const simUnlockSet = new Set<ContentId>(profile.permanent.simUnlocks);
  const research = profile.permanent.currencies[RESEARCH_CURRENCY_KEY] ?? 0;
  const depthMemo = new Map<ContentId, number>();
  const visiting = new Set<ContentId>();
  // Topologically order by prerequisite DAG depth ascending (tie-break by id)
  // so prerequisites always precede their dependents (e.g. tactical_radar -> heavy_bay).
  const orderedNodes = [...metaCatalog.foundryNodes.list].sort(
    (a, b) =>
      foundryNodeDepth(a.id, metaCatalog, depthMemo, visiting) -
        foundryNodeDepth(b.id, metaCatalog, depthMemo, visiting) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  return orderedNodes.map((node) => {
    const missingPrerequisites: ContentId[] = [];
    for (const prereqId of node.prerequisites) {
      const prereqNode = metaCatalog.foundryNodes.byId(prereqId);
      if (prereqNode === undefined || !simUnlockSet.has(prereqNode.unlockId)) {
        missingPrerequisites.push(prereqId);
      }
    }

    let status: FoundryNodeStatus;
    if (simUnlockSet.has(node.unlockId)) {
      status = 'unlocked';
    } else if (missingPrerequisites.length > 0) {
      status = 'locked_prereq';
    } else if (research < node.costResearch) {
      status = 'insufficient_research';
    } else {
      status = 'available';
    }

    return { node, status, missingPrerequisites };
  });
}

export function unlockFoundryNode(
  profile: PlayerProfileV1,
  metaCatalog: MetaCatalog,
  nodeId: ContentId,
): PlayerProfileV1 {
  const node = metaCatalog.foundryNodes.byId(nodeId);
  if (node === undefined) {
    return profile;
  }
  if (profile.permanent.simUnlocks.includes(node.unlockId)) {
    return profile;
  }
  const simUnlockSet = new Set<ContentId>(profile.permanent.simUnlocks);
  for (const prereqId of node.prerequisites) {
    const prereqNode = metaCatalog.foundryNodes.byId(prereqId);
    if (prereqNode === undefined || !simUnlockSet.has(prereqNode.unlockId)) {
      return profile;
    }
  }
  const research = profile.permanent.currencies[RESEARCH_CURRENCY_KEY] ?? 0;
  if (research < node.costResearch) {
    return profile;
  }

  return {
    ...profile,
    permanent: {
      ...profile.permanent,
      simUnlocks: sortContentIds([...profile.permanent.simUnlocks, node.unlockId]),
      currencies: {
        ...profile.permanent.currencies,
        [RESEARCH_CURRENCY_KEY]: research - node.costResearch,
      },
    },
  };
}

export function unlockAcademyDoctrine(
  profile: PlayerProfileV1,
  metaCatalog: MetaCatalog,
  doctrineId: ContentId,
): PlayerProfileV1 {
  const pack = metaCatalog.modifierPacks.byId(doctrineId);
  if (pack === undefined || pack.kind !== 'doctrine') {
    return profile;
  }
  const cost = pack.unlockCostPractice ?? 0;
  if (cost <= 0 || profile.permanent.metaUnlocks.includes(pack.id)) {
    return profile;
  }
  const practice = profile.permanent.currencies[PRACTICE_CURRENCY_KEY] ?? 0;
  if (practice < cost) {
    return profile;
  }

  return {
    ...profile,
    permanent: {
      ...profile.permanent,
      metaUnlocks: sortContentIds([...profile.permanent.metaUnlocks, pack.id]),
      currencies: {
        ...profile.permanent.currencies,
        [PRACTICE_CURRENCY_KEY]: practice - cost,
      },
    },
  };
}

export function resolveDefaultProject(metaCatalog: MetaCatalog): CampaignProjectDef | undefined {
  return metaCatalog.projects.list.find((p) => p.isDefault) ?? metaCatalog.projects.list[0];
}
