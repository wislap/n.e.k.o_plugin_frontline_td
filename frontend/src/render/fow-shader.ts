// Canonical Fog-of-War TSL pipeline ("Veiled-Topography Cold Mist"):
//   - 3D Spectate: unflattened twilight macro-relief midnight-slate shroud, wide velvety
//     penumbra (0.16..0.78), zero 3D grid/frontier rings, cohesive outskirts shroud
//     with distant alpine peaks piercing physical sky haze, dimmed unexplored perimeter.
//   - 2D Tactical: binary ADR 0069 aligned `#1f2830` grid surface, crisp contour filament,
//     and flattened sector datum (`Tab / F2` camera blend).
import {
  abs,
  cameraPosition,
  clamp,
  dot,
  float,
  Fn,
  fract,
  fwidth,
  If,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  normalWorld,
  normalize,
  positionLocal,
  referenceAttribute,
  select,
  smoothstep,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node, NodeBuilder, TextureNode, UniformNode } from 'three/webgpu';
import { getAovMode } from './lookdev/aov-debug';
import { ftdValueNoise } from './noise-nodes';
import {
  evalAnalyticalHeightFog,
  evalGroundCloudShadow,
  evalPhysicalSkyRadiance,
} from './theme/atmosphere';

export interface FogUniformBindings {
  readonly uFtdFogMap: { readonly node: TextureNode };
  readonly uFtdFogTexel: UniformNode<'vec2'>;
  readonly uFtdFogMapSize: UniformNode<'vec2'>;
  readonly uFtdFogPad: UniformNode<'float'>;
  readonly uFtdFogHazeAmt: UniformNode<'float'>;
  readonly uFtdFogExtraDist: UniformNode<'float'>;
  readonly uFtdFogFocusDist: UniformNode<'float'>;
  readonly uFtdFogBlend: UniformNode<'float'>;
  readonly uFtdFogHeightBase: UniformNode<'float'>;
  readonly uFtdSunDir: UniformNode<'vec3'>;
  readonly uFtdTime: UniformNode<'float'>;
}

const FOG_BLUR_SPECTATE = 0.85;
const FOG_BLUR_TACTICAL = 0.35;
const FOG_BILINEAR_TENT_OFFSET = 0.54;

const TACTICAL_SLATE_LINEAR = vec3(0.013, 0.021, 0.03);
const TACTICAL_VOID_LINEAR = vec3(0.0065, 0.0105, 0.0155);

// Maps world XZ (where playable sector is `[0..W] x [0..H]` and 340m outskirts
// extend negative/beyond) into the `(W + 2*pad) x (H + 2*pad)` zero-bordered
// harmonic FoW texture. Every FoW consumer MUST route through `worldXZToFogUv`
// (never `worldXZ / uFtdFogMapSize`) so playfield and outskirts share one space.
export function worldXZToFogUv(worldXZ: Node<'vec2'>, fog: FogUniformBindings): Node<'vec2'> {
  const halfTexel = fog.uFtdFogTexel.mul(0.5);
  const rawUv = worldXZ.add(vec2(fog.uFtdFogPad)).mul(fog.uFtdFogTexel);
  return clamp(rawUv, halfTexel, vec2(1.0).sub(halfTexel));
}

export function sampleFogMap(worldXZ: Node<'vec2'>, fog: FogUniformBindings): Node<'vec4'> {
  return fog.uFtdFogMap.node.sample(worldXZToFogUv(worldXZ, fog)).level(float(0));
}

export function sampleFogExpBlended(worldXZ: Node<'vec2'>, fog: FogUniformBindings): Node<'float'> {
  const s = sampleFogMap(worldXZ, fog);
  return mix(s.r, s.b, smoothstep(0.0, 0.72, fog.uFtdFogBlend));
}

function evalMinSectorEdgeDist(worldXZ: Node<'vec2'>, mapSize: Node<'vec2'>): Node<'float'> {
  return min(min(worldXZ.x, mapSize.x.sub(worldXZ.x)), min(worldXZ.y, mapSize.y.sub(worldXZ.y)));
}

/**
 * 4-tap bilinear tent kernel on the LinearFilter `uFtdFogMap`: 4 diagonal hardware-filtered
 * samples cover the full 3x3 texel neighborhood with isotropic (1,2,1; 2,4,2; 1,2,1)/16 weights,
 * cutting per-pixel FoW texture fetches across all opaque geometry by 55% (9 -> 4 taps).
 */
