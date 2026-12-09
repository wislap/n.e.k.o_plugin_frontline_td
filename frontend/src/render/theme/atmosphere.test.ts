import * as THREE from 'three';
import { cameraPosition, float, normalize, positionWorld, uniform, vec4 } from 'three/tsl';
import { MeshBasicNodeMaterial, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { applyFtdFog, createFogUniforms, FtdStandardNodeMaterial } from '../shaders';
import {
  evalAnalyticalHeightFog,
  evalCurvedSkyClouds,
  evalGroundCloudShadow,
  evalPhysicalSkyRadiance,
} from './atmosphere';

interface BuiltWgslNodeBuilder {
  camera: THREE.Camera;
  scene: THREE.Scene;
  build(): void;
  readonly vertexShader: string;
  readonly fragmentShader: string;
}

function compileMeshWgsl(material: THREE.Material) {
  const renderer = new WebGPURenderer({
    canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
  });
  Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
  Reflect.set(renderer, 'hasFeature', () => false);
  renderer.shadowMap.enabled = true;

  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;

  const scene = new THREE.Scene();
  scene.add(mesh);
  const sun = new THREE.DirectionalLight('#ffe7bf', 3.7);
  sun.castShadow = true;
  scene.add(sun);
  scene.add(new THREE.HemisphereLight('#74b0ec', '#3d4537', 0.34));

  const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as BuiltWgslNodeBuilder;
  builder.camera = new THREE.PerspectiveCamera();
  builder.scene = scene;
  builder.build();

  const vertex = builder.vertexShader;
  const fragment = builder.fragmentShader;
  const varyingsMatch = vertex.match(/struct\s+VaryingsStruct\s*\{[\s\S]*?\};/);
  const varyingsBlock = varyingsMatch?.[0] ?? '';
  const locationMatches = [...varyingsBlock.matchAll(/@location\(\s*\d+\s*\)\s+(\w+)\s*:/g)];

  geo.dispose();
  return {
    vertex,
    fragment,
    locationCount: locationMatches.length,
  };
}

describe('atmosphere & fog WGSL contracts', () => {
  it('emits physical atmosphere & curved cloud functions via setLayout within 16-location cap', () => {
    const uSun = uniform(new THREE.Vector3(-0.58, 0.54, -0.44).normalize());
    const uTime = uniform(60);
    const viewDir = normalize(positionWorld.sub(cameraPosition));
    const sky = evalPhysicalSkyRadiance(viewDir, uSun, float(1.0));
    const skyWithClouds = evalCurvedSkyClouds(viewDir, uSun, sky, uTime);
    const cloudShadow = evalGroundCloudShadow(positionWorld.xz, uSun, uTime);
    const aerial = evalAnalyticalHeightFog(
      cameraPosition.y,
      positionWorld.y,
      float(0.0),
      float(120.0),
      float(26.0),
      float(40.0),
    );

    const mat = new MeshBasicNodeMaterial();
    mat.colorNode = skyWithClouds.mul(cloudShadow).mul(float(1.0).sub(aerial.mul(0.5)));
    mat.outputNode = vec4(mat.colorNode, float(1.0));

    try {
      const compiled = compileMeshWgsl(mat);
      expect(compiled.fragment).toContain('@fragment');
      expect(compiled.fragment).toMatch(/fn evalPhysicalSkyRadiance\s*\(/);
      expect(compiled.fragment).toMatch(/fn evalAnalyticalHeightFog\s*\(/);
      expect(compiled.fragment).toContain('texture_2d<f32>');
      expect(compiled.fragment).toContain('vCloudBase');
      expect(compiled.locationCount).toBeLessThanOrEqual(15);
    } finally {
      mat.dispose();
    }
  });

  it('compiles applyFtdFog with physical sky aerial perspective within WebGPU 16-location cap', () => {
    const fog = createFogUniforms();
    const mat = new FtdStandardNodeMaterial({ roughness: 0.85, metalness: 0 });
    applyFtdFog(mat, fog);

    try {
      const compiled = compileMeshWgsl(mat);
      expect(compiled.fragment).toContain('@fragment');
      expect(compiled.fragment).toMatch(/fn evalPhysicalSkyRadiance\s*\(/);
      expect(compiled.fragment).toMatch(/fn evalAnalyticalHeightFog\s*\(/);
      expect(compiled.fragment).toContain('texture_2d<f32>');
      expect(compiled.locationCount).toBeLessThanOrEqual(15);
    } finally {
      mat.dispose();
    }
  });
});
