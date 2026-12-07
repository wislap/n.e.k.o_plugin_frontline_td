// Pure tactical & planetary intelligence compiler for the 3D War Table:
// reads real campaign contracts, scenario garrisons, starter stocks, and map
// topography directly from ContentDb & MetaCatalog (zero hardcoded unit lists
// or namespace prefixes) so both Galaxy Orrery and Tactical Hologram stay live.
import type {
  WarTableIntel,
  WarTablePlanetIntel,
  WarTablePoiIntel,
  WarTableProjectBrief,
  WarTableSectorBrief,
  WarTableStockItem,
  WarTableTacticalIntel,
  WarTableUnitCount,
} from '../client/war-table-store';
import { localName, type ContentDb } from '../content/index';
import type { MetaCatalog } from '../content/meta';
import type { ContentId } from '../core/index';
import { resolveAvailableSectors, resolveBorderBonusesForSector } from '../meta/index';

interface OrbitPreset {
  readonly biome: WarTablePlanetIntel['biome'];
  readonly orbitRadius: number;
  readonly orbitAngleRad: number;
}

const PLANET_ORBITS: Readonly<Record<string, OrbitPreset>> = {
  sector_proto_01: { biome: 'outpost', orbitRadius: 0.28, orbitAngleRad: 0.55 },
  sector_canyon_02: { biome: 'canyon', orbitRadius: 0.47, orbitAngleRad: 2.35 },
  sector_citadel_03: { biome: 'citadel', orbitRadius: 0.66, orbitAngleRad: 4.05 },
  sector_archipelago_04: { biome: 'archipelago', orbitRadius: 0.84, orbitAngleRad: 5.55 },
};

const HEAVY_UNIT_HP_THRESHOLD = 100;

function isAirUnit(simDb: ContentDb, unitId: ContentId): boolean {
  return simDb.units.byId(unitId)?.domain === 'air';
}

function isHeavyUnit(simDb: ContentDb, unitId: ContentId): boolean {
  const unit = simDb.units.byId(unitId);
  return unit !== undefined && (unit.armorMilli > 0 || unit.hp >= HEAVY_UNIT_HP_THRESHOLD);
}

function unitTitleKey(unitId: ContentId): string {
  return `unit.${localName(unitId)}`;
}

function buildScenarioThreatStats(
  simDb: ContentDb,
  metaCatalog: MetaCatalog,
  scenarioId: ContentId,
): {
  readonly totalEnemies: number;
  readonly hasAirThreat: boolean;
  readonly hasHeavyThreat: boolean;
  readonly ruinCount: number;
} {
  const scenario = metaCatalog.scenarios.byId(scenarioId);
  if (scenario === undefined) {
    return { totalEnemies: 0, hasAirThreat: false, hasHeavyThreat: false, ruinCount: 0 };
  }
  const enemyFaction = scenario.factions.find((f) => f.controller === 'director');
  let totalEnemies = 0;
  let hasAirThreat = false;
  let hasHeavyThreat = false;
  for (const u of enemyFaction?.units ?? []) {
    totalEnemies += u.count;
    if (isAirUnit(simDb, u.unit)) hasAirThreat = true;
    if (isHeavyUnit(simDb, u.unit)) hasHeavyThreat = true;
  }
  return {
    totalEnemies,
    hasAirThreat,
    hasHeavyThreat,
    ruinCount: scenario.neutralRuins?.length ?? 0,
  };
}

