// TSL post-processing finishing stages for RenderPipeline:
//   1. 9-tap Depth-Bilateral AO Spatial Filter (fed into scenePass builtinAOContext -> indirect-only)
//   2. 6-tap Screen-Space Contact Shadows + 2nd-order Depth-Laplacian crease & bevel catchlight
//   3. World-split display transform: Hub AgX Base+CDL vs Battle Zero-Toe PBR Neutral
//   4. 5-tap AMD FidelityFX CAS micro-sharpening + IGN +-0.5/255 dither
//
// WGSL control-flow & sampling notes:
// - Non-mipmapped render-target and depth `PassTextureNode`s (`aoTexNode`, `preDepth`,
//   `sceneDepth`) emit explicit LOD-0 / non-derivative reads in Three.js r187, so gating
//   them inside scalar-uniform (`uAoBlend`, `uCreaseBlend`, `uContactShadowBlend`) and
//   pixel-divergent (`exploredGuard`, `distFade`) `If` blocks is WGSL-valid and skips up
//   to 28 full/half-res fetches per masked pixel.
// - `buildCasAndIgnDitherNode` samples its `convertToTexture` RTT unconditionally in
//   uniform control flow when enabled (`Medium`/`High`).
import type { Node, TextureNode, UniformNode } from 'three/webgpu';
import type * as THREE from 'three';
import { isRttTextureNode } from '../three-r187-internals';
import {
  abs,
  clamp,
  convertToTexture,
  dot,
  exp,
  float,
  Fn,
  getScreenPositionFromClip,
  getViewPosition,
  If,
  interleavedGradientNoise,
  length,
  log2,
  mat3,
  max,
  min,
  mix,
  orthographicDepthToViewZ,
  perspectiveDepthToViewZ,
  pow,
  screenCoordinate,
  screenUV,
  select,
  smoothstep,
  sqrt,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';

const UV_MIN = vec2(0.001, 0.001);
const UV_MAX = vec2(0.999, 0.999);

// AgX Inset/Outset + Rec.2020 conversion matrices matching Three.js r187 ToneMappingFunctions.
const LINEAR_SRGB_TO_LINEAR_REC2020 = mat3(
  vec3(0.6274, 0.0691, 0.0164),
  vec3(0.3293, 0.9195, 0.088),
  vec3(0.0433, 0.0113, 0.8956),
);
const LINEAR_REC2020_TO_LINEAR_SRGB = mat3(
  vec3(1.6605, -0.1246, -0.0182),
  vec3(-0.5876, 1.1329, -0.1006),
  vec3(-0.0728, -0.0083, 1.1187),
);
const AGX_INSET_MATRIX = mat3(
  vec3(0.856627153315983, 0.137318972929847, 0.11189821299995),
  vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903),
  vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859),
);
const AGX_OUTSET_MATRIX = mat3(
  vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826),
  vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294),
  vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405),
);
const AGX_MIN_EV = float(-12.47393);
const AGX_MAX_EV = float(4.026069);

const BILATERAL_TAPS: ReadonlyArray<readonly [number, number, number]> = [
  [-1, -1, 1],
  [0, -1, 2],
  [1, -1, 1],
  [-1, 0, 2],
  [0, 0, 4],
  [1, 0, 2],
  [-1, 1, 1],
  [0, 1, 2],
  [1, 1, 1],
];

export interface FilteredAoOptions {
  readonly aoTexNode: TextureNode;
  readonly depthTexNode: TextureNode;
  readonly uInvAoResolution: UniformNode<'vec2', THREE.Vector2>;
  readonly uCamNear: UniformNode<'float', number>;
  readonly uCamFar: UniformNode<'float', number>;
  readonly uIsOrtho: UniformNode<'float', number>;
  readonly uAoBlend: UniformNode<'float', number>;
}

