// Dedicated physical TSL water shader for rivers, coastlines, and fords:
//   - Animated dual-octave capillary & swell wave normals
//   - Refracted underwater riverbed cobbles + shallow sunlight caustics
//   - Beer-Lambert optical depth absorption (clear teal shallows -> deep fjord slate)
//   - Animated lacy shoreline foam along domain-warped banks
//   - Native PBR Fresnel PMREM sky/cloud reflection + GGX sun specular glints
import * as THREE from 'three';
import {
  cameraViewMatrix,
  clamp,
  exp,
  float,
  Fn,
  max,
  mix,
  normalLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import type { UniformNode } from 'three/webgpu';
import { getTerrainMicroDetailTexture } from '../../../render/micro-detail-atlas';
import {
  applyFtdFog,
  FtdStandardNodeMaterial,
  ftdValueNoise,
  type FogUniforms,
} from '../../../render/shaders';
import { getTerrainPbrArrays, TERRAIN_LAYER } from './terrain-pbr-atlas';

export interface WaterMaterialParams {
  readonly mapWidth: number;
  readonly mapHeight: number;
  readonly biomeMap: THREE.DataTexture;
  readonly fog: FogUniforms;
}

export interface WaterMaterialBundle {
  readonly material: FtdStandardNodeMaterial;
  readonly uTime: UniformNode<'float', number>;
  readonly uTacticalBlend: UniformNode<'float', number>;
}

export function createWaterMaterial(params: WaterMaterialParams): WaterMaterialBundle {
  const uTime = uniform(0);
  const uTacticalBlend = uniform(0);
  const uMapSize = uniform(new THREE.Vector2(params.mapWidth, params.mapHeight));

  const biomeTexNode = texture(params.biomeMap);
  const microTexNode = texture(getTerrainMicroDetailTexture());
  const { albedoArray } = getTerrainPbrArrays();
  const albedoArrNode = texture(albedoArray);

  const terP = positionWorld.xz;
  const inBounds = step(0, terP.x)
    .mul(step(terP.x, uMapSize.x))
    .mul(step(0, terP.y))
    .mul(step(terP.y, uMapSize.y));

  const waterRaw = biomeTexNode.sample(terP.div(uMapSize)).g.mul(inBounds).toVar('wRaw');
  const deepT = smoothstep(0.55, 0.88, waterRaw).toVar('wDeepT');
  const waveCalm = mix(float(1.0), float(0.22), clamp(uTacticalBlend, 0, 1)).toVar('wCalm');

  const wUv1 = terP
    .mul(0.62)
    .add(uTime.mul(vec2(0.055, 0.13)))
    .toVar('wUv1');
  const wUv2 = terP
    .mul(1.24)
    .add(uTime.mul(vec2(-0.075, 0.095)))
    .toVar('wUv2');
  const wS1 = microTexNode.sample(wUv1).xy.mul(2).sub(1).toVar('wS1');
  const wS2 = microTexNode.sample(wUv2).xy.mul(2).sub(1).toVar('wS2');
  const waveXZ = vec2(wS1.x.add(wS2.x), wS1.y.add(wS2.y)).mul(0.16).mul(waveCalm).toVar('wXZ');

  // Refracted underwater cobble bed + shallow sunlight caustics.
  const refractUv = terP
    .add(waveXZ.mul(mix(0.28, 0.72, deepT)))
    .mul(0.42)
    .toVar('wRefractUv');
  const bedCol = albedoArrNode
    .sample(refractUv)
    .depth(float(TERRAIN_LAYER.COBBLE))
    .rgb.toVar('wBedCol');
  const causticWave = clamp(float(1.0).sub(wS1.x.sub(wS2.y).abs().mul(2.4)), 0.0, 1.0);
  const caustic = pow(causticWave, 3.5)
    .mul(0.28)
    .mul(float(1.0).sub(deepT))
    .mul(waveCalm)
    .toVar('wCaustic');

  // Beer-Lambert optical absorption (red attenuates rapidly, teal/blue penetrates).
  const opticalDepth = smoothstep(0.16, 0.94, waterRaw).mul(1.85).toVar('wOptDepth');
  const transmittance = exp(vec3(-2.35, -0.82, -0.58).mul(opticalDepth)).toVar('wTrans');
  const scatterCol = mix(vec3(0.08, 0.24, 0.29), vec3(0.035, 0.11, 0.17), deepT);
  const bodyCol = bedCol
    .mul(1.15)
    .add(vec3(0.16, 0.22, 0.2).mul(caustic))
    .mul(transmittance)
    .add(scatterCol.mul(vec3(1.0).sub(transmittance)))
    .toVar('wBodyCol');

  // Animated lacy shoreline foam around domain-warped banks and shallow ripples.
  const foamNoise = ftdValueNoise(terP.mul(4.5).add(uTime.mul(vec2(0.14, 0.22)))).toVar('wFoamN');
  const shoreBand = smoothstep(0.16, 0.27, waterRaw)
    .mul(float(1.0).sub(smoothstep(0.3, 0.5, waterRaw)))
    .toVar('wShoreBand');
  const shoreLace = sin(waterRaw.mul(40.0).sub(uTime.mul(2.2)).add(foamNoise.mul(5.0)))
    .mul(0.5)
    .add(0.5);
  const foamMask = smoothstep(
    0.46,
    0.78,
    shoreBand.mul(float(0.62).add(shoreLace.mul(0.52))).mul(float(0.58).add(foamNoise.mul(0.65))),
  )
    .mul(waveCalm)
    .toVar('wFoam');

  const colorNode = mix(bodyCol, vec3(0.84, 0.89, 0.92), foamMask.mul(0.78));
  const roughnessNode = mix(float(0.055), float(0.62), foamMask);
  const opacityNode = clamp(
    max(smoothstep(0.16, 0.34, waterRaw).mul(mix(0.76, 0.96, deepT)), foamMask.mul(0.92)),
    0.0,
    0.98,
  );

  const normalNode = Fn(() => {
    const baseN = normalLocal.toVar();
    const nWorld = vec3(
      baseN.x.add(waveXZ.x),
      max(baseN.y, 0.5),
      baseN.z.add(waveXZ.y),
    ).normalize();
    return nWorld.transformNormalByViewMatrix(cameraViewMatrix);
  })();

  const mat = new FtdStandardNodeMaterial({
    roughness: 0.06,
    metalness: 0.02,
    envMapIntensity: 1.35,
    transparent: true,
    depthWrite: false,
    colorNode,
    roughnessNode,
    normalNode,
    opacityNode,
    cacheKeyTag: 'water-physical-v1',
  });

  applyFtdFog(mat, params.fog);
  return { material: mat, uTime, uTacticalBlend };
}
