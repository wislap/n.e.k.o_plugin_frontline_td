// Animated/static ground-ring TSL material (visual-slice item 6, M2B 1.2c):
// 3-layer dark-cased tactical FUI: outer/inner dark optical casing framing a
// crisp bright signal core plus a subtle inward 0.08 radial feather skirt so
// rings keep 4.5:1+ contrast over both sunlit concrete and deep shadows.
// Supports plain meshes and InstancedMesh (instanceColor, aArc, aDash).
import * as THREE from 'three';
import { MeshBasicNodeMaterial, type Node, type UniformNode } from 'three/webgpu';
import {
  abs,
  atan,
  attribute,
  clamp,
  cos,
  dFdx,
  dFdy,
  dot,
  float,
  Fn,
  fract,
  fwidth,
  length,
  max,
  mix,
  positionGeometry,
  positionWorld,
  select,
  sin,
  smoothstep,
  sqrt,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';

export interface DashRingOptions {
  dash?: number;
  width?: number;
  opacity?: number;
  instancedArc?: boolean;
  instancedDash?: boolean;
}

interface DashRingUniforms {
  readonly uColor: UniformNode<'color', THREE.Color>;
  readonly uTime: UniformNode<'float', number>;
  readonly uDash: UniformNode<'float', number>;
  readonly uWidth: UniformNode<'float', number>;
  readonly uOpacity: UniformNode<'float', number>;
}

export interface DashRingMaterial extends MeshBasicNodeMaterial {
  readonly uniforms: DashRingUniforms;
}

const TAU = Math.PI * 2;
const CASING_PAD_MIN = 0.02;
const FEATHER_SKIRT_WIDTH = 0.08;

export function createDashRingMaterial(color: string, options?: DashRingOptions): DashRingMaterial {
  const uColor = uniform(new THREE.Color(color));
  const uTime = uniform(0);
  const uDash = uniform(options?.dash ?? 1);
  const uWidth = uniform(options?.width ?? 0.06);
  const uOpacity = uniform(options?.opacity ?? 0.55);

  const useArc = options?.instancedArc === true;
  const useInstancedDash = options?.instancedDash === true;

  const vPos = positionGeometry.xy.toVarying('vDashRingPos');

  const vArc = useArc ? attribute('aArc', 'vec2').toVarying('vDashRingArc') : null;
  const vDash = useInstancedDash ? attribute('aDash', 'float').toVarying('vDashRingDash') : null;

  // Compute radial world-space distance & AA cleanly in uniform control flow.
  const radialMetrics = () => {
    const dxW = dFdx(positionWorld).toVar();
    const dyW = dFdy(positionWorld).toVar();
    const dxP = dFdx(vPos).toVar();
    const dyP = dFdy(vPos).toVar();
    const worldSq = dot(dxW, dxW).add(dot(dyW, dyW));
    const localSq = max(dot(dxP, dxP).add(dot(dyP, dyP)), 1e-10);
    const vScale = sqrt(max(worldSq.div(localSq), 1e-6)).toVar();

    const edgeDist = float(1.0).sub(length(vPos)).mul(vScale).toVar();
    const aa = max(fwidth(edgeDist).mul(1.2), 0.01).toVar();
    const outerPad = max(uWidth.mul(0.32), CASING_PAD_MIN);
    const coreStart = outerPad;
    const coreEnd = outerPad.add(uWidth);
    const innerCasingEnd = coreEnd.add(outerPad);
    const skirtEnd = coreEnd.add(FEATHER_SKIRT_WIDTH);
    return { vScale, edgeDist, aa, coreStart, coreEnd, innerCasingEnd, skirtEnd };
  };

  const colorNode = Fn(() => {
    const { edgeDist, aa, coreStart, coreEnd, skirtEnd } = radialMetrics();
    const coreEnter = smoothstep(coreStart.sub(aa), coreStart.add(aa), edgeDist);
    const coreExit = float(1.0).sub(smoothstep(coreEnd.sub(aa), coreEnd.add(aa), edgeDist));
    const coreMask = coreEnter.mul(coreExit);
    const skirtRamp = smoothstep(coreEnd.sub(aa), coreEnd.add(aa), edgeDist).mul(
      float(1.0).sub(smoothstep(coreEnd, skirtEnd, edgeDist)),
    );
    const casingCol = vec3(0.02, 0.035, 0.055);
    const signalMix = clamp(coreMask.add(skirtRamp.mul(0.85)), 0.0, 1.0);
    return mix(casingCol, uColor.rgb, signalMix);
  })();

  const opacityNode = Fn(() => {
    // Materialize every derivative (dFdx/dFdy/fwidth) via `.toVar()` in uniform
    // control flow BEFORE any `discard()` or `select()` branch so WGSL never
    // sinks derivatives into non-uniform blocks across 2x2 quad boundaries.
    const { vScale, edgeDist, aa, coreStart, coreEnd, innerCasingEnd, skirtEnd } = radialMetrics();

    const ang = atan(vPos.y, vPos.x).div(TAU).add(0.5);
    const phase = fract(ang.mul(20.0).sub(uTime)).toVar();
    const daa = max(fwidth(phase), 0.02).toVar();

    let arcMaskNode: Node<'float'> = float(1.0);
    let absSweepNode: Node<'float'> | null = null;
    if (vArc !== null) {
      const absSweep = abs(vArc.y).toVar();
      absSweepNode = absSweep;
      // Map XY ring plane laid flat via rotation.x = -PI/2 to XZ clockwise angle.
      const p = vec2(vPos.x, vPos.y.negate());
      const mid = vArc.x.add(vArc.y.mul(0.5));
      const c = cos(mid);
      const s = sin(mid);
      const q = vec2(c.mul(p.x).add(s.mul(p.y)), s.negate().mul(p.x).add(c.mul(p.y))).toVar();
      const qFwX = fwidth(q.x).toVar();
      const qFwY = fwidth(q.y).toVar();
      const theta = abs(atan(q.y, q.x));
      const arcDist = absSweep.mul(0.5).sub(theta).mul(vScale);
      const tanGrad = abs(q.y)
        .mul(qFwX)
        .add(abs(q.x).mul(qFwY))
        .div(max(dot(q, q), 1e-4))
        .mul(vScale);
      const arcAa = max(tanGrad.mul(1.2), 0.01);
      const partialArcMask = smoothstep(arcAa.negate(), arcAa.mul(0.5), arcDist).toVar();
      arcMaskNode = select(absSweep.lessThan(TAU - 1e-4), partialArcMask, float(1.0)).toVar();
    }

    const casingMask = float(1.0).sub(
      smoothstep(innerCasingEnd.sub(aa), innerCasingEnd.add(aa), edgeDist),
    );
    const coreEnter = smoothstep(coreStart.sub(aa), coreStart.add(aa), edgeDist);
    const coreExit = float(1.0).sub(smoothstep(coreEnd.sub(aa), coreEnd.add(aa), edgeDist));
    const coreMask = coreEnter.mul(coreExit);
    const skirtRamp = smoothstep(coreEnd.sub(aa), coreEnd.add(aa), edgeDist).mul(
      float(1.0).sub(smoothstep(coreEnd, skirtEnd, edgeDist)),
    );
    const band = max(max(casingMask.mul(0.76), coreMask), skirtRamp.mul(0.22));
    band.lessThan(0.02).discard();

    if (absSweepNode !== null) {
      absSweepNode.lessThanEqual(1e-4).discard();
      arcMaskNode.lessThan(0.02).discard();
    }

    const dashAmt = vDash ?? uDash;
    // Rewrite inverted smoothstep(0.62, 0.62 - daa, phase) as 1 - smoothstep(0.62 - daa, 0.62, phase)
    // so edge0 < edge1 holds under WGSL validation.
    const dashes = float(1.0).sub(smoothstep(float(0.62).sub(daa), 0.62, phase));
    const dashMask = select(
      dashAmt.greaterThan(0.01),
      mix(float(1.0), dashes, dashAmt),
      float(1.0),
    );

    const m = dashMask.mul(band).mul(arcMaskNode);
    m.lessThan(0.02).discard();
    return m.mul(uOpacity);
  })();

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    colorNode,
    opacityNode,
  });

  const uniforms: DashRingUniforms = {
    uColor,
    uTime,
    uDash,
    uWidth,
    uOpacity,
  };

  return Object.assign(mat, { uniforms });
}
