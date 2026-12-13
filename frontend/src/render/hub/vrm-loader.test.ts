// Pure-Node unit tests for VRM ImageBitmap disposal and SpringBone world-matrix
// synchronization before VRMSpringBoneManager.reset().
import type { VRM } from '@pixiv/three-vrm';
import { MToonNodeMaterial } from '@pixiv/three-vrm/nodes';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { disposeTextureWithBitmap } from '../dispose-texture';
import type { VrmAvatarPref } from '../../client/hub-stage-store';
import { createAvatarLoader } from './avatar-loader';
import { disposeVrmAssets, resetVrmSpringBones, type LoadedVrmBundle } from './vrm-loader';

function makeTextureWithMockBitmap() {
  const close = vi.fn();
  const bitmap = { close, width: 512, height: 512 };
  const tex = new THREE.Texture();
  tex.source.data = bitmap;
  const dispose = vi.spyOn(tex, 'dispose');
  return { tex, bitmap, close, dispose };
}

describe('disposeTextureWithBitmap & VRM lifecycle hygiene', () => {
  it('calls tex.dispose() before closing ImageBitmap and deduplicates shared bitmaps', () => {
    const order: string[] = [];
    const sharedBitmap = {
      close: vi.fn(() => {
        order.push('close');
      }),
    };
    const texA = new THREE.Texture();
    texA.source.data = sharedBitmap;
    const texB = new THREE.Texture();
    texB.source.data = sharedBitmap;
    vi.spyOn(texA, 'dispose').mockImplementation(() => {
      order.push('disposeA');
    });
    vi.spyOn(texB, 'dispose').mockImplementation(() => {
      order.push('disposeB');
    });

    disposeTextureWithBitmap(texA);
    disposeTextureWithBitmap(texB);

    expect(order).toEqual(['disposeA', 'close', 'disposeB']);
    expect(sharedBitmap.close).toHaveBeenCalledTimes(1);
  });

  it('closes all MToon, Standard, and ShaderMaterial ImageBitmaps in disposeVrmAssets', () => {
    const mtoonBase = makeTextureWithMockBitmap();
    const mtoonShade = makeTextureWithMockBitmap();
    const mtoonEmissive = makeTextureWithMockBitmap();
    const stdNormal = makeTextureWithMockBitmap();
    const shaderTex = makeTextureWithMockBitmap();

    const mtoonMat = new MToonNodeMaterial();
    mtoonMat.map = mtoonBase.tex;
    mtoonMat.shadeMultiplyTexture = mtoonShade.tex;
    mtoonMat.emissiveMap = mtoonEmissive.tex;

    const stdMat = new THREE.MeshStandardMaterial({ normalMap: stdNormal.tex });
    const shaderMat = new THREE.ShaderMaterial({
      uniforms: { uMask: { value: shaderTex.tex } },
    });

    const scene = new THREE.Group();
    const meshA = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), [mtoonMat, stdMat]);
    const meshB = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), shaderMat);
    scene.add(meshA, meshB);

    const fakeVrm = { scene } as unknown as VRM;
    const mixer = new THREE.AnimationMixer(scene);
    disposeVrmAssets(fakeVrm, mixer);

    expect(mtoonBase.dispose).toHaveBeenCalled();
    expect(mtoonBase.close).toHaveBeenCalledTimes(1);
    expect(mtoonShade.dispose).toHaveBeenCalled();
    expect(mtoonShade.close).toHaveBeenCalledTimes(1);
    expect(mtoonEmissive.dispose).toHaveBeenCalled();
    expect(mtoonEmissive.close).toHaveBeenCalledTimes(1);
    expect(stdNormal.dispose).toHaveBeenCalled();
    expect(stdNormal.close).toHaveBeenCalledTimes(1);
    expect(shaderTex.dispose).toHaveBeenCalled();
    expect(shaderTex.close).toHaveBeenCalledTimes(1);
  });

  it('updates ancestor and child world matrices before invoking springBoneManager.reset()', () => {
    const worldRoot = new THREE.Group();
    const avatarRoot = new THREE.Group();
    const slot = new THREE.Group();
    const vrmScene = new THREE.Group();
    const hairBone = new THREE.Bone();
    hairBone.position.set(0, 1.5, 0);
    vrmScene.add(hairBone);
    slot.add(vrmScene);
    avatarRoot.add(slot);
    worldRoot.add(avatarRoot);

    // Initial world matrix at origin
    worldRoot.updateMatrixWorld(true);
    expect(hairBone.matrixWorld.elements[12]).toBeCloseTo(0, 6);

    // Teleport avatarRoot & move parent without running a Three.js render pass
    worldRoot.position.set(2, 0, 0);
    avatarRoot.position.set(-4.4, 0, 4.5);

    let observedXAtReset = Number.NaN;
    let observedZAtReset = Number.NaN;
    const callOrder: string[] = [];
    const humanoidUpdate = vi.fn(() => {
      callOrder.push('humanoid.update');
      hairBone.position.set(0.25, 1.5, 0);
    });
    const constraintUpdate = vi.fn(() => {
      callOrder.push('constraint.update');
    });
    const reset = vi.fn(() => {
      callOrder.push('springBone.reset');
      observedXAtReset = hairBone.matrixWorld.elements[12];
      observedZAtReset = hairBone.matrixWorld.elements[14];
    });
    const fakeVrm = {
      scene: vrmScene,
      humanoid: { update: humanoidUpdate },
      nodeConstraintManager: { update: constraintUpdate },
      springBoneManager: { reset },
    } as unknown as VRM;

    resetVrmSpringBones(avatarRoot, fakeVrm);

    expect(callOrder).toEqual(['humanoid.update', 'constraint.update', 'springBone.reset']);
    expect(observedXAtReset).toBeCloseTo(-2.15, 5);
    expect(observedZAtReset).toBeCloseTo(4.5, 5);
  });
});

