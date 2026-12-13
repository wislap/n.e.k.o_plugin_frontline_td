// UI store domain separation tests: match-transient HUD toggles & renderer
// telemetry reset cleanly while persisted graphics preferences survive.
import { beforeEach, describe, expect, it } from 'vitest';
import { useUiStore } from './ui-store';

describe('useUiStore', () => {
  beforeEach(() => {
    useUiStore.setState({
      grassDensity: 1,
      renderCost: {
        n8ao: true,
        bloom: true,
        smaa: true,
        shadows: true,
        bridgeReflection: true,
        scatter: true,
        dprCap: 0,
      },
    });
    useUiStore.getState().reset();
  });

  it('clears renderStats, gpuStats, and per-match HUD toggles on reset() while preserving user preferences', () => {
    const store = useUiStore.getState();
    store.toggleDebugPanel();
    store.toggleLogisticsOverlay();
    store.toggleKeymapHelp();
    store.toggleMinimap();
    store.setGpuPerObject(true);
    store.setSceneLayerHidden('units', true);
    store.setRenderStats({
      fps: 120,
      frameMs: 8.3,
      drawCalls: 25,
      triangles: 5000,
      lines: 2,
      points: 0,
      programs: 4,
      geometries: 12,
      textures: 6,
    });
    store.setGpuStats({
      available: true,
      renderer: 'WebGPU',
      bufferWidth: 1280,
      bufferHeight: 720,
      dpr: 2,
      totalMs: 2.1,
      labels: [{ label: 'units', ms: 0.7, calls: 2 }],
    });

    // User graphics preferences belong to the persistent App/User domain.
    store.setGrassDensity(0.25);
    store.setRenderCost({ bloom: false, dprCap: 1.5 });

    store.reset();

    const after = useUiStore.getState();
    expect(after.debugPanelOpen).toBe(false);
    expect(after.logisticsOverlay).toBe(false);
    expect(after.keymapHelpOpen).toBe(false);
    expect(after.minimapOpen).toBe(true);
    expect(after.gpuPerObject).toBe(false);
    expect(after.hiddenSceneLayers.size).toBe(0);
    expect(after.renderStats).toBeNull();
    expect(after.gpuStats).toBeNull();

    // Persisted preferences survive match reset untouched.
    expect(after.grassDensity).toBe(0.25);
    expect(after.renderCost).toEqual({
      n8ao: true,
      bloom: false,
      smaa: true,
      shadows: true,
      bridgeReflection: true,
      scatter: true,
      dprCap: 1.5,
    });
  });
});