function rawDepthToViewDist(
  rawDepth: Node<'float'>,
  uCamNear: UniformNode<'float', number>,
  uCamFar: UniformNode<'float', number>,
  uIsOrtho: UniformNode<'float', number>,
): Node<'float'> {
  const vzPersp = perspectiveDepthToViewZ(rawDepth, uCamNear, uCamFar);
  const vzOrtho = orthographicDepthToViewZ(rawDepth, uCamNear, uCamFar);
  return mix(vzPersp, vzOrtho, uIsOrtho).negate().max(0.0);
}

function createViewDistSampler(
  depthTexNode: TextureNode,
  uCamNear: UniformNode<'float', number>,
  uCamFar: UniformNode<'float', number>,
  uIsOrtho: UniformNode<'float', number>,
): (uvCoord: Node<'vec2'>) => Node<'float'> {
  return (uvCoord: Node<'vec2'>): Node<'float'> =>
    rawDepthToViewDist(depthTexNode.sample(uvCoord).r, uCamNear, uCamFar, uIsOrtho);
}

/**
 * 9-tap depth-bilateral spatial filter for half-res GTAO, returning scalar AO
 * in [0.24, 1.0] for `builtinAOContext` (applied ONLY to indirect lighting).
 * Guarded by scalar uniform `uAoBlend` so Hub and 2D tactical frames skip all
 * 17 bilateral AO/depth texture fetches inside `ScenePass`.
 */
export function buildFilteredAoNode({
  aoTexNode,
  depthTexNode,
  uInvAoResolution,
  uCamNear,
  uCamFar,
  uIsOrtho,
  uAoBlend,
}: FilteredAoOptions): Node<'float'> {
  const sampleViewDist = createViewDistSampler(depthTexNode, uCamNear, uCamFar, uIsOrtho);

  return Fn(() => {
    const outAo = float(1.0).toVar('aoFiltOut');
    If(uAoBlend.greaterThan(0.001), () => {
      const uvCenter = clamp(screenUV, UV_MIN, UV_MAX).toConst('aoFiltUvC');
      const aoTexel = uInvAoResolution.toConst('aoFiltTexel');
      const zC = sampleViewDist(uvCenter).toConst('aoFiltZC');

      const aoSum = float(0.0).toVar('aoFiltSum');
      const weightSum = float(0.0).toVar('aoFiltWSum');

      for (const [tapIdx, [dx, dy, spatialWeight]] of BILATERAL_TAPS.entries()) {
        if (dx === 0 && dy === 0) {
          const aoCenter = aoTexNode.sample(uvCenter).r.toConst('aoFiltTapC');
          aoSum.addAssign(aoCenter.mul(spatialWeight));
          weightSum.addAssign(spatialWeight);
        } else {
          const tapUv = clamp(uvCenter.add(vec2(dx, dy).mul(aoTexel)), UV_MIN, UV_MAX).toConst(
            `aoFiltTapUv_${tapIdx}`,
          );
          const aoTap = aoTexNode.sample(tapUv).r.toConst(`aoFiltTap_${tapIdx}`);
          const zTap = sampleViewDist(tapUv).toConst(`aoFiltTapZ_${tapIdx}`);
          const wBilateral = exp(abs(zTap.sub(zC)).negate().mul(3.8))
            .mul(spatialWeight)
            .toConst(`aoFiltTapW_${tapIdx}`);
          aoSum.addAssign(aoTap.mul(wBilateral));
          weightSum.addAssign(wBilateral);
        }
      }

      const filtered = max(aoSum.div(max(weightSum, 1e-4)), float(0.24));
      outAo.assign(mix(float(1.0), filtered, uAoBlend));
    });
    return outAo;
  })();
}

