import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EffectComposer } from 'postprocessing';
import * as THREE from 'three';
import {
  activeSceneCameraRef,
  resyncActiveSceneCamera,
  setEffectComposer,
  syncActiveSceneCamera,
} from './composer-ref';

function makeMockComposer() {
  const setMainCamera = vi.fn();
  const composer = {
    setMainCamera,
  } as unknown as EffectComposer;
  return { composer, setMainCamera };
}

describe('composer-ref', () => {
  afterEach(() => {
    setEffectComposer(null);
    activeSceneCameraRef.current = null;
  });

  it('syncs once per camera or composer change and skips redundant calls', () => {
    const { composer, setMainCamera } = makeMockComposer();
    const camA = new THREE.PerspectiveCamera();
    const camB = new THREE.OrthographicCamera();

    setEffectComposer(composer);
    syncActiveSceneCamera(camA);
    syncActiveSceneCamera(camA);
    expect(setMainCamera).toHaveBeenCalledTimes(1);
    expect(setMainCamera).toHaveBeenLastCalledWith(camA);

    syncActiveSceneCamera(camB);
    expect(setMainCamera).toHaveBeenCalledTimes(2);
    expect(setMainCamera).toHaveBeenLastCalledWith(camB);
  });

  it('applies already active camera when EffectComposer attaches later', () => {
    const cam = new THREE.OrthographicCamera();
    const { composer, setMainCamera } = makeMockComposer();

    syncActiveSceneCamera(cam);
    expect(setMainCamera).not.toHaveBeenCalled();

    setEffectComposer(composer);
    expect(setMainCamera).toHaveBeenCalledTimes(1);
    expect(setMainCamera).toHaveBeenLastCalledWith(cam);
  });

  it('forces setMainCamera on resyncActiveSceneCamera even when references did not change', () => {
    const { composer, setMainCamera } = makeMockComposer();
    const ortho = new THREE.OrthographicCamera();

    setEffectComposer(composer);
    syncActiveSceneCamera(ortho);
    expect(setMainCamera).toHaveBeenCalledTimes(1);

    resyncActiveSceneCamera();
    expect(setMainCamera).toHaveBeenCalledTimes(2);
    expect(setMainCamera).toHaveBeenLastCalledWith(ortho);
  });
});
