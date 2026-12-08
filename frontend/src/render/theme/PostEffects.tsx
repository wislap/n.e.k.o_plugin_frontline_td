// Native Three.js TSL RenderPipeline:
//   ScenePass (single-target color + depth; shares pipeline variants with ReflectorNode)
//   -> Depth-only GTAONode (1/2 res, 12 samples, Battle-only & perspective-only)
//   -> 9-tap Depth-Bilateral AO Filter + Subtle 2nd-order Depth-Laplacian Crease Pass
//   -> BloomNode (HDR linear threshold >= 1.08, optional)
//   -> World-split Tone Mapping (Hub AgX Base+CDL vs Battle Zero-Toe PBR Neutral)
//   -> SMAANode anti-aliasing (post-tonemap LDR, optional)
//   -> 5-tap AMD CAS micro-sharpening + IGN +-0.5/255 dither
//   -> DeployPortalNode (mid-dive dual-buffer transition)
//   -> renderOutput(..., NoToneMapping, SRGBColorSpace)
//
// Software rasterizers (SwiftShader/llvmpipe) in interactive sessions skip the
// post pipeline so R3F renders directly without starving 4-vCPU CI runners;
// capture mode (?capture=) runs the full pipeline for baseline parity.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { RenderPipeline, type Node, type WebGPURenderer } from 'three/webgpu';
import { pass, renderOutput, uniform, vec4 } from 'three/tsl';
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
import {
  buildAgxOklabShaperNode,
  buildAoAndCreaseNode,
  buildCasAndIgnDitherNode,
} from './post-grade-and-crease';
import { isSoftwareRenderer } from './software-gl';
import { HUB_TONE_EXPOSURE, lockStageRendererNoToneMapping } from './stage-tone';
import { VISUAL } from './visual';

const HUB_CONTRAST = 1.06;
const HUB_SATURATION = 1.08;
const HUB_CAS_STRENGTH = 0.08;
const BATTLE_CAS_STRENGTH = 0.14;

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

function computeTopDownSettledBlend(blend: number, hubActive: boolean): number {
  if (hubActive) return 0;
  return Math.max(0, Math.min(1, (blend - 0.85) / 0.15));
}