export interface AoAndCreaseOptions {
  readonly sceneColor: Node<'vec4'>;
  readonly sceneDepth: TextureNode;
  readonly uInvResolution: UniformNode<'vec2', THREE.Vector2>;
  readonly uCamNear: UniformNode<'float', number>;
  readonly uCamFar: UniformNode<'float', number>;
  readonly uIsOrtho: UniformNode<'float', number>;
  readonly uCreaseBlend: UniformNode<'float', number>;
  readonly uContactShadowBlend: UniformNode<'float', number>;
  readonly uViewSunDir: UniformNode<'vec3', THREE.Vector3>;
  readonly uProjMatrix: UniformNode<'mat4', THREE.Matrix4>;
  readonly uInvProjMatrix: UniformNode<'mat4', THREE.Matrix4>;
}

export interface AgxOklabShaperOptions {
  readonly hdrInput: Node<'vec4'>;
  readonly uExposure: UniformNode<'float', number>;
  readonly uContrast: UniformNode<'float', number>;
  readonly uSaturation: UniformNode<'float', number>;
  readonly uTopDownBlend: UniformNode<'float', number>;
  readonly uHubTone: UniformNode<'float', number>;
}

export interface CasResult {
  readonly node: Node<'vec4'>;
  readonly ownedRttNode: TextureNode | null;
}

/**
 * Combines 6-tap screen-space contact shadows with 2nd-order Depth-Laplacian
 * industrial crease darkening & convex bevel catchlight in linear HDR before Bloom.
 * (Indirect-only GTAO runs inside ScenePass via `builtinAOContext`.)
 */
