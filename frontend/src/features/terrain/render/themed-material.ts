// Themed terrain material: FtdStandardNodeMaterial with 8x-supersampled
// domain-warped biome splatting, 5-layer tileable PBR height-lerp blending
// (olive meadow, compacted soil/gravel, stratified slate cliff, wet riverbed
// cobble, shaded forest humus), plateau crest soft-bevel normals, cliff-foot
// talus, engineered ramp tread ribs, subtle tactical blend, and holographic
// survey grids.
import * as THREE from 'three';
import {
  abs,
  cameraViewMatrix,
  clamp,
  dot,
  exp,
  float,
  floor,
  Fn,
  fract,
  fwidth,
  If,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  normalLocal,
  normalize,
  output,
  positionWorld,
  select,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node, TextureNode, UniformNode } from 'three/webgpu';
import { ftdCoverApply, type CoverUniforms } from '../../../render/cover-uniforms';
import {
  applyFtdFog,
  FtdStandardNodeMaterial,
  ftdValueNoise,
  type FogUniforms,
} from '../../../render/shaders';
import type { RenderVisual } from '../../../render/theme/index';
import { getTerrainPbrArrays, TERRAIN_LAYER } from './terrain-pbr-atlas';

export const HEIGHT_RAMP_LEVELS = 3;
const BASE_TERRAIN_ROUGHNESS = 0.88;

const EMPTY_SURFACE_TEX = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
})();

const EMPTY_GEO_TEX = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([128, 0, 0, 128]), 1, 1);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
})();

const EMPTY_DEPOSIT_TEX = (() => {
  const tex = new THREE.DataTexture(
    new Uint8Array([0]),
    1,
    1,
    THREE.RedFormat,
    THREE.UnsignedByteType,
  );
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
})();

export interface ThemedTerrainParams {
  heightMin: number;
  heightMax: number;
  mapWidth: number;
  mapHeight: number;
  hazeFade?: { color: string; start: number; end: number } | undefined;
  fog: FogUniforms;
  cover: CoverUniforms;
  // 8x-supersampled warped RGBA biome texture (R=ore, G=waterDepth, B=rock, A=forest).
  surfaceMap?: THREE.DataTexture | undefined;
  // 8x-supersampled geometric crest/talus SDF (R=gradX, G=crestBevel, B=talus, A=gradZ).
  geoFieldMap?: THREE.DataTexture | undefined;
  // Exact per-cell ramp mask so cliff bevels never trigger ramp tread shading.
  rampMap?: THREE.DataTexture | undefined;
  // Dynamic RedFormat deposit mask uploaded when placing requiresDeposit structures.
  depositMap?: THREE.DataTexture | undefined;
}

export interface ThemedTerrainUniforms {
  uTime: UniformNode<'float', number>;
  uTacticalBlend: UniformNode<'float', number>;
  uTacticalGridOpacity: UniformNode<'float', number>;
  uCursorGridOrigin: UniformNode<'vec2', THREE.Vector2>;
  uCursorGridStrength: UniformNode<'float', number>;
  depositHighlight: UniformNode<'float', number>;
  materialize: UniformNode<'float', number>;
  materializeOrigin: UniformNode<'vec2', THREE.Vector2>;
}

const terEdgeDist = Fn(([p, size]: [Node<'vec2'>, Node<'vec2'>]): Node<'float'> => {
  const a = min(p, vec2(0));
  const b = max(p.sub(size), vec2(0));
  return length(a.add(b));
});