function readCameraNearFar(camera: THREE.Camera): { near: number; far: number; isOrtho: number } {
  const isOrtho = camera instanceof THREE.OrthographicCamera ? 1 : 0;
  const near = 'near' in camera && typeof camera.near === 'number' ? camera.near : 0.1;
  const far = 'far' in camera && typeof camera.far === 'number' ? camera.far : 500;
  return { near, far, isOrtho };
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
  const initialCamInfo = readCameraNearFar(initialCamera);
  const initialAoActive = aoEnabled && !initialHubActive && cameraTransitionState.blend < 1;
  const sizeScratch = new THREE.Vector2();
  renderer.getDrawingBufferSize(sizeScratch);

  const uInvResolution = uniform(
    new THREE.Vector2(1 / Math.max(1, sizeScratch.x), 1 / Math.max(1, sizeScratch.y)),
  );
  const uCamNear = uniform(initialCamInfo.near);
  const uCamFar = uniform(initialCamInfo.far);
  const uIsOrtho = uniform(initialCamInfo.isOrtho);
  const uAoBlend = uniform(initialAoActive ? 1 : 0);
  const uCreaseBlend = uniform(initialHubActive ? 0 : 1);
  const uBloomStrength = uniform(post.bloomIntensity);
  const uBloomRadius = uniform(post.bloomRadius);
  const uBloomThreshold = uniform(post.bloomThreshold);
  const uContrast = uniform(initialHubActive ? HUB_CONTRAST : post.contrast);
  const uSaturation = uniform(initialHubActive ? HUB_SATURATION : post.saturation);
  const uTopDownBlend = uniform(
    computeTopDownSettledBlend(cameraTransitionState.blend, initialHubActive),
  );
  const uExposure = uniform(initialHubActive ? HUB_TONE_EXPOSURE : post.exposure);
  const uHubTone = uniform(initialHubActive ? 1 : 0);
  const uCasStrength = uniform(initialHubActive ? HUB_CAS_STRENGTH : BATTLE_CAS_STRENGTH);

  const state = { aoActive: initialAoActive, aoWarmed: false };

  const scenePass = pass(initialScene, initialCamera);
  const sceneDepth = scenePass.getTextureNode('depth');

  let aoPass: ReturnType<typeof ao> | null = null;
  if (aoEnabled) {
    const gtao = ao(sceneDepth, sceneDepth, cameras.persp);
    // @types/three types ao's normalNode as non-null even though GTAONode reconstructs
    // normals from depth when normalNode === null; clear before setup() builds the shader.
    Reflect.set(gtao, 'normalNode', null);
    gtao.resolutionScale = 0.5;
    gtao.radius.value = post.aoRadius;
    gtao.scale.value = post.aoIntensity;
    gtao.samples.value = 12;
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
  const aoAndCreaseNode = buildAoAndCreaseNode({
    sceneColor,
    sceneDepth,
    aoTexNode: aoPass !== null ? aoPass.getTextureNode() : null,
    uInvResolution,
    uCamNear,
    uCamFar,
    uIsOrtho,
    uAoBlend,
    uCreaseBlend,
  });

  let bloomPass: ReturnType<typeof bloom> | null = null;
  let litNode: Node<'vec4'> = aoAndCreaseNode;
  if (bloomEnabled) {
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

  // SMAANode runs post-tonemap in LDR space so edge detection aligns cleanly
  // with AgX/Oklab contrast without false HDR bloom triggers.
  let smaaPass: ReturnType<typeof smaa> | null = null;
  let postAaNode: Node<'vec4'> = tonedShapedNode;
  if (aaMode === 'smaa') {
    smaaPass = smaa(tonedShapedNode);
    postAaNode = smaaPass.getTextureNode();
  }

  const casResult = buildCasAndIgnDitherNode(postAaNode, uCasStrength, uInvResolution);
  const portalNode = deployPortal(casResult.node);
  const outputNode = renderOutput(portalNode, THREE.NoToneMapping, THREE.SRGBColorSpace);
  lockStageRendererNoToneMapping(renderer);
  const pipeline = new RenderPipeline(renderer, outputNode);
  pipeline.outputColorTransform = false;

  const passCount =
    1 +
    (aoPass !== null ? 1 : 0) +
    (bloomPass !== null ? 1 : 0) +
    (aaMode !== 'none' ? 1 : 0) +
    (casResult.ownedRttNode !== null ? 1 : 0) +
    1;

  const syncCameraUniforms = (camera: THREE.Camera): void => {
    const info = readCameraNearFar(camera);
    uCamNear.value = info.near;
    uCamFar.value = info.far;
    uIsOrtho.value = info.isOrtho;
  };

  const handle: StagePipelineHandle = {
    pipeline,
    scenePass,
    passCount,
    setCamera(camera) {
      scenePass.camera = camera;
      syncCameraUniforms(camera);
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
      if (casResult.ownedRttNode !== null) {
        disposeOwnedRttNode(casResult.ownedRttNode);
      }
      if (smaaPass !== null) {
        // smaa(tonedShapedNode) allocates an internal RTTNode via convertToTexture() that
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
      renderer.getDrawingBufferSize(sizeScratch);
      const invW = 1 / Math.max(1, sizeScratch.x);
      const invH = 1 / Math.max(1, sizeScratch.y);
      if (
        Math.abs(uInvResolution.value.x - invW) > 1e-7 ||
        Math.abs(uInvResolution.value.y - invH) > 1e-7
      ) {
        uInvResolution.value.set(invW, invH);
      }
      syncCameraUniforms(scenePass.camera);
      // Disable GTAO in the dark Orbital Bridge Hub (Decision 6A): Hub lighting is
      // studio-baked + directional, and disabling GTAO eliminates facial darkening
      // on VRM avatars while skipping the half-res depth AO pass on every Hub frame.
      const aoActive = aoEnabled && !hubActive && blend < 1;
      state.aoActive = aoActive;
      const targetBlend = aoActive ? 1 - blend : 0;
      if (Math.abs(uAoBlend.value - targetBlend) > 1e-4) {
        uAoBlend.value = targetBlend;
      }
      const targetCrease = hubActive ? 0 : 1;
      if (uCreaseBlend.value !== targetCrease) {
        uCreaseBlend.value = targetCrease;
      }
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
      }
      const targetCas = hubActive ? HUB_CAS_STRENGTH : BATTLE_CAS_STRENGTH;
      if (Math.abs(uCasStrength.value - targetCas) > 1e-4) {
        uCasStrength.value = targetCas;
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
