// Final color composition consumes scene textures without taking ownership
// of the scene pass, the normal pre-pass or GTAO.
import * as THREE from 'three';
import { float, max, pow, renderOutput, uniform, vec3, vec4 } from 'three/tsl';
import { RenderPipeline, type Node, type WebGPURenderer } from 'three/webgpu';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { getBaseRendererContextNode } from '../stage-renderer';
import { disposeOwnedRttNode, disposeSmaaPassWithInternalRtt } from '../three-r187-internals';
import { deployPortal, type DeployPortalNode } from './deploy-portal-pass';
import type { PostLayout } from './post-config';
import {
  buildAgxOklabShaperNode,
  buildCasAndIgnDitherNode,
  buildInlineIgnDitherNode,
  type CasResult,
} from './post-grade-and-crease';
import type { createScenePasses } from './scene-passes';
import { HUB_TONE_EXPOSURE, lockStageRendererNoToneMapping } from './stage-tone';
import { VISUAL } from './visual';

const HUB_BLOOM = { bloomIntensity: 0.24, bloomRadius: 0.3 };
const HUB_CONTRAST = 1.06;
const HUB_SATURATION = 1.08;
const HUB_CAS_STRENGTH = 0.08;
const BATTLE_CAS_STRENGTH = 0.14;

// Isolate live RenderPipeline.render() from any concurrently-yielded compileAsync()
// prewarm: WebGPURenderer.compileAsync snapshots `_renderTarget` and `_mrt` but
// retains active `renderer.contextNode` across await yields, which otherwise flips
// `RenderObject.getDynamicCacheKey()` on live QuadMesh/Pass passes and forces
// full Bloom/SMAA/GTAO/Battle pipeline invalidation during & after prewarm.
function renderIsolatedPipeline(renderer: WebGPURenderer, pipeline: RenderPipeline): void {
  const prevRt = renderer.getRenderTarget();
  const prevMrt = renderer.getMRT();
  const prevContextNode = renderer.contextNode;
  const baseContextNode = getBaseRendererContextNode(renderer);
  renderer.setRenderTarget(null);
  renderer.setMRT(null);
  if (baseContextNode !== undefined) {
    renderer.contextNode = baseContextNode;
  }
  try {
    pipeline.render();
  } finally {
    renderer.contextNode = prevContextNode;
    renderer.setRenderTarget(prevRt);
    renderer.setMRT(prevMrt);
  }
}

function computeTopDownSettledBlend(blend: number, hubActive: boolean): number {
  if (hubActive) return 0;
  return Math.max(0, Math.min(1, (blend - 0.85) / 0.15));
}

