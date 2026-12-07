import { describe, expect, it } from 'vitest';
import {
  checkFootprintTerrain,
  contentId,
  evaluateFootprintTerrain,
  evaluateStat,
  getStatDef,
  isSurfaceBuildableForClass,
  overlapsAnyRect,
  rectsOverlap,
  toFactionId,
} from '../core/index';
import type { FootprintTerrainView } from '../core/index';
import { CaptureSpeed } from '../features/capture/protocol';
import {
  AttackDamage,
  DamageTaken,
  FireRate,
  MaxHealth,
  WeaponRange,
  WeaponShotCost,
} from '../features/combat/protocol';
import { BuildCost, BuildSpeed } from '../features/construction/protocol';
import { CargoCapacity, LogisticsLoad, SupplyUpkeep } from '../features/logistics/protocol';
import { MoveSpeed } from '../features/movement/protocol';
import { ProductionSpeed } from '../features/production/protocol';
import { VisionRange } from '../features/vision/protocol';
import { must } from '../testing/index';
import * as simContentBarrel from './index';
import * as metaContentBarrel from './meta';
import { composeBaseScenarioSetup } from './meta';
import { proto01 } from './frontline_td/maps/proto_01';
import { loadContent } from './index';
import { META_CATALOG_CONTENT, loadMetaCatalog } from './meta-catalog';
import type { MetaCatalogSource } from './meta-catalog';
import type { CampaignProjectDef, ModifierPackDef, ScenarioDef } from './meta';
import { BASE_PACK_CONTENT, basePackManifest } from './packs';

function metaWith(overrides: Partial<MetaCatalogSource>): MetaCatalogSource {
  return { ...META_CATALOG_CONTENT, ...overrides };
}

describe('ContentDb / MetaCatalog split & basePackManifest', () => {
  it('excludes meta registries from sim ContentDb and hashes only pure sim data', () => {
    const simDb = loadContent();
    expect('scenarios' in simDb).toBe(false);
    expect('modifierPacks' in simDb).toBe(false);
    expect('projects' in simDb).toBe(false);
    expect('mails' in simDb).toBe(false);
    expect('doctrineGroups' in simDb).toBe(false);

    const manifest = basePackManifest();
    expect(manifest.id).toBe('frontline_td');
    expect(manifest.contentHash).toMatch(/^[0-9a-f]{16}$/);

    // ARCH-04: sim content barrel must not re-export meta helpers; meta barrel owns them.
    expect('loadMetaCatalog' in simContentBarrel).toBe(false);
    expect('composeBaseScenarioSetup' in simContentBarrel).toBe(false);
    expect(typeof metaContentBarrel.loadMetaCatalog).toBe('function');
    expect(typeof metaContentBarrel.composeBaseScenarioSetup).toBe('function');
  });

  it('loads scenarios, doctrineGroups, modifierPacks, projects, and mails sorted alphabetically', () => {
    const simDb = loadContent();
    const meta = loadMetaCatalog(simDb);

    expect(meta.scenarios.list.map((x) => x.id)).toEqual([
      'frontline_td:sector_archipelago_04',
      'frontline_td:sector_canyon_02',
      'frontline_td:sector_citadel_03',
      'frontline_td:sector_proto_01',
    ]);
    expect(meta.doctrineGroups.list.map((x) => x.id)).toEqual([
      'frontline_td:group.aerospace',
      'frontline_td:group.combat',
      'frontline_td:group.logistics',
    ]);
    expect(meta.projects.list.map((x) => x.id)).toEqual([
      'frontline_td:project_red_ridge',
      'frontline_td:project_sector_citadel',
      'frontline_td:project_sector_recon',
      'frontline_td:project_sector_skywall',
      'frontline_td:project_star_belt',
    ]);
    expect(meta.foundryNodes.list).toHaveLength(6);
    expect(meta.mails.list.map((x) => x.id)).toEqual([
      'frontline_td:mail_onboarding',
      'frontline_td:mail_project_complete',
      'frontline_td:mail_sector_cleared',
      'frontline_td:mail_sector_draw',
      'frontline_td:mail_sector_failed',
    ]);

    const packIds = meta.modifierPacks.list.map((x) => x.id);
    expect([...packIds].sort()).toEqual(packIds);
    expect(packIds).toHaveLength(18);

    const project = meta.projects.byId('frontline_td:project_red_ridge');
    expect(project?.sectors.every((s) => s.isStart)).toBe(true);
    expect(project?.sectors).toHaveLength(2);
    expect(project?.mails.sectorDraw).toBe('frontline_td:mail_sector_draw');

    const starBelt = meta.projects.byId('frontline_td:project_star_belt');
    expect(starBelt?.sectors).toHaveLength(3);
    expect(starBelt?.tier).toBe('multi_sector');
    expect(meta.scenarios.byId('frontline_td:sector_citadel_03')?.neutralRuins).toHaveLength(2);
    expect(meta.scenarios.byId('frontline_td:sector_archipelago_04')?.neutralRuins).toHaveLength(2);
  });

  it('allows multi-pack prefixes in MetaCatalog registries', () => {
    const simDb = loadContent();
    const custom = loadMetaCatalog(
      simDb,
      metaWith({
        mails: [
          ...META_CATALOG_CONTENT.mails,
          {
            id: contentId('expansion_pack:mail_welcome'),
            subjectKey: 'exp.mail.subject',
            bodyKey: 'exp.mail.body',
            senderKey: 'exp.mail.sender',
          },
        ],
      }),
    );
    expect(custom.mails.byId('expansion_pack:mail_welcome')).toBeDefined();
  });
});