function evalVisionKernel4Tap(worldXZ: Node<'vec2'>, fog: FogUniformBindings): Node<'vec4'> {
  const halfTexel = fog.uFtdFogTexel.mul(0.5);
  const uvMax = vec2(1.0).sub(halfTexel);
  const sampleUv = clamp(worldXZ.add(vec2(fog.uFtdFogPad)).mul(fog.uFtdFogTexel), halfTexel, uvMax);
  const blurR = mix(FOG_BLUR_SPECTATE, FOG_BLUR_TACTICAL, fog.uFtdFogBlend);
  const d = fog.uFtdFogTexel.mul(blurR.mul(FOG_BILINEAR_TENT_OFFSET));
  const lod0 = float(0);
  const tap = (uv: Node<'vec2'>) =>
    fog.uFtdFogMap.node.sample(clamp(uv, halfTexel, uvMax)).level(lod0);
  const sPP = tap(sampleUv.add(d));
  const sPN = tap(sampleUv.add(vec2(d.x, d.y.negate())));
  const sNP = tap(sampleUv.add(vec2(d.x.negate(), d.y)));
  const sNN = tap(sampleUv.sub(d));
  return sPP.add(sPN).add(sNP).add(sNN).mul(0.25);
}

/**
 * Instanced vertex-stage FoW collapse: scales each instance around its own
 * local-to-mesh pivot (`instanceMatrix * (0,0,0,1)`, since `NodeMaterial.setupPosition`
 * applies `instanceMatrix` before `positionNode`) and tucks unexplored scatter
 * cleanly beneath its own ground cell instead of pulling toward world origin.
 *
 * Pitfall: FoW visibility MUST be sampled once at `rootXZ` (instance pivot), NOT
 * per-vertex `positionWorld.xz` — per-vertex sampling slices frontier trees/rocks
 * in half (one side lit, the other shrouded/collapsed).
 */
export function createInstancedFogCollapsePositionNode(
  fog: FogUniformBindings,
  windOffset?: (rootXZ: Node<'vec2'>, reveal: Node<'float'>) => Node<'vec3'>,
): Node<'vec3'> {
  return Fn((builder: NodeBuilder) => {
    const obj = builder.object as { readonly isInstancedMesh?: boolean } | null | undefined;
    const pivotLocal =
      obj?.isInstancedMesh === true
        ? (referenceAttribute('instanceMatrix', 'mat4') as unknown as Node<'mat4'>)
            .mul(vec4(0, 0, 0, 1))
            .xyz.toConst('fowInstPivot')
        : vec3(0, 0, 0);
    const rootXZ = modelWorldMatrix.mul(vec4(pivotLocal, 1)).xz;
    const reveal =
      getAovMode() === 'beauty'
        ? smoothstep(0.22, 0.58, sampleFogExpBlended(rootXZ, fog))
        : float(1.0);
    const collapsed = pivotLocal
      .add(positionLocal.sub(pivotLocal).mul(reveal))
      .toVar('vScatterColPos');
    collapsed.y.subAssign(float(1.0).sub(reveal).mul(0.28));
    return windOffset !== undefined ? collapsed.add(windOffset(rootXZ, reveal)) : collapsed;
  })();
}

/** Playfield flatten weight: preserves 3D macro relief in spectate and flattens cleanly in 2D. */
export function evalTerrainFlattenFactor(
  worldXZ: Node<'vec2'>,
  fog: FogUniformBindings,
  localY?: Node<'float'>,
): Node<'float'> {
  const expVal = sampleFogExpBlended(worldXZ, fog);
  const tacCurve = smoothstep(0.0, 0.72, fog.uFtdFogBlend);
  const unexpPullDeep = smoothstep(0.3, 0.08, expVal);
  const borderLock = smoothstep(0.02, 0.45, evalMinSectorEdgeDist(worldXZ, fog.uFtdFogMapSize));
  const effLock =
    localY !== undefined ? select(localY.lessThan(-0.01), float(1.0), borderLock) : borderLock;
  return mix(float(0.0), unexpPullDeep, tacCurve).mul(effLock);
}

