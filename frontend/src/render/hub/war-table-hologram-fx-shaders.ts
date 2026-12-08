// Supplementary TSL FX & sculpted miniature prop shaders for the War Table diorama:
// translucent animated holographic water caustics plane, instancing-capable
// facet-lit hologram prop shader with uReveal laser materialization edge,
// faceted Fresnel crystal shader, flowing tactical trajectory beams, scanner
// sweep sheet, expanding drop-pod touchdown shockwave ring, and collar telemetry.
import * as THREE from 'three';
import {
  Fn,
  Discard,
  abs,
  attribute,
  clamp,
  dot,
  exp,
  float,
  fract,
  length,
  max,
  mix,
  normalView,
  normalize,
  positionLocal,
  positionViewDirection,
  positionWorld,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  varying,
  vec3,
  vec4,
} from 'three/tsl';
import { MeshBasicNodeMaterial, NodeMaterialInstance, type Node } from 'three/webgpu';
import {
  DIORAMA_BASE_Y,
  HOLO_CYAN,
  registerFloatUniforms,
  registerTextureUniforms,
  registerUserDataFloats,
  userDataColorRef,
  userDataFloatRef,
} from './war-table-hologram-shaders';

export function createHoloWaterShaderMaterial(): MeshBasicNodeMaterial {
  const placeholderTex = new THREE.DataTexture(
    new Uint8Array([0, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
  );
  placeholderTex.needsUpdate = true;

  const uTime = uniform(0);
  const uReveal = uniform(1);
  const uSurfaceTexNode = texture(placeholderTex, uv());
  const uCyan = uniform(new THREE.Color(HOLO_CYAN));

  const vDepth = varying(attribute<'float'>('aWaterDepth', 'float'), 'vWaterDepth');

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });

  mat.colorNode = Fn(() => {
    const vLocal = positionLocal;
    const surf = uSurfaceTexNode.toVar('waterSurf');
    const w = surf.r;
    const revealCut = mix(-0.095, 0.22, uReveal);
    const buildBand = float(1.0)
      .sub(smoothstep(0.0, 0.024, revealCut.sub(vLocal.y)))
      .mul(step(uReveal, 0.999));

    const waveA = float(0.5).add(
      float(0.5).mul(sin(vLocal.x.mul(34.0).sub(vLocal.z.mul(26.0)).sub(uTime.mul(3.1)))),
    );
    const waveB = float(0.5).add(
      float(0.5).mul(sin(vLocal.x.mul(22.0).add(vLocal.z.mul(38.0)).add(uTime.mul(2.3)))),
    );
    const caustic = max(clamp(waveA.mul(waveB), 0.0, 1.0), 0.0001).pow(2.1);

    // Shoreline interference ripples hugging water-to-land banks.
    const shoreMask = smoothstep(0.05, 0.45, w).mul(float(1.0).sub(smoothstep(0.55, 0.92, w)));
    const shoreRipple = float(0.5).add(float(0.5).mul(sin(w.mul(28.0).sub(uTime.mul(4.2)))));

    const ndotv = clamp(
      abs(dot(normalize(normalView), normalize(positionViewDirection))),
      0.0,
      1.0,
    );
    const fresBase = float(1.0).sub(ndotv);
    const fres = max(fresBase, 0.0001).pow(2.4);

    const deepCol = vec3(0.012, 0.068, 0.165);
    const shallowCol = vec3(0.025, 0.165, 0.275);
    const baseCol = mix(shallowCol, deepCol, clamp(vDepth, 0.0, 1.0));
    const col = baseCol.add(
      uCyan.mul(
        caustic
          .mul(0.28)
          .add(shoreMask.mul(shoreRipple).mul(0.32))
          .add(fres.mul(0.24))
          .add(buildBand.mul(0.55)),
      ),
    );
    const alpha = clamp(
      float(0.36)
        .add(vDepth.mul(0.14))
        .add(caustic.mul(0.14))
        .add(shoreMask.mul(0.2))
        .add(buildBand.mul(0.3))
        .mul(smoothstep(0.02, 0.14, w.add(vDepth.mul(0.25)))),
      0.0,
      0.72,
    );

    Discard(uReveal.lessThan(0.999).and(vLocal.y.greaterThan(revealCut)));
    return vec4(col, alpha);
  })();

  registerFloatUniforms(mat, { uTime, uReveal });
  registerTextureUniforms(mat, { uSurfaceTex: uSurfaceTexNode });
  return mat;
}