export function buildAoAndCreaseNode({
  sceneColor,
  sceneDepth,
  uInvResolution,
  uCamNear,
  uCamFar,
  uIsOrtho,
  uCreaseBlend,
  uContactShadowBlend,
  uViewSunDir,
  uProjMatrix,
  uInvProjMatrix,
}: AoAndCreaseOptions): Node<'vec4'> {
  const sampleViewDist = createViewDistSampler(sceneDepth, uCamNear, uCamFar, uIsOrtho);

  return Fn(() => {
    const col = sceneColor.toVar('postSceneColor');
    const litRgb = col.rgb.toVar('postAoLitRgb');

    // Coherent scalar-uniform + explored-FoW guard: skips all 11 full-res depth loads
    // across 100% of Hub frames, Low-preset frames, unexplored FoW shroud, and far sky.
    // (`col.a` carries `postExpMask` written by `applyFtdFog` on opaque Battle geometry,
    // while Hub opaque passes output `a == 1`.)
    If(max(uCreaseBlend, uContactShadowBlend).greaterThan(0.001), () => {
      const exploredGuard = smoothstep(0.12, 0.75, col.a).toConst('postExploredGuard');
      const luma = dot(col.rgb, vec3(0.2126, 0.7152, 0.0722)).toConst('postHdrLuma');
      const emissiveGuard = smoothstep(1.35, 2.5, luma).oneMinus().toConst('postEmissiveGuard');
      const pixelGuard = exploredGuard.mul(emissiveGuard).toConst('postPixelGuard');

      If(pixelGuard.greaterThan(0.001), () => {
        const uvCenter = clamp(screenUV, UV_MIN, UV_MAX).toConst('postAoUvCenter');
        const rawDepthC = sceneDepth.sample(uvCenter).r.toConst('postRawDepthC');
        const zC = rawDepthToViewDist(rawDepthC, uCamNear, uCamFar, uIsOrtho).toConst(
          'postViewDistC',
        );
        const distFade = float(1.0)
          .sub(smoothstep(45.0, 135.0, abs(zC)))
          .toConst('postDistFade');

        If(distFade.greaterThan(0.001), () => {
          const contactDistFade = float(1.0).sub(smoothstep(24.0, 62.0, abs(zC)));
          const contactStr = uContactShadowBlend.mul(contactDistFade).mul(pixelGuard).mul(0.42);
          If(contactStr.greaterThan(0.001), () => {
            // 6-tap Screen-Space Contact Shadow raymarch toward sun in view space (persp battle only).
            const viewPosC = getViewPosition(uvCenter, rawDepthC, uInvProjMatrix).toConst(
              'postContactVP',
            );
            const jitter = interleavedGradientNoise(screenCoordinate).mul(0.55).add(0.45);
            const contactOcc = float(0.0).toVar('postContactOcc');
            const stepLen = float(0.088);

            for (let s = 1; s <= 6; s++) {
              const marchDist = float(s).sub(0.35).add(jitter.mul(0.35)).mul(stepLen);
              const rayView = viewPosC.add(uViewSunDir.mul(marchDist));
              const rayClip = uProjMatrix.mul(vec4(rayView, 1.0));
              const rayUv = clamp(getScreenPositionFromClip(rayClip), UV_MIN, UV_MAX).toConst(
                `postContactUv_${s}`,
              );
              const sampleDist = sampleViewDist(rayUv).toConst(`postContactZ_${s}`);
              const rayDist = rayView.z.negate();
              const depthDiff = rayDist.sub(sampleDist);
              const hit = smoothstep(0.014, 0.042, depthDiff).mul(
                float(1.0).sub(smoothstep(0.14, 0.32, depthDiff)),
              );
              contactOcc.assign(max(contactOcc, hit));
            }
            litRgb.mulAssign(float(1.0).sub(contactOcc.mul(contactStr)));
          });

          const creaseStrength = distFade
            .mul(pixelGuard)
            .mul(uCreaseBlend)
            .toConst('postCreaseStr');
          If(creaseStrength.greaterThan(0.001), () => {
            // 2nd-order Depth-Laplacian on positive view distances:
            // lap < 0 => concave seam, lap > 0 => convex bevel ridge (depth jumps suppressed).
            const depthTexel = uInvResolution.toConst('postDepthTexel');
            const zL = sampleViewDist(clamp(uvCenter.sub(vec2(depthTexel.x, 0.0)), UV_MIN, UV_MAX));
            const zR = sampleViewDist(clamp(uvCenter.add(vec2(depthTexel.x, 0.0)), UV_MIN, UV_MAX));
            const zU = sampleViewDist(clamp(uvCenter.sub(vec2(0.0, depthTexel.y)), UV_MIN, UV_MAX));
            const zD = sampleViewDist(clamp(uvCenter.add(vec2(0.0, depthTexel.y)), UV_MIN, UV_MAX));
            const lapDenom = max(abs(zC).mul(0.028), 0.14);
            const lap = zL.add(zR).add(zU).add(zD).sub(zC.mul(4.0)).div(lapDenom);
            const maxBehind = max(max(zL, zR), max(zU, zD)).sub(zC).max(0.0);
            const sil = smoothstep(0.65, 1.85, maxBehind.div(max(abs(zC).mul(0.045), 0.25)));
            const concave = smoothstep(0.55, 1.9, lap.negate()).mul(sil.oneMinus());
            const convex = smoothstep(0.55, 1.9, lap).mul(sil.oneMinus());
            const seamFactor = float(1.0)
              .sub(concave.mul(0.05).mul(creaseStrength))
              .mul(float(1.0).add(convex.mul(0.06).mul(creaseStrength)));
            litRgb.mulAssign(seamFactor);
          });
        });
      });
    });

    return vec4(litRgb, float(1.0));
  })();
}

/**
 * World-aware display transform in a single TSL graph (no RenderPipeline rebuild
 * on Hub <-> Battle switches):
 *   - Hub (`uHubTone == 1`): AgX Base + mild display-space ASC-CDL grade
 *   - Battle (`uHubTone == 0`): 0.18-pivoted daylight grade + Zero-Toe Khronos PBR
 *     Neutral highlight shoulder (1:1 faithful albedo/whites without dark-toe crush)
 */
