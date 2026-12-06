// Pure Node unit tests verifying live campaign, garrison, stock, and POI
// compilation from MetaCatalog & ContentDb into WarTableIntel.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../content/index';
import { loadMetaCatalog } from '../content/meta';
import { contentId } from '../core/index';
import { createDefaultProfile } from '../meta/index';
import { buildHubViewModel, buildMapPreviewCache } from './hub-view-model';
import { buildWarTableIntel } from './war-table-intel';

describe('war-table-intel', () => {
  it('compiles all 4 interactive planets and exact scenario garrisons/POIs', () => {
    const db = loadContent();
    const meta = loadMetaCatalog(db);
    const previews = buildMapPreviewCache(db);
    const starBelt = meta.projects.byId(contentId('frontline_td:project_star_belt'));
    expect(starBelt).toBeDefined();
    const profile = createDefaultProfile({
      initialProjectId: contentId('frontline_td:project_star_belt'),
      campaignId: 'test_star_belt',
      seed: 7,
      nowIso: '2026-12-06T00:00:00Z',
    });

    const vm = buildHubViewModel(
      db,
      meta,
      profile,
      contentId('frontline_td:sector_canyon_02'),
      previews,
    );
    const intel = buildWarTableIntel(
      db,
      meta,
      profile,
      vm.activeProject,
      vm.sectors,
      vm.selectedScenarioId,
    );

    expect(intel.planets).toHaveLength(4);
    const canyon = intel.planets.find((p) => p.mapLocalName === 'canyon_02');
    const proto = intel.planets.find((p) => p.mapLocalName === 'proto_01');
    expect(canyon?.status).toBe('available');
    expect(canyon?.hasAirThreat).toBe(true);
    expect(proto?.status).toBe('other_contract');

    expect(intel.tactical).not.toBeNull();
    expect(intel.tactical?.totalEnemies).toBeGreaterThan(20);
    expect(intel.tactical?.allyStock.length).toBeGreaterThanOrEqual(4);
    expect(intel.tactical?.pois.some((poi) => poi.kind === 'hq')).toBe(true);
    expect(intel.tactical?.pois.some((poi) => poi.kind === 'enemy')).toBe(true);
  });
});
