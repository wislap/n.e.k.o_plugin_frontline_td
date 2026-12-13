import { beforeEach, describe, expect, it } from 'vitest';
import {
  canPrewarmAfterBoot,
  reportBootFrameRendered,
  areBootAssetsReady,
  isBootPrewarmRenderGated,
  usePreloadStore,
} from './preload-store';

describe('usePreloadStore', () => {
  beforeEach(() => {
    usePreloadStore.getState().reset();
  });

  it('does not reuse a loading session when resetting while assets are in flight', () => {
    const store = usePreloadStore.getState();
    const previous = store.beginBoot();
    store.reset();
    const current = store.beginBoot();
    expect(current).not.toBe(previous);
    store.completeTask('storage', false, previous);
    expect(usePreloadStore.getState().progress).toBe(0);
  });

  it('tracks weighted monotonic progress during cold boot, advances active task, and enters exiting when all finish', () => {
    const sid = usePreloadStore.getState().beginBoot(false);
    expect(canPrewarmAfterBoot(usePreloadStore.getState())).toBe(false);
    reportBootFrameRendered();
    expect(usePreloadStore.getState().tasks['steady_frame']?.status).toBe('pending');
    let state = usePreloadStore.getState();
    expect(state.mode).toBe('boot');
    expect(state.phase).toBe('loading');
    expect(state.progress).toBe(0);
    expect(state.activeStageKey).toBe('loading.stage.storage');
    expect(areBootAssetsReady(state.tasks)).toBe(false);
    expect(isBootPrewarmRenderGated(state)).toBe(true);

    usePreloadStore.getState().setTaskProgress('war_table_glb', 0.5, sid);
    expect(usePreloadStore.getState().progress).toBeCloseTo(0.1, 5);

    // Non-monotonic lower progress is ignored.
    usePreloadStore.getState().setTaskProgress('war_table_glb', 0.2, sid);
    expect(usePreloadStore.getState().progress).toBeCloseTo(0.1, 5);

    usePreloadStore.getState().completeTask('storage', false, sid);
    usePreloadStore.getState().completeTask('bridge_scene', false, sid);
    usePreloadStore.getState().completeTask('war_table_glb', false, sid);
    expect(areBootAssetsReady(usePreloadStore.getState().tasks)).toBe(false);
    expect(usePreloadStore.getState().tasks['holo_props_glb']?.status).toBe('active');

    usePreloadStore.getState().completeTask('holo_props_glb', false, sid);
    state = usePreloadStore.getState();
    expect(areBootAssetsReady(state.tasks)).toBe(false);
    expect(state.progress).toBeCloseTo(0.6, 5);
    expect(state.tasks['vrm_avatar']?.status).toBe('active');
    expect(isBootPrewarmRenderGated(state)).toBe(true);

    usePreloadStore.getState().completeTask('vrm_avatar', true, sid);
    state = usePreloadStore.getState();
    expect(areBootAssetsReady(state.tasks)).toBe(true);
    expect(state.tasks['vrm_avatar']?.status).toBe('degraded');
    expect(state.tasks['hub_shaders']?.status).toBe('active');
    expect(state.progress).toBeCloseTo(0.8, 5);
    expect(state.activeStageKey).toBe('loading.stage.hub_shaders');
    expect(isBootPrewarmRenderGated(state)).toBe(true);

    usePreloadStore.getState().completeTask('hub_shaders', false, sid);
    state = usePreloadStore.getState();
    expect(state.activeStageKey).toBe('loading.stage.steady_frame');
    expect(isBootPrewarmRenderGated(state)).toBe(false);

    reportBootFrameRendered();
    state = usePreloadStore.getState();
    expect(state.progress).toBe(1);
    expect(state.phase).toBe('exiting');
    expect(isBootPrewarmRenderGated(state)).toBe(false);

    // Stale completion after exiting is ignored.
    usePreloadStore.getState().setTaskProgress('war_table_glb', 0.1, sid);
    expect(usePreloadStore.getState().progress).toBe(1);

    expect(canPrewarmAfterBoot(usePreloadStore.getState())).toBe(false);
    usePreloadStore.getState().finishExit(sid);
    expect(canPrewarmAfterBoot(usePreloadStore.getState())).toBe(true);
    expect(usePreloadStore.getState().phase).toBe('idle');
    expect(usePreloadStore.getState().mode).toBeNull();
    expect(isBootPrewarmRenderGated(usePreloadStore.getState())).toBe(false);
  });

  it('ignores stale boot sessions and supports forceComplete failsafe', () => {
    const firstSid = usePreloadStore.getState().beginBoot(false);
    const secondSid = usePreloadStore.getState().beginBoot(true);
    expect(secondSid).toBeGreaterThan(firstSid);

    // Stale first boot session updates must be ignored.
    usePreloadStore.getState().completeTask('storage', false, firstSid);
    expect(usePreloadStore.getState().progress).toBe(0);

    usePreloadStore.getState().completeTask('storage', false, secondSid);
    usePreloadStore.getState().setTaskProgress('bridge_scene', 0.5, secondSid);
    let state = usePreloadStore.getState();
    expect(state.fast).toBe(true);
    expect(state.progress).toBeCloseTo(0.2, 5);
    expect(areBootAssetsReady(state.tasks)).toBe(false);

    usePreloadStore.getState().forceComplete('timeout', secondSid);
    state = usePreloadStore.getState();
    expect(state.phase).toBe('exiting');
    expect(state.progress).toBe(1);
    expect(state.forcedReason).toBe('timeout');
    state.finishExit(secondSid);
    expect(canPrewarmAfterBoot(usePreloadStore.getState())).toBe(false);
    expect(state.tasks['storage']?.status).toBe('done');
    expect(state.tasks['bridge_scene']?.status).toBe('degraded');
    expect(state.tasks['hub_shaders']?.status).toBe('degraded');
  });

  it('dismisses cleanly without entering exiting delay and clears task records', () => {
    usePreloadStore.getState().beginBoot(false);
    usePreloadStore.getState().dismiss();
    const state = usePreloadStore.getState();
    expect(state.phase).toBe('idle');
    expect(state.mode).toBeNull();
    expect(state.overlayVisible).toBe(false);
    expect(state.progress).toBe(0);
    expect(state.order).toEqual([]);
    expect(state.tasks).toEqual({});
    expect(canPrewarmAfterBoot(state)).toBe(false);
  });
});
