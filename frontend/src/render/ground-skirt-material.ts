// Feathered compacted-gravel & weathered soil grounding apron material
// shared by structure foundation pads and the LookDev calibration plinth.
import * as THREE from 'three';
import {
  abs,
  clamp,
  float,
  Fn,
  length,
  max,
  min,
  mix,
  positionGeometry,
  positionWorld,
  referenceAttribute,
  smoothstep,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { type Node, type NodeBuilder } from 'three/webgpu';
import { applyFtdFog, ftdValueNoise, FtdStandardNodeMaterial, type FogUniforms } from './shaders';

export const DEFAULT_SKIRT_MARGIN = 0.72;

export interface GroundSkirtOptions {
  readonly margin?: number;
  readonly fixedSize?: readonly [number, number];
  readonly fog?: FogUniforms;
}

export function createGroundSkirtMaterial(
  options: GroundSkirtOptions = {},
): FtdStandardNodeMaterial {
  const margin = options.margin ?? DEFAULT_SKIRT_MARGIN;
  const fixed = options.fixedSize;
  const vLocal = positionGeometry.toVarying('vSkirtLocal');
  const vScale = Fn((builder: NodeBuilder) => {
    if (fixed !== undefined) {
      return vec2(fixed[0], fixed[1]);
    }
    const obj = builder.object;
    if (obj instanceof THREE.InstancedMesh) {
      const instMat = referenceAttribute('instanceMatrix', 'mat4') as unknown as Node<'mat4'>;
      return vec2(
        length(instMat.mul(vec4(1, 0, 0, 0)).xyz),
        length(instMat.mul(vec4(0, 0, 1, 0)).xyz),
      );
    }
    return vec2(1, 1);
  })().toVarying('vSkirtScale');

  const halfExt = vScale.mul(0.5);
  const innerHalf = max(halfExt.sub(vec2(margin)), vec2(0.1));
  const delta = abs(vLocal.xz).mul(vScale).sub(innerHalf);
  const outsideDist = length(max(delta, vec2(0.0))).add(min(max(delta.x, delta.y), float(0.0)));

  const warpN = ftdValueNoise(positionWorld.xz.mul(2.7)).toVar('skWarp');
  const pebbleN = ftdValueNoise(positionWorld.xz.mul(10.5)).toVar('skPebble');
  const gritN = ftdValueNoise(positionWorld.xz.mul(24.0)).toVar('skGrit');
  const effDist = outsideDist.sub(warpN.sub(0.5).mul(0.22)).toVar('skEffD');

  // Linear-space dark compacted basalt gravel & earthy soil matching terrain PBR (no black soot stain).
  const innerGravel = vec3(0.105, 0.099, 0.092);
  const outerDirt = vec3(0.165, 0.145, 0.108);
  const contactShade = mix(
    float(0.45),
    float(1.0),
    smoothstep(float(0.0), float(0.14), outsideDist),
  );
  const speckle = float(0.84).add(pebbleN.mul(0.22)).add(gritN.mul(0.12));
  const colorNode = mix(innerGravel, outerDirt, smoothstep(float(0.06), float(0.48), effDist))
    .mul(speckle)
    .mul(contactShade);
  const roughnessNode = clamp(float(0.92).sub(pebbleN.mul(0.12)).add(gritN.mul(0.06)), 0.72, 0.96);
  const opacityNode = clamp(
    float(1.0).sub(smoothstep(float(0.04), float(margin - 0.06), effDist)),
    0.0,
    1.0,
  ).mul(0.88);

  const mat = new FtdStandardNodeMaterial({
    roughness: 0.9,
    metalness: 0.02,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    colorNode,
    roughnessNode,
    opacityNode,
    cacheKeyTag:
      fixed !== undefined ? `ground-skirt:${fixed[0]}x${fixed[1]}` : 'pad-grounding-skirt',
  });

  if (options.fog !== undefined) {
    applyFtdFog(mat, options.fog);
  }

  return mat;
}
