import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { PassNode, RenderPipeline } from 'three/webgpu';
import {
  activateStageRenderer,
  activeSceneCameraRef,
  clearRenderPipelineIfMatch,
  getActivePassCount,
  hasActivePostPipeline,
  renderPipelineRef,
  resyncActiveSceneCamera,
  setRenderPipeline,
  syncActiveSceneCamera,
  type StagePipelineHandle,
} from './composer-ref';

function makeMockPipelineHandle(opts?: { readonly passCount?: number }) {
  const renderTarget = new THREE.RenderTarget(16, 16);
  const scenePass = {
    camera: new THREE.PerspectiveCamera(),
    renderTarget,
  } as unknown as PassNode;
  const setCamera = vi.fn<(camera: THREE.Camera) => void>();
  const handle: StagePipelineHandle = {
    pipeline: {} as unknown as RenderPipeline,
    scenePass,
    passCount: opts?.passCount ?? 4,
    setCamera,
  };
  return { handle, scenePass, renderTarget, setCamera };
}

describe('composer-ref', () => {
  afterEach(() => {
    activateStageRenderer(null);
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

  it('tracks pass count and scenePass renderTarget and isolates state per renderer key in WeakMap', () => {
    const rendererA = {};
    const rendererB = {};
    const camA = new THREE.PerspectiveCamera();
    const camB = new THREE.OrthographicCamera();
    const { handle: handleA, renderTarget: rtA } = makeMockPipelineHandle({ passCount: 5 });
    const { handle: handleB, renderTarget: rtB } = makeMockPipelineHandle({ passCount: 3 });

    activateStageRenderer(rendererA);
    expect(hasActivePostPipeline()).toBe(false);
    expect(getActivePassCount()).toBe(0);
    setRenderPipeline(handleA, rendererA);
    syncActiveSceneCamera(camA, rendererA);
    expect(renderPipelineRef.current).toBe(handleA);
    expect(activeSceneCameraRef.current).toBe(camA);
    expect(getActivePassCount()).toBe(5);

    // Switching to a fresh Canvas/renderer starts completely isolated without leaking A's handles.
    activateStageRenderer(rendererB);
    expect(hasActivePostPipeline()).toBe(false);
    expect(activeSceneCameraRef.current).toBeNull();
    setRenderPipeline(handleB, rendererB);
    syncActiveSceneCamera(camB, rendererB);
    expect(renderPipelineRef.current).toBe(handleB);
    expect(activeSceneCameraRef.current).toBe(camB);
    expect(getActivePassCount(rendererA)).toBe(5);
    expect(getActivePassCount(rendererB)).toBe(3);

    clearRenderPipelineIfMatch(handleB, rendererA);
    expect(getActivePassCount(rendererA)).toBe(5);
    expect(getActivePassCount(rendererB)).toBe(3);

    clearRenderPipelineIfMatch(handleA, rendererA);
    expect(getActivePassCount(rendererA)).toBe(0);
    expect(getActivePassCount(rendererB)).toBe(3);

    rtA.dispose();
    rtB.dispose();
  });
});