describe('avatar loading across the Canvas mount', () => {
  const pref = { source: 'builtin', builtinId: 'sensei' } as const;
  function fixture() {
    const scene = new THREE.Group();
    const mixer = new THREE.AnimationMixer(scene);
    const release = vi.spyOn(mixer, 'uncacheRoot');
    const bundle: LoadedVrmBundle = {
      vrm: { scene } as VRM,
      mixer,
      idleAction: null,
      walkAction: null,
    };
    const load = vi.fn(() => Promise.resolve(bundle));
    return { bundle, load, release };
  }

  it('hands a warm request to exactly one rig and leaves its assets to that rig', async () => {
    const { bundle, load, release } = fixture();
    const loader = createAvatarLoader(load);
    loader.preload(pref, 0);
    loader.preload(pref, 0);
    const first = loader.acquire(pref, 0);
    expect(await first.ready).toBe(bundle);
    expect(load).toHaveBeenCalledTimes(1);
    expect(loader.acquire(pref, 0)).not.toBe(first);
    expect(load).toHaveBeenCalledTimes(2);
    loader.dispose();
    await Promise.resolve();
    expect(release).not.toHaveBeenCalled();
    expect(first.abort.signal.aborted).toBe(false);
  });

  it.each(['version', 'preference', 'unmount'])(
    'disposes a late unclaimed result on %s change',
    async (reason) => {
      const { bundle, release } = fixture();
      let finish!: (bundle: LoadedVrmBundle) => void;
      const pending = new Promise<LoadedVrmBundle>((resolve) => {
        finish = resolve;
      });
      const load = vi
        .fn<(pref: VrmAvatarPref, signal: AbortSignal) => Promise<LoadedVrmBundle>>()
        .mockReturnValueOnce(pending)
        .mockResolvedValue(fixture().bundle);
      const loader = createAvatarLoader(load);
      loader.preload(pref, 0);
      if (reason === 'version') loader.acquire(pref, 1);
      if (reason === 'preference') loader.acquire({ ...pref, source: 'custom' }, 0);
      loader.dispose();
      loader.dispose();
      loader.preload(pref, 0);
      expect(load.mock.calls[0]?.[1].aborted).toBe(true);
      expect(load).toHaveBeenCalledTimes(reason === 'unmount' ? 1 : 2);
      finish(bundle);
      await pending;
      expect(release).toHaveBeenCalledTimes(1);
    },
  );

  it('delivers a rejection to the ordinary fallback handler even before the rig mounts', async () => {
    const loader = createAvatarLoader(() => Promise.reject(new Error('bad model')));
    loader.preload(pref, 0);
    await Promise.resolve();
    await expect(loader.acquire(pref, 0).ready).rejects.toThrow('bad model');
    loader.dispose();
  });
});
