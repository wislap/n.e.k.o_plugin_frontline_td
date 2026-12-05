// Headless scenario tests for Milestone D maps (ADR 0077): validates
// sector_citadel_03 and sector_archipelago_04 setup composition, 200-tick
// determinism, neutral ruin spawning (STATE_RUIN), and air/ground startup.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../content/index';
import { loadMetaCatalog } from '../content/meta';
import { contentId, readChannel, toFactionId } from '../core/index';
import { STATE_RUIN, StructuresChannel } from '../features/construction/protocol';
import { DenseUnitsChannel } from '../features/units/protocol';
import { composeMatchSetup, createDefaultProfile } from '../meta/index';
import { parseMatchSetup } from '../protocol/index';
import { must } from '../testing/index';
import { resolveSetup } from './resolve-setup';

function runSectorTwice(scenarioId: string) {
  const simDb = loadContent();
  const meta = loadMetaCatalog(simDb);
  const scenario = must(meta.scenarios.byId(scenarioId), `missing scenario ${scenarioId}`);
  const profile = createDefaultProfile();
  const setup = composeMatchSetup(simDb, meta, scenario, profile, { seed: 2026 });
  expect(parseMatchSetup(setup).ok).toBe(true);

  const runOnce = () => {
    const resolved = resolveSetup(setup);
    if ('error' in resolved) {
      throw new Error(resolved.error);
    }
    const observer = toFactionId(1);
    const omniscientObserver = toFactionId(2);
    const initSnap = resolved.sim.snapshot(observer);
    const fullSnap = resolved.sim.snapshot(omniscientObserver);
    for (let t = 0; t < 200; t++) {
      resolved.sim.step();
    }
    return {
      setup,
      hash: resolved.sim.hash(),
      initSnap,
      fullSnap,
      endSnap: resolved.sim.snapshot(observer),
      endFullSnap: resolved.sim.snapshot(omniscientObserver),
    };
  };

  return { first: runOnce(), second: runOnce() };
}

describe('Milestone D new planet sector scenarios (citadel_03 & archipelago_04)', () => {
  it('runs sector_citadel_03 deterministically with 2 neutral ruins and air wing', () => {
    const { first, second } = runSectorTwice(contentId('frontline_td:sector_citadel_03'));
    expect(first.hash).toBe(second.hash);
    expect(first.setup.neutralRuins).toHaveLength(2);

    const visibleFull = readChannel(first.fullSnap, StructuresChannel);
    const ruinCount = visibleFull?.state.filter((st) => st === STATE_RUIN).length ?? 0;
    expect(ruinCount).toBe(2);

    expect(readChannel(first.endSnap, DenseUnitsChannel)?.handles.length ?? 0).toBe(24);
    expect(readChannel(first.endFullSnap, DenseUnitsChannel)?.handles.length ?? 0).toBeGreaterThan(
      40,
    );
  });

  it('runs sector_archipelago_04 deterministically with 2 neutral ruins and sea causeways', () => {
    const { first, second } = runSectorTwice(contentId('frontline_td:sector_archipelago_04'));
    expect(first.hash).toBe(second.hash);
    expect(first.setup.neutralRuins).toHaveLength(2);

    const visibleFull = readChannel(first.fullSnap, StructuresChannel);
    const ruinCount = visibleFull?.state.filter((st) => st === STATE_RUIN).length ?? 0;
    expect(ruinCount).toBe(2);

    expect(readChannel(first.endSnap, DenseUnitsChannel)?.handles.length ?? 0).toBe(24);
    expect(readChannel(first.endFullSnap, DenseUnitsChannel)?.handles.length ?? 0).toBeGreaterThan(
      40,
    );
  });
});
