// TSL post-processing finishing stages for RenderPipeline:
//   1. Dual-camera linear view distance + 9-tap depth-bilateral AO spatial filter
//   2. 2nd-order Depth-Laplacian industrial crease & silhouette pass
//   3. Unified AgX tone mapping + Perceptual Oklab shaper (contrast + chroma roll-off)
//   4. 5-tap AMD FidelityFX CAS micro-sharpening + IGN +-0.5/255 dither
//
// All texture samples and depth conversions are materialized in uniform control
// flow before any conditional/output step so WGSL derivatives remain well-defined.
import type { Node, TextureNode, UniformNode } from 'three/webgpu';
import type * as THREE from 'three';
import {
  abs,
  agxToneMapping,
  clamp,
  convertToTexture,
  dot,
  exp,
  float,
  Fn,
  interleavedGradientNoise,
  length,
  max,
  min,
  mix,
  orthographicDepthToViewZ,
  perspectiveDepthToViewZ,
  pow,
  screenCoordinate,
  screenUV,
  smoothstep,
  sqrt,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';

const UV_MIN = vec2(0.001, 0.001);
const UV_MAX = vec2(0.999, 0.999);

// Canonical Björn Ottosson Oklab transform rows (linear sRGB <-> LMS <-> Oklab).
const RGB_TO_LMS_0 = vec3(0.4122214708, 0.5363325363, 0.0514459929);
const RGB_TO_LMS_1 = vec3(0.2119034982, 0.6806995451, 0.1073969566);
const RGB_TO_LMS_2 = vec3(0.0883024619, 0.2817188376, 0.6299787005);

const LMS_TO_OKLAB_L = vec3(0.2104542553, 0.793617785, -0.0040720468);
const LMS_TO_OKLAB_A = vec3(1.9779984951, -2.428592205, 0.4505937099);
const LMS_TO_OKLAB_B = vec3(0.0259040371, 0.7827717662, -0.808675766);

const OKLAB_TO_LMS_0 = vec3(1.0, 0.3963377774, 0.2158037573);
const OKLAB_TO_LMS_1 = vec3(1.0, -0.1055613458, -0.0638541728);
const OKLAB_TO_LMS_2 = vec3(1.0, -0.0894841775, -1.291485548);

const LMS_TO_RGB_0 = vec3(4.0767416621, -3.3077115913, 0.2309699292);
const LMS_TO_RGB_1 = vec3(-1.2684380046, 2.6097574011, -0.3413193965);
const LMS_TO_RGB_2 = vec3(-0.0041960863, -0.7034186147, 1.707614701);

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

export interface AoAndCreaseOptions {
  readonly sceneColor: Node<'vec4'>;
  readonly sceneDepth: TextureNode;
  readonly aoTexNode: TextureNode | null;
  readonly uInvResolution: UniformNode<'vec2', THREE.Vector2>;
  readonly uCamNear: UniformNode<'float', number>;
  readonly uCamFar: UniformNode<'float', number>;
  readonly uIsOrtho: UniformNode<'float', number>;
  readonly uAoBlend: UniformNode<'float', number>;
  readonly uCreaseBlend: UniformNode<'float', number>;
}

export interface AgxOklabShaperOptions {
  readonly hdrInput: Node<'vec4'>;
  readonly uExposure: UniformNode<'float', number>;
  readonly uContrast: UniformNode<'float', number>;
  readonly uSaturation: UniformNode<'float', number>;
  readonly uTopDownBlend: UniformNode<'float', number>;
}

export interface CasResult {
  readonly node: Node<'vec4'>;
  readonly ownedRttNode: TextureNode | null;
}

function isOwnedRttTexture(node: TextureNode): boolean {
  return (
    'isRTTNode' in node &&
    (node as { readonly isRTTNode?: unknown }).isRTTNode === true &&
    'dispose' in node &&
    typeof (node as { dispose?: unknown }).dispose === 'function'
  );
}

/**
 * Combines 9-tap depth-bilateral AO spatial denoising with 2nd-order
 * Depth-Laplacian industrial crease darkening, convex bevel catchlight, and
 * silhouette edge separation in linear HDR before Bloom.
 */
export function buildAoAndCreaseNode({
  sceneColor,
  sceneDepth,
  aoTexNode,
  uInvResolution,
  uCamNear,
  uCamFar,
  uIsOrtho,
  uAoBlend,
  uCreaseBlend,
}: AoAndCreaseOptions): Node<'vec4'> {
  const sampleViewDist = (uvCoord: Node<'vec2'>): Node<'float'> => {
    const rawDepth = sceneDepth.sample(uvCoord).r;
    const vzPersp = perspectiveDepthToViewZ(rawDepth, uCamNear, uCamFar);
    const vzOrtho = orthographicDepthToViewZ(rawDepth, uCamNear, uCamFar);
    return mix(vzPersp, vzOrtho, uIsOrtho).negate().max(0.0);
  };

  return Fn(() => {
    const uvCenter = clamp(screenUV, UV_MIN, UV_MAX).toConst('postAoUvCenter');
    const depthTexel = uInvResolution.toConst('postDepthTexel');

    const col = sceneColor.toVar('postSceneColor');
    const zC = sampleViewDist(uvCenter).toVar('postViewDistC');
    const zL = sampleViewDist(clamp(uvCenter.sub(vec2(depthTexel.x, 0.0)), UV_MIN, UV_MAX)).toVar(
      'postViewDistL',
    );
    const zR = sampleViewDist(clamp(uvCenter.add(vec2(depthTexel.x, 0.0)), UV_MIN, UV_MAX)).toVar(
      'postViewDistR',
    );
    const zU = sampleViewDist(clamp(uvCenter.sub(vec2(0.0, depthTexel.y)), UV_MIN, UV_MAX)).toVar(
      'postViewDistU',
    );
    const zD = sampleViewDist(clamp(uvCenter.add(vec2(0.0, depthTexel.y)), UV_MIN, UV_MAX)).toVar(
      'postViewDistD',
    );

    const luma = dot(col.rgb, vec3(0.2126, 0.7152, 0.0722)).toConst('postHdrLuma');
    const emissiveGuard = smoothstep(1.35, 2.5, luma).oneMinus().toConst('postEmissiveGuard');
    const distFade = float(1.0)
      .sub(smoothstep(45.0, 135.0, abs(zC)))
      .toConst('postDistFade');
    const exploredGuard = smoothstep(0.12, 0.75, col.a).toConst('postExploredGuard');

    const litRgb = col.rgb.toVar('postAoLitRgb');

    if (aoTexNode !== null) {
      // GTAO runs at dyadic resolutionScale = 0.5, so one AO texel spans 2 full-res pixels.
      const aoTexel = depthTexel.mul(2.0).toConst('postAoTexel');
      const aoSum = float(0.0).toVar('postAoSum');
      const weightSum = float(0.0).toVar('postAoWeightSum');

      for (const [tapIdx, [dx, dy, spatialWeight]] of BILATERAL_TAPS.entries()) {
        if (dx === 0 && dy === 0) {
          const aoCenter = aoTexNode.sample(uvCenter).r.toConst('postAoTapC');
          aoSum.addAssign(aoCenter.mul(spatialWeight));
          weightSum.addAssign(spatialWeight);
        } else {
          const tapUv = clamp(uvCenter.add(vec2(dx, dy).mul(aoTexel)), UV_MIN, UV_MAX).toConst(
            `postAoTapUv_${tapIdx}`,
          );
          const aoTap = aoTexNode.sample(tapUv).r.toConst(`postAoTapSample_${tapIdx}`);
          const zTap = sampleViewDist(tapUv).toConst(`postAoTapDepth_${tapIdx}`);
          const wBilateral = exp(abs(zTap.sub(zC)).negate().mul(3.5))
            .mul(spatialWeight)
            .toConst(`postAoTapWeight_${tapIdx}`);
          aoSum.addAssign(aoTap.mul(wBilateral));
          weightSum.addAssign(wBilateral);
        }
      }

      const filteredAo = aoSum.div(max(weightSum, 1e-4));
      const effectiveAo = mix(
        float(1.0),
        filteredAo,
        uAoBlend.mul(distFade).mul(emissiveGuard).mul(exploredGuard),
      );
      litRgb.mulAssign(effectiveAo);
    }

    // 2nd-order Depth-Laplacian on positive view distances:
    // lap < 0 => concave seam, lap > 0 => convex bevel ridge.
    const lapDenom = max(abs(zC).mul(0.028), 0.14);
    const lap = zL.add(zR).add(zU).add(zD).sub(zC.mul(4.0)).div(lapDenom).toConst('postDepthLap');
    const maxBehind = max(max(zL, zR), max(zU, zD)).sub(zC).max(0.0);
    const sil = smoothstep(0.65, 1.85, maxBehind.div(max(abs(zC).mul(0.045), 0.25))).toConst(
      'postSilhouette',
    );
    const concave = smoothstep(0.55, 1.9, lap.negate()).mul(sil.oneMinus());
    const convex = smoothstep(0.55, 1.9, lap).mul(sil.oneMinus());
    const creaseStrength = distFade
      .mul(emissiveGuard)
      .mul(exploredGuard)
      .mul(uCreaseBlend)
      .toConst('postCreaseStr');

    const seamFactor = float(1.0)
      .sub(concave.mul(0.2).mul(creaseStrength))
      .mul(float(1.0).add(convex.mul(0.11).mul(creaseStrength)))
      .mul(float(1.0).sub(sil.mul(0.14).mul(creaseStrength)));

    return vec4(litRgb.mul(seamFactor), float(1.0));
  })();
}

/**
 * Applies unified AgX tone mapping followed by a perceptual Oklab shaper
 * (midtone contrast pivoted at L = 0.50, high-chroma soft shoulder roll-off,
 * and a subtle top-down tactical saturation calm).
 */
export function buildAgxOklabShaperNode({
  hdrInput,
  uExposure,
  uContrast,
  uSaturation,
  uTopDownBlend,
}: AgxOklabShaperOptions): Node<'vec4'> {
  return Fn(() => {
    const toned = vec3(0.0, 0.0, 0.0).toVar('postAgxRgb');
    toned.assign(agxToneMapping(hdrInput.rgb, uExposure));

    const lms = vec3(dot(RGB_TO_LMS_0, toned), dot(RGB_TO_LMS_1, toned), dot(RGB_TO_LMS_2, toned));
    const lmsCbrt = pow(max(lms, vec3(1e-7)), vec3(1.0 / 3.0)).toConst('postLmsCbrt');

    const okL = dot(LMS_TO_OKLAB_L, lmsCbrt).toConst('postOkL');
    const okA = dot(LMS_TO_OKLAB_A, lmsCbrt).toConst('postOkA');
    const okB = dot(LMS_TO_OKLAB_B, lmsCbrt).toConst('postOkB');

    // Taper contrast smoothly near black/white to avoid crushing shadows or clipping highlights.
    const midWeight = smoothstep(0.0, 0.06, okL).mul(smoothstep(1.0, 0.94, okL));
    const pivotedL = okL.sub(0.5).mul(uContrast).add(0.5);
    const shapedL = clamp(mix(okL, pivotedL, midWeight), 0.0, 1.0);

    const chroma = length(vec2(okA, okB));
    const excessChroma = max(chroma.sub(0.16), 0.0).div(0.16);
    const chromaRoll = float(1.0).div(
      sqrt(float(1.0).add(excessChroma.mul(excessChroma).mul(0.25))),
    );
    const satScale = max(uSaturation.sub(uTopDownBlend.mul(0.04)), 0.0);
    const abGain = chromaRoll.mul(satScale);

    const okLab = vec3(shapedL, okA.mul(abGain), okB.mul(abGain));
    const lmsPrime = vec3(
      dot(OKLAB_TO_LMS_0, okLab),
      dot(OKLAB_TO_LMS_1, okLab),
      dot(OKLAB_TO_LMS_2, okLab),
    ).max(vec3(0.0));
    const lmsBack = lmsPrime.mul(lmsPrime).mul(lmsPrime).toConst('postLmsBack');

    const rgbOut = clamp(
      vec3(dot(LMS_TO_RGB_0, lmsBack), dot(LMS_TO_RGB_1, lmsBack), dot(LMS_TO_RGB_2, lmsBack)),
      vec3(0.0),
      vec3(1.0),
    );
    return vec4(rgbOut, hdrInput.a);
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
  const ownedRttNode = texNode !== inputNode && isOwnedRttTexture(texNode) ? texNode : null;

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
