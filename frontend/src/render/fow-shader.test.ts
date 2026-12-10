import * as THREE from 'three';
import { cameraPosition, mix, output, positionLocal, positionWorld, vec3 } from 'three/tsl';
import { WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import {
  buildFowApplyFn,
  createInstancedFogCollapsePositionNode,
  evalTerrainFlattenFactor,
  evalTerrainFlattenTargetY,
  worldXZToFogUv,
} from './fow-shader';
import { createFogUniforms, FtdStandardNodeMaterial } from './shaders';

describe('canonical FoW shader WGSL compilation', () => {
  it('compiles surface, perimeter-only, & object variants cleanly within 15 varying locations', () => {
    const fog = createFogUniforms();
    const renderer = new WebGPURenderer({
      canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
    });
    Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
    Reflect.set(renderer, 'hasFeature', () => false);

    const variants = [
      { surfaceGraphics: true, perimeterFrame: false },
      { surfaceGraphics: false, perimeterFrame: true },
      { surfaceGraphics: false, perimeterFrame: false },
    ] as const;

    for (const variant of variants) {
      const fn = buildFowApplyFn(fog, variant);
      const mat = new FtdStandardNodeMaterial({ color: '#6b8840', roughness: 0.85 });
      if (variant.surfaceGraphics) {
        const flattenW = evalTerrainFlattenFactor(positionLocal.xz, fog, positionLocal.y);
        const targetY = evalTerrainFlattenTargetY(positionLocal.xz, positionLocal.y, fog);
        mat.positionNode = vec3(
          positionLocal.x,
          mix(positionLocal.y, targetY, flattenW),
          positionLocal.z,
        );
      } else if (!variant.perimeterFrame) {
        mat.positionNode = createInstancedFogCollapsePositionNode(fog);
      }
      mat.outputNode = fn(output.rgb, positionWorld, positionWorld.distance(cameraPosition));

      const geo = new THREE.PlaneGeometry(4, 4);
      const mesh = new THREE.Mesh(geo, mat);
      const scene = new THREE.Scene();
      scene.add(mesh);

      const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as {
        camera: THREE.Camera;
        scene: THREE.Scene;
        build(): void;
        readonly vertexShader: string;
        readonly fragmentShader: string;
      };
      builder.camera = new THREE.PerspectiveCamera();
      builder.scene = scene;
      builder.build();

      expect(builder.fragmentShader).toContain('@fragment');
      // Pure 9-tap isotropic kernel over the zero-padded FoW DataTexture (zero tangential OOB branch taps).
      const lod0Taps = [...builder.fragmentShader.matchAll(/\btextureSampleLevel\s*\(/g)].length;
      expect(lod0Taps).toBeLessThanOrEqual(9);
      expect(builder.fragmentShader).not.toContain('fowBorderExpRaw');
      const varyingsMatch = builder.vertexShader.match(/struct\s+VaryingsStruct\s*\{[\s\S]*?\};/);
      const locations = [...(varyingsMatch?.[0] ?? '').matchAll(/@location\(\s*\d+\s*\)/g)].length;
      expect(locations).toBeLessThanOrEqual(15);

      geo.dispose();
      mat.dispose();
    }
  });

  it('collapses InstancedMesh scatter vertices around each instance pivot rather than world origin', () => {
    const fog = createFogUniforms();
    const renderer = new WebGPURenderer({
      canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
    });
    Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
    Reflect.set(renderer, 'hasFeature', () => false);

    const mat = new FtdStandardNodeMaterial({ color: '#3b4e2d', roughness: 0.85 });
    mat.positionNode = createInstancedFogCollapsePositionNode(fog);

    const geo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    const mesh = new THREE.InstancedMesh(geo, mat, 4);
    const scene = new THREE.Scene();
    scene.add(mesh);

    const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as {
      camera: THREE.Camera;
      scene: THREE.Scene;
      build(): void;
      readonly vertexShader: string;
    };
    builder.camera = new THREE.PerspectiveCamera();
    builder.scene = scene;
    builder.build();

    expect(builder.vertexShader).toContain('fowInstPivot');
    expect(builder.vertexShader).toMatch(/positionLocal\s*-\s*fowInstPivot/);
    expect(worldXZToFogUv(positionWorld.xz, fog)).toBeDefined();

    geo.dispose();
    mat.dispose();
  });
});