let holoPropColorNode: Node<'vec4'> | null = null;
const holoPropPrototypes = new Map<string, MeshBasicNodeMaterial>();

function getHoloPropColorNode(): Node<'vec4'> {
  if (holoPropColorNode !== null) return holoPropColorNode;
  // positionWorld, normalView, and positionViewDirection automatically handle InstancedMesh.
  const uTime = userDataFloatRef('uTime');
  const uReveal = userDataFloatRef('uReveal');
  const uBaseColor = userDataColorRef('uBaseColor');
  const uAccentColor = userDataColorRef('uAccentColor');
  const uOpacity = userDataFloatRef('uOpacity');
  const baseWorldY = float(DIORAMA_BASE_Y);

  holoPropColorNode = Fn(() => {
    const vRelY = positionWorld.y.sub(baseWorldY);
    const n = normalize(normalView);
    const v = normalize(positionViewDirection);
    const ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
    const fres = float(1.0).sub(ndotv).mul(float(1.0).sub(ndotv));
    const keyDir = normalize(vec3(0.45, 0.82, 0.36));
    const keyLit = float(0.42).add(float(0.58).mul(max(0.0, dot(n, keyDir))));
    const rimUp = max(0.0, n.y).mul(0.18);
    const scan = float(0.9).add(float(0.1).mul(sin(vRelY.mul(220.0).sub(uTime.mul(4.5)))));

    const revealCut = mix(-0.095, 0.24, uReveal);
    const buildBand = float(1.0)
      .sub(smoothstep(0.0, 0.024, revealCut.sub(vRelY)))
      .mul(step(uReveal, 0.999));

    const col = uBaseColor
      .mul(float(0.28).add(keyLit.mul(0.4)).add(rimUp))
      .add(uAccentColor.mul(fres.mul(0.52).add(buildBand.mul(0.72))))
      .mul(scan);
    const alpha = clamp(
      uOpacity.mul(float(0.72).add(fres.mul(0.28))).add(buildBand.mul(0.25)),
      0.0,
      0.96,
    );

    Discard(uReveal.lessThan(0.999).and(vRelY.greaterThan(revealCut)));
    return vec4(col, alpha);
  })();
  return holoPropColorNode;
}

function getHoloPropPrototype(additive: boolean, wireframe: boolean): MeshBasicNodeMaterial {
  const key = `${additive ? 'add' : 'norm'}:${wireframe ? 'wire' : 'solid'}`;
  const cached = holoPropPrototypes.get(key);
  if (cached !== undefined) return cached;
  const proto = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: !additive,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    wireframe,
    fog: false,
  });
  proto.userData = {
    uTime: 0,
    uReveal: 1,
    uBaseColor: new THREE.Color('#ffffff'),
    uAccentColor: new THREE.Color('#ffffff'),
    uOpacity: 0.92,
  };
  proto.colorNode = getHoloPropColorNode();
  holoPropPrototypes.set(key, proto);
  return proto;
}

export function createHoloPropShaderMaterial(
  colorHex: string,
  accentHex: string,
  opacity = 0.92,
  additive = false,
  wireframe = false,
): NodeMaterialInstance {
  const mat = new NodeMaterialInstance(getHoloPropPrototype(additive, wireframe));
  mat.userData['uTime'] = 0;
  mat.userData['uReveal'] = 1;
  mat.userData['uBaseColor'] = new THREE.Color(colorHex);
  mat.userData['uAccentColor'] = new THREE.Color(accentHex);
  mat.userData['uOpacity'] = opacity;
  registerUserDataFloats(mat, ['uTime', 'uReveal']);
  return mat;
}

export function createHoloCrystalMaterial(colorHex: string, opacity = 0.9): NodeMaterialInstance {
  return createHoloPropShaderMaterial(colorHex, HOLO_CYAN, opacity, false, false);
}

