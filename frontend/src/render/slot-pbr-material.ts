// Shared 4-slot industrial PBR material factory for structures and units:
// Slot 0 = satin ceramic paint, Slot 1 = brushed gunmetal frame,
// Slot 2 = faction accent (instanceColor + perimeter hazard stripe),
// Slot 3 = HDR emissive core (>= 2.0 linear).
import * as THREE from 'three';
import {
  abs,
  attribute,
  cameraViewMatrix,
  clamp,
  dFdx,
  dFdy,
  float,
  Fn,
  fract,
  fwidth,
  instanceColor,
  max,
  min,
  mix,
  normalGeometry,
  normalView,
  normalWorld,
  positionGeometry,
  positionView,
  positionWorld,
  select,
  sign,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node, NodeBuilder } from 'three/webgpu';
import { getIndustrialMicroDetailTexture, sampleTriplanarMicroDetail } from './micro-detail-atlas';
import { applyFtdFog, FtdStandardNodeMaterial, type FogUniforms } from './shaders';
import type { RenderVisual } from './theme/visual';

const MIN_HDR_EMISSIVE_BOOST = 2.0;

export interface SlotPbrMaterialOptions {
  readonly kind: 'structure' | 'unit';
  readonly fog?: FogUniforms | undefined;
}

function hasInstanceColor(builder: NodeBuilder): boolean {
  const obj = builder.object;
  return obj instanceof THREE.InstancedMesh && obj.instanceColor !== null;
}

function slotWeights(slotNode: Node<'float'>) {
  const step05 = step(0.5, slotNode);
  const step15 = step(1.5, slotNode);
  const step25 = step(2.5, slotNode);
  return {
    s0: float(1).sub(step05),
    s1: step05.mul(float(1).sub(step15)),
    s2: step15.mul(float(1).sub(step25)),
    s3: step25,
  };
}

