// Holographic placement-ghost TSL material (visual-slice item 6): fresnel rim +
// scrolling scanlines in the theme accent color; invalid placements switch
// to red with diagonal hazard stripes. uColor/uTime/uBad are driven per
// frame by GhostPreview.
import * as THREE from 'three';
import { MeshBasicNodeMaterial, type UniformNode } from 'three/webgpu';
import {
  abs,
  clamp,
  dot,
  float,
  fract,
  mix,
  normalViewGeometry,
  normalize,
  positionGeometry,
  positionView,
  sin,
  step,
  uniform,
} from 'three/tsl';

interface HoloUniforms {
  readonly uColor: UniformNode<'color', THREE.Color>;
  readonly uBadColor: UniformNode<'color', THREE.Color>;
  readonly uTime: UniformNode<'float', number>;
  readonly uBad: UniformNode<'float', number>;
}

export interface HoloMaterial extends MeshBasicNodeMaterial {
  readonly uniforms: HoloUniforms;
}

export function createHoloMaterial(accent: string, invalid: string): HoloMaterial {
  const uColor = uniform(new THREE.Color(accent));
  const uBadColor = uniform(new THREE.Color(invalid));
  const uTime = uniform(0);
  const uBad = uniform(0);

  const vLocal = positionGeometry.toVarying('vHoloLocal');
  const ndotv = clamp(
    abs(dot(normalize(normalViewGeometry), normalize(positionView.negate()))),
    0.0,
    1.0,
  );
  const invNdotv = float(1.0).sub(ndotv);
  const fres = invNdotv.mul(invNdotv);
  const scan = float(0.85).add(sin(vLocal.y.mul(26.0).sub(uTime.mul(4.0))).mul(0.15));
  const okCol = uColor.mul(scan);
  const alpha = float(0.18).add(fres.mul(0.55));
  // Invalid: red body + diagonal hazard stripes.
  const hazard = step(0.5, fract(vLocal.x.add(vLocal.z).mul(5.0).add(uTime.mul(0.3))));
  const badCol = mix(uBadColor.mul(0.55), uBadColor, hazard);

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    colorNode: mix(okCol, badCol, uBad),
    opacityNode: alpha.add(uBad.mul(0.12)),
  });

  const uniforms: HoloUniforms = {
    uColor,
    uBadColor,
    uTime,
    uBad,
  };

  return Object.assign(mat, { uniforms });
}
