import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { MeshBasicNodeMaterial, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { createDashRingMaterial } from './dash-ring';

interface BuiltWgslNodeBuilder {
  camera: THREE.Camera;
  scene: THREE.Scene;
  build(): void;
  readonly vertexShader: string;
  readonly fragmentShader: string;
}

function compileDashRingWgsl(
  material: THREE.Material,
  instanced: boolean,
): { vertex: string; fragment: string } {
  const renderer = new WebGPURenderer({
    canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
  });
  Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
  const geo = new THREE.RingGeometry(0.8, 1.0, 16);
  if (instanced) {
    geo.setAttribute('aArc', new THREE.InstancedBufferAttribute(new Float32Array([0, Math.PI]), 2));
    geo.setAttribute('aDash', new THREE.InstancedBufferAttribute(new Float32Array([1]), 1));
  }
  const mesh = instanced
    ? new THREE.InstancedMesh(geo, material, 1)
    : new THREE.Mesh(geo, material);
  const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as BuiltWgslNodeBuilder;
  builder.camera = new THREE.PerspectiveCamera();
  builder.scene = new THREE.Scene();
  builder.build();
  const result = { vertex: builder.vertexShader, fragment: builder.fragmentShader };
  geo.dispose();
  return result;
}

describe('createDashRingMaterial', () => {
  it('uses expected default TSL uniforms and base node setup', () => {
    const mat = createDashRingMaterial('#ffd24f');
    expect(mat).toBeInstanceOf(MeshBasicNodeMaterial);
    expect(mat.isMeshBasicNodeMaterial).toBe(true);
    expect(mat.transparent).toBe(true);
    expect(mat.depthWrite).toBe(false);
    expect(mat.side).toBe(THREE.DoubleSide);
    expect(mat.fog).toBe(false);
    expect(mat.uniforms.uColor.value.getHexString()).toBe(
      new THREE.Color('#ffd24f').getHexString(),
    );
    expect(mat.uniforms.uTime.value).toBe(0);
    expect(mat.uniforms.uDash.value).toBe(1);
    expect(mat.uniforms.uWidth.value).toBe(0.06);
    expect(mat.uniforms.uOpacity.value).toBe(0.55);
    expect(mat.colorNode).not.toBeNull();
    expect(mat.opacityNode).not.toBeNull();
    mat.dispose();
  });

  it('compiles distinct WGSL for instancedArc/instancedDash, dark optical casing, and hoists all derivatives before discard', () => {
    const baseMat = createDashRingMaterial('#ffffff', { dash: 0 });
    const instMat = createDashRingMaterial('#ffffff', {
      dash: 0,
      width: 0.16,
      opacity: 0.9,
      instancedArc: true,
      instancedDash: true,
    });
    expect(instMat.uniforms.uDash.value).toBe(0);
    expect(instMat.uniforms.uWidth.value).toBe(0.16);
    expect(instMat.uniforms.uOpacity.value).toBe(0.9);

    const baseWgsl = compileDashRingWgsl(baseMat, false);
    const instWgsl = compileDashRingWgsl(instMat, true);

    expect(baseWgsl.vertex).not.toContain('aArc');
    expect(baseWgsl.vertex).not.toContain('aDash');
    expect(instWgsl.vertex).toContain('aArc');
    expect(instWgsl.vertex).toContain('aDash');

    // Every screen-space derivative (fwidth/dpdx/dpdy) must execute in uniform
    // control flow strictly BEFORE the first discard statement in fragment main().
    for (const frag of [baseWgsl.fragment, instWgsl.fragment]) {
      const mainIdx = frag.indexOf('@fragment');
      expect(mainIdx).toBeGreaterThanOrEqual(0);
      const body = frag.slice(mainIdx);
      const firstDiscard = body.indexOf('discard;');
      expect(firstDiscard).toBeGreaterThan(0);
      const derivMatches = [...body.matchAll(/\b(?:fwidth|dpdx|dpdy)\s*\(/g)];
      expect(derivMatches.length).toBeGreaterThan(0);
      for (const m of derivMatches) {
        expect(m.index).toBeLessThan(firstDiscard);
      }
      // Derivatives must not appear inside a conditional `if (` block either.
      const beforeFirstDerivEnd = body.slice(0, Math.max(...derivMatches.map((m) => m.index)));
      expect(beforeFirstDerivEnd).not.toMatch(/\bif\s*\(/);
      // Dark optical casing color must be compiled into the fragment shader.
      expect(body).toContain('0.02');
      expect(body).toContain('0.035');
      expect(body).toContain('0.055');
    }

    // Base ring shares radial derivatives once across colorNode and opacityNode (6 total: 4 dpdx/dpdy + 2 fwidth).
    expect([...baseWgsl.fragment.matchAll(/\b(?:fwidth|dpdx|dpdy)\s*\(/g)].length).toBe(6);

    baseMat.dispose();
    instMat.dispose();
  });
});
