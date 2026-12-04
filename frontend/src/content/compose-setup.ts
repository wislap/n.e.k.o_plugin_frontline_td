// Base scenario setup compiler: translates a ScenarioDef + ContentDb + seed
// into a validated MatchSetup without any meta-progression carry-in.
import { parseMatchSetup } from '../protocol/index';
import type { MatchSetup } from '../protocol/index';
import type { ContentDb, ResolvedMap } from './load';
import type { ScenarioDef } from './meta-schema';
import { basePackManifest } from './packs';

function requirePoint(
  map: ResolvedMap,
  pointName: string,
): { readonly x: number; readonly y: number } {
  const point = map.points[pointName];
  if (point === undefined) {
    throw new Error(`map '${map.id}' is missing required point '${pointName}'`);
  }
  return point;
}

export function composeBaseScenarioSetup(
  simDb: ContentDb,
  scenario: ScenarioDef,
  seed: number,
): MatchSetup {
  const map = simDb.maps.byId(scenario.mapId);
  if (map === undefined) {
    throw new Error(`scenario '${scenario.id}' references unknown map '${scenario.mapId}'`);
  }
  const normalizedSeed = Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : 0;

  const factions: MatchSetup['factions'] = scenario.factions.map((faction) => {
    const structures = faction.structures.map((st) => {
      const p = requirePoint(map, st.point);
      return { structure: st.structure, x: p.x, y: p.y };
    });
    const units = faction.units.map((u) => {
      const p = requirePoint(map, u.point);
      return { unit: u.unit, x: p.x, y: p.y, count: u.count };
    });
    return {
      id: faction.id,
      controller: faction.controller,
      ...(faction.vision !== undefined ? { vision: faction.vision } : {}),
      carryIn: { unlocks: [] },
      start: {
        ...(structures.length > 0 ? { structures } : {}),
        units,
        ...(faction.stock !== undefined ? { stock: { ...faction.stock } } : {}),
      },
    };
  });

  const relations: MatchSetup['relations'] = scenario.relations.map((r) => ({
    a: r.a,
    b: r.b,
    relation: r.relation,
  }));

  const neutralRuins =
    scenario.neutralRuins !== undefined && scenario.neutralRuins.length > 0
      ? scenario.neutralRuins.map((r) => {
          const p = requirePoint(map, r.point);
          return { structure: r.structure, x: p.x, y: p.y };
        })
      : undefined;

  const candidate: MatchSetup = {
    formatVersion: 1,
    packs: [basePackManifest()],
    mapId: scenario.mapId,
    mode: scenario.mode,
    seed: normalizedSeed,
    factions,
    relations,
    ...(neutralRuins !== undefined ? { neutralRuins } : {}),
  };

  const validated = parseMatchSetup(candidate);
  if (!validated.ok) {
    throw new Error(
      `base scenario setup '${scenario.id}' is invalid: ${validated.errors.join('; ')}`,
    );
  }
  return validated.setup;
}
