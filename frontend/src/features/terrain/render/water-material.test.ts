import * as THREE from 'three';
import { WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFogUniforms, FtdStandardNodeMaterial } from '../../../render/shaders';
import { getTerrainPbrArrays } from './terrain-pbr-atlas';
import { createWaterMaterial } from './water-material';

interface BuiltWgslNodeBuilder {
  camera: THREE.Camera;
  scene: THREE.Scene;
  build(): void;
  readonly vertexShader: string;
  readonly fragmentShader: string;
}

describe('createWaterMaterial', () => {
  it('builds a physical transparent water NodeMaterial and compiles cleanly within 16-location cap', async () => {
    const biomeMap = new THREE.DataTexture(
      new Uint8Array(4 * 4 * 4).fill(180),
      4,
      4,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    biomeMap.magFilter = THREE.LinearFilter;
    biomeMap.minFilter = THREE.LinearFilter;
    biomeMap.needsUpdate = true;

    const fog = createFogUniforms();
    const { material, uTime, uTacticalBlend } = createWaterMaterial({
      atlas: await getTerrainPbrArrays(),
      mapWidth: 16,
      mapHeight: 16,
      biomeMap,
      fog,
    });

    expect(material).toBeInstanceOf(FtdStandardNodeMaterial);
    expect(material.transparent).toBe(true);
    expect(material.depthWrite).toBe(false);
    expect(material.colorNode).not.toBeNull();
    expect(material.roughnessNode).not.toBeNull();
    expect(material.normalNode).not.toBeNull();
    expect(material.opacityNode).not.toBeNull();
    expect(material.outputNode).not.toBeNull();

    uTime.value = 12.5;
    uTacticalBlend.value = 0.75;
    expect(uTime.value).toBe(12.5);
    expect(uTacticalBlend.value).toBe(0.75);

    const renderer = new WebGPURenderer({
      canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
    });
    Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
    Reflect.set(renderer, 'hasFeature', () => false);

    const geo = new THREE.PlaneGeometry(4, 4);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, material);
    const scene = new THREE.Scene();
    scene.add(mesh);
    scene.add(new THREE.DirectionalLight('#ffe7bf', 3.7));
    scene.add(new THREE.HemisphereLight('#74b0ec', '#3d4537', 0.34));

    const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as BuiltWgslNodeBuilder;
    builder.camera = new THREE.PerspectiveCamera();
    builder.scene = scene;
    builder.build();

    expect(builder.fragmentShader).toContain('@fragment');
    const varyingsMatch = builder.vertexShader.match(/struct\s+VaryingsStruct\s*\{[\s\S]*?\};/);
    const varyingsBlock = varyingsMatch?.[0] ?? '';
    const locationCount = [...varyingsBlock.matchAll(/@location\(\s*\d+\s*\)/g)].length;
    expect(locationCount).toBeLessThanOrEqual(15);

    geo.dispose();
    material.dispose();
    biomeMap.dispose();
  });
});
