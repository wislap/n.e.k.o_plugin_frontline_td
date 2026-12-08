// Native Three.js TSL RenderPipeline:
//   ScenePass (single-target color + depth; shares pipeline variants with ReflectorNode)
//   -> Depth-only GTAONode (half-res, Battle-only & perspective-only, linear emissive protection)
//   -> BloomNode (HDR linear threshold >= 1.05, optional)
//   -> Linear color grade (middle-gray 0.18 power-pivot contrast + saturation)
//   -> SMAANode anti-aliasing (optional; post-GTAO/Bloom/Grade, pre-sRGB per r187 SMAANode contract)
//   -> DeployPortalNode (mid-dive dual-buffer transition)
//   -> RenderPipeline.outputColorTransform (AgX/Neutral tone mapping + sRGB output)
//
// Software rasterizers (SwiftShader/llvmpipe) in interactive sessions skip the
// post pipeline so R3F renders directly without starving 4-vCPU CI runners;
// capture mode (?capture=) runs the full pipeline for baseline parity.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { RenderPipeline, type Node, type WebGPURenderer } from 'three/webgpu';
import {
  agxToneMapping,
  dot,
  float,
  Fn,
  If,
  mix,
  neutralToneMapping,
  pass,
  renderOutput,
  saturation,
  screenUV,
  smoothstep,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { isCaptureMode } from '../../client/capture-mode';
import { isBootPrewarmRenderGated, usePreloadStore } from '../../client/preload-store';
import { useUiStore } from '../../client/ui-store';
import { cameraTransitionState } from '../camera-transition';
import {
  FRAME_PRIORITY,
  activeSceneCameraRef,
  clearRenderPipelineIfMatch,
  getSceneCameras,
  resyncActiveSceneCamera,
  setRenderPipeline,
  type SceneCameras,
  type StageAntialiasMode,
  type StagePipelineHandle,
} from '../composer-ref';
import { isWebGPURenderer, type StageRenderer } from '../stage-renderer';
import { deployPortal, type DeployPortalNode } from './deploy-portal-pass';
import { isSoftwareRenderer } from './software-gl';
import { HUB_TONE_EXPOSURE, lockStageRendererNoToneMapping } from './stage-tone';
import { VISUAL } from './visual';

const HUB_CONTRAST = 1.06;
const HUB_SATURATION = 1.08;

interface PipelineBundle {
  readonly handle: StagePipelineHandle;
  readonly portalNode: DeployPortalNode;
  readonly syncFrameState: (blend: number, hubActive: boolean) => void;
}

// Keep RT and MRT isolated without swapping `renderer.contextNode` — replacing
// contextNode changes `contextNode.id` in `RenderObject.getDynamicCacheKey()` and
// causes 100% `nodeBuilderCache` misses against prewarmed pipelines.
function renderIsolatedPipeline(renderer: WebGPURenderer, pipeline: RenderPipeline): void {
  const prevRt = renderer.getRenderTarget();
  const prevMrt = renderer.getMRT();
  renderer.setRenderTarget(null);
  renderer.setMRT(null);
  try {
    pipeline.render();
  } finally {
    renderer.setRenderTarget(prevRt);
    renderer.setMRT(prevMrt);
  }
}

function disposeOwnedRttNode(node: unknown): void {
  if (
    typeof node === 'object' &&
    node !== null &&
    'isRTTNode' in node &&
    (node as { readonly isRTTNode?: unknown }).isRTTNode === true &&
    'dispose' in node &&
    typeof (node as { dispose?: unknown }).dispose === 'function'
  ) {
    (node as { dispose: () => void }).dispose();
  }
}

function createStagePipelineBundle(
  renderer: WebGPURenderer,
  initialScene: THREE.Scene,
  cameras: SceneCameras,
  aoEnabled: boolean,
  bloomEnabled: boolean,
  aaMode: StageAntialiasMode,
  initialHubActive: boolean,
): PipelineBundle {
  const { post } = VISUAL;
  const initialCamera = activeSceneCameraRef.current ?? cameras.persp;
  const initialAoActive = aoEnabled && !initialHubActive && cameraTransitionState.blend < 1;

  const uAoBlend = uniform(initialAoActive ? 1 : 0);
  const uBloomStrength = uniform(post.bloomIntensity);
  const uBloomRadius = uniform(post.bloomRadius);
  const uBloomThreshold = uniform(post.bloomThreshold);
  const uContrast = uniform(initialHubActive ? HUB_CONTRAST : post.contrast);
  const uSaturation = uniform(initialHubActive ? HUB_SATURATION : post.saturation);
  const uHubTone = uniform(initialHubActive ? 1 : 0);
  const uExposure = uniform(initialHubActive ? HUB_TONE_EXPOSURE : post.exposure);

  const state = { aoActive: initialAoActive, aoWarmed: false };

  const scenePass = pass(initialScene, initialCamera);

  let aoPass: ReturnType<typeof ao> | null = null;
  if (aoEnabled) {
    const sceneDepth = scenePass.getTextureNode('depth');
    const gtao = ao(sceneDepth, sceneDepth, cameras.persp);
    // @types/three types ao's normalNode as non-null even though GTAONode reconstructs
    // normals from depth when normalNode === null; clear before setup() builds the shader.
    Reflect.set(gtao, 'normalNode', null);
    gtao.resolutionScale = 0.6;
    gtao.radius.value = post.aoRadius;
    gtao.scale.value = post.aoIntensity;
    gtao.samples.value = 8;
    gtao.useTemporalFiltering = false;
    const origAoUpdate = gtao.updateBefore.bind(gtao);
    gtao.updateBefore = (frame) => {
      // Run once while uAoBlend === 0 so GTAO pipelines warm during boot without
      // darkening the Hub, then skip all subsequent Hub frames cleanly.
      if (!state.aoActive && state.aoWarmed) return undefined;
      state.aoWarmed = true;
      return origAoUpdate(frame);
    };
    aoPass = gtao;
  }

  const sceneColor = scenePass.getTextureNode('output');

  let aoLitNode: Node<'vec4'> = sceneColor;
  if (aoPass !== null) {
    const aoSample = aoPass.getTextureNode().sample(screenUV).r;
    const luma = dot(sceneColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    const emissiveGuard = smoothstep(1.35, 2.5, luma).oneMinus();
    const effectiveAo = mix(float(1.0), aoSample, uAoBlend.mul(emissiveGuard));
    aoLitNode = vec4(sceneColor.rgb.mul(effectiveAo), sceneColor.a);
  }

  let bloomPass: ReturnType<typeof bloom> | null = null;
  let litNode: Node<'vec4'> = aoLitNode;
  if (bloomEnabled) {
    bloomPass = bloom(aoLitNode, uBloomStrength, uBloomRadius, uBloomThreshold);
    bloomPass.smoothWidth.value = 0.12;
    litNode = vec4(aoLitNode.rgb.add(bloomPass.rgb), aoLitNode.a);
  }

  // Middle-gray (0.18) power-pivot contrast in linear HDR preserves dark shadowed
  // values cleanly without clipping low-luminance surfaces to zero.
  const contrastedRgb = litNode.rgb.max(1e-5).div(0.18).pow(uContrast).mul(0.18);
  const gradedNode = vec4(saturation(contrastedRgb, uSaturation).max(0.0), litNode.a);

  // SMAANode runs after GTAO -> Bloom -> Grade so silhouette edges align with
  // depth-based AO and contrast-lifted midtones clear SMAA_THRESHOLD (0.1), while
  // still preceding RenderPipeline.outputColorTransform (AgX + sRGB) per r187 contract.
  let smaaPass: ReturnType<typeof smaa> | null = null;
  let postAaNode: Node<'vec4'> = gradedNode;
  if (aaMode === 'smaa') {
    smaaPass = smaa(gradedNode);
    postAaNode = smaaPass.getTextureNode();
  }

  const portalNode = deployPortal(postAaNode);

  // Switch AgX (Hub) <-> Neutral (Battle) via uniform inside TSL instead of mutating
  // renderer.toneMapping, so RenderPipeline._updateContext() never invalidates and
  // recompiles all post-process pipelines on world transitions.
  const tonedOutput = Fn(() => {
    const out = vec3(0.0, 0.0, 0.0).toVar('stageToneRgb');
    If(uHubTone.greaterThan(0.5), () => {
      out.assign(agxToneMapping(portalNode.rgb, uExposure));
    }).Else(() => {
      out.assign(neutralToneMapping(portalNode.rgb, uExposure));
    });
    return vec4(out, portalNode.a);
  })();
  const outputNode = renderOutput(tonedOutput, THREE.NoToneMapping, THREE.SRGBColorSpace);
  lockStageRendererNoToneMapping(renderer);
  const pipeline = new RenderPipeline(renderer, outputNode);
  pipeline.outputColorTransform = false;

  const passCount =
    1 + (aoPass !== null ? 1 : 0) + (aaMode !== 'none' ? 1 : 0) + (bloomPass !== null ? 1 : 0) + 1;

  const handle: StagePipelineHandle = {
    pipeline,
    scenePass,
    passCount,
    setCamera(camera) {
      scenePass.camera = camera;
    },
    setScene(nextScene) {
      if (scenePass.scene !== nextScene) {
        scenePass.scene = nextScene;
      }
    },
    getPrewarmTargets() {
      return [scenePass];
    },
    dispose() {
      portalNode.dispose();
      if (smaaPass !== null) {
        // smaa(gradedNode) allocates an internal RTTNode via convertToTexture() that
        // SMAANode.dispose() does not free; release it explicitly (ADR 0050).
        disposeOwnedRttNode(smaaPass.textureNode);
        smaaPass.dispose();
      }
      bloomPass?.dispose();
      aoPass?.dispose();
      scenePass.dispose();
      pipeline.dispose();
    },
  };

  return {
    handle,
    portalNode,
    syncFrameState(blend, hubActive) {
      // Disable GTAO in the dark Orbital Bridge Hub (Decision 6A): Hub lighting is
      // studio-baked + directional, and disabling GTAO eliminates facial darkening
      // on VRM avatars while skipping the half-res depth AO pass on every Hub frame.
      const aoActive = aoEnabled && !hubActive && blend < 1;
      state.aoActive = aoActive;
      const targetBlend = aoActive ? 1 - blend : 0;
      if (Math.abs(uAoBlend.value - targetBlend) > 1e-4) {
        uAoBlend.value = targetBlend;
      }
      const targetContrast = hubActive ? HUB_CONTRAST : post.contrast;
      const targetSaturation = hubActive ? HUB_SATURATION : post.saturation;
      if (Math.abs(uContrast.value - targetContrast) > 1e-4) {
        uContrast.value = targetContrast;
      }
      if (Math.abs(uSaturation.value - targetSaturation) > 1e-4) {
        uSaturation.value = targetSaturation;
      }
      const targetHubTone = hubActive ? 1 : 0;
      if (uHubTone.value !== targetHubTone) {
        uHubTone.value = targetHubTone;
      }
      const targetExposure = hubActive ? HUB_TONE_EXPOSURE : post.exposure;
      if (Math.abs(uExposure.value - targetExposure) > 1e-4) {
        uExposure.value = targetExposure;
      }
    },
  };
}

function PostEffectsPipeline({
  renderer,
  cameras,
  aoEnabled,
  bloomEnabled,
  aaMode,
  hubActive,
  activeScene,
}: {
  readonly renderer: WebGPURenderer;
  readonly cameras: SceneCameras;
  readonly aoEnabled: boolean;
  readonly bloomEnabled: boolean;
  readonly aaMode: StageAntialiasMode;
  readonly hubActive: boolean;
  readonly activeScene: THREE.Scene;
}) {
  const bundleRef = useRef<PipelineBundle | null>(null);
  const hubActiveRef = useRef(hubActive);
  const activeSceneRef = useRef(activeScene);
  const initialSceneRef = useRef(activeScene);
  useLayoutEffect(() => {
    hubActiveRef.current = hubActive;
  }, [hubActive]);
  useLayoutEffect(() => {
    activeSceneRef.current = activeScene;
    bundleRef.current?.handle.setScene?.(activeScene);
  }, [activeScene]);

  useLayoutEffect(() => {
    const bundle = createStagePipelineBundle(
      renderer,
      initialSceneRef.current,
      cameras,
      aoEnabled,
      bloomEnabled,
      aaMode,
      hubActiveRef.current,
    );
    bundle.handle.setScene?.(activeSceneRef.current);
    bundleRef.current = bundle;
    setRenderPipeline(bundle.handle, renderer);
    resyncActiveSceneCamera(renderer);
    return () => {
      clearRenderPipelineIfMatch(bundle.handle, renderer);
      if (bundleRef.current === bundle) {
        bundleRef.current = null;
      }
      bundle.handle.dispose?.();
    };
  }, [aaMode, aoEnabled, bloomEnabled, cameras, renderer]);

  // FRAME_PRIORITY.POST_RENDER (1) owns the frame render (disabling R3F's
  // built-in gl.render) after StageTransitionDirector (-510), CameraRig (-500),
  // and HubAvatarRig (-490) have synced cameras and portal uniforms.
  useFrame(() => {
    if (isBootPrewarmRenderGated(usePreloadStore.getState())) {
      return;
    }
    const bundle = bundleRef.current;
    if (bundle === null) return;
    bundle.handle.setScene?.(activeSceneRef.current);
    bundle.syncFrameState(cameraTransitionState.blend, hubActiveRef.current);
    bundle.portalNode.syncBeforeRender();
    renderIsolatedPipeline(renderer, bundle.handle.pipeline);
  }, FRAME_PRIORITY.POST_RENDER);

  return null;
}

export function PostEffects({
  hubActive = false,
  activeScene,
}: {
  readonly hubActive?: boolean;
  readonly activeScene?: THREE.Scene | undefined;
}) {
  const gl = useThree((s) => s.gl);
  const rootScene = useThree((s) => s.scene);
  const cameras = useMemo(() => getSceneCameras(gl), [gl]);
  const stageRenderer: StageRenderer = gl;
  const webgpu = isWebGPURenderer(stageRenderer);
  // Capture mode forces the full post chain on software rasterizers so
  // screenshot diffs cover every pass. Live interactive sessions skip
  // RenderPipeline + AA completely on software rasterizers to avoid
  // starving 4-vCPU CI runners.
  const software = useMemo(
    () => !isCaptureMode() && isSoftwareRenderer(stageRenderer),
    [stageRenderer],
  );
  const cost = useUiStore((s) => s.renderCost);
  const aaMode: StageAntialiasMode = cost.smaa ? 'smaa' : 'none';

  useEffect(() => {
    if (software || !webgpu) {
      setRenderPipeline(null, stageRenderer);
    }
  }, [software, stageRenderer, webgpu]);

  if (software || !webgpu) {
    return null;
  }

  return (
    <PostEffectsPipeline
      renderer={stageRenderer}
      cameras={cameras}
      aoEnabled={cost.n8ao}
      bloomEnabled={cost.bloom}
      aaMode={aaMode}
      hubActive={hubActive}
      activeScene={activeScene ?? rootScene}
    />
  );
}
