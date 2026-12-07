import * as THREE from 'three';
import { LineBasicNodeMaterial, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createLogisticsLinkMaterial } from './LogisticsOverlay';

describe('createLogisticsLinkMaterial', () => {
  it('builds a LineBasicNodeMaterial with uTime uniform and compiles cleanly to WGSL', () => {
    const mat = createLogisticsLinkMaterial();
    expect(mat).toBeInstanceOf(LineBasicNodeMaterial);
    expect(mat.uniforms.uTime.value).toBe(0);
    mat.uniforms.uTime.value = 3.5;
    expect(mat.uniforms.uTime.value).toBe(3.5);

    const renderer = new WebGPURenderer({
      canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
    });
    Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
    renderer.hasFeature = () => false;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(6), 3));
    geo.setAttribute('lineDistance', new THREE.BufferAttribute(new Float32Array([0, 1]), 1));
    const lines = new THREE.LineSegments(geo, mat);

    const builder = new WGSLNodeBuilder(lines, renderer) as unknown as {
      camera: THREE.Camera;
      scene: THREE.Scene;
      build(): void;
      readonly fragmentShader: string;
    };
    builder.camera = new THREE.PerspectiveCamera();
    builder.scene = new THREE.Scene();
    builder.build();
    expect(builder.fragmentShader.length).toBeGreaterThan(0);

    geo.dispose();
    mat.dispose();
  });
});