/** Flattened playfield target Y: 0.0 inland, tapering to -0.028 at sunken water borders. */
export function evalTerrainFlattenTargetY(
  worldXZ: Node<'vec2'>,
  localY: Node<'float'>,
  fog: FogUniformBindings,
): Node<'float'> {
  const borderT = smoothstep(0.02, 0.45, evalMinSectorEdgeDist(worldXZ, fog.uFtdFogMapSize));
  return select(localY.lessThan(-0.01), mix(float(-0.028), float(0.0), borderT), float(0.0));
}

function evalAxisLine(dist: Node<'float'>, halfW: number, fw: Node<'float'>): Node<'float'> {
  const w = float(halfW);
  const aaW = max(w, fw.mul(0.9));
  const coverage = clamp(w.div(max(w, fw.mul(1.15))), 0.0, 1.0);
  return float(1.0)
    .sub(smoothstep(aaW.mul(0.15), aaW, dist))
    .mul(coverage);
}

function evalIsoFilament(
  field: Node<'float'>,
  fieldFw: Node<'float'>,
  iso: number,
  pxHalf: number,
  minFieldW: number,
  maxFieldW: number,
): Node<'float'> {
  const halfW = clamp(fieldFw.mul(pxHalf), float(minFieldW), float(maxFieldW));
  return float(1.0).sub(smoothstep(halfW.mul(0.18), halfW.mul(1.35), abs(field.sub(iso))));
}

function evalTacticalGrid(worldXZ: Node<'vec2'>, fwXZ: Node<'vec2'>, vDist: Node<'float'>) {
  const fwMax = max(fwXZ.x, fwXZ.y);
  const grazingFade = float(1.0).sub(smoothstep(0.15, 0.42, fwMax));
  const farFade = float(1.0)
    .sub(smoothstep(115.0, 250.0, vDist))
    .mul(0.84)
    .add(0.16);

  const cell16 = worldXZ.div(16.0);
  const dist16 = abs(fract(cell16.add(0.5)).sub(0.5)).mul(16.0);
  const macroLine = max(
    evalAxisLine(dist16.x, 0.048, fwXZ.x),
    evalAxisLine(dist16.y, 0.048, fwXZ.y),
  ).mul(farFade);

  const cell8 = worldXZ.div(8.0);
  const dist8 = abs(fract(cell8.add(0.5)).sub(0.5)).mul(8.0);
  const majorLine = max(
    evalAxisLine(dist8.x, 0.035, fwXZ.x),
    evalAxisLine(dist8.y, 0.035, fwXZ.y),
  ).mul(farFade);

  const dist2 = abs(fract(worldXZ.div(2.0).add(0.5)).sub(0.5)).mul(2.0);
  const minorVis = float(1.0).sub(smoothstep(0.05, 0.135, fwMax));
  const minorLine = max(
    evalAxisLine(dist2.x, 0.022, fwXZ.x),
    evalAxisLine(dist2.y, 0.022, fwXZ.y),
  ).mul(minorVis);

  const evalCross = (dXY: Node<'vec2'>, armLen: number, halfW: number) => {
    const armH = evalAxisLine(dXY.y, halfW, fwXZ.y).mul(
      float(1.0).sub(smoothstep(armLen - 0.05, armLen + 0.05, dXY.x)),
    );
    const armV = evalAxisLine(dXY.x, halfW, fwXZ.x).mul(
      float(1.0).sub(smoothstep(armLen - 0.05, armLen + 0.05, dXY.y)),
    );
    return max(armH, armV);
  };
  const macroCross = evalCross(dist16, 0.62, 0.055).mul(farFade).mul(grazingFade);
  const subCross = evalCross(dist8, 0.32, 0.042)
    .mul(farFade)
    .mul(float(1.0).sub(smoothstep(0.11, 0.28, fwMax)));

  const distCenter = length(abs(fract(cell8).sub(0.5)).mul(8.0));
  const dotR = max(float(0.082), fwMax.mul(0.95));
  const dotCov = clamp(float(0.082).div(max(float(0.082), fwMax.mul(1.2))), 0.0, 1.0);
  const centerDot = float(1.0)
    .sub(smoothstep(dotR.mul(0.4), dotR, distCenter))
    .mul(dotCov)
    .mul(float(1.0).sub(smoothstep(0.055, 0.14, fwMax)));

  let c = mix(TACTICAL_SLATE_LINEAR, vec3(0.036, 0.056, 0.078), clamp(minorLine.mul(0.24), 0, 1));
  c = mix(c, vec3(0.074, 0.118, 0.162), clamp(majorLine.mul(0.44), 0.0, 1.0));
  c = mix(c, vec3(0.108, 0.172, 0.232), clamp(macroLine.mul(0.62), 0.0, 1.0));
  c = mix(c, vec3(0.11, 0.19, 0.26), clamp(centerDot.mul(0.32), 0.0, 1.0));
  c = mix(c, vec3(0.22, 0.38, 0.52), clamp(subCross.mul(0.68), 0.0, 1.0));
  return mix(c, vec3(0.34, 0.6, 0.78), clamp(macroCross.mul(0.88), 0.0, 1.0));
}

