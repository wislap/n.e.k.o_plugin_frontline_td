import * as THREE from 'three';
import { WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createGroundSkirtMaterial } from './ground-skirt-material';
import { createFogUniforms, FtdStandardNodeMaterial } from './shaders';

interface BuiltWgslNodeBuilder {
  camera: THREE.Camera;
  scene: THREE.Scene;
  build(): void;
  readonly vertexShader: string;
  readonly fragmentShader: string;
}

function compileSkirtWgsl(instanced: boolean, withFog: boolean) {
  const fog = withFog ? createFogUniforms() : undefined;
  const mat = createGroundSkirtMaterial({
    margin: 0.72,
    ...(instanced ? {} : { fixedSize: [5, 2] as const }),
    ...(fog !== undefined ? { fog } : {}),
  });

  const renderer = new WebGPURenderer({
    canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
  });
  Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
  Reflect.set(renderer, 'hasFeature', () => false);

  const geo = new THREE.PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI / 2);
  const mesh = instanced ? new THREE.InstancedMesh(geo, mat, 2) : new THREE.Mesh(geo, mat);
  const scene = new THREE.Scene();
  scene.add(mesh);
  scene.add(new THREE.DirectionalLight('#ffe7bf', 3.7));

  const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as BuiltWgslNodeBuilder;
  builder.camera = new THREE.PerspectiveCamera();
  builder.scene = scene;
  builder.build();

  const varyingsMatch = builder.vertexShader.match(/struct\s+VaryingsStruct\s*\{[\s\S]*?\};/);
  const varyingsBlock = varyingsMatch?.[0] ?? '';
  const locationCount = [...varyingsBlock.matchAll(/@location\(\s*\d+\s*\)/g)].length;

  const cacheKeyTag = mat.cacheKeyTag;
  const outputNode = mat.outputNode;
  const fragment = builder.fragmentShader;
  geo.dispose();
  mat.dispose();

  return { mat, cacheKeyTag, outputNode, fragment, locationCount };
}

describe('createGroundSkirtMaterial', () => {
  it('compiles cleanly for instanced structure pads and fixedSize LookDev plinths', () => {
    const inst = compileSkirtWgsl(true, true);
    expect(inst.mat).toBeInstanceOf(FtdStandardNodeMaterial);
    expect(inst.mat.transparent).toBe(true);
    expect(inst.mat.depthWrite).toBe(false);
    expect(inst.mat.polygonOffset).toBe(true);
    expect(inst.cacheKeyTag).toBe('pad-grounding-skirt');
    expect(inst.outputNode).not.toBeNull();
    expect(inst.fragment).toContain('@fragment');
    expect(inst.locationCount).toBeLessThanOrEqual(15);

    const fixed = compileSkirtWgsl(false, false);
    expect(fixed.cacheKeyTag).toBe('ground-skirt:5x2');
    expect(fixed.fragment).toContain('@fragment');
    expect(fixed.locationCount).toBeLessThanOrEqual(15);
  });
});