export function createSlotPbrMaterial(
  theme: RenderVisual,
  options: SlotPbrMaterialOptions,
): FtdStandardNodeMaterial {
  const m = theme.materials;
  const isStructure = options.kind === 'structure';
  const bodyHex = isStructure ? m.structureBody : m.unitBody;
  const trimHex = isStructure ? m.structureTrim : m.unitTrim;
  const emissiveSpec = isStructure ? m.structureEmissive : m.unitEmissive;
  const factionEmissive = emissiveSpec === 'faction';
  const slotR = m.slotRoughness;
  const slotM = m.slotMetalness;

  const uBody = uniform(new THREE.Color(bodyHex));
  const uTrim = uniform(new THREE.Color(trimHex));
  const uAccent = uniform(new THREE.Color(theme.accent));
  const uEmissive = uniform(new THREE.Color(factionEmissive ? '#ffffff' : emissiveSpec));
  const uEmissiveIsFaction = uniform(factionEmissive ? 1 : 0);
  const uEmissiveBoost = uniform(Math.max(MIN_HDR_EMISSIVE_BOOST, m.emissiveBoost));
  const uDetail = uniform(m.detail > 0 ? m.detail : 0);

  const microTexNode = texture(getIndustrialMicroDetailTexture());
  const microScale = isStructure ? 2.6 : 4.5;
  const microNormalStrength = isStructure ? 0.1 : 0.08;
  const seamScale = isStructure ? 4.0 : 5.0;
  const seamBumpStrength = isStructure ? 0.18 : 0.14;

  const readSlot = (builder: NodeBuilder): Node<'float'> =>
    builder.geometry.hasAttribute('aSlot') ? attribute('aSlot', 'float') : float(0);
  const readDim = (builder: NodeBuilder): Node<'float'> =>
    builder.geometry.hasAttribute('aDim') ? attribute('aDim', 'float') : float(1);

  const seamSample = (vLocal: Node<'vec3'>, vLocalN: Node<'vec3'>) => {
    const seamP = select(
      abs(vLocalN.y).greaterThan(0.5),
      vLocal.xz,
      select(abs(vLocalN.x).greaterThan(0.5), vLocal.zy, vLocal.xy),
    ).toVar('vSlotSeamP');
    const cellCoord = seamP.mul(seamScale).sub(0.5);
    const seamDist = abs(fract(cellCoord).sub(0.5));
    const sw = max(fwidth(seamP), vec2(1e-4, 1e-4));
    const sg = seamDist.div(sw.mul(seamScale));
    const seamMask = float(1)
      .sub(min(min(sg.x, sg.y), 1))
      .toVar('vSlotSeamMask');
    const groove = smoothstep(0, 0.05, min(seamDist.x, seamDist.y)).toVar('vSlotSeamGroove');
    return { seamMask, groove };
  };

  const slotColorNode = Fn((builder: NodeBuilder) => {
    const vSlot = readSlot(builder).toVarying('vSlot');
    const vDim = readDim(builder).toVarying('vDim');
    const vLocal = positionGeometry.toVarying('vSlotLocalPos');
    const vLocalN = normalGeometry.toVarying('vSlotLocalN');
    const { s0, s1, s2, s3 } = slotWeights(vSlot);

    let base: Node<'vec3'> = uBody.mul(s0).add(uTrim.mul(s1)).add(uTrim.mul(0.25).mul(s3));
    const accentCol = hasInstanceColor(builder) ? instanceColor : uAccent;
    base = base.add(accentCol.mul(s2));

    const { seamMask } = seamSample(vLocal, vLocalN);
    const bodyOrTrim = s0.add(s1);
    base = base.mul(float(1).sub(seamMask.mul(0.14).mul(bodyOrTrim).mul(uDetail)));

    // Perimeter warning stripe only on Slot 2 accent faces.
    const bandM = smoothstep(0.3, 0.42, max(abs(vLocal.x), abs(vLocal.z)));
    const stripe = step(0.5, fract(vLocal.x.add(vLocal.y).mul(10)));
    base = mix(base, mix(uAccent.mul(0.22), uAccent, stripe), s2.mul(bandM).mul(0.6).mul(uDetail));

    if (isStructure) {
      if (builder.geometry.hasAttribute('color')) {
        const vShade = attribute('color', 'vec3').toVarying('vSlotShade');
        base = base.mul(vShade);
      }
      // Subtle vertical grounding cavity near the base of structures.
      const groundAo = mix(0.82, 1.0, smoothstep(0.0, 0.22, vLocal.y));
      base = base.mul(mix(groundAo, float(1), s3));
    }

    const litColor = base.mul(mix(vDim, float(1), s2));
    return vec4(litColor, 1);
  })();

  const roughnessNode = Fn((builder: NodeBuilder) => {
    const vSlot = readSlot(builder).toVarying('vSlotR');
    const vLocal = positionGeometry.toVarying('vSlotLocalPosR');
    const vLocalN = normalGeometry.toVarying('vSlotLocalNR');
    const { s0, s1, s2, s3 } = slotWeights(vSlot);
    const { seamMask } = seamSample(vLocal, vLocalN);
    const micro = sampleTriplanarMicroDetail(microTexNode, positionWorld, normalWorld, microScale);

    const baseR = float(slotR[0])
      .mul(s0)
      .add(float(slotR[1]).mul(s1))
      .add(float(slotR[2]).mul(s2))
      .add(float(slotR[3]).mul(s3));
    const microShift = micro.roughnessDelta.mul(0.14).mul(float(1).sub(s3));
    const seamShift = seamMask.mul(0.22).mul(s0.add(s1)).mul(uDetail);
    return clamp(baseR.add(microShift).add(seamShift), 0.08, 0.96);
  })();

  const metalnessNode = Fn((builder: NodeBuilder) => {
    const vSlot = readSlot(builder).toVarying('vSlotM');
    const { s0, s1, s2, s3 } = slotWeights(vSlot);
    return float(slotM[0])
      .mul(s0)
      .add(float(slotM[1]).mul(s1))
      .add(float(slotM[2]).mul(s2))
      .add(float(slotM[3]).mul(s3));
  })();

  // Normal perturbation evaluated in view space to match NodeMaterial.normalNode contract.
  const normalNode = Fn((builder: NodeBuilder) => {
    const vSlot = readSlot(builder).toVarying('vSlotN');
    const vLocal = positionGeometry.toVarying('vSlotLocalPosN');
    const vLocalN = normalGeometry.toVarying('vSlotLocalNN');
    const { s0, s1 } = slotWeights(vSlot);
    const bodyOrTrim = s0.add(s1);

    const micro = sampleTriplanarMicroDetail(microTexNode, positionWorld, normalWorld, microScale);
    const perturbedWorld = normalWorld
      .add(micro.normalOffset.mul(microNormalStrength).mul(bodyOrTrim))
      .normalize();
    const microView = perturbedWorld
      .transformNormalByViewMatrix(cameraViewMatrix)
      .toVar('vSlotMicroN');

    const { groove } = seamSample(vLocal, vLocalN);
    const dPosX = dFdx(positionView).toVar('vSlotDpx');
    const dPosY = dFdy(positionView).toVar('vSlotDpy');
    const nView = normalView;
    const r1 = dPosY.cross(nView).toVar('vSlotR1');
    const r2 = nView.cross(dPosX).toVar('vSlotR2');
    const det = dPosX.dot(r1).toVar('vSlotDet');
    const dHdx = dFdx(groove).toVar('vSlotDhx');
    const dHdy = dFdy(groove).toVar('vSlotDhy');
    const surfGrad = r1.mul(dHdx).add(r2.mul(dHdy)).mul(sign(det));
    const seamGradView = surfGrad.div(max(abs(det), 1e-4)).clamp(vec3(-0.5), vec3(0.5));

    return microView
      .sub(seamGradView.mul(seamBumpStrength).mul(bodyOrTrim).mul(uDetail))
      .normalize();
  })();

  const emissiveNode = Fn((builder: NodeBuilder) => {
    const vSlot = readSlot(builder).toVarying('vSlotE');
    const vDim = readDim(builder).toVarying('vDimE');
    const emis = hasInstanceColor(builder)
      ? mix(uEmissive, instanceColor, uEmissiveIsFaction)
      : uEmissive;
    return emis.mul(step(2.5, vSlot)).mul(uEmissiveBoost).mul(vDim);
  })();

  const mat = new FtdStandardNodeMaterial({
    roughness: slotR[0],
    metalness: slotM[0],
    skipAutoInstanceColor: true,
    slotColorNode,
    roughnessNode,
    metalnessNode,
    normalNode,
    emissiveNode,
    cacheKeyTag: `slot-pbr:${options.kind}:fog${options.fog !== undefined ? 1 : 0}`,
  });

  if (options.fog !== undefined) {
    applyFtdFog(mat, options.fog);
  }

  return mat;
}
