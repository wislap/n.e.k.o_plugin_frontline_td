// Custom TSL materials for S1 Holographic Optics command visualization (ADR 0073):
// 1. Dual-casing luminous ribbon shader (charcoal optical backing + travelling velocity pulse core).
// 2. Holographic scanline footprint hull & forward directional feather cone shader.
// 3. Instanced micro-echelon density constellation pip shader.
import * as THREE from 'three';
import { MeshBasicNodeMaterial, type UniformNode } from 'three/webgpu';
import {
  abs,
  attribute,
  clamp,
  cos,
  exp,
  float,
  Fn,
  fract,
  fwidth,
  If,
  instanceColor,
  length,
  max,
  min,
  mix,
  positionLocal,
  positionWorld,
  pow,
  select,
  sin,
  smoothstep,
  step,
  uniform,
  uv,
  vec3,
  vec4,
} from 'three/tsl';

export interface CommandTimeShaderMaterial extends MeshBasicNodeMaterial {
  readonly uniforms: {
    readonly uTime: UniformNode<'float', number>;
  };
}

export interface CommandRibbonShaderMaterial extends MeshBasicNodeMaterial {
  readonly uniforms: {
    readonly uTime: UniformNode<'float', number>;
    // Sim-time clock (seconds of simulated march): frozen while paused, scaled by game speed.
    readonly uMarchTime: UniformNode<'float', number>;
  };
}

