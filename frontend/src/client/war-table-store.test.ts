// Pure Node tests verifying War Table focus defaults (galaxy star system) and
// state persistence (mode, holo layer, selected planet/POI, and orbit pose)
// across exit-to-roam and re-entry.
import { beforeEach, describe, expect, it } from 'vitest';
import { contentId } from '../core/index';
import { useWarTableStore } from './war-table-store';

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

  it('preserves mode, holo layer, selected planet/POI, and orbit pose across exit and re-entry', () => {
    const canyonId = contentId('frontline_td:sector_canyon_02');
    const protoId = contentId('frontline_td:sector_proto_01');
    const st = useWarTableStore.getState();

    st.enterFocus(protoId);
    expect(useWarTableStore.getState().mode).toBe('galaxy');
    expect(useWarTableStore.getState().selectedPlanetId).toBe(protoId);

    st.selectPlanet(canyonId, 1.25);
    st.setMode('tactical');
    st.setLayer('threat');
    st.selectPoi('enemy_north');
    st.setOrbitPose(2.1, 0.88, 2.4, null, 0);

    // Simulate exiting war-table focus and pressing E again later with fallback protoId:
    useWarTableStore.getState().enterFocus(protoId);
    const reentered = useWarTableStore.getState();

    expect(reentered.mode).toBe('tactical');
    expect(reentered.layer).toBe('threat');
    expect(reentered.selectedPlanetId).toBe(canyonId);
    expect(reentered.selectedPoiId).toBe('enemy_north');
    expect(reentered.orbitAzimuth).toBe(2.1);
    expect(reentered.orbitPitch).toBe(0.88);
    expect(reentered.orbitRadius).toBe(2.4);
  });
});