function evalTopographicContours(
  worldY: Node<'float'>,
  yFw: Node<'float'>,
  fwMax: Node<'float'>,
  vDist: Node<'float'>,
): Node<'float'> {
  const slopeGate = smoothstep(0.0014, 0.009, yFw);
  const sheerDamp = mix(float(1.0), float(0.45), smoothstep(1.1, 2.8, yFw.div(max(fwMax, 1e-3))));
  const distFade = float(1.0).sub(smoothstep(54.0, 138.0, vDist));
  const yShifted = worldY.add(0.065);
  const majDist = abs(fract(yShifted.mul(2.0).add(0.5)).sub(0.5)).mul(0.5);
  const minDist = abs(fract(yShifted.mul(4.0).add(0.5)).sub(0.5)).mul(0.25);
  const majCov = clamp(float(0.022).div(max(float(0.022), yFw.mul(0.9))), 0.3, 1.0);
  const majLine = float(1.0)
    .sub(smoothstep(0.0, max(float(0.02), yFw.mul(1.25)), majDist))
    .mul(majCov);
  const minLine = float(1.0)
    .sub(smoothstep(0.0, max(float(0.014), yFw.mul(1.1)), minDist))
    .mul(0.46);
  return max(majLine, minLine).mul(slopeGate).mul(sheerDamp).mul(distFade);
}

function applyPerimeterFrame(
  col: Node<'vec3'>,
  worldXZ: Node<'vec2'>,
  mapSize: Node<'vec2'>,
  signedIn: Node<'float'>,
  outDist: Node<'float'>,
  fwXZ: Node<'vec2'>,
  vDist: Node<'float'>,
  tacCurve: Node<'float'>,
  expMask: Node<'float'>,
): Node<'vec3'> {
  const dBorder = select(signedIn.greaterThanEqual(0.0), signedIn, outDist);
  const dInX = min(worldXZ.x, mapSize.x.sub(worldXZ.x));
  const dInZ = min(worldXZ.y, mapSize.y.sub(worldXZ.y));
  const nearXEdge = dInX.lessThan(dInZ);
  const perpFw = select(nearXEdge, fwXZ.x, fwXZ.y);
  const alongFw = select(nearXEdge, fwXZ.y, fwXZ.x);
  const fwMax = max(fwXZ.x, fwXZ.y);

  const distFade = float(1.0)
    .sub(smoothstep(145.0, 295.0, vDist))
    .mul(0.84)
    .add(0.16);

  const mainLine = evalAxisLine(dBorder, 0.075, perpFw);
  const casing = evalAxisLine(dBorder, 0.22, perpFw);

  const alongAxis = select(nearXEdge, worldXZ.y, worldXZ.x);
  const tickDist4 = abs(fract(alongAxis.div(4.0).add(0.5)).sub(0.5)).mul(4.0);
  const tickDist8 = abs(fract(alongAxis.div(8.0).add(0.5)).sub(0.5)).mul(8.0);
  const insideMask = smoothstep(0.0, 0.04, signedIn);
  const tick4 = evalAxisLine(tickDist4, 0.042, alongFw)
    .mul(insideMask)
    .mul(float(1.0).sub(smoothstep(0.38, 0.52, signedIn)));
  const tick8 = evalAxisLine(tickDist8, 0.052, alongFw)
    .mul(insideMask)
    .mul(float(1.0).sub(smoothstep(0.76, 0.94, signedIn)));
  const ticks = max(tick4.mul(0.62), tick8).mul(float(1.0).sub(smoothstep(0.09, 0.24, fwMax)));

  const cornerDist = max(dInX, dInZ);
  const nearCorner = float(1.0).sub(smoothstep(2.6, 3.2, cornerDist));
  const cornerLine = evalAxisLine(dBorder, 0.118, perpFw).mul(nearCorner);

  const expBorderVis = mix(float(0.18), float(1.0), expMask);
  const casingAlpha = mix(float(0.26).mul(expBorderVis), float(0.55), tacCurve);
  const lineScale = mix(float(0.26).mul(expBorderVis), float(0.68), tacCurve);
  const cornerAlpha = mix(float(0.52).mul(expBorderVis), float(0.88), tacCurve);

  const borderCol = mix(vec3(0.32, 0.48, 0.6), vec3(0.44, 0.66, 0.8), tacCurve);
  const withCasing = mix(col, vec3(0.01, 0.018, 0.028), casing.mul(casingAlpha).mul(distFade));
  const lineWeight = clamp(max(mainLine.mul(0.9), ticks.mul(0.76)).mul(lineScale), 0.0, 1.0);
  const withBorder = mix(withCasing, borderCol, lineWeight.mul(distFade));
  return mix(withBorder, vec3(0.76, 0.66, 0.34), cornerLine.mul(cornerAlpha).mul(distFade));
}

