// Pure tactical & planetary intelligence compiler for the 3D War Table:
// reads real campaign contracts, scenario garrisons, starter stocks, and map
// topography so both the 3D Galaxy Orrery and 3D Hologram HUD reflect live game data.
import type {
  WarTableIntel,
  WarTablePlanetIntel,
  WarTablePoiIntel,
  WarTableStockItem,
  WarTableTacticalIntel,
  WarTableUnitCount,
} from '../client/war-table-store';
import { localName, type ContentDb } from '../content/index';
import type { MetaCatalog } from '../content/meta';
import type { ContentId } from '../core/index';
import type { PlayerProfileV1 } from '../meta/index';
import type { HubProjectView, HubSectorView } from '../ui/hub/index';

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

const UNIT_TITLE_KEYS: Readonly<Record<string, string>> = {
  crawler: 'unit.crawler',
  spitter: 'unit.spitter',
  raider: 'unit.raider',
  wasp: 'unit.wasp',
  beetle: 'unit.beetle',
  robot: 'unit.robot',
  vanguard_mech: 'unit.vanguard_mech',
  interceptor_drone: 'unit.interceptor_drone',
};

function isAirUnit(unitLocal: string): boolean {
  return unitLocal === 'wasp' || unitLocal === 'interceptor_drone';
}

function isHeavyUnit(unitLocal: string): boolean {
  return unitLocal === 'beetle' || unitLocal === 'vanguard_mech';
}

function unitTitleKey(unitLocal: string): string {
  return UNIT_TITLE_KEYS[unitLocal] ?? unitLocal;
}

function buildScenarioThreatStats(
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
    const loc = localName(u.unit);
    totalEnemies += u.count;
    if (isAirUnit(loc)) hasAirThreat = true;
    if (isHeavyUnit(loc)) hasHeavyThreat = true;
  }
  return {
    totalEnemies,
    hasAirThreat,
    hasHeavyThreat,
    ruinCount: scenario.neutralRuins?.length ?? 0,
  };
}

function buildTacticalIntel(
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
      cargoLocal: cargoId.includes(':') ? (cargoId.split(':')[1] ?? cargoId) : cargoId,
      amount,
    }),
  );

  const breakdownMap = new Map<string, number>();
  const unitsByPoint = new Map<string, Map<string, number>>();
  let totalEnemies = 0;
  let hasAirThreat = false;
  let hasHeavyThreat = false;

  for (const placement of enemyFaction?.units ?? []) {
    const loc = localName(placement.unit);
    totalEnemies += placement.count;
    if (isAirUnit(loc)) hasAirThreat = true;
    if (isHeavyUnit(loc)) hasHeavyThreat = true;

    breakdownMap.set(loc, (breakdownMap.get(loc) ?? 0) + placement.count);

    let ptMap = unitsByPoint.get(placement.point);
    if (ptMap === undefined) {
      ptMap = new Map<string, number>();
      unitsByPoint.set(placement.point, ptMap);
    }
    ptMap.set(loc, (ptMap.get(loc) ?? 0) + placement.count);
  }

  const toUnitArray = (counts: ReadonlyMap<string, number>): WarTableUnitCount[] =>
    Array.from(counts.entries())
      .map(([loc, count]) => ({
        unitId: `frontline_td:${loc}` as ContentId,
        localName: loc,
        titleKey: unitTitleKey(loc),
        count,
        isAir: isAirUnit(loc),
        isHeavy: isHeavyUnit(loc),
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
    oreCount: Math.max(1, Math.round(oreCells / 4)),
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

export function buildWarTableIntel(
  simDb: ContentDb,
  metaCatalog: MetaCatalog,
  profile: PlayerProfileV1,
  activeProject: HubProjectView | null,
  sectors: readonly HubSectorView[],
  selectedScenarioId: ContentId | null,
): WarTableIntel {
  const sectorById = new Map<ContentId, HubSectorView>();
  for (const s of sectors) {
    sectorById.set(s.scenarioId, s);
  }

  const activeDef =
    activeProject !== null ? metaCatalog.projects.byId(activeProject.projectId) : undefined;
  const activeNeighborMap = new Map<ContentId, readonly ContentId[]>();
  for (const node of activeDef?.sectors ?? []) {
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
    const activeSector = sectorById.get(scenario.id);
    const threat = buildScenarioThreatStats(metaCatalog, scenario.id);
    const record = profile.permanent.records[scenario.id];

    let status: WarTablePlanetIntel['status'] = 'other_contract';
    let contractId: ContentId | null = activeProject?.projectId ?? null;
    let contractTitleKey: string | null = activeProject?.titleKey ?? null;

    if (activeSector !== undefined) {
      status = activeSector.conquered
        ? 'conquered'
        : activeSector.unlocked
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
      bestTicks: record?.bestTicks ?? null,
    };
  });

  const tacticalScenarioId = selectedScenarioId ?? sectors[0]?.scenarioId ?? null;
  const tactical = buildTacticalIntel(simDb, metaCatalog, tacticalScenarioId);
  const selectedSector =
    sectors.find((s) => s.scenarioId === selectedScenarioId) ?? sectors[0] ?? null;
  return { planets, tactical, activeProject, selectedSector };
}
