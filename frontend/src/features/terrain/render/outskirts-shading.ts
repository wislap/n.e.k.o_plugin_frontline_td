// Dedicated standalone GPU material for procedural geological outskirts
// (mountain chains, conifer timberline, stepped canyon crags, continuous rivers
// & archipelago oceans): backed solely by baked 512x512 normal/self-shadow/AO/biome
// DataTextures + the isotropic water-wave / fractured-crag micro-atlas, with ZERO
// playfield DataArrayTexture or surfaceMap bindings.
import * as THREE from 'three';
import {
  cameraPosition,
  cameraViewMatrix,
  clamp,
  dot,
  float,
  Fn,
  max,
  mix,
  modelWorldMatrix,
  normalLocal,
  normalize,
  positionWorld,
  pow,
  reflect,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node, UniformNode } from 'three/webgpu';
import { getWaterWaveAtlasTexture } from '../../../render/micro-detail-atlas';
import {
  applyFtdFog,
  ftdValueNoise,
  type FogUniforms,
  type FtdStandardNodeMaterial,
} from '../../../render/shaders';
import { evalPhysicalSkyRadiance, type RenderVisual } from '../../../render/theme/index';
import type { OutskirtsTextures } from './outskirts-field';
import {
  BASE_TERRAIN_ROUGHNESS,
  instantiateTerrainStandardMaterial,
  terEdgeDist,
} from './themed-material';

export interface OutskirtsTerrainParams {
  readonly heightMin: number;
  readonly heightMax: number;
  readonly mapWidth: number;
  readonly mapHeight: number;
  readonly fog: FogUniforms;
  readonly outskirts: OutskirtsTextures;
}

export interface OutskirtsTerrainUniforms {
  readonly uTime: UniformNode<'float', number>;
  readonly uTacticalBlend: UniformNode<'float', number>;
}

