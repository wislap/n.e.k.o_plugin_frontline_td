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
  floor,
  Fn,
  fract,
  fwidth,
  instanceColor,
  length,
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
import { applyFtdFog, ftdHash, FtdStandardNodeMaterial, type FogUniforms } from './shaders';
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
  const microNormalStrength = isStructure ? 0.12 : 0.09;
  const seamScale = isStructure ? 5.2 : 5.5;
  const seamBumpStrength = isStructure ? 0.24 : 0.16;

  const vSlotDim = Fn((builder: NodeBuilder) => {
    const s = builder.geometry.hasAttribute('aSlot') ? attribute('aSlot', 'float') : float(0);
    const d = builder.geometry.hasAttribute('aDim') ? attribute('aDim', 'float') : float(1);
    return vec2(s, d);
  })().toVarying('vSlotDim');
  const vLocal = positionGeometry.toVarying('vSlotLocalPos');
  const vLocalN = normalGeometry.toVarying('vSlotLocalN');
  const vShade = isStructure
    ? Fn((builder: NodeBuilder) =>
        builder.geometry.hasAttribute('color') ? attribute('color', 'vec3') : vec3(1, 1, 1),
      )().toVarying('vSlotShade')
    : null;

  const seamSample = (localPos: Node<'vec3'>, localNorm: Node<'vec3'>) => {
    const seamP = select(
      abs(localNorm.y).greaterThan(0.5),
      localPos.xz,
      select(abs(localNorm.x).greaterThan(0.5), localPos.zy, localPos.xy),
    ).toVar();
    const cellCoord = seamP.mul(seamScale).sub(0.5);
    const panelCell = floor(cellCoord);
    const seamDist = abs(fract(cellCoord).sub(0.5));
    const sw = max(fwidth(seamP), vec2(1e-4, 1e-4));
    const sg = seamDist.div(sw.mul(seamScale));
    const seamMask = float(1)
      .sub(min(min(sg.x, sg.y), 1))
      .toVar();
    const groove = smoothstep(0, 0.05, min(seamDist.x, seamDist.y)).toVar();
    return { seamMask, groove, panelCell };
  };

  const slotColorNode = Fn((builder: NodeBuilder) => {
    const { s0, s1, s2, s3 } = slotWeights(vSlotDim.x);

    let base: Node<'vec3'> = uBody.mul(s0).add(uTrim.mul(s1)).add(uTrim.mul(0.25).mul(s3));
    const accentCol = hasInstanceColor(builder) ? instanceColor : uAccent;
    base = base.add(accentCol.mul(s2));

    const { seamMask, panelCell } = seamSample(vLocal, vLocalN);
    const micro = sampleTriplanarMicroDetail(microTexNode, positionWorld, normalWorld, microScale);
    const bodyOrTrim = s0.add(s1);
    const panelRand = ftdHash(panelCell);
    const panelTone = mix(float(0.88), float(1.1), panelRand);
    base = base.mul(mix(float(1), panelTone, bodyOrTrim.mul(uDetail)));
    base = base.mul(float(1).sub(seamMask.mul(0.16).mul(bodyOrTrim).mul(uDetail)));

    // Curvature / chamfer edge wear & catchlight biased toward top bevels (no vertical wireframe outline).
    const topBias = float(0.45).add(clamp(normalWorld.y, 0.0, 1.0).mul(0.55));
    const edgeCurv = smoothstep(0.18, 0.78, length(fwidth(normalView)))
      .mul(topBias)
      .mul(bodyOrTrim)
      .mul(uDetail);
    base = base.mul(float(1).add(edgeCurv.mul(0.15)));

    // Bottom-up grounding dust & operational grime gradient broken up by triplanar micro detail.
    const grimeH = isStructure
      ? float(1).sub(smoothstep(0.06, 0.4, vLocal.y))
      : float(1).sub(smoothstep(-0.38, -0.02, vLocal.y));
    const grimeMask = clamp(grimeH.mul(float(0.8).add(micro.roughnessDelta.mul(2.6))), 0.0, 1.0)
      .mul(float(1).sub(s3))
      .mul(uDetail);
    base = mix(base, vec3(0.24, 0.22, 0.18), grimeMask.mul(0.28));

    // Perimeter warning stripe only on Slot 2 accent faces.
    const bandM = smoothstep(0.3, 0.42, max(abs(vLocal.x), abs(vLocal.z)));
    const stripe = step(0.5, fract(vLocal.x.add(vLocal.y).mul(10)));
    base = mix(base, mix(uAccent.mul(0.22), uAccent, stripe), s2.mul(bandM).mul(0.6).mul(uDetail));

    if (vShade !== null) {
      const shadeMix = mix(float(0.5), float(0.1), s1);
      base = base.mul(mix(vec3(1.0), vShade, shadeMix));
    }

    // Prevent gunmetal trim / dark crevices from crushing into pitch black.
    base = max(base, vec3(0.048).mul(bodyOrTrim));

    // Slot 3 machined housing bezel + recessed emitter grill so emitters read as
    // detailed hardware vents rather than flat pastel orange stickers.
    const emitterSeam = select(
      abs(vLocalN.y).greaterThan(0.5),
      vLocal.xz,
      select(abs(vLocalN.x).greaterThan(0.5), vLocal.zy, vLocal.xy),
    );
    const emitterBezel = smoothstep(0.12, 0.45, length(fwidth(normalView))).mul(s3);
    const louverBar = smoothstep(0.16, 0.27, abs(fract(emitterSeam.x.mul(22.0)).sub(0.5)));
    const louverRib = smoothstep(0.12, 0.22, abs(fract(emitterSeam.y.mul(12.0)).sub(0.5)));
    const emitterHousing = clamp(
      float(1).sub(louverBar.mul(0.84).add(0.16).mul(louverRib.mul(0.68).add(0.32))),
      0.0,
      1.0,
    );
    const s3Frame = max(emitterBezel.mul(0.92), emitterHousing.mul(0.85)).mul(s3);
    base = mix(base, uTrim.mul(0.45), s3Frame);

    const litColor = base.mul(mix(vSlotDim.y, float(1), s2));
    return vec4(litColor, 1);
  })();

  const roughnessNode = Fn(() => {
    const { s0, s1, s2, s3 } = slotWeights(vSlotDim.x);
    const { seamMask, panelCell } = seamSample(vLocal, vLocalN);
    const micro = sampleTriplanarMicroDetail(microTexNode, positionWorld, normalWorld, microScale);
    const bodyOrTrim = s0.add(s1);
    const panelRand = ftdHash(panelCell);

    const baseR = float(slotR[0])
      .mul(s0)
      .add(float(slotR[1]).mul(s1))
      .add(float(slotR[2]).mul(s2))
      .add(float(slotR[3]).mul(s3));
    const panelR = panelRand.sub(0.5).mul(0.2).mul(bodyOrTrim).mul(uDetail);
    const topBias = float(0.45).add(clamp(normalWorld.y, 0.0, 1.0).mul(0.55));
    const edgeCurv = smoothstep(0.18, 0.78, length(fwidth(normalView)))
      .mul(topBias)
      .mul(bodyOrTrim)
      .mul(uDetail);
    const grimeH = isStructure
      ? float(1).sub(smoothstep(0.06, 0.4, vLocal.y))
      : float(1).sub(smoothstep(-0.38, -0.02, vLocal.y));
    const grimeR = clamp(grimeH.mul(float(0.8).add(micro.roughnessDelta.mul(2.6))), 0.0, 1.0)
      .mul(float(1).sub(s3))
      .mul(uDetail)
      .mul(0.28);
    const microShift = micro.roughnessDelta.mul(0.16).mul(float(1).sub(s3));
    const seamShift = seamMask.mul(0.22).mul(bodyOrTrim).mul(uDetail);
    // Subtle grazing-angle ceramic clearcoat sheen on Slot 0 paint without dual-lobe BRDF cost.
    const viewDir = positionView.negate().normalize();
    const grazing = float(1).sub(clamp(normalView.dot(viewDir), 0, 1));
    const grazingTighten = grazing.mul(0.08).mul(s0);
    return clamp(
      baseR
        .add(panelR)
        .add(microShift)
        .add(seamShift)
        .add(grimeR)
        .sub(edgeCurv.mul(0.06))
        .sub(grazingTighten),
      0.08,
      0.96,
    );
  })();

  const aoNode = Fn(() => {
    const { s0, s1, s3 } = slotWeights(vSlotDim.x);
    const { seamMask } = seamSample(vLocal, vLocalN);
    const skyHemi = mix(0.88, 1.0, clamp(normalWorld.y.mul(0.5).add(0.5), 0.0, 1.0));
    const seamAo = float(1).sub(seamMask.mul(0.22).mul(s0.add(s1)).mul(uDetail));
    const vGround = isStructure
      ? mix(0.84, 1.0, smoothstep(-0.02, 0.26, vLocal.y))
      : mix(0.88, 1.0, smoothstep(-0.15, 0.22, vLocal.y));
    const combinedAo = clamp(skyHemi.mul(seamAo).mul(vGround), 0.56, 1.0);
    return mix(combinedAo, float(1), s3);
  })();

  const metalnessNode = Fn(() => {
    const { s0, s1, s2, s3 } = slotWeights(vSlotDim.x);
    return float(slotM[0])
      .mul(s0)
      .add(float(slotM[1]).mul(s1))
      .add(float(slotM[2]).mul(s2))
      .add(float(slotM[3]).mul(s3));
  })();

  // Normal perturbation evaluated in view space to match NodeMaterial.normalNode contract.
  const normalNode = Fn(() => {
    const { s0, s1 } = slotWeights(vSlotDim.x);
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
    const emis = hasInstanceColor(builder)
      ? mix(uEmissive, instanceColor, uEmissiveIsFaction)
      : uEmissive;
    const emitterSeam = select(
      abs(vLocalN.y).greaterThan(0.5),
      vLocal.xz,
      select(abs(vLocalN.x).greaterThan(0.5), vLocal.zy, vLocal.xy),
    );
    const bezel = smoothstep(0.12, 0.45, length(fwidth(normalView)));
    const louverBar = smoothstep(0.16, 0.27, abs(fract(emitterSeam.x.mul(22.0)).sub(0.5)));
    const louverRib = smoothstep(0.12, 0.22, abs(fract(emitterSeam.y.mul(12.0)).sub(0.5)));
    const cellGlow = clamp(
      louverBar.mul(0.84).add(0.16).mul(louverRib.mul(0.68).add(0.32)),
      0.05,
      1.0,
    );
    const emitterPattern = mix(cellGlow, float(0.04), bezel.mul(0.92));
    return emis.mul(step(2.5, vSlotDim.x)).mul(uEmissiveBoost).mul(vSlotDim.y).mul(emitterPattern);
  })();

  const mat = new FtdStandardNodeMaterial({
    roughness: slotR[0],
    metalness: slotM[0],
    skipAutoInstanceColor: true,
    slotColorNode,
    aoNode,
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