export function buildWarTableTacticalIntel(
  simDb: ContentDb,
  metaCatalog: MetaCatalog,
  scenarioId: ContentId | null,
): WarTableTacticalIntel | null {
  const scenario =
    (scenarioId !== null ? metaCatalog.scenarios.byId(scenarioId) : undefined) ??
    metaCatalog.scenarios.list[0];
  if (scenario === undefined) return null;
  const map = simDb.maps.byId(scenario.mapId);
  if (map === undefined) return null;

  const { width, height, heights, surfaces } = map.grid;
  let maxElevation = 0;
  for (let i = 0; i < heights.length; i += 1) {
    const h = heights[i] ?? 0;
    if (h > maxElevation) maxElevation = h;
  }

  let waterCells = 0;
  let oreCells = 0;
  let forestCells = 0;
  for (let i = 0; i < surfaces.length; i += 1) {
    const surf = simDb.surfaces.byIndex(surfaces[i] ?? 0);
    const vis = surf?.visual;
    if (vis === 'deep_water' || vis === 'shallow_water') waterCells += 1;
    else if (vis === 'ore' || surf?.deposit !== undefined) oreCells += 1;
    else if (vis === 'forest') forestCells += 1;
  }
  const totalCells = Math.max(1, width * height);
  const waterPct = Math.round((waterCells / totalCells) * 100);

  const playerFaction = scenario.factions.find((f) => f.controller === 'local');
  const enemyFaction = scenario.factions.find((f) => f.controller === 'director');

  const allyUnitCount = (playerFaction?.units ?? []).reduce((sum, u) => sum + u.count, 0);
  const allyStock: WarTableStockItem[] = Object.entries(playerFaction?.stock ?? {}).map(
    ([cargoId, amount]) => ({
      cargoLocal: localName(cargoId),
      amount,
    }),
  );

  const breakdownMap = new Map<ContentId, number>();
  const unitsByPoint = new Map<string, Map<ContentId, number>>();
  let totalEnemies = 0;
  let hasAirThreat = false;
  let hasHeavyThreat = false;

  for (const placement of enemyFaction?.units ?? []) {
    totalEnemies += placement.count;
    if (isAirUnit(simDb, placement.unit)) hasAirThreat = true;
    if (isHeavyUnit(simDb, placement.unit)) hasHeavyThreat = true;

    breakdownMap.set(placement.unit, (breakdownMap.get(placement.unit) ?? 0) + placement.count);

    let ptMap = unitsByPoint.get(placement.point);
    if (ptMap === undefined) {
      ptMap = new Map<ContentId, number>();
      unitsByPoint.set(placement.point, ptMap);
    }
    ptMap.set(placement.unit, (ptMap.get(placement.unit) ?? 0) + placement.count);
  }

  const toUnitArray = (counts: ReadonlyMap<ContentId, number>): WarTableUnitCount[] =>
    Array.from(counts.entries())
      .map(([unitId, count]) => ({
        unitId,
        localName: localName(unitId),
        titleKey: unitTitleKey(unitId),
        count,
        isAir: isAirUnit(simDb, unitId),
        isHeavy: isHeavyUnit(simDb, unitId),
      }))
      .sort((a, b) => b.count - a.count);

  const enemyBreakdown = toUnitArray(breakdownMap);
  const pois: WarTablePoiIntel[] = [];

  for (const [pointName, pt] of Object.entries(map.points)) {
    let kind: WarTablePoiIntel['kind'] | null = null;
    if (pointName === 'player_start') kind = 'hq';
    else if (pointName.startsWith('enemy_') && pointName !== 'enemy_rally') kind = 'enemy';
    else if (pointName.startsWith('outpost_')) kind = 'outpost';
    else if (pointName.startsWith('ruin_')) kind = 'ruin';
    if (kind === null) continue;

    const ptUnits = unitsByPoint.get(pointName);
    const units = ptUnits !== undefined ? toUnitArray(ptUnits) : [];
    const totalUnits = units.reduce((sum, u) => sum + u.count, 0);
    const poiAir = units.some((u) => u.isAir);

    const titleKey =
      kind === 'hq'
        ? 'hub.wartable.poi_hq'
        : kind === 'enemy'
          ? 'hub.wartable.poi_enemy'
          : kind === 'outpost'
            ? 'hub.wartable.poi_outpost'
            : 'hub.wartable.poi_ruin';
    const subtitleKey =
      kind === 'hq'
        ? 'hub.wartable.poi_hq_sub'
        : kind === 'enemy'
          ? 'hub.wartable.poi_enemy_sub'
          : kind === 'outpost'
            ? 'hub.wartable.poi_outpost_sub'
            : 'hub.wartable.poi_ruin_sub';

    pois.push({
      id: `${kind}:${pointName}`,
      pointName,
      kind,
      x: pt.x,
      y: pt.y,
      titleKey,
      subtitleKey,
      units,
      totalUnits,
      hasAirThreat: poiAir,
    });
  }

  const orderWeight: Record<WarTablePoiIntel['kind'], number> = {
    hq: 0,
    enemy: 1,
    outpost: 2,
    ruin: 3,
  };
  pois.sort((a, b) => orderWeight[a.kind] - orderWeight[b.kind]);

  return {
    scenarioId: scenario.id,
    mapLocalName: localName(scenario.mapId),
    titleKey: scenario.titleKey,
    gridWidth: width,
    gridHeight: height,
    maxElevation,
    waterPct,
    oreCount: oreCells > 0 ? Math.max(1, Math.round(oreCells / 4)) : 0,
    forestCount: Math.max(0, Math.round(forestCells / 6)),
    ruinCount: scenario.neutralRuins?.length ?? 0,
    totalEnemies,
    hasAirThreat,
    hasHeavyThreat,
    enemyBreakdown,
    allyUnitCount,
    allyStock,
    pois,
  };
}

export interface WarTableIntelInput {
  readonly activeProjectId: ContentId | null;
  readonly conqueredSectors: readonly ContentId[];
  readonly bestTicksByScenario: Readonly<Record<string, number | null>>;
  readonly selectedScenarioId: ContentId | null;
  /** Optional pre-memoized tactical payload so non-map updates skip grid scans. */
  readonly tactical?: WarTableTacticalIntel | null | undefined;
}