describe('composeBaseScenarioSetup', () => {
  it('compiles a valid MatchSetup and normalizes seed', () => {
    const simDb = loadContent();
    const meta = loadMetaCatalog(simDb);
    const scenario = must(meta.scenarios.byId('frontline_td:sector_proto_01'), 'proto_01 scenario');

    const setup = composeBaseScenarioSetup(simDb, scenario, -1);
    expect(setup.seed).toBe(-1 >>> 0);
    expect(setup.mapId).toBe('frontline_td:proto_01');
    expect(setup.factions).toHaveLength(2);
    expect(setup.packs).toEqual([basePackManifest()]);
  });
});

describe('meta-packs curve calibration against evaluateStat', () => {
  it('registers every modifier stat and matches advertised effects within ±1% (or +1 cell)', () => {
    const simDb = loadContent();
    const meta = loadMetaCatalog(simDb);

    for (const pack of meta.modifierPacks.list) {
      for (const eff of pack.effects) {
        if (eff.kind === 'modifier') {
          expect(getStatDef(eff.stat), `${pack.id} -> ${eff.stat}`).toBeDefined();
        }
      }
    }

    const expectedRates: Readonly<
      Record<string, readonly { statId: string; base: number; pct: number }[]>
    > = {
      'frontline_td:doctrine_heavy_hub': [
        { statId: LogisticsLoad.id, base: 20_000, pct: 25 },
        { statId: CargoCapacity.id, base: 20_000, pct: 20 },
        { statId: BuildSpeed.id, base: 1_000, pct: -10 },
      ],
      'frontline_td:doctrine_rapid_relay': [
        { statId: BuildSpeed.id, base: 1_000, pct: 25 },
        { statId: ProductionSpeed.id, base: 1_000, pct: 15 },
        { statId: SupplyUpkeep.id, base: 500, pct: 10 },
      ],
      'frontline_td:doctrine_fortified_line': [
        { statId: MaxHealth.id, base: 150_000, pct: 20 },
        { statId: DamageTaken.id, base: 6_000, pct: -15 },
        { statId: WeaponRange.id, base: 8, pct: 15 },
      ],
      'frontline_td:doctrine_mobile_assault': [
        { statId: MoveSpeed.id, base: 2_500, pct: 18 },
        { statId: FireRate.id, base: 10_000, pct: 15 },
        { statId: CaptureSpeed.id, base: 1_000, pct: 20 },
      ],
      'frontline_td:doctrine_zero_loss_grid': [
        { statId: SupplyUpkeep.id, base: 500, pct: -15 },
        { statId: CargoCapacity.id, base: 20_000, pct: 20 },
        { statId: LogisticsLoad.id, base: 20_000, pct: 15 },
      ],
      'frontline_td:doctrine_armor_pierce': [
        { statId: AttackDamage.id, base: 6_000, pct: 20 },
        { statId: WeaponRange.id, base: 8, pct: 15 },
        { statId: WeaponShotCost.id, base: 1_000, pct: 10 },
      ],
      'frontline_td:doctrine_sky_shield': [
        { statId: WeaponRange.id, base: 8, pct: 25 },
        { statId: FireRate.id, base: 10_000, pct: 15 },
        { statId: BuildCost.id, base: 10_000, pct: 5 },
      ],
      'frontline_td:doctrine_drone_swarm': [
        { statId: MoveSpeed.id, base: 4_000, pct: 20 },
        { statId: ProductionSpeed.id, base: 1_000, pct: 20 },
        { statId: DamageTaken.id, base: 6_000, pct: 10 },
      ],
      'frontline_td:directive_rapid_fabrication': [
        { statId: ProductionSpeed.id, base: 1_000, pct: 25 },
        { statId: BuildSpeed.id, base: 1_000, pct: 20 },
      ],
      'frontline_td:directive_overclock_turbines': [
        { statId: SupplyUpkeep.id, base: 500, pct: -15 },
      ],
      'frontline_td:directive_frontline_rangers': [{ statId: MoveSpeed.id, base: 2_500, pct: 15 }],
      'frontline_td:directive_artillery_calibrations': [
        { statId: AttackDamage.id, base: 6_000, pct: 20 },
        { statId: WeaponShotCost.id, base: 1_000, pct: -10 },
      ],
      'frontline_td:directive_expedited_capture': [
        { statId: CaptureSpeed.id, base: 1_000, pct: 35 },
        { statId: BuildCost.id, base: 10_000, pct: -10 },
      ],
      'frontline_td:bonus_canyon_to_proto': [{ statId: LogisticsLoad.id, base: 20_000, pct: 15 }],
      'frontline_td:bonus_citadel_to_archipelago': [{ statId: WeaponRange.id, base: 8, pct: 15 }],
    };

    // Guard against forgetting new packs: every pack with a rate_bp modifier
    // must appear in expectedRates and have every rate_bp effect verified.
    for (const pack of meta.modifierPacks.list) {
      const rateEffects = pack.effects.filter((e) => e.kind === 'modifier' && e.op === 'rate_bp');
      if (rateEffects.length === 0) continue;
      const checks = expectedRates[pack.id];
      expect(checks, `expectedRates missing pack '${pack.id}'`).toBeDefined();
      expect(checks?.length, `expectedRates incomplete for '${pack.id}'`).toBe(rateEffects.length);
    }

    for (const [packId, checks] of Object.entries(expectedRates)) {
      const pack = meta.modifierPacks.byId(packId);
      expect(pack, packId).toBeDefined();
      for (const check of checks) {
        const eff = pack?.effects.find((e) => e.kind === 'modifier' && e.stat === check.statId);
        expect(eff, `${packId} has ${check.statId}`).toBeDefined();
        if (eff?.kind !== 'modifier' || eff.op !== 'rate_bp') continue;
        const statDef = must(getStatDef(eff.stat), `stat ${eff.stat}`);
        const actual = evaluateStat(statDef, check.base, 0, eff.value, []);
        const actualPct = ((actual - check.base) / check.base) * 100;
        expect(
          Math.abs(actualPct - check.pct),
          `${packId} ${eff.stat}: ${actualPct}%`,
        ).toBeLessThanOrEqual(0.2);
      }
    }

    const rangers = meta.modifierPacks.byId('frontline_td:directive_frontline_rangers');
    const visionEff = rangers?.effects.find(
      (e) => e.kind === 'modifier' && e.stat === VisionRange.id,
    );
    expect(visionEff).toMatchObject({ kind: 'modifier', op: 'add', value: 1 });
    expect(evaluateStat(VisionRange, 7, 1, 0, [])).toBe(8);

    const citadelBonus = meta.modifierPacks.byId('frontline_td:bonus_canyon_to_citadel');
    const citadelVision = citadelBonus?.effects.find(
      (e) => e.kind === 'modifier' && e.stat === VisionRange.id,
    );
    expect(citadelVision).toMatchObject({ kind: 'modifier', op: 'add', value: 1 });
  });
});

