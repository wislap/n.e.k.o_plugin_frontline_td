// Themed terrain material: FtdStandardNodeMaterial with triplanar micro-detail
// grain, cliff stratification and crest weathering, engineered ramp tread ribs,
// animated water capillary wave normals + sky reflection, subtle tactical blend,
// and a cursor-centered radial holographic survey grid.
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
  getTerrainMicroDetailTexture,
  sampleTriplanarMicroDetail,
} from '../../../render/micro-detail-atlas';
import {
  applyFtdFog,
  FtdStandardNodeMaterial,
  ftdValueNoise,
  type FogUniforms,
} from '../../../render/shaders';
import type { RenderVisual } from '../../../render/theme/index';

export const HEIGHT_RAMP_LEVELS = 3;
const BASE_TERRAIN_ROUGHNESS = 0.95;

const EMPTY_SURFACE_TEX = (() => {
  const tex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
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
  // Retained for caller compatibility; horizon Rayleigh haze is applied post-lighting by applyFtdFog.
  hazeFade?: { color: string; start: number; end: number } | undefined;
  // Fog-of-war uniforms (shared object; mixed after scene fog in
  // Linear working space).
  fog: FogUniforms;
  // Shared logistics service-coverage uniforms.
  cover: CoverUniforms;
  // Static RGBA surface classification texture (R=ore, G=water, B=rock, A=forest).
  surfaceMap?: THREE.DataTexture | undefined;
  // Dynamic RedFormat deposit mask uploaded when placing requiresDeposit structures.
  depositMap?: THREE.DataTexture | undefined;
}

// Shared mutable uniforms (mutated per frame by TerrainMesh):
// uTime drives water capillary wave normals; uTacticalBlend softens top-down
// readability subtly; uTacticalGridOpacity controls overhead survey lines;
// uCursorGridOrigin/uCursorGridStrength drive the radial holographic build grid.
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
  // Explicit `.level(float(0))` emits `textureSampleLevel` (lossless since surface/deposit
  // DataTextures disable mipmaps) so callers can early-out in non-uniform branches.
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
  const hasDeposit = params.depositMap !== undefined;
  const hasDirt = t.dirt !== undefined;

  const uRampLow = uniform(new THREE.Color(t.rampLow));
  const uRampHigh = uniform(new THREE.Color(t.rampHigh));
  const uCliffColor = uniform(new THREE.Color(t.cliffColor));
  const uCliffStart = uniform(t.cliffStart);
  const uCliffEnd = uniform(t.cliffEnd);
  const uDirtColor = uniform(new THREE.Color(t.dirt ?? '#000000'));
  const uSlopeDarken = uniform(t.slopeDarken);
  const uEdgeOcc = uniform(t.edgeOcc);
  const uEdgeFade = uniform(t.edgeFadeDist);
  const uHRange = uniform(
    new THREE.Vector2(params.heightMin, Math.max(params.heightMax, params.heightMin + 1e-3)),
  );
  const uMapSize = uniform(new THREE.Vector2(params.mapWidth, params.mapHeight));
  const uOreApronColor = uniform(new THREE.Color('#7b7966'));
  const uOreBedColor = uniform(new THREE.Color('#585548'));
  const uOreVeinColor = uniform(new THREE.Color('#b87828'));
  const uForestColor = uniform(new THREE.Color('#2c5628'));
  const uWaterBankColor = uniform(new THREE.Color('#4d4a3c'));
  const uShallowWaterColor = uniform(new THREE.Color('#2a6f88'));
  const uDeepWaterColor = uniform(new THREE.Color('#133954'));
  const uRockColor = uniform(new THREE.Color('#6c7278'));
  const uDepositHighlightColor = uniform(new THREE.Color(theme.markers.accent));

  const surfaceTexNode = texture(params.surfaceMap ?? EMPTY_SURFACE_TEX);
  const depositTexNode = texture(params.depositMap ?? EMPTY_DEPOSIT_TEX);
  const microTexNode = texture(getTerrainMicroDetailTexture());

  const terP = positionWorld.xz;
  const vTerNormal = normalLocal
    .transformDirection(modelWorldMatrix)
    .toVarying('vTerNormal')
    .normalize();

  // Sample triplanar micro-detail and dual water wave normals in uniform control flow.
  const micro = sampleTriplanarMicroDetail(microTexNode, positionWorld, vTerNormal, 0.48);
  const wUv1 = terP
    .mul(0.72)
    .add(uniforms.uTime.mul(vec2(0.08, 0.05)))
    .toVar('vTerWuv1');
  const wUv2 = terP
    .mul(1.18)
    .add(uniforms.uTime.mul(vec2(-0.06, 0.07)))
    .toVar('vTerWuv2');
  const wS1 = microTexNode.sample(wUv1).xy.mul(2).sub(1).toVar('vTerWs1');
  const wS2 = microTexNode.sample(wUv2).xy.mul(2).sub(1).toVar('vTerWs2');
  const waterWaveOff = vec3(wS1.x.add(wS2.x).mul(0.11), 0, wS1.y.add(wS2.y).mul(0.11));

  // Biome surface weights shared across colorNode, roughnessNode, normalNode, and preFogOutput.
  const surf = hasSurface ? surfaceTexNode.sample(terP.div(uMapSize)) : null;
  const dOutSurf = hasSurface ? terEdgeDist(terP, uMapSize) : float(0);
  const inBoundsSoft = hasSurface ? float(1).sub(smoothstep(0, 0.55, dOutSurf)) : float(0);
  const waterBounds = hasSurface ? float(1).sub(smoothstep(-0.1, 0.2, dOutSurf)) : float(0);
  const inBounds = step(0, terP.x)
    .mul(step(terP.x, uMapSize.x))
    .mul(step(0, terP.y))
    .mul(step(terP.y, uMapSize.y));
  const surfJitter = hasSurface
    ? ftdValueNoise(terP.mul(1.35).add(23.1)).sub(0.5).mul(0.22)
    : float(0);
  const forestW =
    surf !== null ? smoothstep(0.18, 0.72, surf.a.add(surfJitter)).mul(inBoundsSoft) : float(0);
  const waterRaw = surf !== null ? surf.g.mul(waterBounds) : float(0);
  const bankWet = hasSurface ? smoothstep(0.08, 0.3, waterRaw.add(surfJitter.mul(0.5))) : float(0);
  const waterW = hasSurface ? smoothstep(0.24, 0.46, waterRaw.add(surfJitter.mul(0.45))) : float(0);
  const deepT = hasSurface ? smoothstep(0.58, 0.86, waterRaw) : float(0);
  const rockW =
    surf !== null ? smoothstep(0.2, 0.66, surf.b.add(surfJitter)).mul(inBoundsSoft) : float(0);
  const oreGrit = hasSurface
    ? ftdValueNoise(terP.mul(3.1).add(17.9))
        .sub(0.5)
        .mul(0.2)
        .add(ftdValueNoise(terP.mul(7.4).add(63.4)).sub(0.5).mul(0.12))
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
    ? smoothstep(0.3, 0.72, oreRaw.add(oreGrit)).mul(inBoundsSoft)
    : float(0);
  const oreW = hasSurface
    ? smoothstep(0.62, 0.94, oreRaw.add(oreGrit.mul(0.6))).mul(inBoundsSoft)
    : float(0);
  const anySurface = hasSurface ? max(max(waterW, oreApron), max(forestW, rockW)) : float(0);

  // Terrain slope classification: cliffs (ny < 0.78) and dry 1-cell ramps (ny in [0.78, 0.94]).
  const ny = clamp(vTerNormal.y, 0, 1);
  const cliffW = float(1).sub(smoothstep(uCliffStart, uCliffEnd, ny));
  const dryMask = float(1).sub(max(waterW, bankWet.mul(0.8)));
  const rampBand = smoothstep(0.76, 0.82, ny).mul(float(1).sub(smoothstep(0.92, 0.96, ny)));
  const rampW = rampBand.mul(dryMask).mul(inBounds);
  const rampAlongX = abs(vTerNormal.x).greaterThan(abs(vTerNormal.z));
  const rampAxisCoord = select(rampAlongX, terP.x, terP.y);
  const rampCrossCoord = select(rampAlongX, terP.y, terP.x);
  const ribPhase = fract(rampAxisCoord.mul(5.0));
  const ribMask = smoothstep(0.22, 0.36, ribPhase).mul(
    float(1).sub(smoothstep(0.64, 0.78, ribPhase)),
  );
  const ribWave = sin(ribPhase.mul(Math.PI * 2));
  const rampCurb = smoothstep(0.41, 0.47, abs(fract(rampCrossCoord).sub(0.5)));

  // Cliff stratification + per-tier crest weathering & base crevice darkening.
  const strataY = sin(positionWorld.y.mul(18.0).add(micro.strata.mul(3.4)))
    .mul(0.5)
    .add(0.5);
  const cliffBand = mix(micro.strata, strataY, 0.55);
  const tierH = fract(clamp(positionWorld.y.sub(0.002), 0, 10).mul(2.0));
  const creviceDark = float(1).sub(smoothstep(0.0, 0.22, tierH));
  const crestLight = smoothstep(0.78, 0.98, tierH);

  const colorNode = Fn((): Node<'vec3'> => {
    const hNorm = clamp(positionWorld.y.sub(uHRange.x).div(uHRange.y.sub(uHRange.x)), 0, 1);
    const col = vec3(mix(uRampLow, uRampHigh, hNorm)).toVar();
    // Macro variation: continuous multi-octave value noise at ~4-35 cell scales.
    const macro = ftdValueNoise(terP.div(34))
      .mul(0.4)
      .add(ftdValueNoise(terP.div(17).add(13.7)).mul(0.3))
      .add(ftdValueNoise(terP.div(8.5).add(41.3)).mul(0.2))
      .add(ftdValueNoise(terP.div(4.2).add(71.9)).mul(0.1));
    col.mulAssign(float(1).add(macro.sub(0.5).mul(0.16)));
    col.assign(mix(col, mix(uRampLow, uRampHigh, macro), 0.16));

    if (hasSurface) {
      if (hasDirt) {
        const dirtM = smoothstep(0.62, 0.78, ftdValueNoise(terP.div(11).add(91.3)))
          .mul(float(0.75).add(ftdValueNoise(terP.div(3).add(17.7)).mul(0.5)))
          .mul(float(1).sub(anySurface));
        col.assign(mix(col, uDirtColor, dirtM.mul(0.22)));
      }
      const forestCol = uForestColor.mul(
        float(0.86).add(ftdValueNoise(terP.mul(0.85).add(5.7)).mul(0.24)),
      );
      col.assign(mix(col, forestCol, forestW));
      col.assign(mix(col, uWaterBankColor, bankWet.mul(float(1).sub(waterW)).mul(0.78)));
      const shallowCol = uShallowWaterColor.mul(
        float(0.9).add(ftdValueNoise(terP.mul(3.6).add(7.1)).mul(0.2)),
      );
      const deepCol = uDeepWaterColor.mul(
        float(0.92).add(ftdValueNoise(terP.mul(1.4).add(31.4)).mul(0.16)),
      );
      col.assign(mix(col, mix(shallowCol, deepCol, deepT), waterW));
      const rockCol = uRockColor.mul(
        float(0.8).add(ftdValueNoise(terP.mul(2.8).add(41)).mul(0.36)),
      );
      col.assign(mix(col, rockCol, rockW));
      const fineGrit = float(0.9).add(ftdValueNoise(terP.mul(9.5).add(19.3)).mul(0.2));
      const screeOuter = uOreApronColor.mul(fineGrit);
      col.assign(mix(col, screeOuter, oreApron.mul(0.4)));
      const screeCore = uOreBedColor
        .mul(float(0.88).add(ftdValueNoise(terP.mul(11).add(37.2)).mul(0.22)))
        .add(uOreVeinColor.mul(smoothstep(0.78, 0.98, oreRaw).mul(0.05)));
      col.assign(mix(col, screeCore, oreW.mul(0.46)));
    } else if (hasDirt) {
      const dirtM = smoothstep(0.62, 0.78, ftdValueNoise(terP.div(11).add(91.3))).mul(
        float(0.75).add(ftdValueNoise(terP.div(3).add(17.7)).mul(0.5)),
      );
      col.assign(mix(col, uDirtColor, dirtM.mul(0.22)));
    }

    // Engineered stone/steel anti-slip tread ribs along 1-cell ramps.
    const rampDeck = mix(vec3(0.32, 0.35, 0.38), vec3(0.48, 0.52, 0.56), ribMask);
    const rampCol = mix(rampDeck, vec3(0.22, 0.25, 0.28), rampCurb.mul(0.75));
    col.assign(mix(col, rampCol, rampW.mul(0.88)));

    // Stratified cliff faces with sunlit crest weathering & base crevice darkening.
    const cliffBase = uCliffColor
      .mul(float(0.82).add(cliffBand.mul(0.32)))
      .mul(float(1).sub(creviceDark.mul(0.28)));
    const cliffCol = mix(cliffBase, vec3(0.64, 0.6, 0.54), crestLight.mul(0.26));
    col.assign(mix(col, cliffCol, cliffW));

    col.mulAssign(float(1).sub(uSlopeDarken.mul(float(1).sub(ny))));
    const dEdge = min(min(terP.x, terP.y), min(uMapSize.x.sub(terP.x), uMapSize.y.sub(terP.y)));
    col.mulAssign(mix(float(1).sub(uEdgeOcc), 1, smoothstep(0, uEdgeFade, dEdge)));

    return col;
  })();

  const baseLandRough = clamp(float(0.855).add(micro.roughnessDelta.mul(0.15)), 0.78, 0.93);
  const rampRough = mix(0.72, 0.48, ribMask);
  const landAndRampRough = mix(baseLandRough, rampRough, rampW);
  const wetRough = hasSurface ? mix(landAndRampRough, 0.32, bankWet.mul(0.85)) : landAndRampRough;
  const roughnessNode = hasSurface ? mix(wetRough, 0.07, waterW) : wetRough;

  const normalNode = Fn(() => {
    const landGrainScale = mix(float(0.28), float(0.72), cliffW).mul(float(1).sub(waterW));
    const flatLandW = float(1).sub(cliffW).mul(float(1).sub(rampW)).mul(float(1).sub(waterW));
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
    const macroSwellOff = vec3(macroDx.mul(-0.42), 0, macroDz.mul(-0.42)).mul(flatLandW);
    const strataNormalOff = vec3(0, strataY.sub(0.5).mul(0.24).mul(cliffW), 0);
    const rampNormalDir = select(
      rampAlongX,
      vec3(ribWave.mul(0.18).mul(rampW), 0, 0),
      vec3(0, 0, ribWave.mul(0.18).mul(rampW)),
    );
    const worldPerturbed = vTerNormal
      .add(micro.normalOffset.mul(landGrainScale))
      .add(macroSwellOff)
      .add(strataNormalOff)
      .add(rampNormalDir)
      .add(waterWaveOff.mul(waterW))
      .normalize();
    return worldPerturbed.transformNormalByViewMatrix(cameraViewMatrix);
  })();

  // Pre-scene.fog post-lighting transforms (equivalent to #include <opaque_fragment>).
  const preFogOutput = (lit: Node<'vec4'>): Node<'vec4'> => {
    // Materialize via `.toVar()` outside all branches so WGSL emits `fwidth()` in
    // uniform control flow once instead of sinking it into conditional blocks.
    const fw = max(fwidth(terP).mul(1.6), vec2(0.03)).toVar();
    const col = vec3(lit.rgb).toVar();

    // Subtle <= 8% top-down contrast/saturation soften without darkening terrain.
    const tacLuma = dot(col, vec3(0.2126, 0.7152, 0.0722));
    const softCol = mix(col, mix(vec3(tacLuma), vec3(0.45), 0.14), 0.08);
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
    cacheKeyTag: `terrain:s${hasSurface ? 1 : 0}:d${hasDeposit ? 1 : 0}:r${hasDirt ? 1 : 0}`,
  });

  // Post-scene.fog, pre-ftdFogApply overlays (equivalent to #include <fog_fragment>).
  const postSceneFog = Fn((): Node<'vec4'> => {
    // Materialize via `.toVar()` outside If() blocks to keep fwidth/sampling unconditionally uniform.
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