function buildSampledCellRim(
  texNode: TextureNode,
  cellCoord: Node<'vec2'>,
  cf: Node<'vec2'>,
  fw: Node<'vec2'>,
  mapSize: Node<'vec2'>,
): Node<'float'> {
  const lod0 = float(0);
  const nW = step(1, cellCoord.x).mul(
    step(0.5, texNode.sample(cellCoord.add(vec2(-0.5, 0.5)).div(mapSize)).level(lod0).r),
  );
  const nE = step(cellCoord.x.add(1.5), mapSize.x).mul(
    step(0.5, texNode.sample(cellCoord.add(vec2(1.5, 0.5)).div(mapSize)).level(lod0).r),
  );
  const nN = step(1, cellCoord.y).mul(
    step(0.5, texNode.sample(cellCoord.add(vec2(0.5, -0.5)).div(mapSize)).level(lod0).r),
  );
  const nS = step(cellCoord.y.add(1.5), mapSize.y).mul(
    step(0.5, texNode.sample(cellCoord.add(vec2(0.5, 1.5)).div(mapSize)).level(lod0).r),
  );
  const rimX = max(
    float(1)
      .sub(nW)
      .mul(float(1).sub(smoothstep(0, fw.x.mul(1.4), cf.x))),
    float(1)
      .sub(nE)
      .mul(float(1).sub(smoothstep(0, fw.x.mul(1.4), float(1).sub(cf.x)))),
  );
  const rimY = max(
    float(1)
      .sub(nN)
      .mul(float(1).sub(smoothstep(0, fw.y.mul(1.4), cf.y))),
    float(1)
      .sub(nS)
      .mul(float(1).sub(smoothstep(0, fw.y.mul(1.4), float(1).sub(cf.y)))),
  );
  return max(rimX, rimY);
}

