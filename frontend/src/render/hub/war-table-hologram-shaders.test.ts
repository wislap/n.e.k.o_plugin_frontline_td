import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  createFlowingArcMaterial,
  createHoloCrystalMaterial,
  createHoloPropShaderMaterial,
} from './war-table-hologram-fx-shaders';
import { HOLO_AMBER, HOLO_CYAN, HOLO_MINT, setUniformFloat } from './war-table-hologram-shaders';

describe('war-table shared TSL NodeMaterialInstance prototypes', () => {
  it('shares one HoloProp prototype and program key across solid color/opacity variants', () => {
    const amber = createHoloPropShaderMaterial(HOLO_AMBER, HOLO_CYAN, 0.92);
    const mint = createHoloPropShaderMaterial(HOLO_MINT, HOLO_CYAN, 0.78);
    const crystal = createHoloCrystalMaterial('#26d09c', 0.85);

    expect(amber.nodeMaterial).toBe(mint.nodeMaterial);
    expect(amber.nodeMaterial).toBe(crystal.nodeMaterial);
    expect(amber.customProgramCacheKey()).toBe(mint.customProgramCacheKey());

    expect((amber.userData['uBaseColor'] as THREE.Color).getHexString()).toBe(
      new THREE.Color(HOLO_AMBER).getHexString(),
    );
    expect((mint.userData['uBaseColor'] as THREE.Color).getHexString()).toBe(
      new THREE.Color(HOLO_MINT).getHexString(),
    );
    expect(amber.userData['uOpacity']).toBe(0.92);
    expect(mint.userData['uOpacity']).toBe(0.78);

    setUniformFloat(amber, 'uTime', 2.5);
    setUniformFloat(mint, 'uReveal', 0.4);
    expect(amber.userData['uTime']).toBe(2.5);
    expect(mint.userData['uTime']).toBe(0);
    expect(mint.userData['uReveal']).toBe(0.4);
    expect(amber.userData['uReveal']).toBe(1);
  });

  it('uses a distinct prototype for additive wireframe shields', () => {
    const solid = createHoloPropShaderMaterial(HOLO_MINT, HOLO_CYAN, 0.94);
    const shield = createHoloPropShaderMaterial(HOLO_MINT, HOLO_CYAN, 0.24, true, true);

    expect(shield.nodeMaterial).not.toBe(solid.nodeMaterial);
    expect(shield.blending).toBe(THREE.AdditiveBlending);
    expect((shield.nodeMaterial as { wireframe?: boolean }).wireframe).toBe(true);
    expect((shield as unknown as { wireframe?: boolean }).wireframe).toBe(true);
    expect(shield.depthWrite).toBe(false);
  });

  it('shares one FlowingArc prototype while isolating per-instance speed, density, color, and uTime', () => {
    const threat = createFlowingArcMaterial('#ff6b42', 0.85, 5.5);
    const supply = createFlowingArcMaterial(HOLO_CYAN, 0.72, 4.5);

    expect(threat.nodeMaterial).toBe(supply.nodeMaterial);
    expect(threat.customProgramCacheKey()).toBe(supply.customProgramCacheKey());
    expect(threat.userData['uSpeed']).toBe(0.85);
    expect(supply.userData['uSpeed']).toBe(0.72);
    expect(threat.userData['uDensity']).toBe(5.5);
    expect(supply.userData['uDensity']).toBe(4.5);

    setUniformFloat(threat, 'uTime', 12.25);
    expect(threat.userData['uTime']).toBe(12.25);
    expect(supply.userData['uTime']).toBe(0);
  });
});
