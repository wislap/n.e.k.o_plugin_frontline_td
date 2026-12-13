// Playfield themed terrain material: FtdStandardNodeMaterial with 4x-supersampled
// domain-warped biome splatting, 5-layer tileable PBR height-lerp blending
// (olive meadow, compacted soil/gravel, stratified slate cliff, wet riverbed
// cobble, shaded forest humus), plateau crest soft-bevel normals, cliff-foot
// talus, engineered ramp tread ribs, subtle tactical blend, and holographic
// survey grids. Out-of-bounds geological outskirts use their own dedicated
// material graph in `outskirts-shading.ts` (zero shared DataArrayTexture taps).
import * as THREE from 'three';
import {
  abs,
  cameraViewMatrix,
  clamp,
  dFdx,
  dFdy,
  dot,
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
  positionLocal,
  positionWorld,
  property,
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
import { getAovMode } from '../../../render/lookdev/aov-debug';
import {
  applyFtdFog,
  evalTerrainFlattenFactor,
  evalTerrainFlattenTargetY,
  FtdStandardNodeMaterial,
  ftdValueNoise,
  sampleFogExpBlended,
  sampleFogMap,
  type FogUniforms,
  type FtdStandardNodeMaterialParameters,
} from '../../../render/shaders';
import type { RenderVisual } from '../../../render/theme/index';
import { type TerrainPbrArrays, TERRAIN_LAYER } from './terrain-pbr-atlas';
import { buildTerrainOverlayPass } from './terrain-overlays';

export const HEIGHT_RAMP_LEVELS = 3;
export const BASE_TERRAIN_ROUGHNESS = 0.88;

export interface ThemedTerrainParams {
  readonly atlas: TerrainPbrArrays;
  heightMin: number;
  heightMax: number;
  mapWidth: number;
  mapHeight: number;
  fog: FogUniforms;
  // Shared logistics service-coverage uniforms.
  cover?: CoverUniforms | undefined;
  // 4x-supersampled warped RGBA biome texture (R=ore, G=waterDepth, B=rock, A=forest).
  surfaceMap?: THREE.DataTexture | undefined;
  // 4x-supersampled geometric crest/talus SDF (R=gradX, G=crestBevel, B=talus, A=gradZ).
  geoFieldMap?: THREE.DataTexture | undefined;
  // 2x-cell pre-baked static macro fields (R=meadowMacro, G=macroDirt, B=swellDx, A=swellDz).
  macroFieldMap?: THREE.DataTexture | undefined;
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

export const terEdgeDist = Fn(([p, size]: [Node<'vec2'>, Node<'vec2'>]): Node<'float'> => {
  const a = min(p, vec2(0));
  const b = max(p.sub(size), vec2(0));
  return length(a.add(b));
});

/**
 * Shared terrain `FtdStandardNodeMaterial` constructor entry used by both the
 * playfield splat material and the dedicated geological outskirts material.
 */
export function instantiateTerrainStandardMaterial(
  params: FtdStandardNodeMaterialParameters,
): FtdStandardNodeMaterial {
  return new FtdStandardNodeMaterial(params);
}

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
  const hasMacroField = params.macroFieldMap !== undefined;
  const hasRampMap = params.rampMap !== undefined;
  const hasDeposit = params.depositMap !== undefined;
  const hasCover = params.cover !== undefined;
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

  const makeFlatTexNode = (tex: THREE.Texture | undefined): TextureNode | null => {
    if (tex === undefined) return null;
    const node = texture(tex);
    node.updateMatrix = false;
    return node;
  };
  const surfaceTexNode = makeFlatTexNode(params.surfaceMap);
  const geoFieldTexNode = makeFlatTexNode(params.geoFieldMap);
  const macroFieldTexNode = makeFlatTexNode(params.macroFieldMap);
  const rampTexNode = makeFlatTexNode(params.rampMap);
  const depositTexNode = makeFlatTexNode(params.depositMap);

  const { albedoArray, nrhArray } = params.atlas;
  const albedoArrNode = texture(albedoArray);
  albedoArrNode.updateMatrix = false;
  const nrhArrNode = texture(nrhArray);
  nrhArrNode.updateMatrix = false;

  const terP = positionWorld.xz;
  const vTerNormal = normalLocal
    .transformDirection(modelWorldMatrix)
    .toVarying('vTerNormal')
    .normalize();
  const dOutSurf = hasSurface ? terEdgeDist(terP, uMapSize) : float(0);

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

  // Biome, macro field & crest/talus SDF sampling in uniform control flow.
  const surfUv = terP.div(uMapSize);
  const surf =
    surfaceTexNode !== null ? surfaceTexNode.sample(surfUv).level(float(0)).toVar('tSurf') : null;
  const geoField =
    geoFieldTexNode !== null
      ? geoFieldTexNode.sample(surfUv).level(float(0)).toVar('tGeoField')
      : null;
  const macroSample =
    macroFieldTexNode !== null
      ? macroFieldTexNode.sample(surfUv).level(float(0)).toVar('tMacroField')
      : null;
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

  // Fine high-frequency organic edge detail so 4x biome edges keep pebble/moss crispness.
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

  // Guard ore-bed high-frequency grit & FoW lookup so non-ore cells (~97% of map) pay zero cost.
  const orePack =
    surf !== null
      ? Fn((): Node<'vec3'> => {
          const out = vec3(0, 0, 0).toVar('tOrePack');
          If(surf.r.greaterThan(0.004), () => {
            const grit = ftdValueNoise(terP.mul(3.1).add(17.9))
              .sub(0.5)
              .mul(0.18)
              .add(ftdValueNoise(terP.mul(7.4).add(63.4)).sub(0.5).mul(0.1));
            const fogExp = smoothstep(0.32, 0.56, sampleFogExpBlended(terP, params.fog));
            const raw = surf.r.mul(inBoundsSoft).mul(fogExp);
            const apron = smoothstep(0.24, 0.68, raw.add(grit)).mul(inBoundsSoft);
            const weight = smoothstep(0.58, 0.92, raw.add(grit.mul(0.5))).mul(inBoundsSoft);
            out.assign(vec3(raw, apron, weight));
          });
          return out;
        })().toVar('tOreEvaluated')
      : vec3(0, 0, 0);
  const oreRaw = orePack.x;
  const oreApron = orePack.y;
  const oreW = orePack.z;
  const anySurface = hasSurface ? max(max(bankWet, oreApron), max(forestW, rockW)) : float(0);

  // Slope, ramp, plateau crest bevel & cliff-foot talus.
  const ny = clamp(vTerNormal.y, 0, 1);
  const dryMask = float(1).sub(max(waterBedMask, bankWet.mul(0.75)));
  const rampCellMask =
    rampTexNode !== null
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

  // Macro dirt patches (lowlands, worn trails, ore apron, cliff talus, plateau crest exposure).
  const macroDirtNoise =
    macroSample !== null
      ? macroSample.g
      : smoothstep(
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

  // Private fragment properties populated once by `splatNrh` and shared with `colorNode`.
  // Two WGSL/TSL pitfalls require this exact structure:
  // 1. Mipmapped `DataArrayTexture` cannot use implicit `.sample()` inside `If(weight > 0)`
  //    in WGSL (`textureSample` requires uniform control flow), and inline `.grad(dFdx(uv), ...)`
  //    inside `If` is still sunk into the branch by TSL — `dFdx`/`dFdy` MUST be pinned to
  //    `.toVar()` locals before any `If`, then passed to `.grad(dx, dy)`.
  // 2. Lazy `.toVar()` declarations first assigned inside an `If` scope inside `if {}` in WGSL,
  //    and `ftdNormalPre` evaluates `normalNode`/`roughnessNode` without `colorNode`. Declaring
  //    `property('float', ...)` populated by `splatNrh` (and anchored in `colorNode`) keeps both
  //    passes valid and single-evaluated.
  const twGrass = property('float', 'twGrass');
  const twDirt = property('float', 'twDirt');
  const twRock = property('float', 'twRock');
  const twCobble = property('float', 'twCobble');
  const twForest = property('float', 'twForest');

  // Conditional 5-way Height-Lerp NRH Splatting: explicit uniform-control-flow UV gradients
  // let us skip inactive PBR array layers (cutting typical single-biome pixels from 11 NRH
  // taps down to 2 NRH taps with zero mathematical change).
  const splatNrh = Fn((): Node<'vec4'> => {
    const nDxA = vec2(0).toVar('tNrhDxA');
    nDxA.assign(dFdx(uvPrimary));
    const nDyA = vec2(0).toVar('tNrhDyA');
    nDyA.assign(dFdy(uvPrimary));
    const nDxB = vec2(0).toVar('tNrhDxB');
    nDxB.assign(dFdx(uvRotated));
    const nDyB = vec2(0).toVar('tNrhDyB');
    nDyB.assign(dFdy(uvRotated));
    const nCliffDx = vec2(0).toVar('tNrhCliffDx');
    nCliffDx.assign(dFdx(cliffProjUV));
    const nCliffDy = vec2(0).toVar('tNrhCliffDy');
    nCliffDy.assign(dFdy(cliffProjUV));

    const sampleNrhScaled = (layerIdx: number, scale: number): Node<'vec4'> => {
      const layerNode = float(layerIdx);
      const s = float(scale);
      const tapA = nrhArrNode
        .sample(uvPrimary.mul(s))
        .depth(layerNode)
        .grad(nDxA.mul(s), nDyA.mul(s));
      const tapB = nrhArrNode
        .sample(uvRotated.mul(s))
        .depth(layerNode)
        .grad(nDxB.mul(s), nDyB.mul(s));
      return mix(tapA, tapB, antiTileMix);
    };

    const neutralNrh = vec4(0.5, 0.5, BASE_TERRAIN_ROUGHNESS, 0.0);
    const nGrass = neutralNrh.toVar('tNrh0');
    const nDirt = neutralNrh.toVar('tNrh1');
    const nRock = neutralNrh.toVar('tNrh2');
    const nCobble = neutralNrh.toVar('tNrh3');
    const nForest = neutralNrh.toVar('tNrh4');

    If(grassLayerW.greaterThan(0.005), () => {
      nGrass.assign(sampleNrhScaled(TERRAIN_LAYER.GRASS, 1.0));
    });
    If(dirtW.greaterThan(0.005), () => {
      nDirt.assign(sampleNrhScaled(TERRAIN_LAYER.DIRT, 1.15));
    });
    If(rockLayerW.greaterThan(0.005), () => {
      const flatRock = sampleNrhScaled(TERRAIN_LAYER.ROCK, 0.85).toVar('tRockFlatNrh');
      If(cliffW.greaterThan(0.005), () => {
        const wallRock = nrhArrNode
          .sample(cliffProjUV)
          .depth(float(TERRAIN_LAYER.ROCK))
          .grad(nCliffDx, nCliffDy);
        flatRock.assign(mix(flatRock, wallRock, cliffW));
      });
      nRock.assign(flatRock);
    });
    If(cobbleW.greaterThan(0.005), () => {
      nCobble.assign(sampleNrhScaled(TERRAIN_LAYER.COBBLE, 1.2));
    });
    If(forestLayerW.greaterThan(0.005), () => {
      nForest.assign(sampleNrhScaled(TERRAIN_LAYER.FOREST, 0.95));
    });

    const hScale = float(0.44);
    const sGrass = grassLayerW.add(nGrass.a.mul(hScale)).mul(step(0.005, grassLayerW));
    const sDirt = dirtW.add(nDirt.a.mul(hScale)).mul(step(0.005, dirtW));
    const sRock = rockLayerW.add(nRock.a.mul(hScale)).mul(step(0.005, rockLayerW));
    const sCobble = cobbleW.add(nCobble.a.mul(hScale)).mul(step(0.005, cobbleW));
    const sForest = forestLayerW.add(nForest.a.mul(hScale)).mul(step(0.005, forestLayerW));

    const maxS = max(sGrass, max(sDirt, max(sRock, max(sCobble, sForest)))).sub(0.11);
    const bGrassRaw = max(sGrass.sub(maxS), 0.0).mul(step(0.005, grassLayerW));
    const bDirtRaw = max(sDirt.sub(maxS), 0.0).mul(step(0.005, dirtW));
    const bRockRaw = max(sRock.sub(maxS), 0.0).mul(step(0.005, rockLayerW));
    const bCobbleRaw = max(sCobble.sub(maxS), 0.0).mul(step(0.005, cobbleW));
    const bForestRaw = max(sForest.sub(maxS), 0.0).mul(step(0.005, forestLayerW));

    const bSum = max(bGrassRaw.add(bDirtRaw).add(bRockRaw).add(bCobbleRaw).add(bForestRaw), 1e-4);
    twGrass.assign(bGrassRaw.div(bSum));
    twDirt.assign(bDirtRaw.div(bSum));
    twRock.assign(bRockRaw.div(bSum));
    twCobble.assign(bCobbleRaw.div(bSum));
    twForest.assign(bForestRaw.div(bSum));

    return nGrass
      .mul(twGrass)
      .add(nDirt.mul(twDirt))
      .add(nRock.mul(twRock))
      .add(nCobble.mul(twCobble))
      .add(nForest.mul(twForest));
  })().toVar('tSplatNrh');

  // Cliff stratification & crevice darkening.
  const tierH = fract(clamp(positionWorld.y.sub(0.002), 0, 10).mul(2.0));
  const creviceDark = float(1).sub(smoothstep(0.0, 0.24, tierH));
  const crestLight = smoothstep(0.76, 0.98, tierH);

  const colorNode = Fn((): Node<'vec3'> => {
    // Anchor evaluation of `splatNrh` before reading `twGrass..twForest` weights.
    const nrhAnchor = splatNrh.w.mul(0.0);
    const cDxA = vec2(0).toVar('tAlbDxA');
    cDxA.assign(dFdx(uvPrimary));
    const cDyA = vec2(0).toVar('tAlbDyA');
    cDyA.assign(dFdy(uvPrimary));
    const cDxB = vec2(0).toVar('tAlbDxB');
    cDxB.assign(dFdx(uvRotated));
    const cDyB = vec2(0).toVar('tAlbDyB');
    cDyB.assign(dFdy(uvRotated));
    const cCliffDx = vec2(0).toVar('tAlbCliffDx');
    cCliffDx.assign(dFdx(cliffProjUV));
    const cCliffDy = vec2(0).toVar('tAlbCliffDy');
    cCliffDy.assign(dFdy(cliffProjUV));

    const sampleAlbedoScaled = (layerIdx: number, scale: number): Node<'vec3'> => {
      const layerNode = float(layerIdx);
      const s = float(scale);
      const albA = albedoArrNode
        .sample(uvPrimary.mul(s))
        .depth(layerNode)
        .grad(cDxA.mul(s), cDyA.mul(s)).rgb;
      const albB = albedoArrNode
        .sample(uvRotated.mul(s))
        .depth(layerNode)
        .grad(cDxB.mul(s), cDyB.mul(s)).rgb;
      return mix(albA, albB, antiTileMix);
    };

    const hNorm = clamp(positionWorld.y.sub(uHRange.x).div(uHRange.y.sub(uHRange.x)), 0, 1);

    // Subtle macro meadow hue/value modulation (olive-sage lowland -> slightly warmer upland).
    const macro =
      macroSample !== null
        ? macroSample.r
        : ftdValueNoise(terP.div(36))
            .mul(0.45)
            .add(ftdValueNoise(terP.div(16).add(13.7)).mul(0.35))
            .add(ftdValueNoise(terP.div(7.5).add(41.3)).mul(0.2));
    const meadowTint = mix(uRampLow, uRampHigh, clamp(hNorm.mul(0.55).add(macro.mul(0.45)), 0, 1));

    const col = vec3(nrhAnchor).toVar('tCol');
    If(twGrass.greaterThan(0.001), () => {
      const grassAlb = sampleAlbedoScaled(TERRAIN_LAYER.GRASS, 1.0).mul(
        mix(vec3(1.0), meadowTint.mul(1.85), 0.38),
      );
      col.addAssign(grassAlb.mul(twGrass));
    });
    If(twDirt.greaterThan(0.001), () => {
      col.addAssign(sampleAlbedoScaled(TERRAIN_LAYER.DIRT, 1.15).mul(twDirt));
    });
    If(twRock.greaterThan(0.001), () => {
      const rockAlb = sampleAlbedoScaled(TERRAIN_LAYER.ROCK, 0.85).toVar('tRockAlb');
      If(cliffW.greaterThan(0.005), () => {
        const wallAlb = albedoArrNode
          .sample(cliffProjUV)
          .depth(float(TERRAIN_LAYER.ROCK))
          .grad(cCliffDx, cCliffDy).rgb;
        rockAlb.assign(mix(rockAlb, wallAlb, cliffW));
      });
      col.addAssign(rockAlb.mul(mix(vec3(1.0), uCliffColor.mul(1.65), 0.25)).mul(twRock));
    });
    If(twCobble.greaterThan(0.001), () => {
      // Wet shore / riverbed cobble darkens slightly as it approaches & submerges under water.
      const cobbleAlb = sampleAlbedoScaled(TERRAIN_LAYER.COBBLE, 1.2).mul(mix(1.05, 0.72, bankWet));
      col.addAssign(cobbleAlb.mul(twCobble));
    });
    If(twForest.greaterThan(0.001), () => {
      col.addAssign(sampleAlbedoScaled(TERRAIN_LAYER.FOREST, 0.95).mul(twForest));
    });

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
    const edgeOccAmt = mix(float(1).sub(uEdgeOcc), 1, smoothstep(0, uEdgeFade, dEdge));
    col.mulAssign(mix(edgeOccAmt, float(1.0), waterBedMask));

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
    let macroDx: Node<'float'>;
    let macroDz: Node<'float'>;
    if (macroSample !== null) {
      macroDx = macroSample.b.sub(0.5).mul(0.5);
      macroDz = macroSample.a.sub(0.5).mul(0.5);
    } else {
      const macroBase = ftdValueNoise(terP.div(22.0))
        .mul(0.65)
        .add(ftdValueNoise(terP.div(11.0).add(31.7)).mul(0.35));
      macroDx = ftdValueNoise(terP.add(vec2(1.5, 0)).div(22.0))
        .mul(0.65)
        .add(ftdValueNoise(terP.add(vec2(1.5, 0)).div(11.0).add(31.7)).mul(0.35))
        .sub(macroBase);
      macroDz = ftdValueNoise(terP.add(vec2(0, 1.5)).div(22.0))
        .mul(0.65)
        .add(ftdValueNoise(terP.add(vec2(0, 1.5)).div(11.0).add(31.7)).mul(0.35))
        .sub(macroBase);
    }
    const macroSwellOff = vec3(macroDx.mul(-0.34), 0, macroDz.mul(-0.34)).mul(flatLandW);

    const rampNormalDir = select(
      rampAlongX,
      vec3(ribWave.mul(0.2).mul(rampW), 0, 0),
      vec3(0, 0, ribWave.mul(0.2).mul(rampW)),
    );

    const inBoundsWorldNRaw = beveledBase
      .add(detailOff)
      .add(macroSwellOff)
      .add(rampNormalDir)
      .normalize();
    // Preserve smooth 3D macro relief while dampening unexplored micro-detail normal noise
    // toward beveledBase in spectate view and flattening normals cleanly to +Y in 2D tactical.
    const flatTargetN = normalize(
      mix(beveledBase, vec3(0, 1, 0), smoothstep(0.0, 0.72, params.fog.uFtdFogBlend)),
    );
    const normalFlattenW = smoothstep(0.46, 0.16, sampleFogExpBlended(terP, params.fog));
    const inBoundsWorldN =
      getAovMode() === 'beauty'
        ? normalize(mix(inBoundsWorldNRaw, flatTargetN, normalFlattenW))
        : inBoundsWorldNRaw;
    return inBoundsWorldN.transformNormalByViewMatrix(cameraViewMatrix);
  })();

  const preFogOutput = (lit: Node<'vec4'>): Node<'vec4'> => {
    const fw = depositTexNode !== null ? max(fwidth(terP).mul(1.6), vec2(0.03)).toVar() : null;
    const col = vec3(lit.rgb).toVar();

    const tacLuma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    const softCol = mix(col, mix(vec3(tacLuma), vec3(0.42), 0.14), 0.08);
    col.assign(mix(col, softCol, clamp(uniforms.uTacticalBlend, 0, 1)));

    if (params.cover !== undefined) {
      col.assign(ftdCoverApply(col, terP, params.cover));
    }

    if (depositTexNode !== null && fw !== null) {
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
          const fogR = sampleFogMap(terP, params.fog).r;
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

  // Flatten interior terrain cleanly when blending into 2D tactical view (3D preserves macro relief).
  const flattenPositionNode =
    getAovMode() === 'beauty'
      ? Fn(() => {
          const flattenW = evalTerrainFlattenFactor(positionLocal.xz, params.fog, positionLocal.y);
          const targetY = evalTerrainFlattenTargetY(positionLocal.xz, positionLocal.y, params.fog);
          return vec3(positionLocal.x, mix(positionLocal.y, targetY, flattenW), positionLocal.z);
        })()
      : null;

  const mat = instantiateTerrainStandardMaterial({
    roughness: BASE_TERRAIN_ROUGHNESS,
    metalness: 0,
    colorNode,
    roughnessNode,
    normalNode,
    positionNode: flattenPositionNode,
    preFogOutput,
    cacheKeyTag: `terrain-playfield-v7:s${hasSurface ? 1 : 0}:g${hasGeoField ? 1 : 0}:m${hasMacroField ? 1 : 0}:rm${hasRampMap ? 1 : 0}:d${hasDeposit ? 1 : 0}:c${hasCover ? 1 : 0}:r${hasDirt ? 1 : 0}`,
  });

  const postSceneFog = buildTerrainOverlayPass({
    terP,
    vTerNormal,
    uMapSize,
    fog: params.fog,
    uniforms,
  });

  applyFtdFog(mat, params.fog, postSceneFog, { surfaceGraphics: true });
  return { material: mat, uniforms };
}