export function createCommandRibbonMaterial(): CommandRibbonShaderMaterial {
  const uTime = uniform(0);
  const uMarchTime = uniform(0);

  const vUv = attribute('aUv', 'vec2').toVarying('vCmdRibbonUv');
  const vColor = attribute('aColor', 'vec3').toVarying('vCmdRibbonColor');
  const vStyle = attribute('aStyle', 'vec3').toVarying('vCmdRibbonStyle');

  const outputNode = Fn(() => {
    const baseAlpha = vStyle.x;
    const flowSpeed = vStyle.y;
    const dashMode = vStyle.z;

    const lat = abs(vUv.y).toVar('cmdLat');
    // Force materialization in uniform control flow via .toVar() so WGSL never
    // sinks fwidth() past discard() or inside If() / select() branches.
    const edgeAa = max(fwidth(lat).mul(1.4), 0.04).toVar('cmdEdgeAa');
    const dotAa = max(fwidth(vUv.x).mul(1.2), 0.02).toVar('cmdDotAa');
    const dPhase1 = fract(vUv.x.sub(uTime.mul(flowSpeed).mul(0.52)).mul(0.44)).toVar(
      'cmdDashPhase',
    );
    const daa = max(fwidth(dPhase1).mul(1.5), 0.03).toVar('cmdDashAa');

    const outerMask = float(1.0).sub(smoothstep(float(1.0).sub(edgeAa), 1.0, lat));
    outerMask.lessThan(0.02).discard();

    const outCol = vec3(0.0).toVar();
    const outAlpha = float(0.0).toVar();

    If(dashMode.greaterThan(3.5), () => {
      // Mode 4: file lane -- dark-cased hairline + rank dots spaced 2 s of march apart.
      // vUv.x is the shared spine arc, so dots of all files line up into ranks.
      const period = max(1.0, flowSpeed.mul(2.0));
      const ph = fract(vUv.x.sub(uMarchTime.mul(flowSpeed)).div(period));
      const d = min(ph, float(1.0).sub(ph)).mul(period);
      const dotLong = float(1.0).sub(smoothstep(0.09, float(0.09).add(dotAa), d));
      const dotLat = float(1.0).sub(smoothstep(0.7, 1.0, lat));
      const rankDot = dotLong.mul(dotLat);
      const hair = float(1.0).sub(smoothstep(0.18, 0.4, lat));
      const coreMask = clamp(max(hair, rankDot), 0.0, 1.0);
      const coreCol = mix(vColor, vec3(1.0), rankDot.mul(0.55));
      const casingCol = vec3(0.02, 0.035, 0.055);
      outCol.assign(mix(casingCol, coreCol, coreMask));
      outAlpha.assign(
        clamp(
          baseAlpha.mul(outerMask).mul(max(float(0.42), hair.mul(0.5).add(rankDot.mul(0.95)))),
          0.0,
          1.0,
        ),
      );
    })
      .ElseIf(dashMode.greaterThan(2.5), () => {
        // Mode 3: crisp luminous vanguard highlight stroke with dark outer contrast framing.
        const spine = float(1.0).sub(smoothstep(0.0, 0.72, lat));
        const coreMask = float(1.0).sub(smoothstep(0.56, 0.84, lat));
        const coreCol = mix(vColor, vec3(1.0), spine.mul(0.34));
        const casingCol = vec3(0.02, 0.035, 0.055);
        outCol.assign(mix(casingCol, coreCol, coreMask));
        outAlpha.assign(
          clamp(baseAlpha.mul(outerMask).mul(float(0.65).add(spine.mul(0.45))), 0.0, 1.0),
        );
      })
      .Else(() => {
        // Travelling kinetic pulse packet + forward chevron modulation along +arc (disabled when flowSpeed == 0).
        const kinetic = step(0.05, flowSpeed);
        const pulsePhase = fract(vUv.x.sub(uTime.mul(flowSpeed).mul(1.35)).mul(0.2));
        const pulseDelta = pulsePhase.sub(0.5);
        const packet = kinetic.mul(exp(pulseDelta.mul(pulseDelta).negate().mul(28.0)));
        const chevPhase = fract(vUv.x.sub(lat.mul(0.28)).sub(uTime.mul(flowSpeed)).mul(0.48));
        const chev = kinetic
          .mul(smoothstep(0.68, 0.88, chevPhase))
          .mul(float(1.0).sub(smoothstep(0.88, 1.0, chevPhase)));

        const coreMask = float(1.0).sub(smoothstep(0.34, 0.56, lat));
        const spine = float(1.0).sub(smoothstep(0.0, 0.4, lat));
        const coreCol = mix(
          vColor,
          vec3(1.0),
          spine.mul(0.24).add(packet.mul(0.52)).add(chev.mul(0.16)),
        );
        const casingCol = mix(vec3(0.02, 0.035, 0.055), vColor.mul(0.22), 0.25);

        // Rewrite inverted smoothstep(0.62 + daa, 0.62 - daa, dPhase1) as 1 - smoothstep(0.62 - daa, 0.62 + daa, dPhase1)
        // for WGSL validation.
        const dashMode1 = float(1.0).sub(
          smoothstep(float(0.62).sub(daa), float(0.62).add(daa), dPhase1),
        );
        const dashMode2 = step(fract(vUv.x.mul(1.15)), 0.46);
        const dashMask = select(
          dashMode.greaterThan(0.5).and(dashMode.lessThan(1.5)),
          dashMode1,
          select(dashMode.greaterThanEqual(1.5), dashMode2, float(1.0)),
        );
        dashMask.lessThan(0.04).discard();

        const casingAlpha = select(
          dashMode.greaterThan(1.5),
          baseAlpha.mul(0.58),
          baseAlpha.mul(0.72),
        );
        const coreAlpha = baseAlpha.mul(float(0.86).add(packet.mul(0.24)).add(chev.mul(0.1)));
        outCol.assign(mix(casingCol, coreCol, coreMask));
        outAlpha.assign(
          clamp(outerMask.mul(dashMask).mul(mix(casingAlpha, coreAlpha, coreMask)), 0.0, 1.0),
        );
      });

    outAlpha.lessThan(0.015).discard();
    return vec4(outCol, outAlpha);
  })();

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    positionNode: positionLocal.add(vec3(0, 0.025, 0)),
  });
  // Use outputNode (not fragmentNode) so DirectRenderPipeline.getOutput and
  // renderer.getMRT() stay active across WebGPU, WebGL2, and direct fallback.
  mat.outputNode = outputNode;

  return Object.assign(mat, { uniforms: { uTime, uMarchTime } });
}

