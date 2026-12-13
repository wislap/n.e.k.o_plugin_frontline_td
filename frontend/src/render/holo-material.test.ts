import * as THREE from 'three';
import { WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createHoloMaterial, createMemoryHoloMaterial } from './holo-material';
import { createFogUniforms } from './shaders';

interface BuiltWgslNodeBuilder {
  camera: THREE.Camera;
  scene: THREE.Scene;
  build(): void;
  readonly vertexShader: string;
  readonly fragmentShader: string;
}

function compileHoloWgsl(material: THREE.Material): { vertex: string; fragment: string } {
  const renderer = new WebGPURenderer({
    canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
  });
  Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
  Reflect.set(renderer, 'hasFeature', () => false);
  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.setAttribute('aLandmark', new THREE.InstancedBufferAttribute(new Float32Array(1), 1));
  const mesh = new THREE.InstancedMesh(geo, material, 1);
  const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as BuiltWgslNodeBuilder;
  builder.camera = new THREE.PerspectiveCamera();
  builder.scene = new THREE.Scene();
  builder.build();
  const result = { vertex: builder.vertexShader, fragment: builder.fragmentShader };
  geo.dispose();
  return result;
}

describe('battle hologram TSL materials', () => {
  it('compiles placement-ghost createHoloMaterial without leaking memory-box nodes', () => {
    const mat = createHoloMaterial('#ffe600', '#ff3b30');
    expect(mat.transparent).toBe(true);
    expect(mat.depthWrite).toBe(false);
    expect(mat.side).toBe(THREE.DoubleSide);
    expect(mat.fog).toBe(false);
    expect(mat.uniforms.uBad.value).toBe(0);

    const wgsl = compileHoloWgsl(mat);
    expect(wgsl.vertex).toContain('vHoloLocal');
    expect(wgsl.vertex).not.toContain('vMemLocal');
    expect(wgsl.fragment).toContain('@fragment');
    mat.dispose();
  });

  it('compiles vision-memory createMemoryHoloMaterial directly without placement-ghost residue', () => {
    const fog = createFogUniforms();
    const mat = createMemoryHoloMaterial(fog);
    expect(mat.transparent).toBe(true);
    expect(mat.depthWrite).toBe(false);
    expect(mat.side).toBe(THREE.DoubleSide);
    expect(mat.fog).toBe(false);
    expect(mat.outputNode).not.toBeNull();

    const wgsl = compileHoloWgsl(mat);
    expect(wgsl.vertex).toContain('vMemLocal');
    expect(wgsl.vertex).not.toContain('vHoloLocal');
    expect(wgsl.fragment).toContain('@fragment');
    expect(wgsl.fragment).toContain('fwidth');
    expect(wgsl.fragment).toContain('vMemoryLandmark');
    expect(wgsl.fragment).toContain('vFtdFoggedOut');
    mat.dispose();
  });
});
