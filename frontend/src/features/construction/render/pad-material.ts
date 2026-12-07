// Foundation pad material (visual-languages, field): a graphite slab with
// an emissive edge trim. One instanced unit box scaled per structure
// footprint; the edge distance is recovered from the instance scale so
// the trim stays a constant world-space width regardless of footprint.
import * as THREE from 'three';
import {
  abs,
  float,
  Fn,
  length,
  materialColor,
  max,
  min,
  mix,
  positionGeometry,
  referenceAttribute,
  smoothstep,
  step,
  uniform,
  vec2,
  vec4,
} from 'three/tsl';
import { MeshStandardNodeMaterial, type Node, type NodeBuilder } from 'three/webgpu';
import type { RenderVisual } from '../../../render/theme/index';

export interface PadUniforms {
  info2d: { value: number };
}

const padRimFactor = Fn(([local, scale]: [Node<'vec3'>, Node<'vec2'>]): Node<'float'> => {
  const edgeDist = float(0.5)
    .sub(max(abs(local.x), abs(local.z)))
    .mul(min(scale.x, scale.y));
  const topFace = step(0.4, local.y);
  return float(1)
    .sub(smoothstep(0.02, 0.09, edgeDist))
    .mul(topFace);
});

export function createPadMaterial(theme: RenderVisual): {
  material: MeshStandardNodeMaterial;
  uniforms: PadUniforms;
} {
  const pad = theme.pad;
  const uEdge = uniform(new THREE.Color(pad.edge));
  const uEmissiveBoost = uniform(pad.emissiveBoost);
  const uInfo2D = uniform(0);
  const uniforms: PadUniforms = { info2d: uInfo2D };

  const vLocal = positionGeometry.toVarying('vPadLocal');
  const vScale = Fn((builder: NodeBuilder) => {
    const obj = builder.object;
    if (obj instanceof THREE.InstancedMesh) {
      const instMat = referenceAttribute('instanceMatrix', 'mat4') as unknown as Node<'mat4'>;
      return vec2(
        length(instMat.mul(vec4(1, 0, 0, 0)).xyz),
        length(instMat.mul(vec4(0, 0, 1, 0)).xyz),
      );
    }
    return vec2(1, 1);
  })().toVarying('vPadScale');

  const rim = padRimFactor(vLocal, vScale);
  const baseWithRim = mix(materialColor.rgb, uEdge, rim.mul(0.85));

  const mat = new MeshStandardNodeMaterial({
    color: pad.color,
    roughness: pad.roughness,
    metalness: pad.metalness,
    envMapIntensity: pad.envMapIntensity,
  });
  mat.colorNode = mix(baseWithRim, baseWithRim.mul(0.6), uInfo2D);
  mat.emissiveNode = uEdge.mul(rim).mul(uEmissiveBoost);
  return { material: mat, uniforms };
}
