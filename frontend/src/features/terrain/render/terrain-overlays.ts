// Post-fog holographic terrain overlays: overhead tactical grid, cursor-centered
// radial build-survey grid, and match-start terrain materialization wave.
import type * as THREE from 'three';
import {
  abs,
  clamp,
  exp,
  float,
  Fn,
  fract,
  fwidth,
  If,
  length,
  max,
  min,
  mix,
  output,
  positionWorld,
  smoothstep,
  step,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node, UniformNode } from 'three/webgpu';
import type { FogUniforms } from '../../../render/shaders';

interface TerrainOverlayUniforms {
  uTacticalGridOpacity: UniformNode<'float', number>;
  uCursorGridOrigin: UniformNode<'vec2', THREE.Vector2>;
  uCursorGridStrength: UniformNode<'float', number>;
  materialize: UniformNode<'float', number>;
  materializeOrigin: UniformNode<'vec2', THREE.Vector2>;
}

export interface TerrainOverlayPassParams {
  terP: Node<'vec2'>;
  vTerNormal: Node<'vec3'>;
  uMapSize: UniformNode<'vec2', THREE.Vector2>;
  fog: FogUniforms;
  uniforms: TerrainOverlayUniforms;
}

export function buildTerrainOverlayPass({
  terP,
  vTerNormal,
  uMapSize,
  fog,
  uniforms,
}: TerrainOverlayPassParams): Node<'vec4'> {
  return Fn((): Node<'vec4'> => {
    const cellFw = max(fwidth(terP), vec2(1e-4)).toVar('vPostCellFw');
    const secFw = max(fwidth(terP.div(8)), vec2(1e-4)).toVar('vPostSecFw');
    const cellDist = abs(fract(terP.sub(0.5)).sub(0.5))
      .div(cellFw)
      .toVar('vPostCellDist');
    const secDist = abs(fract(terP.div(8).sub(0.5)).sub(0.5))
      .div(secFw)
      .toVar('vPostSecDist');
    const cellLine = float(1)
      .sub(min(min(cellDist.x, cellDist.y), 1))
      .toVar('vPostCellLine');
    const secLine = float(1)
      .sub(min(min(secDist.x, secDist.y), 1))
      .toVar('vPostSecLine');
    const cellCase = float(1)
      .sub(smoothstep(0.85, 2.35, min(cellDist.x, cellDist.y)))
      .toVar('vPostCellCase');
    const secCase = float(1)
      .sub(smoothstep(0.85, 2.35, min(secDist.x, secDist.y)))
      .toVar('vPostSecCase');
    const gridFogSample = fog.uFtdFogMap.node.sample(terP.div(fog.uFtdFogMapSize)).level(float(0));
    const gridFogR = mix(
      gridFogSample.r,
      gridFogSample.b,
      smoothstep(0.0, 0.72, fog.uFtdFogBlend),
    ).toVar('vPostFogR');
    const col = vec3(output.rgb).toVar('vPostCol');

    const gridInBounds = step(0, terP.x)
      .mul(step(terP.x, uMapSize.x))
      .mul(step(0, terP.y))
      .mul(step(terP.y, uMapSize.y))
      .toVar('vPostInBounds');
    const flatMask = smoothstep(0.35, 0.75, vTerNormal.y).toVar('vPostFlatMask');
    const gridFogVis = smoothstep(0.2, 0.45, gridFogR).toVar('vPostGridVis');

    If(uniforms.uTacticalGridOpacity.greaterThan(0.001), () => {
      const tacMask = gridInBounds.mul(flatMask).mul(gridFogVis);
      const tacCaseAlpha = clamp(
        max(cellCase.mul(0.5), secCase.mul(0.85)).mul(uniforms.uTacticalGridOpacity).mul(0.65),
        0,
        1,
      ).mul(tacMask);
      const tacCoreAlpha = clamp(
        max(cellLine.mul(0.65), secLine.mul(1.15)).mul(uniforms.uTacticalGridOpacity),
        0,
        1,
      ).mul(tacMask);
      col.assign(mix(col, vec3(0.02, 0.035, 0.055), tacCaseAlpha));
      col.assign(mix(col, vec3(0.55, 0.78, 0.96), tacCoreAlpha));
    });

    If(uniforms.uCursorGridStrength.greaterThan(0.001), () => {
      const cursorDist = length(terP.sub(uniforms.uCursorGridOrigin));
      const rNorm = cursorDist.div(13.5);
      const gaussFade = exp(rNorm.mul(rNorm).mul(-3.2)).mul(
        float(1).sub(smoothstep(10.5, 13.5, cursorDist)),
      );
      const cursorMask = gridInBounds
        .mul(flatMask)
        .mul(gridFogVis)
        .mul(gaussFade)
        .mul(uniforms.uCursorGridStrength);
      const cCaseAlpha = clamp(
        max(cellCase.mul(0.68), secCase.mul(0.95)).mul(cursorMask).mul(0.72),
        0,
        1,
      );
      const cCoreAlpha = clamp(
        max(cellLine.mul(0.75), secLine.mul(1.1)).mul(cursorMask).mul(0.86),
        0,
        1,
      );
      const cCoreCol = mix(vec3(0.42, 0.86, 1.0), vec3(0.68, 0.96, 1.0), secLine);
      col.assign(mix(col, vec3(0.02, 0.035, 0.055), cCaseAlpha));
      col.assign(mix(col, cCoreCol, cCoreAlpha));
    });

    If(uniforms.materialize.lessThan(0.999), () => {
      const matDist = length(terP.sub(uniforms.materializeOrigin));
      const matMaxR = max(44, length(uMapSize).mul(0.68));
      const matFront = uniforms.materialize.mul(matMaxR);
      const matBand = max(2.4, matMaxR.mul(0.055));
      const matReveal = float(1).sub(
        smoothstep(matFront.sub(matBand.mul(0.35)), matFront.add(matBand.mul(0.18)), matDist),
      );
      const matRingArg = matDist.sub(matFront).div(matBand.mul(0.34));
      const matRing = exp(matRingArg.mul(matRingArg).negate());
      const matTrailArg = max(0, matFront.sub(matDist)).div(matBand.mul(1.45));
      const matTrail = step(matDist, matFront).mul(exp(matTrailArg.mul(matTrailArg).negate()));
      const matRelief = clamp(positionWorld.y.mul(0.06), 0, 0.22);
      const matPreCol = mix(
        vec3(
          float(0.02).add(matRelief.mul(0.14)),
          float(0.06).add(matRelief.mul(0.45)),
          float(0.11).add(matRelief.mul(0.65)),
        ),
        vec3(0.16, 0.62, 0.84),
        cellLine.mul(0.56),
      );
      const matFade = float(1).sub(smoothstep(0.92, 0.999, uniforms.materialize));
      col.assign(mix(matPreCol, col, mix(1, matReveal, matFade)));
      col.addAssign(vec3(0.28, 0.9, 1).mul(matRing.mul(0.85).mul(matFade)));
      col.addAssign(vec3(0.1, 0.5, 0.72).mul(matTrail.mul(0.18).mul(matFade)));
    });

    return vec4(col, output.a);
  })();
}