export function buildWarTableIntel(
  simDb: ContentDb,
  metaCatalog: MetaCatalog,
  input: WarTableIntelInput,
): WarTableIntel {
  const { activeProjectId, conqueredSectors, bestTicksByScenario, selectedScenarioId } = input;
  const activeDef =
    activeProjectId !== null ? metaCatalog.projects.byId(activeProjectId) : undefined;
  const available =
    activeDef !== undefined ? resolveAvailableSectors(activeDef, conqueredSectors) : null;
  const unlockedSet = new Set<ContentId>(available?.unlocked ?? []);
  const conqueredSet = new Set<ContentId>(available?.conquered ?? []);

  const activeProject: WarTableProjectBrief | null =
    activeDef !== undefined && available !== null
      ? {
          projectId: activeDef.id,
          titleKey: activeDef.titleKey,
          conqueredCount: available.conquered.length,
          totalSectors: activeDef.sectors.length,
          kpis: (activeDef.kpis ?? []).map((kpi) => ({
            id: kpi.id,
            titleKey: kpi.titleKey,
            descKey: kpi.descKey,
            threshold: kpi.threshold,
            rewardCredits: kpi.rewardCredits,
            rewardResearch: kpi.rewardResearch,
            rewardPractice: kpi.rewardPractice,
          })),
        }
      : null;

  const activeSectorIds = new Set<ContentId>();
  const activeNeighborMap = new Map<ContentId, readonly ContentId[]>();
  for (const node of activeDef?.sectors ?? []) {
    activeSectorIds.add(node.scenarioId);
    activeNeighborMap.set(
      node.scenarioId,
      node.neighbors.map((n) => n.targetScenarioId),
    );
  }

  const planets: WarTablePlanetIntel[] = metaCatalog.scenarios.list.map((scenario, idx) => {
    const loc = localName(scenario.id);
    const orbit = PLANET_ORBITS[loc] ?? {
      biome: 'outpost' as const,
      orbitRadius: 0.28 + idx * 0.18,
      orbitAngleRad: idx * 1.45,
    };
    const threat = buildScenarioThreatStats(simDb, metaCatalog, scenario.id);
    const bestTicks = bestTicksByScenario[scenario.id] ?? null;

    let status: WarTablePlanetIntel['status'] = 'other_contract';
    let contractId: ContentId | null = activeProject?.projectId ?? null;
    let contractTitleKey: string | null = activeProject?.titleKey ?? null;

    if (activeSectorIds.has(scenario.id)) {
      status = conqueredSet.has(scenario.id)
        ? 'conquered'
        : unlockedSet.has(scenario.id)
          ? 'available'
          : 'locked';
    } else {
      const hostingProject = metaCatalog.projects.list.find((p) =>
        p.sectors.some((n) => n.scenarioId === scenario.id),
      );
      contractId = hostingProject?.id ?? null;
      contractTitleKey = hostingProject?.titleKey ?? null;
    }

    return {
      scenarioId: scenario.id,
      mapLocalName: localName(scenario.mapId),
      titleKey: scenario.titleKey,
      descKey: scenario.descKey,
      difficulty: scenario.difficulty,
      biome: orbit.biome,
      orbitRadius: orbit.orbitRadius,
      orbitAngleRad: orbit.orbitAngleRad,
      status,
      contractId,
      contractTitleKey,
      neighborIds: activeNeighborMap.get(scenario.id) ?? [],
      totalEnemies: threat.totalEnemies,
      hasAirThreat: threat.hasAirThreat,
      hasHeavyThreat: threat.hasHeavyThreat,
      ruinCount: threat.ruinCount,
      bestTicks,
    };
  });

  const firstActiveSectorId = activeDef?.sectors[0]?.scenarioId ?? null;
  const resolvedSelectedSectorId =
    selectedScenarioId !== null && activeSectorIds.has(selectedScenarioId)
      ? selectedScenarioId
      : firstActiveSectorId;

  const tacticalScenarioId = selectedScenarioId ?? firstActiveSectorId;
  const tactical =
    input.tactical !== undefined
      ? input.tactical
      : buildWarTableTacticalIntel(simDb, metaCatalog, tacticalScenarioId);

  let selectedSector: WarTableSectorBrief | null = null;
  if (activeDef !== undefined && resolvedSelectedSectorId !== null) {
    const bonusIds = resolveBorderBonusesForSector(
      activeDef,
      resolvedSelectedSectorId,
      conqueredSectors,
    );
    selectedSector = {
      scenarioId: resolvedSelectedSectorId,
      borderBonuses: bonusIds.flatMap((id) => {
        const pack = metaCatalog.modifierPacks.byId(id);
        return pack !== undefined ? [{ id: pack.id, titleKey: pack.titleKey }] : [];
      }),
    };
  }

  return { planets, tactical, activeProject, selectedSector };
}
