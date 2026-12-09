// Grounded industrial plinth pad material: machined slate-concrete deck,
// beveled outer steel curb, recessed expansion joint seam, 4 corner anchor
// bolts, and micro-roughness from the industrial detail atlas.
import * as THREE from 'three';
import {
  abs,
  clamp,
  float,
  Fn,
  fwidth,
  length,
  max,
  min,
  mix,
  normalWorld,
  positionGeometry,
  positionWorld,
  referenceAttribute,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { type Node, type NodeBuilder } from 'three/webgpu';
import {
  getIndustrialMicroDetailTexture,
  sampleTriplanarMicroDetail,
} from '../../../render/micro-detail-atlas';
import {
  applyFtdFog,
  FtdStandardNodeMaterial,
  ftdValueNoise,
  type FogUniforms,
} from '../../../render/shaders';
import type { RenderVisual } from '../../../render/theme/index';

const CURB_WIDTH = 0.08;
const CURB_BEVEL_START = 0.052;
const SEAM_INSET = 0.14;
const BOLT_INSET = 0.044;

export function createPadMaterial(theme: RenderVisual, fog?: FogUniforms): FtdStandardNodeMaterial {
  const pad = theme.pad;
  const uDeck = uniform(new THREE.Color(pad.color));
  const uEdge = uniform(new THREE.Color(pad.edge));
  const microTexNode = texture(getIndustrialMicroDetailTexture());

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

  // Evaluate edge distances and derivatives in uniform control flow for WGSL.
  const edgeDist = float(0.5).sub(abs(vLocal.xz)).mul(vScale).toVar('vPadEdgeDist');
  const minEdge = min(edgeDist.x, edgeDist.y).toVar('vPadMinEdge');
  const fw = max(fwidth(minEdge), float(1e-4)).toVar('vPadFw');
  const topFace = step(0.4, vLocal.y).toVar('vPadTop');

  const topCurb = float(1)
    .sub(smoothstep(float(CURB_BEVEL_START), float(CURB_WIDTH).add(fw), minEdge))
    .mul(topFace);
  const steelMask = clamp(topCurb.add(float(1).sub(topFace)), 0, 1).toVar('vPadSteel');

  // Subtle chamfer highlight along the inner lip of the steel curb.
  const curbLip = smoothstep(float(CURB_BEVEL_START - 0.015), float(CURB_BEVEL_START), minEdge)
    .mul(float(1).sub(smoothstep(float(CURB_WIDTH), float(CURB_WIDTH + 0.015).add(fw), minEdge)))
    .mul(topFace);

  // Recessed expansion joint seam inside the perimeter on the concrete deck.
  const seamDist = abs(minEdge.sub(SEAM_INSET)).toVar('vPadSeamDist');
  const groove = float(1)
    .sub(smoothstep(float(0.008), float(0.022).add(fw), seamDist))
    .mul(topFace)
    .toVar('vPadGroove');

  // Four symmetric corner anchor bolt dots near the steel curb corners.
  const boltDist = length(edgeDist.sub(vec2(BOLT_INSET, BOLT_INSET))).toVar('vPadBoltDist');
  const boltMask = float(1)
    .sub(smoothstep(float(0.012), float(0.022).add(fw), boltDist))
    .mul(topFace)
    .toVar('vPadBolt');

  const deckAndCurb = mix(uDeck, uEdge, steelMask);
  const withBevel = deckAndCurb.mul(float(1).add(curbLip.mul(0.16)));
  const withSeam = withBevel.mul(float(1).sub(groove.mul(0.22)));
  const colorNode = withSeam.mul(float(1).sub(boltMask.mul(0.26)));

  const micro = sampleTriplanarMicroDetail(microTexNode, positionWorld, normalWorld, 2.4);
  const baseRoughness = mix(float(pad.roughness), float(0.42), steelMask);
  const roughnessNode = clamp(
    baseRoughness.add(micro.roughnessDelta.mul(0.16)).add(groove.mul(0.16)),
    0.15,
    0.96,
  );
  const metalnessNode = mix(float(pad.metalness), float(0.72), steelMask);
  const aoNode = float(1)
    .sub(groove.mul(0.32))
    .mul(float(1).sub(boltMask.mul(0.35)))
    .mul(mix(0.88, 1.0, topFace));

  const mat = new FtdStandardNodeMaterial({
    color: pad.color,
    roughness: pad.roughness,
    metalness: pad.metalness,
    envMapIntensity: pad.envMapIntensity,
    colorNode,
    aoNode,
    roughnessNode,
    metalnessNode,
    emissiveNode: null,
    cacheKeyTag: 'pad-plinth',
  });

  if (fog !== undefined) {
    applyFtdFog(mat, fog);
  }

  return mat;
}

export const PAD_SKIRT_MARGIN = 0.88;

/**
 * Feathered compacted-gravel & weathered soil grounding apron around structure pads
 * with an ambient contact shadow ring so industrial foundations anchor cleanly into terrain.
 */
export function createPadSkirtMaterial(fog?: FogUniforms): FtdStandardNodeMaterial {
  const vLocal = positionGeometry.toVarying('vSkirtLocal');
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
  })().toVarying('vSkirtScale');

  const halfExt = vScale.mul(0.5);
  const innerHalf = max(halfExt.sub(vec2(PAD_SKIRT_MARGIN)), vec2(0.1));
  const delta = abs(vLocal.xz).mul(vScale).sub(innerHalf);
  const outsideDist = length(max(delta, vec2(0.0))).add(min(max(delta.x, delta.y), float(0.0)));

  const warpN = ftdValueNoise(positionWorld.xz.mul(2.7)).toVar('skWarp');
  const pebbleN = ftdValueNoise(positionWorld.xz.mul(10.5)).toVar('skPebble');
  const gritN = ftdValueNoise(positionWorld.xz.mul(24.0)).toVar('skGrit');
  const effDist = outsideDist.sub(warpN.sub(0.5).mul(0.28)).toVar('skEffD');

  const innerGravel = vec3(0.29, 0.28, 0.25);
  const outerDirt = vec3(0.24, 0.23, 0.17);
  const contactShade = mix(
    float(0.68),
    float(1.0),
    smoothstep(float(0.0), float(0.26), outsideDist),
  );
  const speckle = float(0.84).add(pebbleN.mul(0.2)).add(gritN.mul(0.12));
  const colorNode = mix(innerGravel, outerDirt, smoothstep(float(0.08), float(0.62), effDist))
    .mul(speckle)
    .mul(contactShade);
  const opacityNode = clamp(
    float(1.0).sub(smoothstep(float(0.06), float(PAD_SKIRT_MARGIN - 0.08), effDist)),
    0.0,
    1.0,
  ).mul(0.9);

  const mat = new FtdStandardNodeMaterial({
    roughness: 0.92,
    metalness: 0.02,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    colorNode,
    opacityNode,
    cacheKeyTag: 'pad-grounding-skirt',
  });

  if (fog !== undefined) {
    applyFtdFog(mat, fog);
  }

  return mat;
}
