// Assault mode match setup: delegates defaultSetup(seed) to
// composeBaseScenarioSetup using frontline_td:sector_proto_01.
import { loadContent } from '../../content/index';
import { composeBaseScenarioSetup, loadMetaCatalog } from '../../content/meta';
import { contentId } from '../../core/index';
import type { MatchSetup } from '../../protocol/index';

const DEFAULT_SCENARIO_ID = contentId('frontline_td:sector_proto_01');

export function defaultSetup(seed: number): MatchSetup {
  const simDb = loadContent();
  const meta = loadMetaCatalog(simDb);
  const scenario = meta.scenarios.byId(DEFAULT_SCENARIO_ID);
  if (scenario === undefined) {
    throw new Error(`missing default scenario '${DEFAULT_SCENARIO_ID}'`);
  }
  return composeBaseScenarioSetup(simDb, scenario, seed);
}