export function buildAgxOklabShaperNode({
  hdrInput,
  uExposure,
  uContrast,
  uSaturation,
  uTopDownBlend,
  uHubTone,
}: AgxOklabShaperOptions): Node<'vec4'> {
  return Fn(() => {
    const exposed = max(hdrInput.rgb.mul(uExposure), vec3(0.0)).toConst('postAgxExposed');
    const outRgb = vec3(0.0).toVar('postTonedRgb');

    // Wave-coherent scalar-uniform branch (`uHubTone` is strictly 0 or 1 per frame)
    // so Battle never evaluates Hub's 6th-order AgX + Rec.2020 matrices and vice versa.
    If(uHubTone.greaterThan(0.5), () => {
      // Hub path: AgX Base + display-space ASC-CDL look + AgXOutset + gamma 2.2 linearization.
      const inset = AGX_INSET_MATRIX.mul(LINEAR_SRGB_TO_LINEAR_REC2020.mul(exposed));
      const logScaled = clamp(
        log2(max(inset, vec3(1e-10)))
          .sub(AGX_MIN_EV)
          .div(AGX_MAX_EV.sub(AGX_MIN_EV)),
        0.0,
        1.0,
      ).toConst('postAgxLog');

      const x2 = logScaled.mul(logScaled).toConst('postAgxX2');
      const x4 = x2.mul(x2).toConst('postAgxX4');
      const agxDisp = float(15.5)
        .mul(x4.mul(x2))
        .sub(x4.mul(logScaled).mul(40.14))
        .add(
          x4
            .mul(31.96)
            .sub(x2.mul(logScaled).mul(6.868))
            .add(x2.mul(0.4298).add(logScaled.mul(0.1191).sub(0.00232))),
        )
        .toConst('postAgxBaseDisp');

      const pExcess = max(uContrast.sub(1.0), 0.0).toConst('postAgxPunchExcess');
      const powerVec = vec3(
        float(1.0).add(pExcess),
        float(1.0).add(pExcess),
        float(1.0).add(pExcess.mul(0.94)),
      );
      const cdlCurved = pow(max(agxDisp, vec3(1e-6)), powerVec).toConst('postAgxCdlCurved');

      const dispLuma = dot(cdlCurved, vec3(0.2126, 0.7152, 0.0722));
      const chromaVec = cdlCurved.sub(vec3(dispLuma)).toConst('postAgxChroma');
      const chromaMag = length(chromaVec);
      const excessChroma = max(chromaMag.sub(0.22), 0.0).div(0.22);
      const shoulder = float(1.0).div(
        sqrt(float(1.0).add(excessChroma.mul(excessChroma).mul(0.22))),
      );
      const satGain = max(uSaturation.sub(uTopDownBlend.mul(0.05)), 0.0).mul(shoulder);
      const gradedDisp = clamp(vec3(dispLuma).add(chromaVec.mul(satGain)), vec3(0.0), vec3(1.0));

      const outsetRgb = AGX_OUTSET_MATRIX.mul(gradedDisp);
      const linearRec2020 = pow(max(vec3(0.0), outsetRgb), vec3(2.2));
      outRgb.assign(clamp(LINEAR_REC2020_TO_LINEAR_SRGB.mul(linearRec2020), vec3(0.0), vec3(1.0)));
    }).Else(() => {
      // Battle path: 0.18 mid-grey contrast pivot + luma-preserving saturation +
      // Zero-Toe Khronos rational shoulder (StartCompression = 0.78, Desaturation = 0.15).
      const pivoted = pow(max(exposed, vec3(1e-5)).div(0.18), vec3(uContrast))
        .mul(0.18)
        .toConst('postBattlePivoted');
      const battleLuma = dot(pivoted, vec3(0.2126, 0.7152, 0.0722));
      const battleChroma = pivoted.sub(vec3(battleLuma));
      const effBattleSat = max(uSaturation.sub(uTopDownBlend.mul(0.04)), 0.0);
      const graded = max(vec3(battleLuma).add(battleChroma.mul(effBattleSat)), vec3(0.0)).toConst(
        'postBattleGraded',
      );
      const startCompression = float(0.78);
      const d = float(0.22);
      const peak = max(graded.r, max(graded.g, graded.b)).toConst('postBattlePeak');
      const pSafe = max(peak, startCompression).toConst('postBattlePSafe');
      const newPeak = float(1.0)
        .sub(d.mul(d).div(pSafe.add(d.sub(startCompression))))
        .toConst('postBattleNewPeak');
      const scaled = graded.mul(newPeak.div(max(pSafe, 1e-5)));
      const desatG = float(1.0).sub(float(1.0).div(float(0.15).mul(pSafe.sub(newPeak)).add(1.0)));
      const compressed = mix(scaled, vec3(newPeak), desatG);
      outRgb.assign(
        clamp(select(peak.greaterThan(startCompression), compressed, graded), vec3(0.0), vec3(1.0)),
      );
    });

    return vec4(outRgb, hdrInput.a);
  })();
}