export function createOutputPasses(
  renderer: WebGPURenderer,
  {
    sceneColor,
    aoAndCreaseNode,
    filteredAoNode,
    uInvResolution,
  }: ReturnType<typeof createScenePasses>['inputs'],
  layout: Pick<PostLayout, 'bloom' | 'output'>,
) {
  const { post } = VISUAL;
  const uBloomStrength = uniform(post.bloomIntensity);
  const uBloomRadius = uniform(post.bloomRadius);
  const uBloomThreshold = uniform(post.bloomThreshold);
  const uContrast = uniform(post.contrast);
  const uSaturation = uniform(post.saturation);
  const uTopDownBlend = uniform(0);
  const uExposure = uniform(post.exposure);
  const uHubTone = uniform(0);
  const uCasStrength = uniform(BATTLE_CAS_STRENGTH);

  let bloomPass: ReturnType<typeof bloom> | null = null;
  let litNode: Node<'vec4'> = aoAndCreaseNode;
  if (layout.bloom) {
    bloomPass = bloom(aoAndCreaseNode, uBloomStrength, uBloomRadius, uBloomThreshold);
    bloomPass.smoothWidth.value = 0.12;
    litNode = vec4(aoAndCreaseNode.rgb.add(bloomPass.rgb), aoAndCreaseNode.a);
  }

  const tonedShapedNode = buildAgxOklabShaperNode({
    hdrInput: litNode,
    uExposure,
    uContrast,
    uSaturation,
    uTopDownBlend,
    uHubTone,
  });

  // SMAANode, CAS+IGN dither, and DeployPortalNode run only in 'beauty' mode;
  // skipping them under debug AOVs avoids allocating an orphaned convertToTexture
  // RTTNode and DeployPortal RenderTarget that diagnostic output never samples.
  let smaaPass: ReturnType<typeof smaa> | null = null;
  let casResult: CasResult | null = null;
  let portalNode: DeployPortalNode | null = null;
  let output: Node<'vec4'>;
  switch (layout.output) {
    case 'smaa':
    case 'cas':
    case 'inline': {
      let postAaNode: Node<'vec4'> = tonedShapedNode;
      if (layout.output === 'smaa') {
        smaaPass = smaa(tonedShapedNode);
        postAaNode = smaaPass.getTextureNode();
      }
      casResult =
        layout.output === 'inline'
          ? buildInlineIgnDitherNode(postAaNode)
          : buildCasAndIgnDitherNode(postAaNode, uCasStrength, uInvResolution);
      const portalSourceTexNode = smaaPass?.getTextureNode() ?? casResult.ownedRttNode;
      portalNode = deployPortal(casResult.node, portalSourceTexNode);
      output = portalNode;
      break;
    }
    case 'ao':
      if (filteredAoNode === null) throw new Error('AO output requires the GTAO pass');
      output = vec4(vec3(pow(max(filteredAoNode, float(0.0)), float(2.2))), float(1.0));
      break;
    case 'linear':
      output = vec4(pow(max(sceneColor.rgb, vec3(0.0)), vec3(2.2)), float(1.0));
      break;
    case 'graded':
      output = tonedShapedNode;
      break;
    case 'scene':
      output = vec4(sceneColor.rgb, float(1.0));
      break;
  }
  // Pitfall: R3F defaults `renderer.toneMapping = ACESFilmicToneMapping` on `<Canvas>`
  // mount. Locking `NoToneMapping` + `outputColorTransform = false` prevents double
  // tone-mapping on top of `tonedShapedNode` AND prevents mid-session `toneMapping` flips
  // from invalidating global TSL `NodeMaterial` cache keys (which stalls the GPU re-compiling
  // every scene pipeline).
  const outputNode = renderOutput(output, THREE.NoToneMapping, THREE.SRGBColorSpace);
  lockStageRendererNoToneMapping(renderer);
  const pipeline = new RenderPipeline(renderer, outputNode);
  pipeline.outputColorTransform = false;

  // Count only the passes contributed by the output, including the final draw.
  const passCount =
    (bloomPass !== null ? 1 : 0) +
    (smaaPass !== null ? 1 : 0) +
    (casResult?.ownedRttNode != null ? 1 : 0) +
    1;

  return {
    pipeline,
    passCount,
    supportsDeployPortal: portalNode !== null,
    render(blend: number, hubActive: boolean) {
      const targetContrast = hubActive ? HUB_CONTRAST : post.contrast;
      const targetSaturation = hubActive ? HUB_SATURATION : post.saturation;
      if (Math.abs(uContrast.value - targetContrast) > 1e-4) {
        uContrast.value = targetContrast;
      }
      if (Math.abs(uSaturation.value - targetSaturation) > 1e-4) {
        uSaturation.value = targetSaturation;
      }
      const targetTopDown = computeTopDownSettledBlend(blend, hubActive);
      if (Math.abs(uTopDownBlend.value - targetTopDown) > 1e-4) {
        uTopDownBlend.value = targetTopDown;
      }
      const targetExposure = hubActive ? HUB_TONE_EXPOSURE : post.exposure;
      if (Math.abs(uExposure.value - targetExposure) > 1e-4) {
        uExposure.value = targetExposure;
      }
      const targetHubTone = hubActive ? 1 : 0;
      if (uHubTone.value !== targetHubTone) {
        uHubTone.value = targetHubTone;
        const worldBloom = hubActive ? HUB_BLOOM : post;
        uBloomStrength.value = worldBloom.bloomIntensity;
        uBloomRadius.value = worldBloom.bloomRadius;
      }
      const targetCas = hubActive ? HUB_CAS_STRENGTH : BATTLE_CAS_STRENGTH;
      if (Math.abs(uCasStrength.value - targetCas) > 1e-4) {
        uCasStrength.value = targetCas;
      }
      portalNode?.syncBeforeRender();
      renderIsolatedPipeline(renderer, pipeline);
    },
    dispose() {
      pipeline.dispose();
      portalNode?.dispose();
      if (casResult?.ownedRttNode) disposeOwnedRttNode(casResult.ownedRttNode);
      if (smaaPass !== null) disposeSmaaPassWithInternalRtt(smaaPass);
      bloomPass?.dispose();
    },
  };
}
