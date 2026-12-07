import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { createDashRingMaterial } from './dash-ring';

describe('createDashRingMaterial', () => {
  it('uses expected default TSL uniforms and base node setup', () => {
    const mat = createDashRingMaterial('#ffd24f');
    expect(mat).toBeInstanceOf(MeshBasicNodeMaterial);
    expect(mat.isMeshBasicNodeMaterial).toBe(true);
    expect(mat.transparent).toBe(true);
    expect(mat.depthWrite).toBe(false);
    expect(mat.side).toBe(THREE.DoubleSide);
    expect(mat.fog).toBe(false);
    expect(mat.uniforms.uColor.value.getHexString()).toBe(
      new THREE.Color('#ffd24f').getHexString(),
    );
    expect(mat.uniforms.uTime.value).toBe(0);
    expect(mat.uniforms.uDash.value).toBe(1);
    expect(mat.uniforms.uWidth.value).toBe(0.06);
    expect(mat.uniforms.uOpacity.value).toBe(0.55);
    expect(mat.colorNode).toBe(mat.uniforms.uColor);
    expect(mat.opacityNode).not.toBeNull();
    mat.dispose();
  });

  it('applies custom dash, width, opacity, instancedArc, and instancedDash options', () => {
    const baseMat = createDashRingMaterial('#ffffff', { dash: 0 });
    const mat = createDashRingMaterial('#ffffff', {
      dash: 0,
      width: 0.16,
      opacity: 0.9,
      instancedArc: true,
      instancedDash: true,
    });
    expect(mat.uniforms.uDash.value).toBe(0);
    expect(mat.uniforms.uWidth.value).toBe(0.16);
    expect(mat.uniforms.uOpacity.value).toBe(0.9);
    expect(mat.opacityNode).not.toBeNull();
    expect(mat.customProgramCacheKey()).not.toBe(baseMat.customProgramCacheKey());
    baseMat.dispose();
    mat.dispose();
  });
});
