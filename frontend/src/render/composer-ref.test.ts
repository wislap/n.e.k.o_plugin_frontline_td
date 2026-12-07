import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { PassNode, RenderPipeline } from 'three/webgpu';
import {
  activeSceneCameraRef,
  applyStageQualityTier,
  getActivePassCount,
  hasActivePostPipeline,
  renderPipelineRef,
  resyncActiveSceneCamera,
  setRenderPipeline,
  syncActiveSceneCamera,
  updateStagePassControls,
  type StagePipelineHandle,
} from './composer-ref';

function makeMockPipelineHandle(opts?: { readonly passCount?: number }) {
  const renderTarget = new THREE.RenderTarget(16, 16);
  const scenePass = {
    camera: new THREE.PerspectiveCamera(),
    renderTarget,
  } as unknown as PassNode;
  const setCamera = vi.fn<(camera: THREE.Camera) => void>();
  const applyQuality = vi.fn();
  const updateControls = vi.fn();
  const handle: StagePipelineHandle = {
    pipeline: {} as unknown as RenderPipeline,
    scenePass,
    passCount: opts?.passCount ?? 4,
    setCamera,
    applyQuality,
    updateControls,
  };
  return { handle, scenePass, renderTarget, setCamera, applyQuality, updateControls };
}

describe('composer-ref', () => {
  afterEach(() => {
    setRenderPipeline(null);
    activeSceneCameraRef.current = null;
  });

  it('syncs once per camera or pipeline change and skips redundant calls', () => {
    const { handle, scenePass, renderTarget, setCamera } = makeMockPipelineHandle();
    const camA = new THREE.PerspectiveCamera();
    const camB = new THREE.OrthographicCamera();

    setRenderPipeline(handle);
    syncActiveSceneCamera(camA);
    syncActiveSceneCamera(camA);
    expect(setCamera).toHaveBeenCalledTimes(1);
    expect(setCamera).toHaveBeenLastCalledWith(camA);
    expect(scenePass.camera).toBe(camA);

    syncActiveSceneCamera(camB);
    expect(setCamera).toHaveBeenCalledTimes(2);
    expect(setCamera).toHaveBeenLastCalledWith(camB);
    expect(scenePass.camera).toBe(camB);
    renderTarget.dispose();
  });

  it('applies already active camera when RenderPipeline attaches later', () => {
    const cam = new THREE.OrthographicCamera();
    const { handle, scenePass, renderTarget, setCamera } = makeMockPipelineHandle();

    syncActiveSceneCamera(cam);
    expect(setCamera).not.toHaveBeenCalled();

    setRenderPipeline(handle);
    expect(setCamera).toHaveBeenCalledTimes(1);
    expect(setCamera).toHaveBeenLastCalledWith(cam);
    expect(scenePass.camera).toBe(cam);
    renderTarget.dispose();
  });

  it('forces setCamera on resyncActiveSceneCamera even when references did not change', () => {
    const { handle, renderTarget, setCamera } = makeMockPipelineHandle();
    const ortho = new THREE.OrthographicCamera();

    setRenderPipeline(handle);
    syncActiveSceneCamera(ortho);
    expect(setCamera).toHaveBeenCalledTimes(1);

    resyncActiveSceneCamera();
    expect(setCamera).toHaveBeenCalledTimes(2);
    expect(setCamera).toHaveBeenLastCalledWith(ortho);
    renderTarget.dispose();
  });

  it('forwards pass controls, quality tier, pass count, and scenePass renderTarget', () => {
    expect(hasActivePostPipeline()).toBe(false);
    expect(getActivePassCount()).toBe(0);
    expect(renderPipelineRef.current).toBeNull();

    const { handle, renderTarget, applyQuality, updateControls } = makeMockPipelineHandle({
      passCount: 5,
    });
    setRenderPipeline(handle);
    expect(renderPipelineRef.current).toBe(handle);
    expect(hasActivePostPipeline()).toBe(true);
    expect(getActivePassCount()).toBe(5);
    expect(renderPipelineRef.current?.scenePass.renderTarget).toBe(renderTarget);

    updateStagePassControls({ bloomEnabled: false, exposure: 1.15 });
    applyStageQualityTier('medium');
    expect(updateControls).toHaveBeenCalledWith({ bloomEnabled: false, exposure: 1.15 });
    expect(applyQuality).toHaveBeenCalledWith('medium');
    renderTarget.dispose();
  });
});
