// Themed unit material (visual-languages): FtdStandardNodeMaterial with the
// same slot convention as the structure material — 0 body (unitBody), 1
// trim (unitTrim treads), 2 faction accent (instanceColor), 3 emissive
// (unitEmissive or faction) — skipping NodeMaterial's auto instanceColor
// multiply. aDim carries per-instance dimming (empty energy, selection
// brightening). uInfo2D dims units in tactical view.
import * as THREE from 'three';
import { attribute, float, Fn, instanceColor, mix, step, uniform, vec3, vec4 } from 'three/tsl';
import type { Node, NodeBuilder } from 'three/webgpu';
import { FtdStandardNodeMaterial } from '../../../render/shaders';
import type { RenderVisual } from '../../../render/theme/index';

export interface ThemedUnitUniforms {
  info2d: { value: number };
}

function hasInstanceColor(builder: NodeBuilder): boolean {
  const obj = builder.object;
  return obj instanceof THREE.InstancedMesh && obj.instanceColor !== null;
}

export function createThemedUnitMaterial(theme: RenderVisual): {
  material: FtdStandardNodeMaterial;
  uniforms: ThemedUnitUniforms;
} {
  const m = theme.materials;
  const factionEmissive = m.unitEmissive === 'faction';

  const uBody = uniform(new THREE.Color(m.unitBody));
  const uTrim = uniform(new THREE.Color(m.unitTrim));
  const uEmissive = uniform(new THREE.Color(factionEmissive ? '#ffffff' : m.unitEmissive));
  const uEmissiveIsFaction = uniform(factionEmissive ? 1 : 0);
  const uEmissiveBoost = uniform(m.emissiveBoost);
  const uInfo2D = uniform(0);
  const uniforms: ThemedUnitUniforms = { info2d: uInfo2D };

  const vSlot = attribute('aSlot', 'float').toVarying('vSlot');
  const vDim = attribute('aDim', 'float').toVarying('vDim');

  const slotColorNode = Fn((builder: NodeBuilder) => {
    const trimM = step(0.5, vSlot).mul(float(1).sub(step(1.5, vSlot)));
    const accM = step(1.5, vSlot).mul(float(1).sub(step(2.5, vSlot)));
    const baseInit: Node<'vec3'> = mix(uBody, uTrim, trimM);
    const hasInst = hasInstanceColor(builder);
    const base = hasInst ? mix(baseInit, instanceColor, accM) : baseInit;
    const lit = base.mul(mix(vDim, float(1), accM));
    // Tactical info view: units become small bright markers in
    // faction colour on the darkened slate world.
    const marker = hasInst ? mix(instanceColor, vec3(1, 1, 1), 0.35) : vec3(0.85, 0.88, 0.8);
    return vec4(mix(lit, marker, uInfo2D), 1);
  })();

  const emissiveNode = Fn((builder: NodeBuilder) => {
    const emis = hasInstanceColor(builder)
      ? mix(uEmissive, instanceColor, uEmissiveIsFaction)
      : uEmissive;
    return emis.mul(step(2.5, vSlot)).mul(uEmissiveBoost).mul(vDim);
  })();

  const mat = new FtdStandardNodeMaterial({
    roughness: m.roughness,
    metalness: m.metalness,
    skipAutoInstanceColor: true,
    slotColorNode,
    emissiveNode,
  });
  return { material: mat, uniforms };
}