export interface FowApplyBuildOptions {
  readonly surfaceGraphics: boolean;
  readonly perimeterFrame?: boolean;
}

export function buildFowApplyFn(fog: FogUniformBindings, options: FowApplyBuildOptions) {
  const { surfaceGraphics } = options;
  const drawPerimeter = surfaceGraphics || options.perimeterFrame === true;

  return Fn(
    ([color, worldPos, vDist]: [Node<'vec3'>, Node<'vec3'>, Node<'float'>]): Node<'vec4'> => {
      const worldXZ = worldPos.xz;
      const fwXZ = max(fwidth(worldXZ), vec2(1e-4)).toConst('fowFwXZ');
      const fwMax = max(fwXZ.x, fwXZ.y).toConst('fowFwMax');
      const yFw = max(fwidth(worldPos.y), float(1e-4)).toConst('fowYFw');
      const verticalWall = smoothstep(1.2, 3.0, yFw.div(max(fwMax, 1e-3))).toConst('fowVertW');

      const rawRGBA = evalVisionKernel4Tap(worldXZ, fog);
      const tacCurve = smoothstep(0.0, 0.72, fog.uFtdFogBlend).toConst('fowTacCurve');
      const spectateAmt = float(1.0).sub(tacCurve).toConst('fowSpecAmt');

      const dInX = min(worldXZ.x, fog.uFtdFogMapSize.x.sub(worldXZ.x));
      const dInZ = min(worldXZ.y, fog.uFtdFogMapSize.y.sub(worldXZ.y));
      const signedIn = min(dInX, dInZ).toConst('fowSignedIn');
      const outVec = max(vec2(0).sub(worldXZ), max(worldXZ.sub(fog.uFtdFogMapSize), vec2(0)));
      const outDist = length(outVec).toConst('fowOutDist');
      const inSector = smoothstep(fwMax.negate(), fwMax, signedIn).toConst('fowInSec');

      const rawExp = mix(rawRGBA.x, rawRGBA.z, tacCurve);
      const rawVis = mix(rawRGBA.y, rawRGBA.w, tacCurve);
      const microOrganic = ftdValueNoise(worldXZ.mul(0.22).add(vec2(3.1, 7.7)))
        .sub(0.5)
        .mul(0.04)
        .mul(spectateAmt);
      const expField = clamp(rawExp.add(microOrganic), 0.0, 1.0).toConst('fowExpField');
      const visField = clamp(rawVis, 0.0, 1.0).toConst('fowVisField');

      // State 2 — Live Vision: warm sunlit PBR + subtle drifting cloud shadow.
      const sunDir = normalize(fog.uFtdSunDir);
      const cloudSun = evalGroundCloudShadow(worldXZ, sunDir, fog.uFtdTime);
      const cloudTint = mix(vec3(0.9, 0.94, 1.01), vec3(1.04, 1.02, 0.97), cloudSun);
      const sunlitColor = mix(color, color.mul(cloudTint), spectateAmt).toConst('fowSunlit');

      // State 1 — Explored Memory: quiet cool shadow + subtle contours.
      const rawLuma = dot(color, vec3(0.2126, 0.7152, 0.0722)).toConst('fowLuma');
      const contours = surfaceGraphics
        ? evalTopographicContours(worldPos.y, yFw, fwMax, vDist)
        : float(0.0);
      const comp = float(1.0).div(float(1.0).add(rawLuma.mul(0.28)));
      const cooled = mix(color, vec3(rawLuma), float(0.54))
        .mul(comp)
        .mul(mix(vec3(0.47, 0.61, 0.77), vec3(0.49, 0.63, 0.75), tacCurve))
        .add(vec3(0.012, 0.022, 0.036).mul(spectateAmt));
      const seenCol = mix(cooled, vec3(0.36, 0.64, 0.82), contours.mul(0.1));

      const visMask = smoothstep(
        mix(float(0.2), float(0.35), tacCurve),
        mix(float(0.78), float(0.65), tacCurve),
        visField,
      ).toConst('fowVisMask');
      const afterSeen = mix(seenCol, sunlitColor, visMask);

      // State 0 — Unexplored Shroud: twilight macro-relief midnight-slate + wide penumbra.
      const expMask3d = smoothstep(0.16, 0.78, expField);
      const expMask2d = smoothstep(0.4, 0.54, expField);
      const expMask = mix(expMask3d, expMask2d, tacCurve).toConst('fowExpMask');
      const unexpWeightIn = float(1.0).sub(expMask).mul(inSector).toConst('fowUnexpIn');
      const outMask3d = float(1.0).sub(inSector).mul(spectateAmt);
      const distEmerge = smoothstep(55.0, 155.0, outDist);
      const elevEmerge = smoothstep(3.0, 14.0, worldPos.y.sub(fog.uFtdFogHeightBase));
      const horizonEmerge = smoothstep(95.0, 210.0, outDist).mul(0.38);
      const mountainPierce = clamp(max(horizonEmerge, distEmerge.mul(elevEmerge)), 0.0, 1.0);
      const outShroudFrac = float(1.0).sub(expMask3d).mul(float(1.0).sub(mountainPierce));
      const outShroudWeight = outShroudFrac.mul(outMask3d).toConst('fowOutShroudW');

      const shroudBase3d = vec3(0.024, 0.037, 0.055).toVar('fowShroudBase');
      If(max(unexpWeightIn, outShroudWeight).greaterThan(0.001), () => {
        const breath = ftdValueNoise(worldXZ.mul(0.032).add(vec2(5.4, 11.2)))
          .sub(0.5)
          .mul(0.01);
        const tooth = ftdValueNoise(worldXZ.mul(2.4)).sub(0.5).mul(0.004);
        const depthLift = smoothstep(42.0, 155.0, vDist).mul(0.18);
        const hemi = clamp(normalWorld.y, 0.0, 1.0).mul(0.24);
        const key = clamp(dot(normalWorld, sunDir), 0.0, 1.0).mul(0.22);
        const reliefMul = mix(float(0.74).add(hemi).add(key), float(1.0), tacCurve);
        const veiledRipple = rawLuma.div(float(1.0).add(rawLuma)).mul(0.018).mul(spectateAmt);
        const shroudCore = vec3(0.024, 0.037, 0.055)
          .add(vec3(breath.mul(0.5), breath.mul(0.75), breath.mul(0.95)))
          .add(vec3(tooth.mul(0.75)))
          .mul(reliefMul)
          .add(vec3(veiledRipple.mul(0.62), veiledRipple.mul(0.84), veiledRipple));
        shroudBase3d.assign(mix(shroudCore, vec3(0.046, 0.065, 0.09), depthLift));
      });

      const frontierApplied = afterSeen.toVar('fowFrontierCol');
      if (!surfaceGraphics) {
        const objBase = mix(shroudBase3d, TACTICAL_SLATE_LINEAR, tacCurve);
        frontierApplied.assign(mix(afterSeen, objBase, unexpWeightIn));
      } else {
        frontierApplied.assign(mix(afterSeen, shroudBase3d, unexpWeightIn));
        If(tacCurve.greaterThan(0.001), () => {
          const expFw = max(fwidth(expField), float(1e-4));
          const tacGridSurface = evalTacticalGrid(worldXZ, fwXZ, vDist);
          const unexpSurface = mix(shroudBase3d, tacGridSurface, tacCurve);
          const blended = mix(afterSeen, unexpSurface, unexpWeightIn);
          const frontierDock = smoothstep(0.02, 0.18, signedIn).mul(
            mix(float(1.0), float(0.22), verticalWall),
          );
          const tacScan = evalIsoFilament(expField, expFw, 0.47, 1.35, 0.0085, 0.08).mul(
            frontierDock,
          );
          frontierApplied.assign(
            mix(blended, vec3(0.26, 0.68, 0.86), tacScan.mul(tacCurve).mul(0.54)),
          );
        });
      }

      // 2D tactical out-of-sector void + cohesive 3D outskirts shroud.
      const outVoidWeight = float(1.0).sub(inSector).mul(tacCurve);
      const after2dVoid = mix(frontierApplied, TACTICAL_VOID_LINEAR, outVoidWeight);

      const outRecede = smoothstep(0.0, 18.0, outDist).mul(outMask3d);
      const outLuma = dot(afterSeen, vec3(0.2126, 0.7152, 0.0722));
      const outSoftCol = mix(afterSeen, vec3(outLuma), outRecede.mul(0.46)).mul(
        mix(vec3(1.0), vec3(0.92, 0.96, 1.04), outRecede.mul(0.52)),
      );
      const outBlended = mix(outSoftCol, shroudBase3d, outShroudFrac);
      const afterOutskirts = mix(after2dVoid, outBlended, outMask3d);

      const afterFrame = afterOutskirts.toVar('fowAfterFrame');
      if (drawPerimeter) {
        const dBorderCheck = select(signedIn.greaterThanEqual(0.0), signedIn, outDist);
        If(dBorderCheck.lessThan(1.2), () => {
          afterFrame.assign(
            applyPerimeterFrame(
              afterOutskirts,
              worldXZ,
              fog.uFtdFogMapSize,
              signedIn,
              outDist,
              fwXZ,
              vDist,
              tacCurve,
              expMask,
            ),
          );
        });
      }

      // Closed-form analytical exponential height fog matched to ThemeBackground sky radiance.
      // Only evaluate physical Rayleigh/Mie sky scattering when `aerialFrac > 0`, skipping ~60
      // transcendental `pow`/`exp` instructions across 100% of near/mid playfield pixels.
      const effDist = max(0, vDist.sub(fog.uFtdFogExtraDist));
      const baseAerial = evalAnalyticalHeightFog(
        cameraPosition.y,
        worldPos.y,
        fog.uFtdFogHeightBase,
        effDist,
        fog.uFtdFogFocusDist,
        outDist,
      );
      const outskirtsHazeBoost = smoothstep(0.5, 48.0, outDist).mul(0.32).mul(outMask3d);
      const aerialFrac = clamp(
        baseAerial.add(outskirtsHazeBoost.mul(float(1.0).sub(baseAerial))),
        0.0,
        1.0,
      ).mul(fog.uFtdFogHazeAmt);
      const finalRgb = afterFrame.toVar('fowFinalRgb');
      If(aerialFrac.greaterThan(0.0005), () => {
        const viewDir = normalize(worldPos.sub(cameraPosition));
        const horizonViewDir = normalize(vec3(viewDir.x, max(viewDir.y, float(0.012)), viewDir.z));
        const physHazeCol = evalPhysicalSkyRadiance(horizonViewDir, sunDir, float(0.0));
        finalRgb.assign(mix(afterFrame, physHazeCol, aerialFrac));
      });

      // Alpha-channel contract: opaque ScenePass materials store `postExpMask` in `.a`
      // (NOT opacity) so PostEffects (`buildAoAndCreaseNode`) can suppress screen-space
      // contact shadows and depth creases inside unexplored FoW without re-binding `uFtdFogMap`.
      const totalUnexp = clamp(max(unexpWeightIn, max(outShroudWeight, outVoidWeight)), 0.0, 1.0);
      const postExpMask = float(1.0).sub(totalUnexp);
      return vec4(finalRgb, postExpMask);
    },
  );
}
