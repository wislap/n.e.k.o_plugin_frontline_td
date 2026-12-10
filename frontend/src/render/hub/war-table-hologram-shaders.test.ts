import * as THREE from 'three';
import { uniform, texture } from 'three/tsl';
import { WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import {
  createFlowingArcMaterial,
  createHoloCrystalMaterial,
  createHoloPropShaderMaterial,
  createHoloWaterShaderMaterial,
  createOrbitalTelemetryRingMaterial,
  createScannerSheetMaterial,
  createShockwaveRingMaterial,
} from './war-table-hologram-fx-shaders';
import {
  EMPTY_HOLO_SURFACE_TEX,
  HOLO_AMBER,
  HOLO_CYAN,
  HOLO_MINT,
  createMicroEmitterBeamMaterial,
  createOpticalGlassReticleMaterial,
  createProjectionBeamMaterial,
  createRisingMotesSystem,
  createTerrainHoloShaderMaterial,
  createWarTableHoloMaterial,
  getUniformTexture,
  setUniformFloat,
  setUniformTexture,
  setUniformVec2,
} from './war-table-hologram-shaders';

interface BuiltWgslNodeBuilder {
  camera: THREE.Camera;
  scene: THREE.Scene;
  build(): void;
  readonly vertexShader: string;
  readonly fragmentShader: string;
}

function compileHoloWgsl(object: THREE.Object3D): {
  vertex: string;
  fragment: string;
  locationCount: number;
} {
  const renderer = new WebGPURenderer({
    canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
  });
  Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
  Reflect.set(renderer, 'hasFeature', () => false);
  const builder = new WGSLNodeBuilder(object, renderer) as unknown as BuiltWgslNodeBuilder;
  builder.camera = new THREE.PerspectiveCamera();
  builder.scene = new THREE.Scene();
  builder.build();
  const varyingsMatch = builder.vertexShader.match(/struct\s+VaryingsStruct\s*\{[\s\S]*?\};/);
  const varyingsBlock = varyingsMatch?.[0] ?? '';
  const locationCount = [...varyingsBlock.matchAll(/@location\(\s*\d+\s*\)/g)].length;
  return {
    vertex: builder.vertexShader,
    fragment: builder.fragmentShader,
    locationCount,
  };
}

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

  it('enforces createWarTableHoloMaterial invariants and uniform registry bindings', () => {
    const uTime = uniform(0);
    const uFocus = uniform(new THREE.Vector2(0, 0));
    const uSurf = texture(EMPTY_HOLO_SURFACE_TEX);
    const mat = createWarTableHoloMaterial({
      additive: true,
      depthWrite: true,
      side: THREE.DoubleSide,
      wireframe: true,
      floats: { uTime },
      vec2s: { uFocus },
      textures: { uSurfaceTex: uSurf },
    });

    expect(mat.transparent).toBe(true);
    expect(mat.fog).toBe(false);
    expect(mat.blending).toBe(THREE.AdditiveBlending);
    expect(mat.depthWrite).toBe(true);
    expect(mat.side).toBe(THREE.DoubleSide);
    expect(mat.wireframe).toBe(true);
    expect(getUniformTexture(mat, 'uSurfaceTex')).toBe(EMPTY_HOLO_SURFACE_TEX);

    setUniformFloat(mat, 'uTime', 4.75);
    setUniformVec2(mat, 'uFocus', -0.35, 0.62);
    const nextTex = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
    setUniformTexture(mat, 'uSurfaceTex', nextTex);

    expect(uTime.value).toBe(4.75);
    expect(uFocus.value.x).toBeCloseTo(-0.35, 5);
    expect(uFocus.value.y).toBeCloseTo(0.62, 5);
    expect(getUniformTexture(mat, 'uSurfaceTex')).toBe(nextTex);

    nextTex.dispose();
    mat.dispose();
  });

  it('shares EMPTY_HOLO_SURFACE_TEX across terrain and water materials and compiles all War Table TSL shaders cleanly', () => {
    const terrainMat = createTerrainHoloShaderMaterial();
    const waterMat = createHoloWaterShaderMaterial();
    expect(getUniformTexture(terrainMat, 'uSurfaceTex')).toBe(EMPTY_HOLO_SURFACE_TEX);
    expect(getUniformTexture(waterMat, 'uSurfaceTex')).toBe(EMPTY_HOLO_SURFACE_TEX);
    expect(terrainMat.depthWrite).toBe(true);
    expect(waterMat.depthWrite).toBe(false);

    const terrainGeo = new THREE.PlaneGeometry(1, 1, 2, 2);
    const vCount = terrainGeo.getAttribute('position').count;
    terrainGeo.setAttribute('aElev', new THREE.BufferAttribute(new Float32Array(vCount), 1));
    terrainGeo.setAttribute('aSkirt', new THREE.BufferAttribute(new Float32Array(vCount), 1));

    const waterGeo = new THREE.PlaneGeometry(1, 1);
    waterGeo.setAttribute(
      'aWaterDepth',
      new THREE.BufferAttribute(new Float32Array(waterGeo.getAttribute('position').count), 1),
    );

    const quadGeo = new THREE.PlaneGeometry(1, 1);
    const motes = createRisingMotesSystem(true);

    const targets: readonly [string, THREE.Object3D, THREE.Material][] = [
      ['glass', new THREE.Mesh(quadGeo, createOpticalGlassReticleMaterial()), terrainMat],
      ['cone', new THREE.Mesh(quadGeo, createProjectionBeamMaterial()), terrainMat],
      ['microBeam', new THREE.Mesh(quadGeo, createMicroEmitterBeamMaterial()), terrainMat],
      ['motes', motes.points, motes.material],
      ['terrain', new THREE.Mesh(terrainGeo, terrainMat), terrainMat],
      ['water', new THREE.Mesh(waterGeo, waterMat), waterMat],
      ['scanner', new THREE.Mesh(quadGeo, createScannerSheetMaterial()), terrainMat],
      ['shockwave', new THREE.Mesh(quadGeo, createShockwaveRingMaterial(HOLO_CYAN)), terrainMat],
      ['orbitRing', new THREE.Mesh(quadGeo, createOrbitalTelemetryRingMaterial()), terrainMat],
    ];

    for (const [label, obj] of targets) {
      const compiled = compileHoloWgsl(obj);
      expect(compiled.fragment, `${label} fragment`).toContain('@fragment');
      expect(compiled.locationCount, `${label} varyings`).toBeLessThanOrEqual(15);

      // Derivatives in WGSL fragment shaders must execute before any discard.
      const mainIdx = compiled.fragment.indexOf('@fragment');
      const body = compiled.fragment.slice(mainIdx);
      const firstDiscard = body.indexOf('discard;');
      const derivMatches = [...body.matchAll(/\b(?:fwidth|dpdx|dpdy)\s*\(/g)];
      if (firstDiscard >= 0) {
        for (const m of derivMatches) {
          expect(m.index, `${label} derivative before discard`).toBeLessThan(firstDiscard);
        }
      }
    }

    for (const [, obj] of targets) {
      if (obj instanceof THREE.Mesh && obj.material instanceof THREE.Material) {
        obj.material.dispose();
      }
    }
    motes.geometry.dispose();
    motes.material.dispose();
    terrainGeo.dispose();
    waterGeo.dispose();
    quadGeo.dispose();
  });
});
