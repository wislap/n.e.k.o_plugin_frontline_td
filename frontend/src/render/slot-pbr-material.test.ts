import * as THREE from 'three';
import { WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFogUniforms } from './shaders';
import { createSlotPbrMaterial } from './slot-pbr-material';
import { VISUAL } from './theme/visual';

interface BuiltWgslNodeBuilder {
  camera: THREE.Camera;
  scene: THREE.Scene;
  build(): void;
  readonly vertexShader: string;
  readonly fragmentShader: string;
}

interface CompiledSlotWgsl {
  readonly vertex: string;
  readonly fragment: string;
  readonly varyingsBlock: string;
  readonly locationCount: number;
  readonly customVaryings: readonly string[];
  readonly hasAoNode: boolean;
}

function compileSlotPbrWgsl(
  kind: 'structure' | 'unit',
  options: {
    withColor?: boolean;
    withSlots?: boolean;
    instanced?: boolean;
    withFog?: boolean;
  } = {},
): CompiledSlotWgsl {
  const {
    withColor = kind === 'structure',
    withSlots = true,
    instanced = true,
    withFog = true,
  } = options;
  const fog = withFog ? createFogUniforms() : undefined;
  const material = createSlotPbrMaterial(VISUAL, {
    kind,
    ...(fog !== undefined ? { fog } : {}),
  });

  const renderer = new WebGPURenderer({
    canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
  });
  Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
  Reflect.set(renderer, 'hasFeature', () => false);
  renderer.shadowMap.enabled = true;

  const geo = new THREE.BoxGeometry(1, 1, 1);
  const vertCount = geo.getAttribute('position').count;
  if (withSlots) {
    geo.setAttribute('aSlot', new THREE.BufferAttribute(new Float32Array(vertCount).fill(2), 1));
    geo.setAttribute('aDim', new THREE.BufferAttribute(new Float32Array(vertCount).fill(0.9), 1));
  }
  if (withColor) {
    geo.setAttribute(
      'color',
      new THREE.BufferAttribute(new Float32Array(vertCount * 3).fill(0.85), 3),
    );
  }

  let mesh: THREE.Mesh;
  if (instanced) {
    const inst = new THREE.InstancedMesh(geo, material, 2);
    inst.setColorAt(0, new THREE.Color('#46b8ff'));
    inst.setColorAt(1, new THREE.Color('#ff5544'));
    inst.receiveShadow = true;
    mesh = inst;
  } else {
    mesh = new THREE.Mesh(geo, material);
    mesh.receiveShadow = true;
  }

  const scene = new THREE.Scene();
  scene.add(mesh);
  const sun = new THREE.DirectionalLight('#fff0cf', 4.45);
  sun.castShadow = true;
  scene.add(sun);
  scene.add(new THREE.HemisphereLight('#7eb8f0', '#3d4533', 0.2));

  const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as BuiltWgslNodeBuilder;
  builder.camera = new THREE.PerspectiveCamera();
  builder.scene = scene;
  builder.build();

  const vertex = builder.vertexShader;
  const fragment = builder.fragmentShader;
  const varyingsMatch = vertex.match(/struct\s+VaryingsStruct\s*\{[\s\S]*?\};/);
  const varyingsBlock = varyingsMatch?.[0] ?? '';
  const locationMatches = [...varyingsBlock.matchAll(/@location\(\s*\d+\s*\)\s+(\w+)\s*:/g)];
  const names = locationMatches.map((m) => m[1] ?? '');
  const customVaryings = names.filter((name) => name.startsWith('vSlot'));
  const hasAoNode = material.aoNode !== null;

  geo.dispose();
  material.dispose();

  return {
    vertex,
    fragment,
    varyingsBlock,
    locationCount: locationMatches.length,
    customVaryings,
    hasAoNode,
  };
}

describe('createSlotPbrMaterial', () => {
  it('compiles structure and unit materials cleanly while sharing <= 4 packed custom varyings under WebGPU 16-location cap', () => {
    const structureWgsl = compileSlotPbrWgsl('structure');
    const unitWgsl = compileSlotPbrWgsl('unit');

    expect(structureWgsl.fragment).toContain('@fragment');
    expect(unitWgsl.fragment).toContain('@fragment');
    expect(structureWgsl.hasAoNode).toBe(true);
    expect(unitWgsl.hasAoNode).toBe(true);

    expect(structureWgsl.customVaryings).toEqual(
      expect.arrayContaining(['vSlotDim', 'vSlotLocalPos', 'vSlotLocalN', 'vSlotShade']),
    );
    expect(structureWgsl.customVaryings.length).toBeLessThanOrEqual(4);

    expect(unitWgsl.customVaryings).toEqual(
      expect.arrayContaining(['vSlotDim', 'vSlotLocalPos', 'vSlotLocalN']),
    );
    expect(unitWgsl.customVaryings).not.toContain('vSlotShade');
    expect(unitWgsl.customVaryings.length).toBeLessThanOrEqual(3);

    // WebGPU default maxInterStageShaderVariables = 16 (leaving room for builtin position & face/front-facing).
    expect(structureWgsl.locationCount).toBeLessThanOrEqual(15);
    expect(unitWgsl.locationCount).toBeLessThanOrEqual(15);

    // Ensure none of the old duplicate per-stage varyings or fog-dist varying exist,
    // and verify triplanar micro-detail atlas is sampled once (3 plane taps, not 9).
    for (const compiled of [structureWgsl, unitWgsl]) {
      for (const legacy of [
        'vSlotR',
        'vSlotM',
        'vSlotN',
        'vSlotE',
        'vDimE',
        'vSlotLocalPosR',
        'vSlotLocalPosN',
        'vSlotLocalNR',
        'vSlotLocalNN',
        'vFtdFogDist',
      ]) {
        expect(compiled.varyingsBlock).not.toContain(legacy);
      }
      const triplanarTaps = [...compiled.fragment.matchAll(/\btextureSample\s*\(/g)].length;
      // 3 triplanar micro-detail taps + 1 cloud-shadow atlas tap from canonical FoW atmosphere.
      expect(triplanarTaps).toBeLessThanOrEqual(4);
    }
  });

  it('compiles cleanly when optional geometry attributes (aSlot, aDim, color) and instanceColor are absent', () => {
    const fallbackStructure = compileSlotPbrWgsl('structure', {
      withColor: false,
      withSlots: false,
      instanced: false,
      withFog: false,
    });
    const fallbackUnit = compileSlotPbrWgsl('unit', {
      withColor: false,
      withSlots: false,
      instanced: false,
      withFog: false,
    });

    expect(fallbackStructure.fragment).toContain('@fragment');
    expect(fallbackUnit.fragment).toContain('@fragment');
    expect(fallbackStructure.customVaryings.length).toBeLessThanOrEqual(4);
    expect(fallbackUnit.customVaryings.length).toBeLessThanOrEqual(3);
  });
});