export function createCommandHoloFillMaterial(): CommandTimeShaderMaterial {
  const uTime = uniform(0);

  const vLocal = attribute('aLocal', 'vec2').toVarying('vCmdHoloLocal');
  const vEdge = attribute('aEdge', 'float').toVarying('vCmdHoloEdge');
  const vColor = attribute('aColor', 'vec3').toVarying('vCmdHoloColor');
  const vOpacity = attribute('aOpacity', 'float').toVarying('vCmdHoloOpacity');
  const vMode = attribute('aMode', 'float').toVarying('vCmdHoloMode');

  const outputNode = Fn(() => {
    const outCol = vec3(0.0).toVar();
    const outAlpha = float(0.0).toVar();

    If(vMode.lessThan(0.5), () => {
      // Mode 0: Holographic squad footprint (45-deg scanlines + Fresnel rim + front gradient).
      const scan = float(0.78).add(
        sin(positionWorld.x.add(positionWorld.z).mul(11.5).sub(uTime.mul(2.2))).mul(0.22),
      );
      const fresnel = smoothstep(0.5, 1.0, clamp(vEdge, 0.0, 1.0));
      const outerBorder = smoothstep(0.84, 1.0, clamp(vEdge, 0.0, 1.0));
      const fwdGrad = float(0.42).add(smoothstep(-1.0, 1.0, vLocal.x).mul(0.58));
      const holoCol = mix(vColor, vec3(1.0), fresnel.mul(0.24));
      outCol.assign(mix(holoCol, vec3(0.02, 0.035, 0.055), outerBorder.mul(0.75)));
      outAlpha.assign(
        clamp(
          vOpacity
            .mul(fwdGrad)
            .mul(scan)
            .mul(float(0.34).add(fresnel.mul(0.94))),
          0.0,
          0.75,
        ),
      );
    }).Else(() => {
      // Mode 1: Soft directional forward facing feather cone.
      const invEdge = clamp(float(1.0).sub(vEdge), 0.0, 1.0);
      const radFade = select(invEdge.greaterThan(0.0), pow(max(invEdge, 1e-5), 1.45), float(0.0));
      const angFade = clamp(cos(clamp(vLocal.y, -1.0, 1.0).mul(1.570796)), 0.0, 1.0);
      const sweep = float(0.8).add(sin(vEdge.mul(9.0).sub(uTime.mul(3.0))).mul(0.2));
      outCol.assign(mix(vColor, vec3(1.0), float(1.0).sub(vEdge).mul(0.28)));
      outAlpha.assign(clamp(vOpacity.mul(radFade).mul(angFade).mul(sweep), 0.0, 0.7));
    });

    outAlpha.lessThan(0.01).discard();
    return vec4(outCol, outAlpha);
  })();

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    positionNode: positionLocal.add(vec3(0, 0.025, 0)),
  });
  mat.outputNode = outputNode;

  return Object.assign(mat, { uniforms: { uTime } });
}

export function createCommandPipMaterial(): MeshBasicNodeMaterial {
  const vUv = uv().sub(0.5).mul(2.0).toVarying('vCmdPipUv');
  const vStyle = attribute('aStyle', 'vec2').toVarying('vCmdPipStyle');

  const outputNode = Fn((builder) => {
    const obj = builder.object as { instanceColor?: unknown } | null;
    const vCol =
      obj?.instanceColor !== null && obj?.instanceColor !== undefined ? instanceColor : vec3(1.0);
    const baseAlpha = vStyle.x;
    const shapeMix = vStyle.y;
    const dCirc = length(vUv);
    const dDiam = abs(vUv.x).add(abs(vUv.y));
    const dSq = max(abs(vUv.x), abs(vUv.y)).mul(0.82).add(dDiam.mul(0.18));
    const tDiam = clamp(shapeMix, 0.0, 1.0);
    const tSq = clamp(shapeMix.sub(1.0), 0.0, 1.0);
    const d = mix(mix(dCirc, dDiam, tDiam), dSq, tSq).toVar('cmdPipDist');
    const aa = max(fwidth(d).mul(1.4), 0.05).toVar('cmdPipAa');
    const outerMask = float(1.0).sub(smoothstep(float(1.0).sub(aa), 1.0, d));
    outerMask.lessThan(0.02).discard();

    const coreMask = float(1.0).sub(smoothstep(0.42, 0.66, d));
    const coreCol = mix(vCol, vec3(1.0), 0.35);
    const casingCol = vec3(0.025, 0.04, 0.065);
    const outCol = mix(casingCol, coreCol, coreMask);
    const a = outerMask.mul(mix(baseAlpha.mul(0.75), baseAlpha, coreMask));
    a.lessThan(0.02).discard();
    return vec4(outCol, a);
  })();

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    positionNode: positionLocal.add(vec3(0, 0.025, 0)),
  });
  mat.outputNode = outputNode;
  return mat;
}
