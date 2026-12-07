// Pure Node unit tests verifying live campaign, garrison, stock, and POI
// compilation from MetaCatalog & ContentDb into WarTableIntel.
import { describe, expect, it } from 'vitest';
import { loadContent, type ContentDb } from '../content/index';
import { loadMetaCatalog, type MetaCatalog } from '../content/meta';
import { contentId } from '../core/index';
import { buildWarTableIntel, buildWarTableTacticalIntel } from './war-table-intel';

describe('war-table-intel', () => {
  it('compiles all 4 interactive planets and exact scenario garrisons/POIs without profile/view-model coupling', () => {
    const db = loadContent();
    const meta = loadMetaCatalog(db);
    const starBeltId = contentId('frontline_td:project_star_belt');
    expect(meta.projects.byId(starBeltId)).toBeDefined();

    const canyonId = contentId('frontline_td:sector_canyon_02');
    const intel = buildWarTableIntel(db, meta, {
      activeProjectId: starBeltId,
      conqueredSectors: [],
      bestTicksByScenario: { [canyonId]: 1420 },
      selectedScenarioId: canyonId,
    });

    expect(intel.planets).toHaveLength(4);
    const canyon = intel.planets.find((p) => p.mapLocalName === 'canyon_02');
    const proto = intel.planets.find((p) => p.mapLocalName === 'proto_01');
    expect(canyon?.status).toBe('available');
    expect(canyon?.hasAirThreat).toBe(true);
    expect(canyon?.bestTicks).toBe(1420);
    expect(proto?.status).toBe('other_contract');

    expect(intel.activeProject?.projectId).toBe(starBeltId);
    expect(intel.selectedSector?.scenarioId).toBe(canyonId);
    expect(intel.tactical).not.toBeNull();
    expect(intel.tactical?.totalEnemies).toBeGreaterThan(20);
    expect(intel.tactical?.allyStock.length).toBeGreaterThanOrEqual(4);
    expect(intel.tactical?.pois.some((poi) => poi.kind === 'hq')).toBe(true);
    expect(intel.tactical?.pois.some((poi) => poi.kind === 'enemy')).toBe(true);
  });

  it('derives air/heavy traits from ContentDb, preserves custom ContentId namespaces, and reports oreCount=0 on ore-free maps', () => {
    const db = loadContent();
    const meta = loadMetaCatalog(db);
    const baseScenario = meta.scenarios.list[0];
    const baseMap = baseScenario !== undefined ? db.maps.byId(baseScenario.mapId) : undefined;
    const baseUnit = db.units.list[0];
    expect(baseScenario).toBeDefined();
    expect(baseMap).toBeDefined();
    expect(baseUnit).toBeDefined();
    if (baseScenario === undefined || baseMap === undefined || baseUnit === undefined) return;

    const customFlyerId = contentId('custom_pack:sky_striker');
    const customHeavyId = contentId('custom_pack:iron_golem');
    const plainSurfaceIdx = db.surfaces.list.find(
      (s) => s.visual !== 'ore' && s.deposit === undefined && s.visual !== 'deep_water',
    )?.index;
    expect(plainSurfaceIdx).toBeDefined();

    const oreFreeMap = {
      ...baseMap,
      grid: {
        ...baseMap.grid,
        surfaces: new Uint16Array(baseMap.grid.surfaces.length).fill(plainSurfaceIdx ?? 0),
      },
    };
    const customUnits = new Map(db.units.list.map((u) => [u.id, u]));
    customUnits.set(customFlyerId, {
      ...baseUnit,
      id: customFlyerId,
      domain: 'air',
      armorMilli: 0,
      hp: 35,
    });
    customUnits.set(customHeavyId, {
      ...baseUnit,
      id: customHeavyId,
      domain: 'ground',
      armorMilli: 3000,
      hp: 150,
    });

    const syntheticDb: ContentDb = {
      ...db,
      maps: {
        ...db.maps,
        byId: (id) => (id === baseMap.id ? oreFreeMap : db.maps.byId(id)),
      },
      units: {
        ...db.units,
        byId: (id) => customUnits.get(id as typeof customFlyerId),
      },
    };

    const syntheticScenario = {
      ...baseScenario,
      factions: baseScenario.factions.map((f) =>
        f.controller === 'director'
          ? {
              ...f,
              units: [
                { unit: customFlyerId, point: 'enemy_north', count: 3 },
                { unit: customHeavyId, point: 'enemy_north', count: 2 },
              ],
            }
          : f,
      ),
    };
    const syntheticMeta: MetaCatalog = {
      ...meta,
      scenarios: {
        ...meta.scenarios,
        byId: (id) => (id === baseScenario.id ? syntheticScenario : meta.scenarios.byId(id)),
        list: meta.scenarios.list.map((s) => (s.id === baseScenario.id ? syntheticScenario : s)),
      },
    };

    const tactical = buildWarTableTacticalIntel(syntheticDb, syntheticMeta, baseScenario.id);
    expect(tactical).not.toBeNull();
    expect(tactical?.oreCount).toBe(0);
    expect(tactical?.hasAirThreat).toBe(true);
    expect(tactical?.hasHeavyThreat).toBe(true);
    expect(tactical?.enemyBreakdown).toEqual([
      {
        unitId: customFlyerId,
        localName: 'sky_striker',
        titleKey: 'unit.sky_striker',
        count: 3,
        isAir: true,
        isHeavy: false,
      },
      {
        unitId: customHeavyId,
        localName: 'iron_golem',
        titleKey: 'unit.iron_golem',
        count: 2,
        isAir: false,
        isHeavy: true,
      },
    ]);
  });
});
