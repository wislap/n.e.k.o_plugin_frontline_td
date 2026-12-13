import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { PassNode, RenderPipeline } from 'three/webgpu';
import {
  getActiveSceneCamera,
  clearRenderPipelineIfMatch,
  getActivePassCount,
  hasActivePostPipeline,
  getRenderPipeline,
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
  return { handle, renderTarget, setCamera };
}

describe('composer-ref', () => {
  it('syncs once per camera or pipeline change and skips redundant calls', () => {
    const renderer = {};
    const { handle, renderTarget, setCamera } = makeMockPipelineHandle();
    const camA = new THREE.PerspectiveCamera();
    const camB = new THREE.OrthographicCamera();

    setRenderPipeline(handle, renderer);
    syncActiveSceneCamera(camA, renderer);
    syncActiveSceneCamera(camA, renderer);
    expect(setCamera).toHaveBeenCalledTimes(1);
    expect(setCamera).toHaveBeenLastCalledWith(camA);
    expect(getActiveSceneCamera(renderer)).toBe(camA);

    syncActiveSceneCamera(camB, renderer);
    expect(setCamera).toHaveBeenCalledTimes(2);
    expect(setCamera).toHaveBeenLastCalledWith(camB);
    expect(getActiveSceneCamera(renderer)).toBe(camB);
    renderTarget.dispose();
  });

  it('applies already active camera when RenderPipeline attaches later', () => {
    const cam = new THREE.OrthographicCamera();
    const renderer = {};
    const { handle, renderTarget, setCamera } = makeMockPipelineHandle();

    syncActiveSceneCamera(cam, renderer);
    expect(setCamera).not.toHaveBeenCalled();

    setRenderPipeline(handle, renderer);
    expect(setCamera).toHaveBeenCalledTimes(1);
    expect(setCamera).toHaveBeenLastCalledWith(cam);
    expect(getActiveSceneCamera(renderer)).toBe(cam);
    renderTarget.dispose();
  });

  it('rebinds on reattach and ignores stale pipeline cleanup', () => {
    const renderer = {};
    const camera = new THREE.OrthographicCamera();
    const first = makeMockPipelineHandle();
    const next = makeMockPipelineHandle();
    syncActiveSceneCamera(camera, renderer);
    setRenderPipeline(first.handle, renderer);
    setRenderPipeline(first.handle, renderer);
    expect(first.setCamera).toHaveBeenCalledTimes(1);
    clearRenderPipelineIfMatch(first.handle, renderer);
    expect(getRenderPipeline(renderer)).toBeNull();
    setRenderPipeline(first.handle, renderer);
    expect(first.setCamera).toHaveBeenCalledTimes(2);
    setRenderPipeline(next.handle, renderer);
    clearRenderPipelineIfMatch(first.handle, renderer);
    expect(getRenderPipeline(renderer)).toBe(next.handle);
    expect(next.setCamera).toHaveBeenCalledWith(camera);
    first.renderTarget.dispose();
    next.renderTarget.dispose();
  });

  it('tracks pass count and scenePass renderTarget and isolates state per renderer key in WeakMap', () => {
    const rendererA = {};
    const rendererB = {};
    const camA = new THREE.PerspectiveCamera();
    const camB = new THREE.OrthographicCamera();
    const { handle: handleA, renderTarget: rtA } = makeMockPipelineHandle({ passCount: 5 });
    const { handle: handleB, renderTarget: rtB } = makeMockPipelineHandle({ passCount: 3 });

    expect(hasActivePostPipeline(rendererA)).toBe(false);
    expect(getActivePassCount(rendererA)).toBe(0);
    setRenderPipeline(handleA, rendererA);
    syncActiveSceneCamera(camA, rendererA);
    expect(getRenderPipeline(rendererA)).toBe(handleA);
    expect(getActiveSceneCamera(rendererA)).toBe(camA);
    expect(getActivePassCount(rendererA)).toBe(5);

    // Switching to a fresh Canvas/renderer starts completely isolated without leaking A's handles.
    expect(hasActivePostPipeline(rendererB)).toBe(false);
    expect(getActiveSceneCamera(rendererB)).toBeNull();
    setRenderPipeline(handleB, rendererB);
    syncActiveSceneCamera(camB, rendererB);
    expect(getRenderPipeline(rendererB)).toBe(handleB);
    expect(getActiveSceneCamera(rendererB)).toBe(camB);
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
