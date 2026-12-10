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
import { getAovMode } from '../../../render/lookdev/aov-debug';
import { getWaterWaveAtlasTexture } from '../../../render/micro-detail-atlas';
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
  const waveTexNode = texture(getWaterWaveAtlasTexture());
  const { albedoArray } = getTerrainPbrArrays();
  const albedoArrNode = texture(albedoArray);

  const terP = positionWorld.xz;
  const xBounds = step(0, terP.x).mul(step(terP.x, uMapSize.x));
  const zBounds = step(0, terP.y).mul(step(terP.y, uMapSize.y));
  const riverBounds = xBounds.mul(zBounds);

  const waterRaw = biomeTexNode.sample(terP.div(uMapSize)).g.mul(riverBounds).toVar('wRaw');
  const deepT = smoothstep(0.55, 0.88, waterRaw).toVar('wDeepT');
  const waveCalm = mix(float(1.0), float(0.22), clamp(uTacticalBlend, 0, 1)).toVar('wCalm');

  const wRotA = vec2(
    terP.x.mul(0.8387).sub(terP.y.mul(0.5446)),
    terP.x.mul(0.5446).add(terP.y.mul(0.8387)),
  );
  const wRotB = vec2(
    terP.x.mul(0.891).add(terP.y.mul(0.454)),
    terP.y.mul(0.891).sub(terP.x.mul(0.454)),
  );
  const wS1 = waveTexNode
    .sample(terP.mul(0.055).add(uTime.mul(vec2(0.015, 0.011))))
    .xy.mul(2)
    .sub(1)
    .toVar('wS1');
  const wS2 = waveTexNode
    .sample(wRotA.mul(0.16).add(uTime.mul(vec2(-0.036, 0.028))))
    .xy.mul(2)
    .sub(1)
    .toVar('wS2');
  const wS3 = waveTexNode
    .sample(wRotB.mul(0.42).add(uTime.mul(vec2(0.068, -0.052))))
    .xy.mul(2)
    .sub(1)
    .toVar('wS3');
  const waveXZ = vec2(
    wS1.x.mul(0.32).add(wS2.x.mul(0.44)).add(wS3.x.mul(0.24)),
    wS1.y.mul(0.32).add(wS2.y.mul(0.44)).add(wS3.y.mul(0.24)),
  )
    .mul(0.28)
    .mul(waveCalm)
    .toVar('wXZ');

  // Refracted underwater cobble bed + shallow sunlight caustics.
  const refractUv = terP
    .add(waveXZ.mul(mix(0.24, 0.65, deepT)))
    .mul(0.42)
    .toVar('wRefractUv');
  const bedCol = albedoArrNode
    .sample(refractUv)
    .depth(float(TERRAIN_LAYER.COBBLE))
    .rgb.toVar('wBedCol');
  const causticWave = clamp(float(1.0).sub(wS1.x.sub(wS2.y).abs().mul(2.2)), 0.0, 1.0);
  const caustic = pow(causticWave, 3.2)
    .mul(0.24)
    .mul(float(1.0).sub(deepT))
    .mul(waveCalm)
    .toVar('wCaustic');

  // Beer-Lambert optical absorption (red attenuates rapidly, teal/blue penetrates).
  const opticalDepth = smoothstep(0.16, 0.94, waterRaw).mul(1.95).toVar('wOptDepth');
  const transmittance = exp(vec3(-2.4, -0.86, -0.58).mul(opticalDepth)).toVar('wTrans');
  const scatterCol = mix(vec3(0.07, 0.23, 0.28), vec3(0.03, 0.1, 0.16), deepT);
  const bodyCol = bedCol
    .mul(1.1)
    .add(vec3(0.15, 0.21, 0.19).mul(caustic))
    .mul(transmittance)
    .add(scatterCol.mul(vec3(1.0).sub(transmittance)))
    .toVar('wBodyCol');

  // Soft organic shoreline ripples & smooth FoW penumbra alpha attenuation.
  const waterFogSample =
    getAovMode() === 'beauty'
      ? params.fog.uFtdFogMap.node.sample(terP.div(params.fog.uFtdFogMapSize)).level(float(0))
      : null;
  const fogExp =
    waterFogSample !== null
      ? smoothstep(
          0.18,
          0.65,
          mix(waterFogSample.r, waterFogSample.b, smoothstep(0.0, 0.72, params.fog.uFtdFogBlend)),
        )
      : float(1.0);
  const waterFowReveal = waterFogSample !== null ? smoothstep(0.28, 0.62, fogExp) : float(1.0);
  const foamNoiseA = ftdValueNoise(terP.mul(2.8).add(uTime.mul(vec2(0.1, 0.18)))).toVar('wFoamNA');
  const foamNoiseB = ftdValueNoise(terP.mul(6.4).sub(uTime.mul(vec2(0.08, 0.14)))).toVar('wFoamNB');
  const shoreBand = smoothstep(0.19, 0.28, waterRaw)
    .mul(float(1.0).sub(smoothstep(0.3, 0.48, waterRaw)))
    .toVar('wShoreBand');
  const shoreRipple = sin(waterRaw.mul(18.0).sub(uTime.mul(1.6)).add(foamNoiseA.mul(3.6)))
    .mul(0.5)
    .add(0.5);
  const foamMix = shoreBand
    .mul(float(0.45).add(shoreRipple.mul(0.55)))
    .mul(foamNoiseA.mul(0.6).add(foamNoiseB.mul(0.4)));
  const foamMask = smoothstep(0.28, 0.62, foamMix).mul(waveCalm).mul(fogExp).toVar('wFoam');

  const colorNode = mix(bodyCol, vec3(0.76, 0.83, 0.87), foamMask.mul(0.42));
  const roughnessNode = mix(float(0.055), float(0.46), foamMask);
  const opacityNode = clamp(
    smoothstep(0.16, 0.34, waterRaw)
      .mul(mix(0.76, 0.96, deepT))
      .mul(waterFowReveal),
    0.0,
    0.96,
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

  applyFtdFog(mat, params.fog, undefined, { surfaceGraphics: false, perimeterFrame: true });
  return { material: mat, uTime, uTacticalBlend };
}
