// Pure Node tests verifying War Table focus defaults, non-reactive 60Hz orbit
// physics buffer, single-truth planet selection & POI clearing, and lifecycle resets.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { contentId } from '../core/index';
import {
  setWarTableOrbitPose,
  useWarTableStore,
  warTableOrbitState,
  type WarTableIntel,
} from './war-table-store';

function makeIntel(
  statuses: Record<string, 'available' | 'conquered' | 'locked' | 'other_contract'>,
): WarTableIntel {
  return {
    planets: Object.entries(statuses).map(([id, status], idx) => ({
      scenarioId: contentId(id),
      mapLocalName: id,
      titleKey: id,
      descKey: id,
      difficulty: 'standard',
      biome: 'outpost',
      orbitRadius: 0.3 + idx * 0.2,
      orbitAngleRad: idx,
      status,
      contractId: status === 'other_contract' ? contentId('frontline_td:project_star_belt') : null,
      contractTitleKey: status === 'other_contract' ? 'hub.project.star_belt.title' : null,
      neighborIds: [],
      totalEnemies: 4,
      hasAirThreat: false,
      hasHeavyThreat: false,
      ruinCount: 0,
      bestTicks: null,
    })),
    tactical: null,
    activeProject: null,
    selectedSector: null,
  };
}

describe('war-table-store persistence & hierarchy', () => {
  beforeEach(() => {
    useWarTableStore.getState().reset();
  });

  it('defaults to 3D galaxy star system orrery with composite layer', () => {
    const s = useWarTableStore.getState();
    expect(s.mode).toBe('galaxy');
    expect(s.layer).toBe('composite');
    expect(s.selectedPlanetId).toBeNull();
    expect(s.selectedPoiId).toBeNull();
  });

  it('keeps 60Hz orbit physics outside Zustand reactive state and preserves pose across re-entry', () => {
    const canyonId = contentId('frontline_td:sector_canyon_02');
    const protoId = contentId('frontline_td:sector_proto_01');
    const st = useWarTableStore.getState();

    st.enterFocus(protoId);
    expect(useWarTableStore.getState().mode).toBe('galaxy');
    expect(useWarTableStore.getState().selectedPlanetId).toBe(protoId);

    st.selectPlanet(canyonId, 1.25);
    expect(warTableOrbitState.targetAzimuth).toBe(1.25);
    st.setMode('tactical');
    st.setLayer('threat');
    st.selectPoi('enemy_north');

    const subscriber = vi.fn();
    const unsub = useWarTableStore.subscribe(subscriber);
    setWarTableOrbitPose(2.1, 0.88, 2.4, null, 0);
    unsub();
    expect(subscriber).not.toHaveBeenCalled();

    // Simulate exiting war-table focus and pressing E again later with fallback protoId:
    useWarTableStore.getState().enterFocus(protoId);
    const reentered = useWarTableStore.getState();

    expect(reentered.mode).toBe('tactical');
    expect(reentered.layer).toBe('threat');
    expect(reentered.selectedPlanetId).toBe(canyonId);
    expect(reentered.selectedPoiId).toBe('enemy_north');
    expect(warTableOrbitState.azimuth).toBe(2.1);
    expect(warTableOrbitState.pitch).toBe(0.88);
    expect(warTableOrbitState.radius).toBe(2.4);
  });

  it('clears selectedPoiId on planet switch and galaxy return, and drops stale other_contract planets on enterFocus', () => {
    const protoId = contentId('frontline_td:sector_proto_01');
    const canyonId = contentId('frontline_td:sector_canyon_02');
    const citadelId = contentId('frontline_td:sector_citadel_03');
    const st = useWarTableStore.getState();

    st.setIntel(
      makeIntel({
        'frontline_td:sector_proto_01': 'available',
        'frontline_td:sector_canyon_02': 'available',
        'frontline_td:sector_citadel_03': 'other_contract',
      }),
    );

    st.selectPlanet(protoId);
    st.setMode('tactical');
    st.selectPoi('enemy_north');
    expect(useWarTableStore.getState().selectedPoiId).toBe('enemy_north');

    // Switching planet clears stale cross-map POI.
    st.selectPlanet(canyonId);
    expect(useWarTableStore.getState().selectedPoiId).toBeNull();

    // Returning to galaxy also clears POI.
    st.selectPoi('outpost_west');
    st.setMode('galaxy');
    expect(useWarTableStore.getState().selectedPoiId).toBeNull();

    // Stale other_contract planet in tactical mode is dropped back to galaxy + active contract sector on enterFocus.
    st.selectPlanet(citadelId);
    st.setMode('tactical');
    st.enterFocus(protoId);
    const afterEnter = useWarTableStore.getState();
    expect(afterEnter.selectedPlanetId).toBe(protoId);
    expect(afterEnter.mode).toBe('galaxy');
    expect(afterEnter.selectedPoiId).toBeNull();
  });

  it('supports reset({ preserveBindings: true }) for live Hub slot/contract switches without wiping intel or actions', () => {
    const protoId = contentId('frontline_td:sector_proto_01');
    const intel = makeIntel({ 'frontline_td:sector_proto_01': 'available' });
    const actions = {
      onSelectSector: vi.fn(),
      onDeploy: vi.fn(),
      onSelectProject: vi.fn(),
    };
    const st = useWarTableStore.getState();
    st.setIntel(intel);
    st.registerActions(actions);
    st.selectPlanet(protoId);
    st.setMode('tactical');
    st.selectPoi('hq');
    setWarTableOrbitPose(1.5, 0.9, 2.2, 0.4, 0.8);

    st.reset({ preserveBindings: true });
    const preserved = useWarTableStore.getState();
    expect(preserved.mode).toBe('galaxy');
    expect(preserved.selectedPlanetId).toBeNull();
    expect(preserved.selectedPoiId).toBeNull();
    expect(preserved.intel).toBe(intel);
    expect(preserved.actions).toBe(actions);
    expect(warTableOrbitState.targetAzimuth).toBeNull();
    expect(warTableOrbitState.azimuthVelocity).toBe(0);

    st.reset();
    expect(useWarTableStore.getState().intel).toBeNull();
    expect(useWarTableStore.getState().actions).toBeNull();
  });
});
