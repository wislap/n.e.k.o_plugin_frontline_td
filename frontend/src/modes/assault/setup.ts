// Assault mode match setup: delegates defaultSetup(seed) to
// composeBaseScenarioSetup using frontline_td:sector_proto_01.
import { composeBaseScenarioSetup, loadContent, loadMetaCatalog } from '../../content/index';
import { contentId } from '../../core/index';
import type { MatchSetup } from '../../protocol/index';

export const ASSAULT_MODE_ID = 'frontline_td:assault';
const DEFAULT_SCENARIO_ID = contentId('frontline_td:sector_proto_01');

// A required named map point: missing entries are content bugs, not
// (0,0) spawn positions.
export function requirePoint(
  map: { id: string; points: Record<string, { x: number; y: number } | undefined> },
  name: string,
): { x: number; y: number } {
  const point = map.points[name];
  if (point === undefined) {
    throw new Error(`map '${map.id}' is missing required point '${name}'`);
  }
  return point;
}

export function defaultSetup(seed: number): MatchSetup {
  const simDb = loadContent();
  const meta = loadMetaCatalog(simDb);
  const scenario = meta.scenarios.byId(DEFAULT_SCENARIO_ID);
  if (scenario === undefined) {
    throw new Error(`missing default scenario '${DEFAULT_SCENARIO_ID}'`);
  }
  return composeBaseScenarioSetup(simDb, scenario, seed);
}
