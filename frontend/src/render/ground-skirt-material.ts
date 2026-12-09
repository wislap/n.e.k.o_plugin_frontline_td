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

export const DEFAULT_SKIRT_MARGIN = 0.88;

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
  const effDist = outsideDist.sub(warpN.sub(0.5).mul(0.26)).toVar('skEffD');

  // Linear-space compacted dark basalt gravel & damp earth so skirts ground pads cleanly.
  const innerGravel = vec3(0.048, 0.046, 0.043);
  const outerDirt = vec3(0.068, 0.06, 0.044);
  const contactShade = mix(
    float(0.38),
    float(1.0),
    smoothstep(float(0.0), float(0.24), outsideDist),
  );
  const speckle = float(0.8).add(pebbleN.mul(0.24)).add(gritN.mul(0.14));
  const colorNode = mix(innerGravel, outerDirt, smoothstep(float(0.08), float(0.62), effDist))
    .mul(speckle)
    .mul(contactShade);
  const roughnessNode = clamp(float(0.92).sub(pebbleN.mul(0.12)).add(gritN.mul(0.06)), 0.72, 0.96);
  const opacityNode = clamp(
    float(1.0).sub(smoothstep(float(0.04), float(margin - 0.08), effDist)),
    0.0,
    1.0,
  ).mul(0.92);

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
