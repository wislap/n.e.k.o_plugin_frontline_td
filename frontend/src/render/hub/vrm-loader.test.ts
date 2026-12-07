// Pure-Node unit tests for VRM ImageBitmap disposal and SpringBone world-matrix
// synchronization before VRMSpringBoneManager.reset().
import type { VRM } from '@pixiv/three-vrm';
import { MToonNodeMaterial } from '@pixiv/three-vrm/nodes';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { disposeTextureWithBitmap } from '../dispose-texture';
import { disposeVrmAssets, resetVrmSpringBones } from './vrm-loader';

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