export function createThemedTerrainMaterial(
  theme: RenderVisual,
  params: ThemedTerrainParams,
): { material: FtdStandardNodeMaterial; uniforms: ThemedTerrainUniforms } {
  const t = theme.terrain;
  const uniforms: ThemedTerrainUniforms = {
    uTime: uniform(0),
    uTacticalBlend: uniform(0),
    uTacticalGridOpacity: uniform(0),
    uCursorGridOrigin: uniform(new THREE.Vector2(params.mapWidth * 0.5, params.mapHeight * 0.5)),
    uCursorGridStrength: uniform(0),
    depositHighlight: uniform(0),
    materialize: uniform(1),
    materializeOrigin: uniform(new THREE.Vector2(params.mapWidth * 0.5, params.mapHeight * 0.5)),
  };
  const hasSurface = params.surfaceMap !== undefined;
  const hasGeoField = params.geoFieldMap !== undefined;
  const hasRampMap = params.rampMap !== undefined;
  const hasDeposit = params.depositMap !== undefined;
  const hasDirt = t.dirt !== undefined;

  const uRampLow = uniform(new THREE.Color(t.rampLow));
  const uRampHigh = uniform(new THREE.Color(t.rampHigh));
  const uCliffColor = uniform(new THREE.Color(t.cliffColor));
  const uCliffStart = uniform(t.cliffStart);
  const uCliffEnd = uniform(t.cliffEnd);
  const uSlopeDarken = uniform(t.slopeDarken);
  const uEdgeOcc = uniform(t.edgeOcc);
  const uEdgeFade = uniform(t.edgeFadeDist);
  const uHRange = uniform(
    new THREE.Vector2(params.heightMin, Math.max(params.heightMax, params.heightMin + 1e-3)),
  );
  const uMapSize = uniform(new THREE.Vector2(params.mapWidth, params.mapHeight));
  const uOreVeinColor = uniform(new THREE.Color('#c8822a'));
  const uDepositHighlightColor = uniform(new THREE.Color(theme.markers.accent));

  const surfaceTexNode = texture(params.surfaceMap ?? EMPTY_SURFACE_TEX);
  const geoFieldTexNode = texture(params.geoFieldMap ?? EMPTY_GEO_TEX);
  const rampTexNode = texture(params.rampMap ?? EMPTY_DEPOSIT_TEX);
  const depositTexNode = texture(params.depositMap ?? EMPTY_DEPOSIT_TEX);

  const { albedoArray, nrhArray } = getTerrainPbrArrays();
  const albedoArrNode = texture(albedoArray);
  const nrhArrNode = texture(nrhArray);

  const terP = positionWorld.xz;
  const vTerNormal = normalLocal
    .transformDirection(modelWorldMatrix)
    .toVarying('vTerNormal')
    .normalize();

  // Dual-scale anti-tiling UVs for planar layers + wall-projected UV for vertical cliffs.
  const uvPrimary = terP.mul(0.36).toVar('tUvA');
  const uvRotated = vec2(
    terP.x.mul(0.866025).sub(terP.y.mul(0.5)),
    terP.x.mul(0.5).add(terP.y.mul(0.866025)),
  )
    .mul(0.165)
    .add(vec2(1.73, 4.19))
    .toVar('tUvB');
  const antiTileMix = smoothstep(
    0.24,
    0.76,
    ftdValueNoise(terP.div(19.0).add(vec2(5.2, 8.7))),
  ).toVar('tAntiTile');

  const cliffProjUV = vec2(terP.x.add(terP.y).mul(0.34), positionWorld.y.mul(0.95)).toVar(
    'tCliffUv',
  );

  // Sample 5 PBR terrain layers (0=grass, 1=dirt, 2=rock, 3=cobble, 4=forest).
  const sampleLayerPbr = (layerIdx: number, uvCoordA: Node<'vec2'>, uvCoordB: Node<'vec2'>) => {
    const layerNode = float(layerIdx);
    const albA = albedoArrNode.sample(uvCoordA).depth(layerNode).rgb;
    const albB = albedoArrNode.sample(uvCoordB).depth(layerNode).rgb;
    const nrhA = nrhArrNode.sample(uvCoordA).depth(layerNode);
    const nrhB = nrhArrNode.sample(uvCoordB).depth(layerNode);
    return {
      albedo: mix(albA, albB, antiTileMix).toVar(`tAlb${layerIdx}`),
      nrh: mix(nrhA, nrhB, antiTileMix).toVar(`tNrh${layerIdx}`),
    };
  };

  const pbrGrass = sampleLayerPbr(TERRAIN_LAYER.GRASS, uvPrimary, uvRotated);
  const pbrDirt = sampleLayerPbr(TERRAIN_LAYER.DIRT, uvPrimary.mul(1.15), uvRotated.mul(1.15));
  const pbrRockFlat = sampleLayerPbr(TERRAIN_LAYER.ROCK, uvPrimary.mul(0.85), uvRotated.mul(0.85));
  const pbrRockWallAlb = albedoArrNode.sample(cliffProjUV).depth(float(TERRAIN_LAYER.ROCK)).rgb;
  const pbrRockWallNrh = nrhArrNode.sample(cliffProjUV).depth(float(TERRAIN_LAYER.ROCK));
  const pbrCobble = sampleLayerPbr(TERRAIN_LAYER.COBBLE, uvPrimary.mul(1.2), uvRotated.mul(1.2));
  const pbrForest = sampleLayerPbr(TERRAIN_LAYER.FOREST, uvPrimary.mul(0.95), uvRotated.mul(0.95));

  // Biome & crest/talus SDF sampling in uniform control flow.
  const surfUv = terP.div(uMapSize);
  const surf = hasSurface ? surfaceTexNode.sample(surfUv) : null;
  const geoField = hasGeoField ? geoFieldTexNode.sample(surfUv) : null;
  const dOutSurf = hasSurface ? terEdgeDist(terP, uMapSize) : float(0);
  const inBoundsSoft = hasSurface ? float(1).sub(smoothstep(0, 0.55, dOutSurf)) : float(0);
  const xInBounds = step(0, terP.x).mul(step(terP.x, uMapSize.x));
  const zOutDist = max(float(0).sub(terP.y), max(terP.y.sub(uMapSize.y), float(0)));
  const waterBounds = hasSurface
    ? xInBounds.mul(float(1).sub(smoothstep(2.0, 14.0, zOutDist)))
    : float(0);
  const inBounds = step(0, terP.x)
    .mul(step(terP.x, uMapSize.x))
    .mul(step(0, terP.y))
    .mul(step(terP.y, uMapSize.y));

  // Fine high-frequency organic edge detail so even 8x biome edges have pebble/moss crispness.
  const fineEdgeNoise = ftdValueNoise(terP.mul(2.8).add(13.7)).sub(0.5).mul(0.12);

  const forestW =
    surf !== null ? smoothstep(0.24, 0.64, surf.a.add(fineEdgeNoise)).mul(inBoundsSoft) : float(0);
  const waterRaw = surf !== null ? surf.g.mul(waterBounds) : float(0);
  const bankWet = hasSurface
    ? smoothstep(0.05, 0.24, waterRaw.add(fineEdgeNoise.mul(0.5)))
    : float(0);
  const waterBedMask = hasSurface ? smoothstep(0.16, 0.36, waterRaw) : float(0);
  const rockW =
    surf !== null ? smoothstep(0.24, 0.62, surf.b.add(fineEdgeNoise)).mul(inBoundsSoft) : float(0);
  const oreGrit = hasSurface
    ? ftdValueNoise(terP.mul(3.1).add(17.9))
        .sub(0.5)
        .mul(0.18)
        .add(ftdValueNoise(terP.mul(7.4).add(63.4)).sub(0.5).mul(0.1))
    : float(0);
  const oreFogExp = hasSurface
    ? smoothstep(
        0.15,
        0.55,
        params.fog.uFtdFogMap.node.sample(terP.div(params.fog.uFtdFogMapSize)).level(float(0)).r,
      )
    : float(0);
  const oreRaw = surf !== null ? surf.r.mul(inBoundsSoft).mul(oreFogExp) : float(0);
  const oreApron = hasSurface
    ? smoothstep(0.24, 0.68, oreRaw.add(oreGrit)).mul(inBoundsSoft)
    : float(0);
  const oreW = hasSurface
    ? smoothstep(0.58, 0.92, oreRaw.add(oreGrit.mul(0.5))).mul(inBoundsSoft)
    : float(0);
  const anySurface = hasSurface ? max(max(bankWet, oreApron), max(forestW, rockW)) : float(0);

  // Slope, ramp, plateau crest bevel & cliff-foot talus.
  const ny = clamp(vTerNormal.y, 0, 1);
  const dryMask = float(1).sub(max(waterBedMask, bankWet.mul(0.75)));
  const rampCellMask = hasRampMap
    ? step(0.5, rampTexNode.sample(surfUv).level(float(0)).r)
    : smoothstep(0.84, 0.87, ny).mul(float(1).sub(smoothstep(0.92, 0.96, ny)));
  const rampBand = smoothstep(0.78, 0.84, ny).mul(float(1).sub(smoothstep(0.94, 0.98, ny)));
  const rampW = rampCellMask.mul(rampBand).mul(dryMask).mul(inBounds).toVar('tRampW');
  const cliffW = float(1)
    .sub(smoothstep(uCliffStart, uCliffEnd, ny))
    .mul(float(1).sub(rampW))
    .toVar('tCliffW');
  const rampAlongX = abs(vTerNormal.x).greaterThan(abs(vTerNormal.z));
  const rampAxisCoord = select(rampAlongX, terP.x, terP.y);
  const rampCrossCoord = select(rampAlongX, terP.y, terP.x);
  const ribPhase = fract(rampAxisCoord.mul(5.0));
  const ribMask = smoothstep(0.22, 0.36, ribPhase).mul(
    float(1).sub(smoothstep(0.64, 0.78, ribPhase)),
  );
  const ribWave = sin(ribPhase.mul(Math.PI * 2));
  const rampCurb = smoothstep(0.41, 0.47, abs(fract(rampCrossCoord).sub(0.5)));

  const crestBevel =
    geoField !== null
      ? geoField.g.mul(inBoundsSoft).mul(float(1).sub(cliffW)).mul(float(1).sub(rampW))
      : float(0);
  const talusCrevice =
    geoField !== null
      ? geoField.b.mul(inBoundsSoft).mul(float(1).sub(cliffW)).mul(float(1).sub(rampW))
      : float(0);
  const crestGradXZ =
    geoField !== null ? vec2(geoField.r, geoField.a).mul(2.0).sub(1.0) : vec2(0, 0);

  // Rock PBR blends planar rock with vertical cliff-wall rock.
  const pbrRockAlbedo = mix(pbrRockFlat.albedo, pbrRockWallAlb, cliffW).toVar('tRockAlb');
  const pbrRockNrh = mix(pbrRockFlat.nrh, pbrRockWallNrh, cliffW).toVar('tRockNrh');

  // Macro dirt patches (lowlands, worn trails, ore apron, cliff talus, plateau crest exposure).
  const macroDirtNoise = smoothstep(
    0.55,
    0.78,
    ftdValueNoise(terP.div(12.5).add(91.3))
      .mul(0.68)
      .add(ftdValueNoise(terP.div(3.8).add(17.7)).mul(0.32)),
  );
  const dirtPatch = hasDirt ? macroDirtNoise.mul(0.55).mul(float(1).sub(anySurface)) : float(0);
  const dirtW = clamp(
    dirtPatch.add(oreApron.mul(0.75)).add(talusCrevice.mul(0.72)).add(crestBevel.mul(0.45)),
    0.0,
    1.0,
  ).toVar('tDirtW');

  const cobbleW = clamp(max(bankWet, oreW.mul(0.55)), 0.0, 1.0).toVar('tCobbleW');
  const rockLayerW = clamp(max(rockW, cliffW.mul(1.35)).add(crestBevel.mul(0.38)), 0.0, 1.35).toVar(
    'tRockW',
  );
  const forestLayerW = forestW.toVar('tForestW');
  const grassLayerW = clamp(
    float(1.0).sub(max(max(cobbleW, rockLayerW), max(forestLayerW, dirtW.mul(0.85)))),
    0.0,
    1.0,
  ).toVar('tGrassW');

  // 5-way Height-Lerp Splatting: high-relief pebbles/rocks poke cleanly through grass/soil seams!
  const hScale = float(0.44);
  const sGrass = grassLayerW.add(pbrGrass.nrh.a.mul(hScale)).mul(step(0.005, grassLayerW));
  const sDirt = dirtW.add(pbrDirt.nrh.a.mul(hScale)).mul(step(0.005, dirtW));
  const sRock = rockLayerW.add(pbrRockNrh.a.mul(hScale)).mul(step(0.005, rockLayerW));
  const sCobble = cobbleW.add(pbrCobble.nrh.a.mul(hScale)).mul(step(0.005, cobbleW));
  const sForest = forestLayerW.add(pbrForest.nrh.a.mul(hScale)).mul(step(0.005, forestLayerW));

  const maxS = max(sGrass, max(sDirt, max(sRock, max(sCobble, sForest)))).sub(0.11);
  const bGrassRaw = max(sGrass.sub(maxS), 0.0).mul(step(0.005, grassLayerW));
  const bDirtRaw = max(sDirt.sub(maxS), 0.0).mul(step(0.005, dirtW));
  const bRockRaw = max(sRock.sub(maxS), 0.0).mul(step(0.005, rockLayerW));
  const bCobbleRaw = max(sCobble.sub(maxS), 0.0).mul(step(0.005, cobbleW));
  const bForestRaw = max(sForest.sub(maxS), 0.0).mul(step(0.005, forestLayerW));

  const bSum = max(bGrassRaw.add(bDirtRaw).add(bRockRaw).add(bCobbleRaw).add(bForestRaw), 1e-4);
  const wGrass = bGrassRaw.div(bSum).toVar('twGrass');
  const wDirt = bDirtRaw.div(bSum).toVar('twDirt');
  const wRock = bRockRaw.div(bSum).toVar('twRock');
  const wCobble = bCobbleRaw.div(bSum).toVar('twCobble');
  const wForest = bForestRaw.div(bSum).toVar('twForest');

  // Blended height-lerped NRH (xy normal, z roughness, w height).
  const splatNrh = pbrGrass.nrh
    .mul(wGrass)
    .add(pbrDirt.nrh.mul(wDirt))
    .add(pbrRockNrh.mul(wRock))
    .add(pbrCobble.nrh.mul(wCobble))
    .add(pbrForest.nrh.mul(wForest))
    .toVar('tSplatNrh');

  // Cliff stratification & crevice darkening.
  const tierH = fract(clamp(positionWorld.y.sub(0.002), 0, 10).mul(2.0));
  const creviceDark = float(1).sub(smoothstep(0.0, 0.24, tierH));
  const crestLight = smoothstep(0.76, 0.98, tierH);

  const colorNode = Fn((): Node<'vec3'> => {
    const hNorm = clamp(positionWorld.y.sub(uHRange.x).div(uHRange.y.sub(uHRange.x)), 0, 1);

    // Subtle macro meadow hue/value modulation (olive-sage lowland -> slightly warmer upland).
    const macro = ftdValueNoise(terP.div(36))
      .mul(0.45)
      .add(ftdValueNoise(terP.div(16).add(13.7)).mul(0.35))
      .add(ftdValueNoise(terP.div(7.5).add(41.3)).mul(0.2));
    const meadowTint = mix(uRampLow, uRampHigh, clamp(hNorm.mul(0.55).add(macro.mul(0.45)), 0, 1));
    const grassAlbedo = pbrGrass.albedo.mul(mix(vec3(1.0), meadowTint.mul(1.85), 0.38));

    const dirtAlbedo = pbrDirt.albedo;
    const rockAlbedo = pbrRockAlbedo.mul(mix(vec3(1.0), uCliffColor.mul(1.65), 0.25));
    // Wet shore / riverbed cobble darkens slightly as it approaches & submerges under water.
    const cobbleAlbedo = pbrCobble.albedo.mul(mix(1.05, 0.72, bankWet));
    const forestAlbedo = pbrForest.albedo;

    const col = grassAlbedo
      .mul(wGrass)
      .add(dirtAlbedo.mul(wDirt))
      .add(rockAlbedo.mul(wRock))
      .add(cobbleAlbedo.mul(wCobble))
      .add(forestAlbedo.mul(wForest))
      .toVar('tCol');

    // Subtle warm ore mineral fleck inside ore deposit beds.
    col.addAssign(uOreVeinColor.mul(smoothstep(0.72, 0.96, oreRaw).mul(0.07)));

    // Engineered steel/concrete anti-slip tread ribs along 1-cell ramps.
    const rampDeck = mix(vec3(0.24, 0.27, 0.3), vec3(0.38, 0.41, 0.44), ribMask);
    const rampCol = mix(rampDeck, vec3(0.16, 0.18, 0.21), rampCurb.mul(0.8));
    col.assign(mix(col, rampCol, rampW.mul(0.92)));

    // Cliff weathering: crevice shadow at tier foot + sunlit crest wear on upper lip.
    const cliffFactor = max(cliffW, crestBevel.mul(0.4));
    col.mulAssign(float(1).sub(creviceDark.mul(0.26).mul(cliffW)));
    col.assign(mix(col, vec3(0.46, 0.44, 0.4), crestLight.mul(0.22).mul(cliffW)));
    col.assign(mix(col, vec3(0.42, 0.4, 0.36), crestBevel.mul(0.24)));

    // Cliff-foot talus ambient darkening where plateau walls meet valley ground.
    col.mulAssign(float(1).sub(talusCrevice.mul(0.22)));
    col.mulAssign(
      float(1).sub(uSlopeDarken.mul(float(1).sub(ny)).mul(float(1).sub(cliffFactor).add(0.45))),
    );

    const dEdge = min(min(terP.x, terP.y), min(uMapSize.x.sub(terP.x), uMapSize.y.sub(terP.y)));
    col.mulAssign(mix(float(1).sub(uEdgeOcc), 1, smoothstep(0, uEdgeFade, dEdge)));

    return col;
  })();

  // Roughness from height-splatted NRH map: wet shore drops to glossy ~0.24; dry land stays matte 0.78..0.94.
  const splatRough = clamp(splatNrh.z, 0.18, 0.96);
  const rampRough = mix(0.68, 0.42, ribMask);
  const landRough = mix(splatRough, rampRough, rampW);
  const roughnessNode = mix(landRough, float(0.22), bankWet.mul(0.75).mul(float(1).sub(cliffW)));

  const normalNode = Fn(() => {
    const tangentOff = splatNrh.xy.mul(2.0).sub(1.0);
    // Planar tangent-space normal perturbation in world XZ (or wall-aligned on cliffs).
    const flatDetail = vec3(tangentOff.x, 0, tangentOff.y).mul(0.92);
    const wallTangent = normalize(
      vec3(vTerNormal.z.negate(), 0, vTerNormal.x).add(vec3(1e-4, 0, 0)),
    );
    const wallDetail = wallTangent
      .mul(tangentOff.x.mul(0.95))
      .add(vec3(0, tangentOff.y.mul(0.98), 0));
    const detailOff = mix(flatDetail, wallDetail, cliffW);

    // Plateau rim soft chamfer bevel: smoothly tilts normal outward toward cliff face!
    const bevelTarget = normalize(
      vec3(crestGradXZ.x.mul(0.62), float(0.78), crestGradXZ.y.mul(0.62)),
    );
    const beveledBase = normalize(mix(vTerNormal, bevelTarget, crestBevel.mul(0.58)));

    // Subtle rolling macro terrain swell on flat ground so wide meadows catch grazing light.
    const flatLandW = float(1).sub(cliffW).mul(float(1).sub(rampW)).mul(float(1).sub(waterBedMask));
    const macroBase = ftdValueNoise(terP.div(22.0))
      .mul(0.65)
      .add(ftdValueNoise(terP.div(11.0).add(31.7)).mul(0.35));
    const macroDx = ftdValueNoise(terP.add(vec2(1.5, 0)).div(22.0))
      .mul(0.65)
      .add(ftdValueNoise(terP.add(vec2(1.5, 0)).div(11.0).add(31.7)).mul(0.35))
      .sub(macroBase);
    const macroDz = ftdValueNoise(terP.add(vec2(0, 1.5)).div(22.0))
      .mul(0.65)
      .add(ftdValueNoise(terP.add(vec2(0, 1.5)).div(11.0).add(31.7)).mul(0.35))
      .sub(macroBase);
    const macroSwellOff = vec3(macroDx.mul(-0.34), 0, macroDz.mul(-0.34)).mul(flatLandW);

    const rampNormalDir = select(
      rampAlongX,
      vec3(ribWave.mul(0.2).mul(rampW), 0, 0),
      vec3(0, 0, ribWave.mul(0.2).mul(rampW)),
    );

    const worldPerturbed = beveledBase
      .add(detailOff)
      .add(macroSwellOff)
      .add(rampNormalDir)
      .normalize();
    return worldPerturbed.transformNormalByViewMatrix(cameraViewMatrix);
  })();

  const preFogOutput = (lit: Node<'vec4'>): Node<'vec4'> => {
    const fw = max(fwidth(terP).mul(1.6), vec2(0.03)).toVar();
    const col = vec3(lit.rgb).toVar();

    const tacLuma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    const softCol = mix(col, mix(vec3(tacLuma), vec3(0.42), 0.14), 0.08);
    col.assign(mix(col, softCol, clamp(uniforms.uTacticalBlend, 0, 1)));

    col.assign(ftdCoverApply(col, terP, params.cover));

    if (hasDeposit) {
      If(uniforms.depositHighlight.greaterThan(0.001), () => {
        const lod0 = float(0);
        const depCellCoord = floor(terP);
        const depIn = step(0, terP.x)
          .mul(step(terP.x, uMapSize.x))
          .mul(step(0, terP.y))
          .mul(step(terP.y, uMapSize.y));
        const depCell = step(
          0.5,
          depositTexNode.sample(depCellCoord.add(0.5).div(uMapSize)).level(lod0).r,
        ).mul(depIn);
        If(depCell.greaterThan(0.5), () => {
          const dcf = fract(terP);
          const depRim = buildSampledCellRim(depositTexNode, depCellCoord, dcf, fw, uMapSize);
          const fogR = params.fog.uFtdFogMap.node
            .sample(terP.div(params.fog.uFtdFogMapSize))
            .level(lod0).r;
          const exploredMask = smoothstep(0.25, 0.5, fogR);
          const depAlpha = max(0.16, depRim.mul(0.9))
            .mul(exploredMask)
            .mul(uniforms.depositHighlight);
          col.assign(mix(col, uDepositHighlightColor, depAlpha));
        });
      });
    }

    return vec4(col, lit.a);
  };

  const mat = new FtdStandardNodeMaterial({
    roughness: BASE_TERRAIN_ROUGHNESS,
    metalness: 0,
    colorNode,
    roughnessNode,
    normalNode,
    preFogOutput,
    cacheKeyTag: `terrain-pbr-v3:s${hasSurface ? 1 : 0}:g${hasGeoField ? 1 : 0}:rm${hasRampMap ? 1 : 0}:d${hasDeposit ? 1 : 0}:r${hasDirt ? 1 : 0}`,
  });

  const postSceneFog = Fn((): Node<'vec4'> => {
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
    const gridFogR = params.fog.uFtdFogMap.node
      .sample(terP.div(params.fog.uFtdFogMapSize))
      .level(float(0))
      .r.toVar('vPostFogR');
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

  applyFtdFog(mat, params.fog, postSceneFog);
  return { material: mat, uniforms };
}