describe('loadMetaCatalog cross-reference validation', () => {
  const simDb = loadContent();
  const basePacks = META_CATALOG_CONTENT.modifierPacks as readonly ModifierPackDef[];
  const basePack = must(basePacks[0], 'base pack');
  const baseScenarios = META_CATALOG_CONTENT.scenarios as readonly ScenarioDef[];
  const sc0 = must(baseScenarios[0], 'scenario 0');
  const sc1 = must(baseScenarios[1], 'scenario 1');
  const baseProjects = META_CATALOG_CONTENT.projects as readonly CampaignProjectDef[];
  const baseProj = must(baseProjects[0], 'base project');
  const secondMap = must(BASE_PACK_CONTENT.maps[1], 'second map');

  it('rejects invalid modifierPack stats, empty tags, unlockIds, cargo, anchor structures, and exclusiveGroups', () => {
    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          modifierPacks: [
            {
              ...basePack,
              effects: [
                {
                  kind: 'modifier',
                  target: 'player',
                  stat: contentId('frontline_td:no_such_stat'),
                  op: 'rate_bp',
                  value: 1000,
                },
              ],
            },
            ...basePacks.slice(1),
          ],
        }),
      ),
    ).toThrow(/unknown stat/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          modifierPacks: [
            {
              ...basePack,
              effects: [
                {
                  kind: 'modifier',
                  target: 'player',
                  stat: contentId(AttackDamage.id),
                  op: 'rate_bp',
                  value: 1000,
                  tags: [],
                },
              ],
            },
            ...basePacks.slice(1),
          ],
        }),
      ),
    ).toThrow(/tags/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          modifierPacks: [
            ...basePacks,
            {
              id: contentId('frontline_td:directive_bad_unlock'),
              kind: 'directive',
              titleKey: 't',
              descKey: 'd',
              effects: [
                {
                  kind: 'unlock',
                  target: 'player',
                  unlockId: contentId('frontline_td:missing_unlock'),
                },
              ],
            },
          ],
        }),
      ),
    ).toThrow(/unlockId/);

    const customUnits = [
      ...BASE_PACK_CONTENT.units,
      {
        id: contentId('frontline_td:gated_scout'),
        speed: 2,
        radius: 0.4,
        movementClass: contentId('frontline_td:ground'),
        hp: 30,
        requiresUnlock: contentId('frontline_td:unlock.scout'),
      },
    ];
    const simWithUnlock = loadContent({ ...BASE_PACK_CONTENT, units: customUnits });
    const unlockedCatalog = loadMetaCatalog(
      simWithUnlock,
      metaWith({
        modifierPacks: [
          ...basePacks,
          {
            id: contentId('frontline_td:directive_unlock_scout'),
            kind: 'directive',
            titleKey: 't',
            descKey: 'd',
            effects: [
              {
                kind: 'unlock',
                target: 'player',
                unlockId: contentId('frontline_td:unlock.scout'),
              },
            ],
          },
        ],
      }),
    );
    expect(unlockedCatalog.modifierPacks.byId('frontline_td:directive_unlock_scout')).toBeDefined();

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          modifierPacks: basePacks.map((p) =>
            p.id === contentId('frontline_td:directive_emergency_material')
              ? {
                  ...p,
                  effects: [
                    {
                      kind: 'stock_delta',
                      target: 'player',
                      cargo: contentId('frontline_td:bad_cargo'),
                      delta: 10,
                    },
                  ],
                }
              : p,
          ),
        }),
      ),
    ).toThrow(/unknown cargo/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          modifierPacks: basePacks.map((p) =>
            p.id === contentId('frontline_td:bonus_proto_to_canyon')
              ? {
                  ...p,
                  effects: [
                    {
                      kind: 'anchor_structure',
                      target: 'player',
                      point: 'border_south_supply',
                      structure: contentId('frontline_td:no_structure'),
                    },
                  ],
                }
              : p,
          ),
        }),
      ),
    ).toThrow(/unknown structure/);

    const packWithoutGroup = Object.fromEntries(
      Object.entries(basePack).filter(([key]) => key !== 'exclusiveGroup'),
    );
    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          modifierPacks: [packWithoutGroup, ...basePacks.slice(1)],
        }),
      ),
    ).toThrow(/must declare exclusiveGroup/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          modifierPacks: [
            { ...basePack, exclusiveGroup: contentId('frontline_td:group.nonexistent') },
            ...basePacks.slice(1),
          ],
        }),
      ),
    ).toThrow(/unknown exclusiveGroup/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          modifierPacks: basePacks.map((p) =>
            p.id === contentId('frontline_td:directive_emergency_material')
              ? { ...p, exclusiveGroup: contentId('frontline_td:group.logistics') }
              : p,
          ),
        }),
      ),
    ).toThrow(/must not declare exclusiveGroup/);
  });

  it('rejects invalid scenarios (factions, relations, director rally, neutralRuins, terrain, overlap)', () => {
    const f0 = must(sc0.factions[0], 'faction 0');
    const f1 = must(sc0.factions[1], 'faction 1');

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({ scenarios: [{ ...sc0, factions: [], relations: [] }], projects: [] }),
      ),
    ).toThrow(/at least one faction/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          scenarios: [{ ...sc0, factions: [f0, { ...f1, controller: 'local' }] }, sc1],
        }),
      ),
    ).toThrow(/multiple 'local' factions/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          scenarios: [
            {
              ...sc0,
              relations: [
                { a: toFactionId(1), b: toFactionId(2), relation: 'hostile' },
                { a: toFactionId(2), b: toFactionId(1), relation: 'allied' },
              ],
            },
            sc1,
          ],
        }),
      ),
    ).toThrow(/duplicate relation/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          scenarios: [
            {
              ...sc0,
              neutralRuins: [
                { structure: contentId('frontline_td:turret'), point: 'outpost_south' },
              ],
            },
            sc1,
          ],
        }),
      ),
    ).toThrow(/must declare capture profile/);

    const pointsWithoutRally = Object.fromEntries(
      Object.entries(proto01.points).filter(([key]) => key !== 'enemy_rally'),
    );
    const simNoRally = loadContent({
      ...BASE_PACK_CONTENT,
      maps: [{ ...proto01, points: pointsWithoutRally }, secondMap],
    });
    expect(() => loadMetaCatalog(simNoRally)).toThrow(/enemy_rally/);

    const simBadTerrain = loadContent({
      ...BASE_PACK_CONTENT,
      maps: [{ ...proto01, points: { ...proto01.points, rock_spot: { x: 20, y: 34 } } }, secondMap],
    });
    expect(() =>
      loadMetaCatalog(
        simBadTerrain,
        metaWith({
          scenarios: [
            {
              ...sc0,
              factions: [
                {
                  ...f0,
                  structures: [
                    { structure: contentId('frontline_td:station'), point: 'rock_spot' },
                  ],
                },
                f1,
              ],
            },
            sc1,
          ],
        }),
      ),
    ).toThrow(/impassable terrain/);

    const simRampOverlap = loadContent({
      ...BASE_PACK_CONTENT,
      maps: [{ ...proto01, points: { ...proto01.points, ramp_spot: { x: 9, y: 45 } } }, secondMap],
    });
    expect(() =>
      loadMetaCatalog(
        simRampOverlap,
        metaWith({
          scenarios: [
            {
              ...sc0,
              factions: [
                {
                  ...f0,
                  structures: [
                    { structure: contentId('frontline_td:station'), point: 'ramp_spot' },
                  ],
                },
                f1,
              ],
            },
            sc1,
          ],
        }),
      ),
    ).toThrow(/terrain ramp/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          scenarios: [
            {
              ...sc0,
              neutralRuins: [
                { structure: contentId('frontline_td:outpost'), point: 'outpost_south' },
              ],
            },
            sc1,
          ],
        }),
      ),
    ).toThrow(/overlaps/);
  });

  it('rejects invalid projects (no start, unreachable BFS sector, duplicate edge, non-directive, missing mail)', () => {
    const projSec1 = must(baseProj.sectors[1], 'project sector 1');

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          projects: [
            {
              ...baseProj,
              sectors: baseProj.sectors.map((sec) => ({ ...sec, isStart: false })),
            },
          ],
        }),
      ),
    ).toThrow(/at least one isStart sector/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          projects: [
            {
              ...baseProj,
              sectors: [
                {
                  scenarioId: contentId('frontline_td:sector_proto_01'),
                  isStart: true,
                  neighbors: [],
                },
                {
                  scenarioId: contentId('frontline_td:sector_canyon_02'),
                  isStart: false,
                  neighbors: [],
                },
              ],
            },
          ],
        }),
      ),
    ).toThrow(/unreachable/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          projects: [
            {
              ...baseProj,
              sectors: [
                {
                  scenarioId: contentId('frontline_td:sector_proto_01'),
                  isStart: true,
                  neighbors: [
                    { targetScenarioId: contentId('frontline_td:sector_canyon_02') },
                    { targetScenarioId: contentId('frontline_td:sector_canyon_02') },
                  ],
                },
                projSec1,
              ],
            },
          ],
        }),
      ),
    ).toThrow(/duplicate edge/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          projects: [
            {
              ...baseProj,
              directivePool: [contentId('frontline_td:doctrine_heavy_hub')],
            },
          ],
        }),
      ),
    ).toThrow(/must have kind 'directive'/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          projects: [
            {
              ...baseProj,
              mails: { ...baseProj.mails, sectorDraw: contentId('frontline_td:mail_missing') },
            },
          ],
        }),
      ),
    ).toThrow(/unknown mail/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          foundryNodes: [
            {
              id: contentId('frontline_td:foundry.bad_a'),
              unlockId: contentId('frontline_td:unlock.aa_battery'),
              branch: 'air_defense',
              titleKey: 't.a',
              descKey: 'd.a',
              costResearch: 10,
              prerequisites: [contentId('frontline_td:foundry.bad_b')],
            },
            {
              id: contentId('frontline_td:foundry.bad_b'),
              unlockId: contentId('frontline_td:unlock.drone_hangar'),
              branch: 'air_defense',
              titleKey: 't.b',
              descKey: 'd.b',
              costResearch: 10,
              prerequisites: [contentId('frontline_td:foundry.bad_a')],
            },
          ],
        }),
      ),
    ).toThrow(/prerequisite cycle/);

    // Cover all remaining validateFoundryNodes error branches.
    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          foundryNodes: [
            {
              id: contentId('frontline_td:foundry.dup_a'),
              unlockId: contentId('frontline_td:unlock.aa_battery'),
              branch: 'air_defense',
              titleKey: 't.a',
              descKey: 'd.a',
              costResearch: 10,
              prerequisites: [],
            },
            {
              id: contentId('frontline_td:foundry.dup_b'),
              unlockId: contentId('frontline_td:unlock.aa_battery'),
              branch: 'air_defense',
              titleKey: 't.b',
              descKey: 'd.b',
              costResearch: 10,
              prerequisites: [],
            },
          ],
        }),
      ),
    ).toThrow(/duplicate unlockId/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          foundryNodes: [
            {
              id: contentId('frontline_td:foundry.no_unlock'),
              unlockId: contentId('frontline_td:unlock.nonexistent'),
              branch: 'air_defense',
              titleKey: 't',
              descKey: 'd',
              costResearch: 10,
              prerequisites: [],
            },
          ],
        }),
      ),
    ).toThrow(/has no requiresUnlock/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          foundryNodes: [
            {
              id: contentId('frontline_td:foundry.bad_struct'),
              unlockId: contentId('frontline_td:unlock.aa_battery'),
              branch: 'air_defense',
              titleKey: 't',
              descKey: 'd',
              costResearch: 10,
              prerequisites: [],
              grantsStructureId: contentId('frontline_td:no_such_structure'),
            },
          ],
        }),
      ),
    ).toThrow(/unknown grantsStructureId/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          foundryNodes: [
            {
              id: contentId('frontline_td:foundry.mismatch_struct'),
              unlockId: contentId('frontline_td:unlock.aa_battery'),
              branch: 'air_defense',
              titleKey: 't',
              descKey: 'd',
              costResearch: 10,
              prerequisites: [],
              grantsStructureId: contentId('frontline_td:cryo_tower'),
            },
          ],
        }),
      ),
    ).toThrow(/requiresUnlock mismatch/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          foundryNodes: [
            {
              id: contentId('frontline_td:foundry.bad_unit'),
              unlockId: contentId('frontline_td:unlock.aa_battery'),
              branch: 'air_defense',
              titleKey: 't',
              descKey: 'd',
              costResearch: 10,
              prerequisites: [],
              grantsUnitId: contentId('frontline_td:no_such_unit'),
            },
          ],
        }),
      ),
    ).toThrow(/unknown grantsUnitId/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          foundryNodes: [
            {
              id: contentId('frontline_td:foundry.self_req'),
              unlockId: contentId('frontline_td:unlock.aa_battery'),
              branch: 'air_defense',
              titleKey: 't',
              descKey: 'd',
              costResearch: 10,
              prerequisites: [contentId('frontline_td:foundry.self_req')],
            },
          ],
        }),
      ),
    ).toThrow(/cannot require itself/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          foundryNodes: [
            {
              id: contentId('frontline_td:foundry.missing_prereq'),
              unlockId: contentId('frontline_td:unlock.aa_battery'),
              branch: 'air_defense',
              titleKey: 't',
              descKey: 'd',
              costResearch: 10,
              prerequisites: [contentId('frontline_td:foundry.does_not_exist')],
            },
          ],
        }),
      ),
    ).toThrow(/unknown prerequisite/);

    expect(() =>
      loadMetaCatalog(
        simDb,
        metaWith({
          projects: [
            {
              ...baseProj,
              kpis: [
                {
                  id: contentId('frontline_td:kpi.dup'),
                  titleKey: 't',
                  descKey: 'd',
                  metric: 'min_captures',
                  threshold: 1,
                  rewardCredits: 10,
                  rewardResearch: 5,
                  rewardPractice: 5,
                },
                {
                  id: contentId('frontline_td:kpi.dup'),
                  titleKey: 't2',
                  descKey: 'd2',
                  metric: 'min_peak_units',
                  threshold: 5,
                  rewardCredits: 10,
                  rewardResearch: 5,
                  rewardPractice: 5,
                },
              ],
            },
          ],
        }),
      ),
    ).toThrow(/duplicate kpi/);
  });
});

