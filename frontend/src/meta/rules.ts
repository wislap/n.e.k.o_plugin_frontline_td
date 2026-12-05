import { createRngState, rngNextIntBelow } from '../core/index';
import type { ContentId } from '../core/index';
import type { CampaignProjectDef, MetaCatalog, ModifierPackDef } from '../content/meta';

const DIRECTIVE_RNG_STREAM = 'meta.directives';

export interface AvailableSectorsResult {
  readonly unlocked: ContentId[];
  readonly conquered: ContentId[];
  readonly completed: boolean;
}

export interface ResolvedDoctrineGroup {
  readonly groupId: ContentId;
  readonly titleKey: string;
  readonly equippedId: ContentId | null;
  readonly options: readonly ModifierPackDef[];
}

export function validateEquippedDoctrines(
  equipped: readonly string[],
  metaCatalog: MetaCatalog,
  unlockedMetaIds?: readonly ContentId[],
): ContentId[] {
  const byGroup = new Map<ContentId, ContentId>();
  const unlockedSet = unlockedMetaIds !== undefined ? new Set<ContentId>(unlockedMetaIds) : null;

  for (const doctrineId of equipped) {
    const pack = metaCatalog.modifierPacks.byId(doctrineId);
    if (pack === undefined || pack.kind !== 'doctrine') {
      continue;
    }
    if (unlockedSet !== null && (pack.unlockCostPractice ?? 0) > 0 && !unlockedSet.has(pack.id)) {
      continue;
    }
    const groupKey = pack.exclusiveGroup ?? pack.id;
    byGroup.set(groupKey, pack.id);
  }

  return [...byGroup.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, id]) => id);
}

export function resolveDoctrineGroups(
  metaCatalog: MetaCatalog,
  equippedDoctrines: readonly ContentId[],
  unlockedMetaIds?: readonly ContentId[],
): ResolvedDoctrineGroup[] {
  const cleanEquipped = validateEquippedDoctrines(equippedDoctrines, metaCatalog, unlockedMetaIds);
  const equippedByGroup = new Map<ContentId, ContentId>();
  for (const doctrineId of cleanEquipped) {
    const pack = metaCatalog.modifierPacks.byId(doctrineId);
    if (pack !== undefined) {
      equippedByGroup.set(pack.exclusiveGroup ?? pack.id, pack.id);
    }
  }

  const optionsByGroup = new Map<ContentId, ModifierPackDef[]>();
  for (const pack of metaCatalog.modifierPacks.list) {
    if (pack.kind !== 'doctrine') {
      continue;
    }
    const groupId = pack.exclusiveGroup ?? pack.id;
    const list = optionsByGroup.get(groupId);
    if (list !== undefined) {
      list.push(pack);
    } else {
      optionsByGroup.set(groupId, [pack]);
    }
  }

  return metaCatalog.doctrineGroups.list.map((group) => ({
    groupId: group.id,
    titleKey: group.titleKey,
    equippedId: equippedByGroup.get(group.id) ?? null,
    options: optionsByGroup.get(group.id) ?? [],
  }));
}

export function resolveAvailableSectors(
  project: CampaignProjectDef,
  conqueredSectors: readonly ContentId[],
): AvailableSectorsResult {
  const sectorIds = new Set<ContentId>(project.sectors.map((s) => s.scenarioId));
  const conqueredSet = new Set<ContentId>();
  for (const id of conqueredSectors) {
    if (sectorIds.has(id)) {
      conqueredSet.add(id);
    }
  }

  const neighborUnlocked = new Set<ContentId>();
  for (const sector of project.sectors) {
    if (!conqueredSet.has(sector.scenarioId)) {
      continue;
    }
    for (const edge of sector.neighbors) {
      if (sectorIds.has(edge.targetScenarioId)) {
        neighborUnlocked.add(edge.targetScenarioId);
      }
    }
  }

  const unlocked: ContentId[] = [];
  const conquered: ContentId[] = [];
  for (const sector of project.sectors) {
    if (conqueredSet.has(sector.scenarioId)) {
      conquered.push(sector.scenarioId);
    }
    if (sector.isStart || neighborUnlocked.has(sector.scenarioId)) {
      unlocked.push(sector.scenarioId);
    }
  }

  const completed =
    project.sectors.length > 0 &&
    project.sectors.every((sector) => conqueredSet.has(sector.scenarioId));

  return { unlocked, conquered, completed };
}

export function resolveBorderBonusesForSector(
  project: CampaignProjectDef,
  targetScenarioId: ContentId,
  conqueredSectors: readonly ContentId[],
): ContentId[] {
  const conqueredSet = new Set<ContentId>(conqueredSectors);
  const bonuses = new Set<ContentId>();

  for (const sector of project.sectors) {
    if (sector.scenarioId === targetScenarioId) {
      continue;
    }
    if (!conqueredSet.has(sector.scenarioId)) {
      continue;
    }
    for (const edge of sector.neighbors) {
      if (edge.targetScenarioId === targetScenarioId && edge.borderBonusPackId !== undefined) {
        bonuses.add(edge.borderBonusPackId);
      }
    }
  }

  return [...bonuses];
}

export function drawDirectiveChoices(
  pool: readonly ContentId[],
  alreadyActive: readonly ContentId[],
  seed: number,
  count = 3,
): ContentId[] {
  if (count <= 0) {
    return [];
  }
  const activeSet = new Set<ContentId>(alreadyActive);
  const candidates: ContentId[] = [];
  const seen = new Set<ContentId>();
  for (const id of pool) {
    if (!activeSet.has(id) && !seen.has(id)) {
      seen.add(id);
      candidates.push(id);
    }
  }

  if (candidates.length === 0) {
    return [];
  }

  const safeSeed = Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : 0;
  const rng = createRngState(safeSeed, DIRECTIVE_RNG_STREAM);
  const take = Math.min(Math.trunc(count), candidates.length);
  const chosen: ContentId[] = [];

  for (let i = 0; i < take; i++) {
    const remaining = candidates.length - i;
    const pickOffset = rngNextIntBelow(rng, remaining);
    const pickIdx = i + pickOffset;
    const picked = candidates[pickIdx];
    const current = candidates[i];
    if (picked !== undefined && current !== undefined) {
      candidates[pickIdx] = current;
      candidates[i] = picked;
      chosen.push(picked);
    }
  }

  return chosen;
}
