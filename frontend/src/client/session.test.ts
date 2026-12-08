// resetClientState: restart drops every per-match client store, clears
// cursorState and renderer telemetry, preserves App/Hub/Preference domains,
// and invokes registered session reset callbacks.
import { describe, expect, it, vi } from 'vitest';
import { useBoxStore } from './box-store';
import { useCameraStore } from './camera-store';
import { cursorState } from './cursor';
import { useHubStageStore } from './hub-stage-store';
import { useInspectorStore } from './inspector-store';
import { useInteractionStore } from './interaction-store';
import { useOverlayStore } from './overlay-store';
import { useRuntimeStore } from './runtime-store';
import { useSelectionStore } from './selection-store';
import { registerSessionReset, resetClientState } from './session';
import { useUiStore } from './ui-store';

describe('resetClientState', () => {
  it('returns all match-domain client stores, telemetry, cursor trackers, and registered callbacks to defaults', () => {
    const onReset = vi.fn();
    const unsubReset = registerSessionReset(onReset);

    try {
      useSelectionStore.getState().setSelection(new Set([1, 2]), false);
      useSelectionStore.getState().markMoveTarget(3, 4, 5);
      useInspectorStore.getState().setHovered({ kind: 'cell', x: 2, y: 3 });
      useInspectorStore.getState().pin({ kind: 'own_unit', handle: 1 });
      useInteractionStore.getState().enterPlace('frontline_td:turret');
      useInteractionStore.getState().setGhost({ x: 1, y: 2, code: 'ok' });
      useInteractionStore.getState().armDemolishConfirm([1, 2], 500);
      useBoxStore.getState().setBox({ x0: 0, y0: 0, x1: 9, y1: 9 });
      useUiStore.getState().toggleDebugPanel();
      useUiStore.getState().setGpuPerObject(true);
      useUiStore.getState().setRenderStats({
        fps: 60,
        frameMs: 16.6,
        drawCalls: 42,
        triangles: 12000,
        lines: 10,
        points: 0,
        programs: 5,
        geometries: 20,
        textures: 8,
      });
      useUiStore.getState().setGpuStats({
        available: true,
        renderer: 'WebGPU',
        bufferWidth: 1920,
        bufferHeight: 1080,
        dpr: 1,
        totalMs: 4.2,
        labels: [{ label: 'terrain', ms: 1.5, calls: 4 }],
      });
      useUiStore.getState().setRenderCost({ bloom: false });
      useUiStore.getState().setSceneLayerHidden('terrain', true);
      useUiStore.getState().setGrassDensity(0.5);
      useUiStore.getState().toggleLogisticsOverlay();
      useUiStore.getState().toggleKeymapHelp();
      useUiStore.getState().toggleMinimap();
      expect(useUiStore.getState().debugPanelOpen).toBe(true);
      expect(useUiStore.getState().gpuPerObject).toBe(true);
      expect(useUiStore.getState().renderStats).not.toBeNull();
      expect(useUiStore.getState().gpuStats).not.toBeNull();
      expect(useUiStore.getState().renderCost.bloom).toBe(false);
      expect(useUiStore.getState().hiddenSceneLayers.has('terrain')).toBe(true);
      expect(useUiStore.getState().keymapHelpOpen).toBe(true);
      expect(useUiStore.getState().minimapOpen).toBe(false);
      useCameraStore.getState().setCenter({ x: 40, y: 40 });
      useCameraStore.getState().toggleMode();
      useCameraStore.getState().setLocked(true);
      useRuntimeStore.getState().setError('old crash');
      cursorState.setGround({ x: 11, y: 12 });
      cursorState.setScreen(7, 8);

      resetClientState();

      expect(useSelectionStore.getState().selected.size).toBe(0);
      expect(useSelectionStore.getState().moveMarker).toBeNull();
      expect(useInspectorStore.getState().hovered).toBeNull();
      expect(useInspectorStore.getState().pinned).toBeNull();
      const interaction = useInteractionStore.getState();
      expect(interaction.mode).toBe('command');
      expect(interaction.tool).toEqual({ kind: 'none' });
      expect(interaction.ghost).toBeNull();
      expect(interaction.demolishConfirm).toBeNull();
      expect(interaction.demolishHover).toBeNull();
      expect(useBoxStore.getState().box).toBeNull();
      const ui = useUiStore.getState();
      expect(ui.debugPanelOpen).toBe(false);
      expect(ui.gpuPerObject).toBe(false);
      expect(ui.renderStats).toBeNull();
      expect(ui.gpuStats).toBeNull();
      // Persisted user preferences (renderCost, grassDensity) survive match restarts.
      expect(ui.renderCost.bloom).toBe(false);
      expect(ui.hiddenSceneLayers.size).toBe(0);
      expect(ui.grassDensity).toBe(0.5);
      expect(ui.logisticsOverlay).toBe(false);
      expect(ui.keymapHelpOpen).toBe(false);
      expect(ui.minimapOpen).toBe(true);
      const camera = useCameraStore.getState();
      expect(camera.mode).toBe('spectate');
      expect(camera.autoSwitch).toBe(false);
      expect(camera.locked).toBe(false);
      const runtime = useRuntimeStore.getState();
      expect(runtime.stats).toBeNull();
      expect(runtime.error).toBeNull();
      expect(cursorState.ground()).toEqual({ x: 0, y: 0, valid: false });
      expect(cursorState.screen()).toEqual({ x: 0, y: 0 });
      expect(onReset).toHaveBeenCalledTimes(1);

      // Unsubscribing prevents subsequent resets from invoking stale callbacks.
      unsubReset();
      resetClientState();
      expect(onReset).toHaveBeenCalledTimes(1);
    } finally {
      unsubReset();
    }
  });

  it('closes only Match-domain overlays while preserving App context-lost, Hub overlays, stage state, and mounted interceptors', () => {
    useOverlayStore.getState().reset({ clearInterceptors: true });
    useHubStageStore.getState().reset();

    const baseInterceptor = vi.fn(() => true);
    const unsubBase = useOverlayStore.getState().registerEscapeInterceptor(baseInterceptor, null);
    try {
      useHubStageStore.getState().enterHub(true);
      useHubStageStore.getState().finishTitleToHub();
      useHubStageStore.getState().setActiveStation('war-table');

      useOverlayStore.getState().openHubOverlay('hub-directive-offer', { dismissible: false });
      useOverlayStore.getState().openPause();
      useOverlayStore.getState().openSettings('graphics');
      useOverlayStore.getState().setWillResumeOnClose(true);
      useOverlayStore.getState().openEndScreen();
      useOverlayStore.getState().openContextLost();

      resetClientState();

      // Match overlays ('pause', 'settings', 'end-screen') are closed; App & Hub overlays survive.
      expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual([
        'hub-directive-offer',
        'context-lost',
      ]);
      expect(useOverlayStore.getState().willResumeOnClose).toBe(false);
      expect(useOverlayStore.getState().activeTab).toBe('graphics');
      expect(useHubStageStore.getState().screen).toBe('hub');
      expect(useHubStageStore.getState().activeStation).toBe('war-table');

      // Mounted base-surface Escape interceptor was NOT wiped by match reset.
      useOverlayStore.getState().closeContextLost();
      useOverlayStore.getState().closeHubOverlay('hub-directive-offer');
      expect(useOverlayStore.getState().consumeEscape()).toBe(true);
      expect(baseInterceptor).toHaveBeenCalledTimes(1);
    } finally {
      unsubBase();
      useOverlayStore.getState().reset({ clearInterceptors: true });
      useHubStageStore.getState().reset();
    }
  });
});
