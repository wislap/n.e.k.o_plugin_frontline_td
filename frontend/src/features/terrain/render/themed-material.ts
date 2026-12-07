// Themed terrain material (visual-slice item 4): FtdStandardNodeMaterial so
// the ground still receives light and shadow, with TSL nodes for the theme
// height ramp, macro noise, grid lines, cliff-face recolor by slope, slope
// darkening, map-edge occlusion, service-coverage tint, and blue cell-grid
// overlay. One material per theme; callers dispose on change.
// Optional haze-fade tint blends the out-of-bounds skirt into the
// horizon; info2d dims the ground for the tactical info view.
import * as THREE from 'three';
import {
  abs,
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
  ftdGridLine,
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
  // Skirt mode: fade the surface toward the horizon haze color outside
  // the map rect (distance in cells past the border).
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

// Shared mutable uniforms (mutated per frame by callers):
// info2d is the tactical-info dim factor; gridOverlayOpacity drives the
// blue 1x1 + 8x8 cell grid blended after scene fog; depositHighlight drives
// the active deposit rim/fill pulse during requiresDeposit placement;
// materialize sweeps the holographic materialization ring during deploy dive.
export interface ThemedTerrainUniforms {
  info2d: UniformNode<'float', number>;
  gridOverlayOpacity: UniformNode<'float', number>;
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
    info2d: uniform(0),
    gridOverlayOpacity: uniform(0),
    depositHighlight: uniform(0),
    materialize: uniform(1),
    materializeOrigin: uniform(new THREE.Vector2(params.mapWidth * 0.5, params.mapHeight * 0.5)),
  };
  const haze = params.hazeFade;
  const hasSurface = params.surfaceMap !== undefined;
  const hasDeposit = params.depositMap !== undefined;
  const hasDirt = t.dirt !== undefined;
  const hasHaze = haze !== undefined;

  const uRampLow = uniform(new THREE.Color(t.rampLow));
  const uRampHigh = uniform(new THREE.Color(t.rampHigh));
  const uCliffColor = uniform(new THREE.Color(t.cliffColor));
  const uCliffStart = uniform(t.cliffStart);
  const uCliffEnd = uniform(t.cliffEnd);
  const uGridStrength = uniform(t.gridStrength);
  const uDirtColor = uniform(new THREE.Color(t.dirt ?? '#000000'));
  const uSlopeDarken = uniform(t.slopeDarken);
  const uEdgeOcc = uniform(t.edgeOcc);
  const uEdgeFade = uniform(t.edgeFadeDist);
  const uInfo2DTint = uniform(new THREE.Vector3(0.2, 0.26, 0.22));
  const uHazeColor = uniform(new THREE.Color(haze?.color ?? '#000000'));
  const uHazeRange = uniform(new THREE.Vector2(haze?.start ?? 0, Math.max(haze?.end ?? 1, 0.001)));
  const uHRange = uniform(
    new THREE.Vector2(params.heightMin, Math.max(params.heightMax, params.heightMin + 1e-3)),
  );
  const uMapSize = uniform(new THREE.Vector2(params.mapWidth, params.mapHeight));
  const uOreApronColor = uniform(new THREE.Color('#7b7966'));
  const uOreBedColor = uniform(new THREE.Color('#585548'));
  const uOreVeinColor = uniform(new THREE.Color('#b87828'));
  const uForestColor = uniform(new THREE.Color('#2c5628'));
  const uWaterBankColor = uniform(new THREE.Color('#6d6850'));
  const uShallowWaterColor = uniform(new THREE.Color('#38839c'));
  const uDeepWaterColor = uniform(new THREE.Color('#194669'));
  const uRockColor = uniform(new THREE.Color('#6c7278'));
  const uDepositHighlightColor = uniform(new THREE.Color(theme.markers.accent));

  const surfaceTexNode = texture(params.surfaceMap ?? EMPTY_SURFACE_TEX);
  const depositTexNode = texture(params.depositMap ?? EMPTY_DEPOSIT_TEX);

  const terP = positionWorld.xz;
  const vTerNormal = normalLocal
    .transformDirection(modelWorldMatrix)
    .toVarying('vTerNormal')
    .normalize();

  // Biome surface weights shared across colorNode, roughnessNode, and preFogOutput.
  const surf = hasSurface ? surfaceTexNode.sample(terP.div(uMapSize)) : null;
  const dOutSurf = hasSurface ? terEdgeDist(terP, uMapSize) : float(0);
  const inBoundsSoft = hasSurface ? float(1).sub(smoothstep(0, 0.55, dOutSurf)) : float(0);
  const waterBounds = hasSurface ? float(1).sub(smoothstep(0, 2.2, dOutSurf)) : float(0);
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
  const oreRaw = surf !== null ? surf.r.mul(inBoundsSoft) : float(0);
  const oreApron = hasSurface
    ? smoothstep(0.3, 0.72, oreRaw.add(oreGrit)).mul(inBoundsSoft)
    : float(0);
  const oreW = hasSurface
    ? smoothstep(0.62, 0.94, oreRaw.add(oreGrit.mul(0.6))).mul(inBoundsSoft)
    : float(0);
  const anySurface = hasSurface ? max(max(waterW, oreApron), max(forestW, rockW)) : float(0);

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
        const dirtM = smoothstep(0.56, 0.72, ftdValueNoise(terP.div(11).add(91.3)))
          .mul(float(0.75).add(ftdValueNoise(terP.div(3).add(17.7)).mul(0.5)))
          .mul(float(1).sub(anySurface));
        col.assign(mix(col, uDirtColor, dirtM.mul(0.65)));
      }
      const forestCol = uForestColor.mul(
        float(0.86).add(ftdValueNoise(terP.mul(0.85).add(5.7)).mul(0.24)),
      );
      col.assign(mix(col, forestCol, forestW));
      col.assign(mix(col, uWaterBankColor, bankWet.mul(float(1).sub(waterW)).mul(0.55)));
      const shallowCol = uShallowWaterColor.mul(
        float(0.88).add(ftdValueNoise(terP.mul(3.6).add(7.1)).mul(0.24)),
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
      const dirtM = smoothstep(0.56, 0.72, ftdValueNoise(terP.div(11).add(91.3))).mul(
        float(0.75).add(ftdValueNoise(terP.div(3).add(17.7)).mul(0.5)),
      );
      col.assign(mix(col, uDirtColor, dirtM.mul(0.65)));
    }

    // Hoisted outside any branch so ftdGridLine's fwidth stays in uniform control flow.
    const gline = ftdGridLine(terP);
    col.mulAssign(float(1).sub(uGridStrength.mul(uniforms.info2d).mul(gline)));

    const ny = clamp(vTerNormal.y, 0, 1);
    col.assign(mix(uCliffColor, col, smoothstep(uCliffStart, uCliffEnd, ny)));
    col.mulAssign(float(1).sub(uSlopeDarken.mul(float(1).sub(ny))));
    const dEdge = min(min(terP.x, terP.y), min(uMapSize.x.sub(terP.x), uMapSize.y.sub(terP.y)));
    col.mulAssign(mix(float(1).sub(uEdgeOcc), 1, smoothstep(0, uEdgeFade, dEdge)));

    if (hasHaze) {
      const dOut = terEdgeDist(terP, uMapSize);
      const skirtHaze = mix(uHazeColor, vec3(0.06, 0.08, 0.075), min(1, uniforms.info2d.mul(1.35)));
      col.assign(mix(col, skirtHaze, smoothstep(uHazeRange.x, uHazeRange.y, dOut)));
    }
    return col;
  })();

  let roughnessNode: Node<'float'> | null = null;
  if (hasSurface) {
    const invInfo = float(1).sub(uniforms.info2d);
    const r0 = mix(float(BASE_TERRAIN_ROUGHNESS), mix(0.26, 0.14, deepT), waterW.mul(invInfo));
    const r1 = mix(r0, 0.92, oreApron.mul(invInfo));
    roughnessNode = mix(r1, 0.88, oreW.mul(invInfo));
  }

  // Pre-scene.fog post-lighting transforms (equivalent to #include <opaque_fragment>).
  const preFogOutput = (lit: Node<'vec4'>): Node<'vec4'> => {
    // Materialize via `.toVar()` outside all branches so WGSL emits `fwidth()` in
    // uniform control flow once instead of sinking it into conditional blocks.
    const fw = max(fwidth(terP).mul(1.6), vec2(0.03)).toVar();
    const col = vec3(lit.rgb).toVar();

    If(uniforms.info2d.greaterThan(0.001), () => {
      const grey = dot(col, vec3(0.299, 0.587, 0.114));
      const tacCol = vec3(grey).mul(uInfo2DTint).toVar();
      if (hasSurface) {
        tacCol.assign(mix(tacCol, tacCol.mul(vec3(0.76, 0.92, 0.78)), forestW));
        tacCol.assign(
          mix(tacCol, mix(vec3(0.08, 0.19, 0.26), vec3(0.04, 0.1, 0.17), deepT), waterW),
        );
        tacCol.assign(mix(tacCol, vec3(grey.mul(0.3).add(0.035)), rockW));

        // Early-out on non-ore pixels using explicit `.level(float(0))` (`textureSampleLevel`)
        // to skip 5 neighbor/fog texture reads per pixel legally in WGSL.
        const lod0 = float(0);
        const tacCell = floor(terP);
        const tacIn = step(0, terP.x)
          .mul(step(terP.x, uMapSize.x))
          .mul(step(0, terP.y))
          .mul(step(terP.y, uMapSize.y));
        const oreCell = step(
          0.5,
          surfaceTexNode.sample(tacCell.add(0.5).div(uMapSize)).level(lod0).r,
        ).mul(tacIn);
        If(oreCell.greaterThan(0.5), () => {
          const oreFogG = params.fog.uFtdFogMap.node
            .sample(tacCell.add(0.5).div(params.fog.uFtdFogMapSize))
            .level(lod0).g;
          const oreExplored = float(1).sub(smoothstep(0.6, 0.78, oreFogG));
          const cf = fract(terP);
          const tacRim = buildSampledCellRim(surfaceTexNode, tacCell, cf, fw, uMapSize);
          const hatch = smoothstep(0.38, 0.5, abs(fract(terP.x.add(terP.y).mul(1.5)).sub(0.5)));
          const tacOreFill = mix(vec3(0.145, 0.12, 0.072), vec3(0.195, 0.158, 0.085), hatch);
          const tacOreCol = mix(tacOreFill, vec3(0.68, 0.48, 0.13), tacRim.mul(0.88));
          tacCol.assign(mix(tacCol, tacOreCol, oreExplored));
        });
      }
      col.assign(mix(col, tacCol, uniforms.info2d));
    });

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
          const fogG = params.fog.uFtdFogMap.node
            .sample(terP.div(params.fog.uFtdFogMapSize))
            .level(lod0).g;
          const exploredMask = float(1).sub(smoothstep(0.6, 0.78, fogG));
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
    preFogOutput,
    cacheKeyTag: `terrain:s${hasSurface ? 1 : 0}:d${hasDeposit ? 1 : 0}:r${hasDirt ? 1 : 0}:h${hasHaze ? 1 : 0}`,
  });

  // Post-scene.fog, pre-ftdFogApply overlays (equivalent to #include <fog_fragment>).
  const postSceneFog = Fn((): Node<'vec4'> => {
    // Materialize via `.toVar()` outside If() blocks to keep fwidth unconditionally uniform.
    const cellLine = ftdGridLine(terP).toVar();
    const secLine = ftdGridLine(terP.div(8)).toVar();
    const col = vec3(output.rgb).toVar();

    If(uniforms.gridOverlayOpacity.greaterThan(0), () => {
      const inBounds = step(0, terP.x)
        .mul(step(terP.x, uMapSize.x))
        .mul(step(0, terP.y))
        .mul(step(terP.y, uMapSize.y));
      const flatMask = smoothstep(0.35, 0.75, vTerNormal.y);
      // Hide grid lines inside unexplored fog while keeping visible & explored cells readable.
      const gridFogG = params.fog.uFtdFogMap.node.sample(terP.div(params.fog.uFtdFogMapSize)).g;
      const gridFogVis = float(1).sub(smoothstep(0.55, 0.8, gridFogG));
      const gridAlpha = clamp(
        max(cellLine.mul(0.65), secLine.mul(1.15)).mul(flatMask).mul(uniforms.gridOverlayOpacity),
        0,
        1,
      )
        .mul(inBounds)
        .mul(gridFogVis);
      col.assign(mix(col, vec3(0.55, 0.78, 0.96), gridAlpha));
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