export function createScannerSheetMaterial(): MeshBasicNodeMaterial {
  const uTime = uniform(0);
  const uColor = uniform(new THREE.Color(HOLO_CYAN));

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });

  mat.colorNode = Fn(() => {
    const vUv = uv();
    const xFade = smoothstep(0.0, 0.12, vUv.x).mul(float(1.0).sub(smoothstep(0.88, 1.0, vUv.x)));
    const yBot = exp(vUv.y.mul(-5.2));
    const yTop = float(1.0).sub(smoothstep(0.75, 1.0, vUv.y));
    const laserLine = exp(vUv.y.mul(-42.0));
    const pulse = float(0.8).add(float(0.2).mul(sin(uTime.mul(3.0))));
    const alpha = yBot.mul(0.16).add(laserLine.mul(0.34)).mul(xFade).mul(yTop).mul(pulse);
    return vec4(uColor.mul(alpha), clamp(alpha, 0.0, 0.45));
  })();

  registerFloatUniforms(mat, { uTime });
  return mat;
}

export function createShockwaveRingMaterial(colorHex: string): MeshBasicNodeMaterial {
  const uProgress = uniform(0);
  const uColor = uniform(new THREE.Color(colorHex));

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });

  mat.colorNode = Fn(() => {
    const c = uv().sub(0.5).mul(2.0);
    const r = length(c);
    const radius = mix(0.12, 0.94, uProgress);
    const ringDelta = r.sub(radius).mul(14.0);
    const ring = exp(ringDelta.mul(ringDelta).negate());
    const fade = float(1.0)
      .sub(smoothstep(0.15, 1.0, uProgress))
      .mul(step(0.01, uProgress));
    const alpha = ring.mul(fade).mul(0.88);
    Discard(r.greaterThan(1.0));
    return vec4(uColor.mul(alpha), alpha);
  })();

  registerFloatUniforms(mat, { uProgress });
  return mat;
}

let flowingArcPrototype: MeshBasicNodeMaterial | null = null;

function getFlowingArcPrototype(): MeshBasicNodeMaterial {
  if (flowingArcPrototype !== null) return flowingArcPrototype;
  const uTime = userDataFloatRef('uTime');
  const uColor = userDataColorRef('uColor');
  const uSpeed = userDataFloatRef('uSpeed');
  const uDensity = userDataFloatRef('uDensity');

  const proto = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  proto.userData = {
    uTime: 0,
    uColor: new THREE.Color('#ffffff'),
    uSpeed: 1,
    uDensity: 1,
  };
  proto.colorNode = Fn(() => {
    const vUv = uv();
    const phase = fract(vUv.x.mul(uDensity).sub(uTime.mul(uSpeed)));
    const dash = smoothstep(0.1, 0.24, phase).mul(float(1.0).sub(smoothstep(0.62, 0.78, phase)));
    const headDelta = fract(vUv.x.sub(uTime.mul(uSpeed.mul(0.24)))).sub(0.5);
    const headPulse = exp(headDelta.mul(headDelta).mul(-90.0));
    const endFade = smoothstep(0.0, 0.08, vUv.x).mul(float(1.0).sub(smoothstep(0.92, 1.0, vUv.x)));
    const lum = float(0.3).add(dash.mul(0.72)).add(headPulse.mul(0.95)).mul(endFade);
    return vec4(uColor.mul(lum), clamp(lum, 0.0, 0.96));
  })();
  flowingArcPrototype = proto;
  return proto;
}

export function createFlowingArcMaterial(
  colorHex: string,
  speed: number,
  dashDensity: number,
): NodeMaterialInstance {
  const mat = new NodeMaterialInstance(getFlowingArcPrototype());
  mat.userData['uTime'] = 0;
  mat.userData['uColor'] = new THREE.Color(colorHex);
  mat.userData['uSpeed'] = speed;
  mat.userData['uDensity'] = dashDensity;
  registerUserDataFloats(mat, ['uTime', 'uSpeed', 'uDensity']);
  return mat;
}

export function createOrbitalTelemetryRingMaterial(): MeshBasicNodeMaterial {
  const uTime = uniform(0);
  const uColor = uniform(new THREE.Color(HOLO_CYAN));

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });

  mat.colorNode = Fn(() => {
    const vUv = uv();
    const seg = fract(vUv.x.mul(4.0).add(uTime.mul(0.025)));
    const arcMask = smoothstep(0.04, 0.08, seg).mul(float(1.0).sub(smoothstep(0.72, 0.78, seg)));
    const ticks = float(0.6).add(float(0.4).mul(step(0.58, fract(vUv.x.mul(72.0)))));
    const a = arcMask.mul(ticks).mul(0.36);
    return vec4(uColor.mul(a), a);
  })();

  registerFloatUniforms(mat, { uTime });
  return mat;
}
