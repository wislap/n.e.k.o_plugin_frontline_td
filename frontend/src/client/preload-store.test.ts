import { beforeEach, describe, expect, it } from 'vitest';
import { areBattleAssetsReady, areBootAssetsReady, usePreloadStore } from './preload-store';

describe('usePreloadStore', () => {
  beforeEach(() => {
    usePreloadStore.getState().reset();
  });

  it('tracks weighted monotonic progress during cold boot and enters exiting when all tasks finish', () => {
    const sid = usePreloadStore.getState().beginBoot(false);
    expect(sid).toBe(1);
    let state = usePreloadStore.getState();
    expect(state.mode).toBe('boot');
    expect(state.phase).toBe('loading');
    expect(state.progress).toBe(0);
    expect(state.activeStageKey).toBe('loading.stage.storage');
    expect(areBootAssetsReady(state.tasks)).toBe(false);

    usePreloadStore.getState().setTaskProgress('war_table_glb', 0.5, sid);
    expect(usePreloadStore.getState().progress).toBeCloseTo(0.1, 5);

    // Non-monotonic lower progress is ignored.
    usePreloadStore.getState().setTaskProgress('war_table_glb', 0.2, sid);
    expect(usePreloadStore.getState().progress).toBeCloseTo(0.1, 5);

    usePreloadStore.getState().completeTask('storage', false, sid);
    usePreloadStore.getState().completeTask('bridge_scene', false, sid);
    usePreloadStore.getState().completeTask('war_table_glb', false, sid);
    usePreloadStore.getState().completeTask('holo_props_glb', false, sid);
    expect(areBootAssetsReady(usePreloadStore.getState().tasks)).toBe(false);

    usePreloadStore.getState().completeTask('vrm_avatar', true, sid);
    state = usePreloadStore.getState();
    expect(areBootAssetsReady(state.tasks)).toBe(true);
    expect(state.tasks['vrm_avatar']?.status).toBe('degraded');
    expect(state.progress).toBeCloseTo(0.8, 5);
    expect(state.activeStageKey).toBe('loading.stage.hub_shaders');

    usePreloadStore.getState().completeTask('hub_shaders', false, sid);
    expect(usePreloadStore.getState().activeStageKey).toBe('loading.stage.steady_frame');

    usePreloadStore.getState().completeTask('steady_frame', false, sid);
    state = usePreloadStore.getState();
    expect(state.progress).toBe(1);
    expect(state.phase).toBe('exiting');

    // Stale completion after exiting is ignored.
    usePreloadStore.getState().setTaskProgress('war_table_glb', 0.1, sid);
    expect(usePreloadStore.getState().progress).toBe(1);

    usePreloadStore.getState().finishExit(sid);
    expect(usePreloadStore.getState().phase).toBe('idle');
    expect(usePreloadStore.getState().mode).toBeNull();
  });

  it('tracks battle deployment tasks, ignores stale sessions, and supports forceComplete failsafe', () => {
    const bootSid = usePreloadStore.getState().beginBoot(false);
    const battleSid = usePreloadStore.getState().beginBattle(true);
    expect(battleSid).toBeGreaterThan(bootSid);

    // Stale boot session updates must be ignored.
    usePreloadStore.getState().completeTask('storage', false, bootSid);
    usePreloadStore.getState().completeTask('worker_snapshot', false, bootSid);
    expect(usePreloadStore.getState().progress).toBe(0);

    usePreloadStore.getState().completeTask('worker_snapshot', false, battleSid);
    usePreloadStore.getState().setTaskProgress('battle_layers', 0.5, battleSid);
    let state = usePreloadStore.getState();
    expect(state.fast).toBe(true);
    expect(state.progress).toBeCloseTo(0.4, 5);
    expect(areBattleAssetsReady(state.tasks)).toBe(false);

    usePreloadStore.getState().forceComplete('timeout', battleSid);
    state = usePreloadStore.getState();
    expect(state.phase).toBe('exiting');
    expect(state.progress).toBe(1);
    expect(state.forcedReason).toBe('timeout');
    expect(state.tasks['battle_layers']?.status).toBe('degraded');
    expect(state.tasks['battle_shaders']?.status).toBe('degraded');
    expect(state.tasks['worker_snapshot']?.status).toBe('done');
  });

  it('dismisses cleanly without entering exiting delay', () => {
    usePreloadStore.getState().beginBoot(false);
    usePreloadStore.getState().dismiss();
    const state = usePreloadStore.getState();
    expect(state.phase).toBe('idle');
    expect(state.mode).toBeNull();
    expect(state.overlayVisible).toBe(false);
    expect(state.progress).toBe(0);
  });

  it('defers overlay visibility during battle preload until explicitly revealed', () => {
    const sid = usePreloadStore.getState().beginBattle(false, true);
    expect(usePreloadStore.getState().overlayVisible).toBe(false);

    usePreloadStore.getState().revealOverlay(sid);
    expect(usePreloadStore.getState().overlayVisible).toBe(true);

    usePreloadStore.getState().dismiss();
    expect(usePreloadStore.getState().overlayVisible).toBe(false);
  });
});
