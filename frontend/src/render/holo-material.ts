// Battle holographic TSL materials:
// 1. Placement-ghost (`createHoloMaterial`): fresnel rim + scrolling scanlines
//    in theme accent; invalid placements switch to red with diagonal hazard stripes.
// 2. Vision-memory ghost (`createMemoryHoloMaterial`): translucent ice-cyan unit-box
//    wireframe hologram with crisp anti-aliased edges, Fresnel rim, scanline, and
//    explored-mask FoW fade.
import * as THREE from 'three';
import { MeshBasicNodeMaterial, type Node, type UniformNode } from 'three/webgpu';
import {
  abs,
  attribute,
  clamp,
  dot,
  float,
  fract,
  fwidth,
  max,
  min,
  mix,
  normalViewGeometry,
  normalize,
  output,
  positionGeometry,
  positionView,
  select,
  sin,
  smoothstep,
  step,
  uniform,
  vec3,
} from 'three/tsl';
import { applyFtdFog, type FogUniforms } from './shaders';

interface HoloUniforms {
  readonly uColor: UniformNode<'color', THREE.Color>;
  readonly uBadColor: UniformNode<'color', THREE.Color>;
  readonly uTime: UniformNode<'float', number>;
  readonly uBad: UniformNode<'float', number>;
}

export interface HoloMaterial extends MeshBasicNodeMaterial {
  readonly uniforms: HoloUniforms;
}

export interface MemoryHoloMaterial extends MeshBasicNodeMaterial {
  readonly uniforms: {
    readonly uTime: UniformNode<'float', number>;
  };
}

function evalDoubleSidedFresnelSq(): Node<'float'> {
  const ndotv = clamp(
    abs(dot(normalize(normalViewGeometry), normalize(positionView.negate()))),
    0.0,
    1.0,
  );
  const invNdotv = float(1.0).sub(ndotv);
  return invNdotv.mul(invNdotv);
}

function createUnlitHoloBase(colorNode: Node<'vec3'>, opacityNode: Node<'float'>) {
  return new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    colorNode,
    opacityNode,
  });
}

export function createHoloMaterial(accent: string, invalid: string): HoloMaterial {
  const uColor = uniform(new THREE.Color(accent));
  const uBadColor = uniform(new THREE.Color(invalid));
  const uTime = uniform(0);
  const uBad = uniform(0);

  const vLocal = positionGeometry.toVarying('vHoloLocal');
  const fres = evalDoubleSidedFresnelSq();
  const scan = float(0.85).add(sin(vLocal.y.mul(26.0).sub(uTime.mul(4.0))).mul(0.15));
  const okCol = uColor.mul(scan);
  const alpha = float(0.18).add(fres.mul(0.55));
  // Invalid: red body + diagonal hazard stripes.
  const hazard = step(0.5, fract(vLocal.x.add(vLocal.z).mul(5.0).add(uTime.mul(0.3))));
  const badCol = mix(uBadColor.mul(0.55), uBadColor, hazard);

  const mat = createUnlitHoloBase(mix(okCol, badCol, uBad), alpha.add(uBad.mul(0.12)));
  mat.customProgramCacheKey = () => 'ftd-holo-placement';

  const uniforms: HoloUniforms = {
    uColor,
    uBadColor,
    uTime,
    uBad,
  };

  return Object.assign(mat, { uniforms });
}

export function createMemoryHoloMaterial(fog: FogUniforms): MemoryHoloMaterial {
  const uTime = uniform(0);

  // Translucent ice-cyan wireframe hologram with crisp box edges, Fresnel rim, and scanline.
  const vLocal = positionGeometry.toVarying('vMemLocal');
  const dAxis = vec3(0.5).sub(abs(vLocal));
  const edgeDist = min(max(dAxis.x, dAxis.y), min(max(dAxis.x, dAxis.z), max(dAxis.y, dAxis.z)));
  const edgeFw = max(fwidth(edgeDist), float(1e-4));
  const edgeLine = float(1.0).sub(
    smoothstep(max(float(0.018), edgeFw.mul(0.6)), max(float(0.044), edgeFw.mul(1.85)), edgeDist),
  );
  const fresSq = evalDoubleSidedFresnelSq();
  const scanBand = float(0.86).add(sin(vLocal.y.mul(24.0).sub(uTime.mul(2.8))).mul(0.14));

  const coreCol = vec3(0.18, 0.56, 0.78).mul(scanBand);
  const wireCol = vec3(0.52, 0.9, 1.0);
  const colorNode = mix(coreCol, wireCol, clamp(edgeLine.add(fresSq.mul(0.42)), 0.0, 1.0));
  const opacityNode = clamp(float(0.14).add(fresSq.mul(0.32)).add(edgeLine.mul(0.66)), 0.0, 0.88);

  const mat = createUnlitHoloBase(colorNode, opacityNode);
  mat.customProgramCacheKey = () => 'ftd-holo-memory';
  applyFtdFog(mat, fog, undefined, { fadeAlphaWithExplored: true });
  // The memory channel seeds landmarks before terrain exploration. Only
  // those instances may use the hologram's original color and alpha.
  const landmark = attribute('aLandmark', 'float').toVarying('vMemoryLandmark');
  mat.outputNode = select(landmark.greaterThan(0.5), output, mat.outputNode as Node<'vec4'>);
  return Object.assign(mat, { uniforms: { uTime } });
}
