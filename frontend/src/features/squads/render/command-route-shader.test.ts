import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { context } from 'three/tsl';
import { MeshBasicNodeMaterial, WGSLNodeBuilder } from 'three/webgpu';
import {
  createCommandHoloFillMaterial,
  createCommandPipMaterial,
  createCommandRibbonMaterial,
} from './command-route-shader';

interface WgslBuilderHandle {
  camera: THREE.Camera | null;
  fragmentShader: string;
  build(): void;
}

type WgslBuilderCtor = new (object: THREE.Object3D, renderer: unknown) => WgslBuilderHandle;

// Minimal renderer stub sufficient to run Three.js r187 WGSLNodeBuilder in pure Node
// without a WebGPU device, verifying real compiled WGSL structure (P1-08 / M-38).
function compileToWgslFragment(
  mat: MeshBasicNodeMaterial,
  geo: THREE.BufferGeometry,
  instanced = false,
): string {
  const mesh = instanced ? new THREE.InstancedMesh(geo, mat, 4) : new THREE.Mesh(geo, mat);
  if (instanced && mesh instanceof THREE.InstancedMesh) {
    mesh.setColorAt(0, new THREE.Color('#ffffff'));
  }
  const fakeRenderer = {
    backend: {
      isWebGPUBackend: true,
      coordinateSystem: THREE.WebGPUCoordinateSystem,
      hasFeature: () => false,
      getTextureSampleType: () => 'float',
      capabilities: {
        getUniformBufferLimit: () => 65536,
      },
    },
    coordinateSystem: THREE.WebGPUCoordinateSystem,
    outputColorSpace: THREE.SRGBColorSpace,
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    alpha: true,
    depth: true,
    debug: { diagnostics: { keywords: false } },
    lighting: { enabled: false },
    shadowMap: { enabled: false },
    library: {
      fromMaterial: (m: THREE.Material) => m,
      getOutputStructNode: () => null,
    },
    nodes: {
      getNodeFrame: () => ({}),
      getOutputStructNode: () => null,
    },
    getRenderTarget: () => null,
    getMRT: () => null,
    getMaxAnisotropy: () => 1,
    getDrawingBufferSize: (v: THREE.Vector2) => v.set(1, 1),
    getPixelRatio: () => 1,
    contextNode: context({}),
  };
  const Ctor = WGSLNodeBuilder as unknown as WgslBuilderCtor;
  const builder = new Ctor(mesh, fakeRenderer);
  builder.camera = new THREE.PerspectiveCamera();
  builder.build();
  return builder.fragmentShader;
}

describe('command-route-shader (P1-08 / M-38)', () => {
  it('uses outputNode instead of fragmentNode so DirectRenderPipeline.getOutput and MRT stay intact', () => {
    const ribbon = createCommandRibbonMaterial();
    const holo = createCommandHoloFillMaterial();
    const pip = createCommandPipMaterial();

    for (const mat of [ribbon, holo, pip]) {
      expect(mat).toBeInstanceOf(MeshBasicNodeMaterial);
      expect(mat.fragmentNode).toBeNull();
      expect(mat.outputNode).not.toBeNull();
      mat.dispose();
    }
  });

  it('hoists all fwidth() calls into uniform control flow before any discard or if branch in WGSL', () => {
    const ribbonGeo = new THREE.BufferGeometry();
    ribbonGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    ribbonGeo.setAttribute('aUv', new THREE.BufferAttribute(new Float32Array(6), 2));
    ribbonGeo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(9), 3));
    ribbonGeo.setAttribute('aStyle', new THREE.BufferAttribute(new Float32Array(9), 3));
    const ribbonMat = createCommandRibbonMaterial();
    const ribbonWgsl = compileToWgslFragment(ribbonMat, ribbonGeo);
    ribbonGeo.dispose();
    ribbonMat.dispose();

    const firstDiscard = ribbonWgsl.indexOf('discard');
    const firstIf = ribbonWgsl.indexOf('if (');
    const firstBranch =
      firstDiscard >= 0 && firstIf >= 0
        ? Math.min(firstDiscard, firstIf)
        : Math.max(firstDiscard, firstIf);
    const fwidthIndices = [...ribbonWgsl.matchAll(/\bfwidth\s*\(/g)].map((m) => m.index);
    expect(fwidthIndices.length).toBeGreaterThanOrEqual(3);
    expect(firstBranch).toBeGreaterThan(0);
    for (const idx of fwidthIndices) {
      expect(idx).toBeLessThan(firstBranch);
    }

    const pipGeo = new THREE.PlaneGeometry(1, 1);
    pipGeo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(new Float32Array(8), 2));
    const pipMat = createCommandPipMaterial();
    const pipWgsl = compileToWgslFragment(pipMat, pipGeo, true);
    pipGeo.dispose();
    pipMat.dispose();

    const pipDiscard = pipWgsl.indexOf('discard');
    const pipFwidths = [...pipWgsl.matchAll(/\bfwidth\s*\(/g)].map((m) => m.index);
    expect(pipFwidths.length).toBeGreaterThanOrEqual(1);
    expect(pipDiscard).toBeGreaterThan(0);
    for (const idx of pipFwidths) {
      expect(idx).toBeLessThan(pipDiscard);
    }

    const holoGeo = new THREE.BufferGeometry();
    holoGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    holoGeo.setAttribute('aLocal', new THREE.BufferAttribute(new Float32Array(6), 2));
    holoGeo.setAttribute('aEdge', new THREE.BufferAttribute(new Float32Array(3), 1));
    holoGeo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(9), 3));
    holoGeo.setAttribute('aOpacity', new THREE.BufferAttribute(new Float32Array(3), 1));
    holoGeo.setAttribute('aMode', new THREE.BufferAttribute(new Float32Array(3), 1));
    const holoMat = createCommandHoloFillMaterial();
    const holoWgsl = compileToWgslFragment(holoMat, holoGeo);
    holoGeo.dispose();
    holoMat.dispose();
    expect(holoWgsl).toContain('fn main(');
  });
});
