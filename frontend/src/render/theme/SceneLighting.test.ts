import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { makeCsmCamCache, syncCsmCamera } from './SceneLighting';

describe('SceneLighting syncCsmCamera', () => {
  it('updates CSM frustums on OrthographicCamera zoom and resize as well as PerspectiveCamera changes', () => {
    const updateFrustums = vi.fn();
    const persp = new THREE.PerspectiveCamera(45, 16 / 9, 0.5, 220);
    const ortho = new THREE.OrthographicCamera(-40, 40, 25, -25, 1, 500);
    const fakeCsm = {
      camera: persp as THREE.Camera | null,
      lights: [new THREE.DirectionalLight()],
      maxFar: 165,
      frustums: [{} as never],
      mainFrustum: null,
      updateFrustums,
    };
    const cache = makeCsmCamCache();

    // First perspective sync initializes cache and updates frustums once.
    syncCsmCamera(fakeCsm, persp, cache);
    expect(updateFrustums).toHaveBeenCalledTimes(1);
    expect(fakeCsm.maxFar).toBe(165);

    // Identical perspective frame skips redundant updateFrustums.
    syncCsmCamera(fakeCsm, persp, cache);
    expect(updateFrustums).toHaveBeenCalledTimes(1);

    // Switching to 2D tactical OrthographicCamera updates maxFar and frustums.
    syncCsmCamera(fakeCsm, ortho, cache);
    expect(updateFrustums).toHaveBeenCalledTimes(2);
    expect(fakeCsm.camera).toBe(ortho);
    expect(fakeCsm.maxFar).toBe(260);

    // Identical ortho bounds skip updateFrustums.
    syncCsmCamera(fakeCsm, ortho, cache);
    expect(updateFrustums).toHaveBeenCalledTimes(2);

    // Zooming or resizing 2D tactical OrthographicCamera (near/far unchanged, left/right/top/bottom scaled)
    // must trigger csmNode.updateFrustums() so cascade shadow bounds track tactical zoom.
    ortho.left = -80;
    ortho.right = 80;
    ortho.top = 50;
    ortho.bottom = -50;
    syncCsmCamera(fakeCsm, ortho, cache);
    expect(updateFrustums).toHaveBeenCalledTimes(3);
  });

  it('initializes a replacement cascade on the same tactical camera after toggling shadows', () => {
    const camera = new THREE.OrthographicCamera(-40, 40, 25, -25, 1, 500);
    const makeCascade = () => ({
      camera,
      lights: [new THREE.DirectionalLight()],
      maxFar: 165,
      frustums: [{} as never],
      mainFrustum: null,
      updateFrustums: vi.fn(),
    });
    const cache = makeCsmCamCache();
    syncCsmCamera(makeCascade(), camera, cache);
    syncCsmCamera(null, camera, cache);
    const next = makeCascade();
    syncCsmCamera(next, camera, cache);
    syncCsmCamera(next, camera, cache);
    expect(next.maxFar).toBe(260);
    expect(next.updateFrustums).toHaveBeenCalledTimes(1);
  });

  it('waits until CSMShadowNode._init has populated camera and cascade lights', () => {
    const updateFrustums = vi.fn();
    const uninitializedCsm = {
      camera: null,
      lights: [],
      maxFar: 165,
      frustums: [],
      mainFrustum: null,
      updateFrustums,
    };
    syncCsmCamera(uninitializedCsm, new THREE.PerspectiveCamera(), makeCsmCamCache());
    expect(updateFrustums).not.toHaveBeenCalled();
  });
});