/**
 * Post-tonemap 5-tap AMD FidelityFX CAS micro-sharpening + IGN +-0.5/255
 * dither before DeployPortalNode and sRGB output conversion.
 */
export function buildCasAndIgnDitherNode(
  inputNode: Node<'vec4'>,
  uCasStrength: UniformNode<'float', number>,
  uInvResolution: UniformNode<'vec2', THREE.Vector2>,
): CasResult {
  const texNode = convertToTexture(inputNode);
  const ownedRttNode = texNode !== inputNode && isRttTextureNode(texNode) ? texNode : null;

  const node = Fn(() => {
    const uvCenter = clamp(screenUV, UV_MIN, UV_MAX).toConst('casUvCenter');
    const texel = uInvResolution.toConst('casTexel');

    const c = texNode.sample(uvCenter).toConst('casC');
    const n = texNode
      .sample(clamp(uvCenter.sub(vec2(0.0, texel.y)), UV_MIN, UV_MAX))
      .rgb.toConst('casN');
    const s = texNode
      .sample(clamp(uvCenter.add(vec2(0.0, texel.y)), UV_MIN, UV_MAX))
      .rgb.toConst('casS');
    const w = texNode
      .sample(clamp(uvCenter.sub(vec2(texel.x, 0.0)), UV_MIN, UV_MAX))
      .rgb.toConst('casW');
    const e = texNode
      .sample(clamp(uvCenter.add(vec2(texel.x, 0.0)), UV_MIN, UV_MAX))
      .rgb.toConst('casE');

    const minRgb = min(c.rgb, min(min(n, s), min(w, e)));
    const maxRgb = max(c.rgb, max(max(n, s), max(w, e)));
    const contrastHeadroom = min(minRgb, float(1.0).sub(maxRgb)).div(max(maxRgb, vec3(1e-5)));
    const amp = sqrt(clamp(contrastHeadroom, vec3(0.0), vec3(1.0)));
    const weight = amp.mul(uCasStrength.mul(-0.18));
    const sharpened = c.rgb
      .add(n.add(s).add(w).add(e).mul(weight))
      .div(vec3(1.0).add(weight.mul(4.0)));

    const ign = interleavedGradientNoise(screenCoordinate).sub(0.5).div(255.0);
    const outRgb = clamp(sharpened.add(ign), vec3(0.0), vec3(1.0));
    return vec4(outRgb, c.a);
  })();

  return { node, ownedRttNode };
}

/**
 * Zero-RTT inline IGN +-0.5/255 dither used on Low preset when all heavy post
 * stages (AO, Bloom, Shadows, SMAA) are disabled, avoiding an extra full-screen
 * `convertToTexture` render target allocation and 5-tap CAS bandwidth per frame.
 */
export function buildInlineIgnDitherNode(inputNode: Node<'vec4'>): CasResult {
  const node = Fn(() => {
    const c = inputNode.toConst('ignInlineC');
    const ign = interleavedGradientNoise(screenCoordinate).sub(0.5).div(255.0);
    return vec4(clamp(c.rgb.add(ign), vec3(0.0), vec3(1.0)), c.a);
  })();
  return { node, ownedRttNode: null };
}