describe('core/placement-footprint shared validation (ARCH-08)', () => {
  it('evaluates bounds, passability, ramps, flatness, deposit, and rect overlap consistently', () => {
    const view: FootprintTerrainView = {
      width: 6,
      height: 6,
      passable: (x, y) => !(x === 3 && y === 0),
      heightAt: (x, y) => (x === 0 && y === 3 ? 2 : 1),
      isRamp: (x, y) => x === 4 && y === 4,
      depositAt: (x, y) => (x === 1 && y === 1 ? 5 : -1),
    };

    expect(evaluateFootprintTerrain({ x: 0, y: 0, w: 2, h: 2 }, view, -1).ok).toBe(true);
    expect(checkFootprintTerrain({ x: 0, y: 0, w: 2, h: 2 }, view, 5)).toBe('ok');
    expect(checkFootprintTerrain({ x: 0, y: 0, w: 2, h: 2 }, view, 7)).toBe('needs_deposit');
    expect(checkFootprintTerrain({ x: 5, y: 0, w: 2, h: 2 }, view, -1)).toBe('out_of_bounds');
    expect(checkFootprintTerrain({ x: 0, y: 0, w: 0, h: 2 }, view, -1)).toBe('out_of_bounds');
    expect(checkFootprintTerrain({ x: 2, y: 0, w: 2, h: 2 }, view, -1)).toBe('terrain');
    expect(checkFootprintTerrain({ x: 3, y: 3, w: 2, h: 2 }, view, -1)).toBe('terrain');
    expect(checkFootprintTerrain({ x: 0, y: 2, w: 2, h: 2 }, view, -1)).toBe('uneven');

    expect(isSurfaceBuildableForClass({ costs: [10], visual: 'meadow' }, 0)).toBe(true);
    expect(isSurfaceBuildableForClass({ costs: [30], visual: 'shallow_water' }, 0)).toBe(false);
    expect(isSurfaceBuildableForClass({ costs: [-1], visual: 'rock' }, 0)).toBe(false);
    expect(isSurfaceBuildableForClass(undefined, 0)).toBe(false);

    expect(rectsOverlap({ x: 0, y: 0, w: 2, h: 2 }, { x: 1, y: 1, w: 2, h: 2 })).toBe(true);
    expect(rectsOverlap({ x: 0, y: 0, w: 2, h: 2 }, { x: 2, y: 0, w: 2, h: 2 })).toBe(false);
    expect(
      overlapsAnyRect({ x: 1, y: 1, w: 2, h: 2 }, [
        { x: 5, y: 5, w: 1, h: 1 },
        { x: 2, y: 2, w: 1, h: 1 },
      ]),
    ).toBe(true);
  });
});