export function createOutskirtsTerrainMaterial(
  theme: RenderVisual,
  params: OutskirtsTerrainParams,
): { material: FtdStandardNodeMaterial; uniforms: OutskirtsTerrainUniforms } {
  const t = theme.terrain;
  const uniforms: OutskirtsTerrainUniforms = {
    uTime: uniform(0),
    uTacticalBlend: uniform(0),
  };

  const uRampLow = uniform(new THREE.Color(t.rampLow));
  const uRampHigh = uniform(new THREE.Color(t.rampHigh));
  const uCliffColor = uniform(new THREE.Color(t.cliffColor));
  const uSlopeDarken = uniform(t.slopeDarken);
  const uEdgeOcc = uniform(t.edgeOcc);
  const uHRange = uniform(
    new THREE.Vector2(params.heightMin, Math.max(params.heightMax, params.heightMin + 1e-3)),
  );
  const uMapSize = uniform(new THREE.Vector2(params.mapWidth, params.mapHeight));

  const outBounds = params.outskirts.bounds;
  const uOutOrigin = uniform(new THREE.Vector2(outBounds.minX, outBounds.minZ));
  const uOutSpan = uniform(
    new THREE.Vector2(Math.max(1, outBounds.spanX), Math.max(1, outBounds.spanZ)),
  );

  // Calibrated outskirts geological palette + near-border river water calibrated to join
  // water-material.ts cleanly across the playable border.
  const uOutValleyGreen = uniform(new THREE.Color('#445834'));
  const uOutMeadowWarm = uniform(new THREE.Color('#667246'));
  const uOutDrySlope = uniform(new THREE.Color('#978a5c'));
  const uOutConifer = uniform(new THREE.Color('#193820'));
  const uOutConiferLit = uniform(new THREE.Color('#30572e'));
  const uOutRockMid = uniform(new THREE.Color('#65686d'));
  const uOutRockWarm = uniform(new THREE.Color('#a0937f'));
  const uOutRockHigh = uniform(new THREE.Color('#b0a89b'));
  const uOutAlpinePeak = uniform(new THREE.Color('#dde5ef'));
  const uOutRiverShallow = uniform(new THREE.Color('#1f5664'));
  const uOutRiverDeep = uniform(new THREE.Color('#0f3144'));
  const uOutOceanShoal = uniform(new THREE.Color('#1c92ac'));
  const uOutOceanDeep = uniform(new THREE.Color('#082a4c'));
  const uOutBankWet = uniform(new THREE.Color('#4b473b'));
  const uOutSandShore = uniform(new THREE.Color('#b0a484'));

  const outGeoTexNode = texture(params.outskirts.geoTex);
  const outBiomeTexNode = texture(params.outskirts.biomeTex);
  const waterWaveTexNode = texture(getWaterWaveAtlasTexture());

  const terP = positionWorld.xz;
  const vTerNormalRaw = normalLocal
    .transformDirection(modelWorldMatrix)
    .toVarying('vOutTerNormal')
    .normalize();
  const dOutAny = terEdgeDist(terP, uMapSize);

  const oobMask = smoothstep(0.0, 2.8, dOutAny).toVar('vTerOobMask');
  const outUv = clamp(terP.sub(uOutOrigin).div(uOutSpan), vec2(0.001), vec2(0.999));
  const outGeoSample = outGeoTexNode.sample(outUv).level(float(0)).toVar('vTerOutGeo');
  const outBiomeSample = outBiomeTexNode.sample(outUv).level(float(0)).toVar('vTerOutBiome');

  const outNx = outGeoSample.r.mul(2.0).sub(1.0);
  const outNz = outGeoSample.g.mul(2.0).sub(1.0);
  const outNy = sqrt(max(float(1.0).sub(outNx.mul(outNx)).sub(outNz.mul(outNz)), 0.02));
  const outGeoNormal = vec3(outNx, outNy, outNz).normalize();
  const outSunShadow = outGeoSample.b;
  const outValleyAo = outGeoSample.a;

  const vTerNormal = mix(vTerNormalRaw, outGeoNormal, smoothstep(0.5, 4.5, dOutAny)).normalize();

  const camDist = positionWorld.distance(cameraPosition).toVar('vOutCamDist');
  const farWaterT = smoothstep(5.0, 48.0, dOutAny).toVar('vOutFarWaterT');
  const capFade = float(1.0).sub(smoothstep(42.0, 145.0, camDist));
  const wRotA = vec2(
    terP.x.mul(0.8387).sub(terP.y.mul(0.5446)),
    terP.x.mul(0.5446).add(terP.y.mul(0.8387)),
  );
  const wRotB = vec2(
    terP.x.mul(0.891).add(terP.y.mul(0.454)),
    terP.y.mul(0.891).sub(terP.x.mul(0.454)),
  );
  const wMacroTap = waterWaveTexNode
    .sample(terP.mul(0.032).add(uniforms.uTime.mul(vec2(0.015, 0.011))))
    .toVar('vOutWmTap');
  const wMidTap = waterWaveTexNode
    .sample(wRotA.mul(0.115).add(uniforms.uTime.mul(vec2(-0.036, 0.028))))
    .toVar('vOutWmidTap');
  const wFineTap = waterWaveTexNode
    .sample(wRotB.mul(0.36).add(uniforms.uTime.mul(vec2(0.068, -0.052))))
    .toVar('vOutWfineTap');
  const wMacro = wMacroTap.xy.mul(2).sub(1);
  const wMid = wMidTap.xy.mul(2).sub(1);
  const wFine = wFineTap.xy.mul(2).sub(1);
  const swellScale = mix(float(0.075), float(0.135), farWaterT);
  const midScale = mix(float(0.145), float(0.11), farWaterT);
  const waveX = wMacro.x
    .mul(swellScale)
    .add(wMid.x.mul(midScale))
    .add(wFine.x.mul(0.125).mul(capFade));
  const waveZ = wMacro.y
    .mul(swellScale)
    .add(wMid.y.mul(midScale))
    .add(wFine.y.mul(0.125).mul(capFade));
  const waterWaveOff = vec3(waveX, 0, waveZ).toVar('vOutWaveOff');
  const waterCrestH = wMidTap.z
    .mul(0.55)
    .add(wFineTap.z.mul(0.3).mul(capFade))
    .add(wMacroTap.z.mul(0.15))
    .toVar('vOutWaveCrest');

  const outCrag = waterWaveTexNode.sample(wRotA.mul(0.042).add(vec2(0.17, 0.43))).toVar('vOutCrag');
  const outFine = waterWaveTexNode.sample(wRotB.mul(0.16).add(vec2(0.61, 0.23))).toVar('vOutFine');
  const outCanopy = waterWaveTexNode
    .sample(terP.mul(0.38).add(vec2(0.31, 0.77)))
    .toVar('vOutCanopy');

  const outJitter = ftdValueNoise(terP.mul(1.35).add(23.1)).sub(0.5).mul(0.18);
  const outWaterRaw = outBiomeSample.r;
  const outBankWet = smoothstep(0.08, 0.3, outWaterRaw.add(outJitter.mul(0.42)));
  const outWaterW = smoothstep(0.24, 0.48, outWaterRaw.add(outJitter.mul(0.34))).toVar(
    'vOutWaterW',
  );
  const outDeepT = smoothstep(0.58, 0.92, outWaterRaw);

  // Synthesize the playfield-matched 0..22m border transition directly from
  // `meadowTint` + `waterWaveTexNode` micro-detail + `outBiomeSample` without
  // binding the 5-layer playfield `albedoArray` / `surfaceMap`.
  const colorNode = Fn((): Node<'vec3'> => {
    const hNorm = clamp(positionWorld.y.sub(uHRange.x).div(uHRange.y.sub(uHRange.x)), 0, 1);
    const macro = ftdValueNoise(terP.div(36))
      .mul(0.45)
      .add(ftdValueNoise(terP.div(16).add(13.7)).mul(0.35))
      .add(ftdValueNoise(terP.div(7.5).add(41.3)).mul(0.2));
    const meadowTint = mix(uRampLow, uRampHigh, clamp(hNorm.mul(0.55).add(macro.mul(0.45)), 0, 1));
    const grassMicro = mix(
      vec3(0.225, 0.285, 0.155),
      vec3(0.315, 0.375, 0.205),
      outCanopy.w.mul(0.6).add(outFine.w.mul(0.4)),
    );
    const borderGrass = grassMicro.mul(mix(vec3(1.0), meadowTint.mul(1.85), 0.38));
    const macroDirt = smoothstep(
      0.55,
      0.78,
      ftdValueNoise(terP.div(12.5).add(91.3))
        .mul(0.68)
        .add(ftdValueNoise(terP.div(3.8).add(17.7)).mul(0.32)),
    );
    const borderDirt = vec3(0.33, 0.29, 0.23).mul(float(0.86).add(outFine.w.mul(0.28)));
    const borderCobble = vec3(0.225, 0.22, 0.2)
      .mul(float(0.84).add(outFine.w.mul(0.32)))
      .mul(mix(1.05, 0.72, outBankWet));
    const borderForest = vec3(0.16, 0.22, 0.12).mul(float(0.82).add(outCanopy.w.mul(0.36)));
    const borderRock = vec3(0.34, 0.34, 0.32)
      .mul(float(0.84).add(outCrag.w.mul(0.32)))
      .mul(mix(vec3(1.0), uCliffColor.mul(1.65), 0.25));
    const inBoundsSoft = float(1.0).sub(smoothstep(0.0, 0.55, dOutAny));
    const borderWaterFade = float(1.0).sub(smoothstep(2.0, 14.0, dOutAny));
    const borderCobbleW = outBankWet.mul(borderWaterFade);
    const borderDirtW =
      t.dirt !== undefined
        ? smoothstep(0.22, 0.92, macroDirt).mul(0.16).mul(float(1.0).sub(borderCobbleW))
        : float(0);
    const borderDry = mix(
      mix(mix(borderGrass, borderDirt, borderDirtW), borderCobble, borderCobbleW),
      borderForest,
      clamp(outBiomeSample.g.mul(1.15), 0.0, 1.0).mul(inBoundsSoft),
    );
    const nyBorder = clamp(vTerNormal.y, 0, 1);
    const outWaterBedMask = smoothstep(0.16, 0.36, outWaterRaw);
    const borderEdgeOcc = mix(float(1).sub(uEdgeOcc), float(1.0), max(oobMask, outWaterBedMask));
    const borderCol = mix(
      borderDry,
      borderRock,
      clamp(outBiomeSample.b.mul(1.1), 0.0, 1.0).mul(inBoundsSoft),
    )
      .mul(
        float(1).sub(uSlopeDarken.mul(float(1).sub(nyBorder)).mul(1.45).mul(float(1).sub(oobMask))),
      )
      .mul(borderEdgeOcc);

    const elev = outBiomeSample.a;
    const outForest = outBiomeSample.g;
    const outRock = outBiomeSample.b;
    const cragTex = outCrag.w.mul(0.58).add(outFine.w.mul(0.42));
    const rockBreak = outCrag.w.sub(0.5).mul(0.18).add(outFine.w.sub(0.5).mul(0.11));
    const slopeSteep = smoothstep(0.955, 0.78, outNy.add(rockBreak));
    const geoMacro = ftdValueNoise(terP.div(54.0).add(vec2(7.3, 19.1)))
      .mul(0.46)
      .add(ftdValueNoise(terP.div(18.0).add(vec2(41.2, 11.7))).mul(0.34))
      .add(ftdValueNoise(terP.div(5.8).add(vec2(83.5, 29.4))).mul(0.2));

    const fieldPatch = ftdValueNoise(terP.div(15.0).add(vec2(31.7, 57.3)))
      .mul(0.52)
      .add(outCanopy.w.mul(0.3))
      .add(outFine.w.mul(0.18));
    const pastoralValley = mix(
      uOutValleyGreen,
      uOutMeadowWarm,
      smoothstep(0.3, 0.74, fieldPatch),
    ).mul(float(0.76).add(outCanopy.w.mul(0.28)).add(fieldPatch.mul(0.2)));
    const outBase = mix(
      mix(borderCol, pastoralValley, smoothstep(2.0, 22.0, dOutAny)),
      uOutDrySlope.mul(float(0.82).add(outFine.w.mul(0.36))),
      smoothstep(0.05, 0.3, elev).mul(float(0.42).add(geoMacro.mul(0.58))),
    ).toVar('vOutBaseCol');

    const canopyStipple = smoothstep(0.2, 0.8, outCanopy.w.mul(0.6).add(outFine.w.mul(0.4)));
    const coniferCol = mix(uOutConifer, uOutConiferLit, canopyStipple).mul(
      float(0.68).add(outCanopy.w.mul(0.52)),
    );
    const coniferMaskRaw = outForest.mul(1.62).add(outCanopy.w.sub(0.5).mul(0.32));
    const coniferWeight = clamp(coniferMaskRaw, 0.0, 1.0).mul(float(1.0).sub(slopeSteep.mul(0.7)));
    outBase.assign(mix(outBase, coniferCol, coniferWeight));

    const rockMask = smoothstep(
      0.16,
      0.58,
      max(slopeSteep.mul(1.22), outRock.mul(1.12)).add(outFine.w.sub(0.5).mul(0.24)),
    );
    const fissureDark = smoothstep(0.52, 0.86, outCrag.w.mul(0.52).add(outFine.w.mul(0.48)));
    const rockElevCol = mix(uOutRockMid, uOutRockHigh, smoothstep(0.14, 0.58, elev));
    const strataPocket = smoothstep(
      0.24,
      0.8,
      sin(positionWorld.y.mul(0.92).add(geoMacro.mul(11.5)).add(cragTex.mul(3.8)))
        .mul(0.5)
        .add(0.5),
    );
    const rockBed = mix(rockElevCol, uOutRockWarm, strataPocket.mul(0.46))
      .mul(float(0.7).add(cragTex.mul(0.54)))
      .mul(float(1.0).sub(fissureDark.mul(0.36)));
    outBase.assign(mix(outBase, rockBed, rockMask));

    const peakDust = smoothstep(0.48, 0.78, elev)
      .mul(smoothstep(0.44, 0.84, outNy.add(outFine.w.sub(0.5).mul(0.2))))
      .mul(float(0.55).add(geoMacro.mul(0.45)));
    outBase.assign(mix(outBase, uOutAlpinePeak, peakDust.mul(0.82)));
    outBase.mulAssign(mix(float(0.46), float(1.15), outValleyAo));

    // Shoreline & river/ocean water on outskirts.
    const shoreCol = mix(uOutBankWet, uOutSandShore, farWaterT.mul(0.86));
    const shoreMask = outBankWet.mul(float(1.0).sub(outWaterW));
    outBase.assign(mix(outBase, shoreCol, shoreMask.mul(0.8)));

    const nearRiverCol = mix(
      uOutRiverShallow.mul(float(0.86).add(waterCrestH.mul(0.28))),
      uOutRiverDeep.mul(float(0.84).add(waterCrestH.mul(0.32))),
      outDeepT,
    );
    const farSeaCol = mix(
      uOutOceanShoal.mul(float(0.86).add(waterCrestH.mul(0.28))),
      uOutOceanDeep.mul(float(0.82).add(waterCrestH.mul(0.34))),
      outDeepT,
    );
    const waterDepthCol = mix(nearRiverCol, farSeaCol, farWaterT);
    const foamNoise = ftdValueNoise(terP.mul(0.85).add(uniforms.uTime.mul(vec2(0.09, -0.06))))
      .mul(0.55)
      .add(waterCrestH.mul(0.45));
    const foamBand = smoothstep(0.18, 0.38, outWaterW).mul(
      float(1.0).sub(smoothstep(0.42, 0.72, outWaterW)),
    );
    const foamAmt = foamBand
      .mul(smoothstep(0.38, 0.76, foamNoise))
      .mul(mix(float(0.36), float(0.68), farWaterT));
    const waterFinalCol = mix(waterDepthCol, vec3(0.86, 0.94, 0.98), foamAmt);
    outBase.assign(mix(outBase, waterFinalCol, outWaterW));

    return mix(borderCol, outBase, max(oobMask, outWaterW));
  })();

  const dryRough = mix(float(BASE_TERRAIN_ROUGHNESS), float(0.32), outBankWet.mul(0.82));
  const outRough = mix(dryRough, float(0.06), outWaterW);
  const roughnessNode = mix(float(BASE_TERRAIN_ROUGHNESS), outRough, max(oobMask, outWaterW));

  const normalNode = Fn(() => {
    const cragN = outCrag.xy.mul(2.0).sub(1.0);
    const fineN = outFine.xy.mul(2.0).sub(1.0);
    const canopyN = outCanopy.xy.mul(2.0).sub(1.0);
    const outRockStrength = float(0.42)
      .add(outBiomeSample.b.mul(1.1))
      .add(smoothstep(0.93, 0.75, outNy).mul(0.85));
    const outForestStrength = outBiomeSample.g.mul(0.75);
    const outGeoNx = cragN.x
      .mul(0.58)
      .add(fineN.x.mul(0.42))
      .mul(outRockStrength)
      .add(canopyN.x.mul(outForestStrength));
    const outGeoNz = cragN.y
      .mul(0.58)
      .add(fineN.y.mul(0.42))
      .mul(outRockStrength)
      .add(canopyN.y.mul(outForestStrength));
    const outGeoNy = outCrag.w.sub(0.5).mul(0.28).mul(outRockStrength);
    const dryNormal = vTerNormal.add(vec3(outGeoNx, outGeoNy, outGeoNz)).normalize();
    const waterNormal = vec3(0, 1, 0).add(waterWaveOff).normalize();
    const outWorldN = mix(dryNormal, waterNormal, smoothstep(0.2, 0.48, outWaterW)).normalize();
    const worldN = mix(vTerNormal, outWorldN, max(oobMask, outWaterW)).normalize();
    return worldN.transformNormalByViewMatrix(cameraViewMatrix);
  })();

  const preFogOutput = (lit: Node<'vec4'>): Node<'vec4'> => {
    const outCol = vec3(lit.rgb).toVar('vOutPreFogCol');

    const skyShadowCol = outCol.mul(vec3(0.19, 0.33, 0.6));
    const warmRidgeLit = outCol.mul(
      mix(vec3(1.0), vec3(1.12, 1.06, 0.96), outBiomeSample.b.mul(outSunShadow)),
    );
    const selfShadowed = mix(skyShadowCol, warmRidgeLit, outSunShadow);
    const dryOutMask = oobMask.mul(float(1.0).sub(outWaterW.mul(0.85)));
    outCol.assign(mix(outCol, selfShadowed, dryOutMask));

    // Outskirts river/ocean Schlick Fresnel physical sky reflection & wave sparkle.
    const viewVec = normalize(cameraPosition.sub(positionWorld));
    const waterN = normalize(vec3(0, 1, 0).add(waterWaveOff.mul(1.45)));
    const specN = normalize(vec3(0, 1, 0).add(waterWaveOff.mul(2.15)));
    const nDotV = clamp(dot(waterN, viewVec), 0.0, 1.0);
    const fresnel = float(0.05).add(float(0.95).mul(pow(max(float(1.0).sub(nDotV), 1e-5), 4.0)));
    const reflDir = reflect(viewVec.negate(), waterN);
    const skyReflDir = normalize(vec3(reflDir.x, max(reflDir.y, float(0.018)), reflDir.z));
    const skyRefl = evalPhysicalSkyRadiance(skyReflDir, params.fog.uFtdSunDir, float(0.0));

    const waveCrest = smoothstep(0.46, 0.78, waterCrestH);
    const sssTint = vec3(0.04, 0.16, 0.21)
      .mul(waveCrest)
      .mul(float(1.0).sub(fresnel.mul(0.55)));
    const rippleCatch = smoothstep(0.52, 0.88, waterCrestH)
      .mul(float(0.18).add(fresnel.mul(0.32)))
      .mul(vec3(0.55, 0.78, 0.96));

    const halfVec = normalize(params.fog.uFtdSunDir.add(viewVec));
    const nDotH = max(dot(specN, halfVec), 1e-5);
    const sunSheen = pow(nDotH, 20.0).mul(0.34);
    const sunSparkle = pow(nDotH, 76.0).mul(0.85).add(pow(nDotH, 220.0).mul(2.1));
    const waterLit = mix(outCol.add(sssTint), skyRefl, fresnel.mul(0.82))
      .add(rippleCatch)
      .add(vec3(1.0, 0.96, 0.86).mul(sunSheen.add(sunSparkle).mul(outSunShadow)));
    const waterMask3d = outWaterW
      .mul(max(oobMask, smoothstep(float(0.0), float(0.25), dOutAny)))
      .mul(float(1.0).sub(clamp(uniforms.uTacticalBlend, 0, 1)));
    outCol.assign(mix(outCol, waterLit, waterMask3d));

    const tacLuma = dot(outCol, vec3(0.2126, 0.7152, 0.0722));
    const softCol = mix(outCol, mix(vec3(tacLuma), vec3(0.42), 0.14), 0.08);
    outCol.assign(mix(outCol, softCol, clamp(uniforms.uTacticalBlend, 0, 1)));
    return vec4(outCol, lit.a);
  };

  const mat = instantiateTerrainStandardMaterial({
    roughness: BASE_TERRAIN_ROUGHNESS,
    metalness: 0,
    colorNode,
    roughnessNode,
    normalNode,
    preFogOutput,
    cacheKeyTag: `terrain-outskirts-v7:r${t.dirt !== undefined ? 1 : 0}`,
  });
  applyFtdFog(mat, params.fog, undefined, { surfaceGraphics: true });
  return { material: mat, uniforms };
}
