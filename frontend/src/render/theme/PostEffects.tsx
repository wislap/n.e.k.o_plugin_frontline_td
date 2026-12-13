// Native Three.js TSL RenderPipeline:
//   Half-res opaque normalPre (0.5x, normalView MRT) -> 12-sample GTAONode
//   -> 9-tap Depth-Bilateral AO Filter (indirect-only via ScenePass builtinAOContext)
//   -> ScenePass -> 6-tap Screen-Space Contact Shadows + 2nd-order Depth-Laplacian Crease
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
import { RenderPipeline, type MRTNode, type Node, type WebGPURenderer } from 'three/webgpu';
import {
  builtinAOContext,
  context,
  float,
  max,
  mrt,
  normalView,
  pass,
  pow,
  renderOutput,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { isCaptureMode } from '../../client/capture-mode';
import {
  isBootPrewarmRenderGated,
  reportBootFrameRendered,
  usePreloadStore,
} from '../../client/preload-store';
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
import {
  getBaseRendererContextNode,
  isWebGPURenderer,
  schedulePassNodeDisposal,
  type StageRenderer,
} from '../stage-renderer';
import { stageCameraOwnerState } from '../stage-transition-state';
import { disposeOwnedRttNode, disposeSmaaPassWithInternalRtt } from '../three-r187-internals';
import { getAovMode, type AovMode } from '../lookdev/aov-debug';
import { deployPortal, type DeployPortalNode } from './deploy-portal-pass';
import {
  buildAgxOklabShaperNode,
  buildAoAndCreaseNode,
  buildCasAndIgnDitherNode,
  buildFilteredAoNode,
  buildInlineIgnDitherNode,
  type CasResult,
} from './post-grade-and-crease';
import { isSoftwareRenderer } from './software-gl';
import { HUB_TONE_EXPOSURE, lockStageRendererNoToneMapping } from './stage-tone';
import { VISUAL } from './visual';

const HUB_BLOOM = { bloomIntensity: 0.24, bloomRadius: 0.3 };
const HUB_CONTRAST = 1.06;
const HUB_SATURATION = 1.08;
const HUB_CAS_STRENGTH = 0.08;
const BATTLE_CAS_STRENGTH = 0.14;

// RenderContexts keys on MRT identity in r187. Reuse this fixed output
// layout across quality changes, never the pass or its render targets.
const normalMrtByRenderer = new WeakMap<WebGPURenderer, MRTNode>();

function getNormalMrt(renderer: WebGPURenderer): MRTNode {
  let layout = normalMrtByRenderer.get(renderer);
  if (layout === undefined) {
    layout = mrt({ output: normalView });
    normalMrtByRenderer.set(renderer, layout);
  }
  return layout;
}

interface PipelineBundle {
  readonly handle: StagePipelineHandle;
  readonly portalNode: DeployPortalNode | null;
  readonly syncFrameState: (blend: number, hubActive: boolean) => void;
}

// Keep RT and MRT isolated without swapping `renderer.contextNode` — replacing
// contextNode changes `contextNode.id` in `RenderObject.getDynamicCacheKey()` and
// causes 100% `nodeBuilderCache` misses against prewarmed pipelines.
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

function readCameraNearFar(camera: THREE.Camera): { near: number; far: number; isOrtho: number } {
  const isOrtho = camera instanceof THREE.OrthographicCamera ? 1 : 0;
  const near = 'near' in camera && typeof camera.near === 'number' ? camera.near : 0.1;
  const far = 'far' in camera && typeof camera.far === 'number' ? camera.far : 500;
  return { near, far, isOrtho };
}

export function createStagePipelineBundle(
  renderer: WebGPURenderer,
  initialScene: THREE.Scene,
  cameras: SceneCameras,
  aoEnabled: boolean,
  bloomEnabled: boolean,
  aaMode: StageAntialiasMode,
  initialHubActive: boolean,
  aovOverride?: AovMode,
  shadowsEnabled: boolean = true,
): PipelineBundle {
  const { post } = VISUAL;
  const aovMode = aovOverride ?? getAovMode();
  const effectiveAo =
    aoEnabled && (aovMode === 'beauty' || aovMode === 'indirect' || aovMode === 'ao');
  const creaseEnabled = aoEnabled || bloomEnabled || shadowsEnabled;
  const casEnabled = creaseEnabled || aaMode !== 'none';
  const initialCamera = activeSceneCameraRef.current ?? cameras.persp;
  const initialCamInfo = readCameraNearFar(initialCamera);
  const initialAoActive = effectiveAo && !initialHubActive && cameraTransitionState.blend < 1;
  const sizeScratch = new THREE.Vector2();
  renderer.getDrawingBufferSize(sizeScratch);

  const uInvResolution = uniform(
    new THREE.Vector2(1 / Math.max(1, sizeScratch.x), 1 / Math.max(1, sizeScratch.y)),
  );
  const uInvAoResolution = uniform(
    new THREE.Vector2(2 / Math.max(1, sizeScratch.x), 2 / Math.max(1, sizeScratch.y)),
  );
  const uCamNear = uniform(initialCamInfo.near);
  const uCamFar = uniform(initialCamInfo.far);
  const uIsOrtho = uniform(initialCamInfo.isOrtho);
  const uAoBlend = uniform(initialAoActive ? 1 : 0);
  const uCreaseBlend = uniform(!creaseEnabled || initialHubActive || aovMode !== 'beauty' ? 0 : 1);
  const uContactShadowBlend = uniform(
    shadowsEnabled && !initialHubActive && initialCamInfo.isOrtho === 0 && aovMode === 'beauty'
      ? 1
      : 0,
  );
  const [sx, sy, sz] = VISUAL.lighting.sunDir;
  const worldSunDir = new THREE.Vector3(sx, sy, sz).normalize();
  const scratchViewSunDir = new THREE.Vector3();
  const uViewSunDir = uniform(
    scratchViewSunDir.copy(worldSunDir).transformDirection(initialCamera.matrixWorldInverse),
  );
  const uProjMatrix = uniform(initialCamera.projectionMatrix.clone());
  const uInvProjMatrix = uniform(initialCamera.projectionMatrixInverse.clone());
  const initialBloom = initialHubActive ? HUB_BLOOM : post;
  const uBloomStrength = uniform(initialBloom.bloomIntensity);
  const uBloomRadius = uniform(initialBloom.bloomRadius);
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

  let prePass: ReturnType<typeof pass> | null = null;
  let aoPass: ReturnType<typeof ao> | null = null;
  let filteredAoNode: Node<'float'> | null = null;
  if (effectiveAo) {
    // Half-res opaque normal+depth pre-pass for true-normal GTAO without lighting/transparent overhead.
    const normalPre = pass(initialScene, initialCamera, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    normalPre.setResolutionScale(0.5);
    normalPre.transparent = false;
    normalPre.setMRT(getNormalMrt(renderer));
    // Override inherited scenePass builtinAOContext so the pre-pass never samples its own depth,
    // and tag ftdNormalPre so FtdStandardNodeMaterial skips color/fog evaluation.
    normalPre.contextNode = context({
      getAO: (inputNode: Node | null) => inputNode,
      ftdNormalPre: true,
    });
    const origPreUpdate = normalPre.updateBefore.bind(normalPre);
    normalPre.updateBefore = (frame) => {
      if (!state.aoActive) return undefined;
      return origPreUpdate(frame);
    };
    prePass = normalPre;

    const preNormal = normalPre.getTextureNode('output');
    const preDepth = normalPre.getTextureNode('depth');
    const gtao = ao(preDepth, preNormal, cameras.persp);
    gtao.resolutionScale = 0.5;
    gtao.radius.value = post.aoRadius;
    gtao.thickness.value = 2.2;
    gtao.scale.value = post.aoIntensity;
    gtao.samples.value = 12;
    gtao.useTemporalFiltering = false;
    const origAoUpdate = gtao.updateBefore.bind(gtao);
    gtao.updateBefore = (frame) => {
      if (!state.aoActive && state.aoWarmed) return undefined;
      state.aoWarmed = true;
      return origAoUpdate(frame);
    };
    aoPass = gtao;

    const filteredAo = buildFilteredAoNode({
      aoTexNode: gtao.getTextureNode(),
      depthTexNode: preDepth,
      uInvAoResolution,
      uCamNear,
      uCamFar,
      uIsOrtho,
      uAoBlend,
    });
    filteredAoNode = filteredAo;
    // Indirect-only AO: PhysicalLightingModel applies ambientOcclusion solely to IBL/GI,
    // leaving direct sunlit surfaces 100% clean.
    scenePass.contextNode = builtinAOContext(filteredAo);
  }

  const sceneColor = scenePass.getTextureNode('output');
  const aoAndCreaseNode = buildAoAndCreaseNode({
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
  });

  const effectiveBloom = bloomEnabled && aovMode === 'beauty';

  let bloomPass: ReturnType<typeof bloom> | null = null;
  let litNode: Node<'vec4'> = aoAndCreaseNode;
  if (effectiveBloom) {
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
  // RTTNode and DeployPortal RenderTarget that rawAovNode never samples.
  let smaaPass: ReturnType<typeof smaa> | null = null;
  let casResult: CasResult | null = null;
  let portalNode: DeployPortalNode | null = null;
  if (aovMode === 'beauty') {
    let postAaNode: Node<'vec4'> = tonedShapedNode;
    if (aaMode === 'smaa') {
      smaaPass = smaa(tonedShapedNode);
      postAaNode = smaaPass.getTextureNode();
    }
    casResult = casEnabled
      ? buildCasAndIgnDitherNode(postAaNode, uCasStrength, uInvResolution)
      : buildInlineIgnDitherNode(postAaNode);
    const portalSourceTexNode =
      smaaPass !== null ? smaaPass.getTextureNode() : casResult.ownedRttNode;
    portalNode = deployPortal(casResult.node, portalSourceTexNode);
  }
  const aoLinearDisplay =
    filteredAoNode !== null ? pow(max(filteredAoNode, float(0.0)), float(2.2)) : null;
  const isLinearDataAov = aovMode === 'normal' || aovMode === 'roughness';
  const rawAovNode =
    aovMode === 'ao' && aoLinearDisplay !== null
      ? vec4(vec3(aoLinearDisplay), float(1.0))
      : aovMode === 'ao' && aoPass !== null
        ? vec4(pow(max(aoPass.getTextureNode().rgb, vec3(0.0)), vec3(2.2)), float(1.0))
        : isLinearDataAov
          ? vec4(pow(max(sceneColor.rgb, vec3(0.0)), vec3(2.2)), float(1.0))
          : aovMode === 'indirect' || aovMode === 'direct'
            ? tonedShapedNode
            : portalNode !== null
              ? portalNode
              : vec4(sceneColor.rgb, float(1.0));
  // Pitfall: R3F defaults `renderer.toneMapping = ACESFilmicToneMapping` on `<Canvas>`
  // mount. Locking `NoToneMapping` + `outputColorTransform = false` prevents double
  // tone-mapping on top of `tonedShapedNode` AND prevents mid-session `toneMapping` flips
  // from invalidating global TSL `NodeMaterial` cache keys (which stalls the GPU re-compiling
  // every scene pipeline).
  const outputNode = renderOutput(rawAovNode, THREE.NoToneMapping, THREE.SRGBColorSpace);
  lockStageRendererNoToneMapping(renderer);
  const pipeline = new RenderPipeline(renderer, outputNode);
  pipeline.outputColorTransform = false;

  const scenePassActive = !(aovMode === 'ao' && aoPass !== null);
  const passCount =
    (scenePassActive ? 1 : 0) +
    (prePass !== null ? 1 : 0) +
    (aoPass !== null ? 1 : 0) +
    (bloomPass !== null ? 1 : 0) +
    (smaaPass !== null ? 1 : 0) +
    (casResult?.ownedRttNode != null ? 1 : 0) +
    1;

  const syncCameraUniforms = (camera: THREE.Camera): void => {
    const info = readCameraNearFar(camera);
    uCamNear.value = info.near;
    uCamFar.value = info.far;
    uIsOrtho.value = info.isOrtho;
    uProjMatrix.value.copy(camera.projectionMatrix);
    uInvProjMatrix.value.copy(camera.projectionMatrixInverse);
    scratchViewSunDir.copy(worldSunDir).transformDirection(camera.matrixWorldInverse).normalize();
    uViewSunDir.value.copy(scratchViewSunDir);
  };

  const handle: StagePipelineHandle = {
    supportsDeployPortal: portalNode !== null,
    pipeline,
    scenePass,
    passCount,
    setCamera(camera) {
      scenePass.camera = camera;
      if (prePass !== null) {
        prePass.camera = camera;
      }
      syncCameraUniforms(camera);
    },
    setScene(nextScene) {
      if (scenePass.scene !== nextScene) {
        scenePass.scene = nextScene;
      }
      if (prePass !== null && prePass.scene !== nextScene) {
        prePass.scene = nextScene;
      }
    },
    getPrewarmTargets() {
      // scenePass must come first so hub-prewarm selects the color pass rather than normalPre.
      return prePass !== null ? [scenePass, prePass] : [scenePass];
    },
    dispose() {
      let disposed = false;
      schedulePassNodeDisposal(renderer, [prePass, scenePass], () => {
        if (disposed) {
          return;
        }
        disposed = true;
        portalNode?.dispose();
        if (casResult !== null && casResult.ownedRttNode !== null) {
          disposeOwnedRttNode(casResult.ownedRttNode);
        }
        if (smaaPass !== null) {
          disposeSmaaPassWithInternalRtt(smaaPass);
        }
        bloomPass?.dispose();
        aoPass?.dispose();
        prePass?.dispose();
        scenePass.dispose();
        pipeline.dispose();
      });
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
        uInvAoResolution.value.set(invW * 2, invH * 2);
      }
      syncCameraUniforms(scenePass.camera);
      // Disable GTAO in the dark Orbital Bridge Hub (Decision 6A): Hub lighting is
      // studio-baked + directional, and disabling GTAO eliminates facial darkening
      // on VRM avatars while skipping the half-res normal/depth AO passes on every Hub frame.
      const aoActive = effectiveAo && !hubActive && blend < 1;
      state.aoActive = aoActive;
      const targetBlend = aoActive ? 1 - blend : 0;
      if (Math.abs(uAoBlend.value - targetBlend) > 1e-4) {
        uAoBlend.value = targetBlend;
      }
      const targetContact =
        shadowsEnabled && !hubActive && uIsOrtho.value < 0.5 && aovMode === 'beauty'
          ? 1 - blend
          : 0;
      if (Math.abs(uContactShadowBlend.value - targetContact) > 1e-4) {
        uContactShadowBlend.value = targetContact;
      }
      const targetCrease = !creaseEnabled || hubActive || aovMode !== 'beauty' ? 0 : 1;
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
        const worldBloom = hubActive ? HUB_BLOOM : post;
        uBloomStrength.value = worldBloom.bloomIntensity;
        uBloomRadius.value = worldBloom.bloomRadius;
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
  shadowsEnabled,
  aaMode,
  hubActive,
  activeScene,
  hubScene,
  battleScene,
}: {
  readonly renderer: WebGPURenderer;
  readonly cameras: SceneCameras;
  readonly aoEnabled: boolean;
  readonly bloomEnabled: boolean;
  readonly shadowsEnabled: boolean;
  readonly aaMode: StageAntialiasMode;
  readonly hubActive: boolean;
  readonly activeScene: THREE.Scene;
  readonly hubScene: THREE.Scene;
  readonly battleScene: THREE.Scene | null | undefined;
}) {
  const bundleRef = useRef<PipelineBundle | null>(null);
  const hubActiveRef = useRef(hubActive);
  const activeSceneRef = useRef(activeScene);
  const hubSceneRef = useRef(hubScene);
  const battleSceneRef = useRef(battleScene);
  const initialSceneRef = useRef(activeScene);
  useLayoutEffect(() => {
    hubActiveRef.current = hubActive;
  }, [hubActive]);
  useLayoutEffect(() => {
    hubSceneRef.current = hubScene;
    battleSceneRef.current = battleScene;
  }, [battleScene, hubScene]);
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
      undefined,
      shadowsEnabled,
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
  }, [aaMode, aoEnabled, bloomEnabled, cameras, renderer, shadowsEnabled]);

  // FRAME_PRIORITY.POST_RENDER (1) owns the frame render (disabling R3F's
  // built-in gl.render) after StageTransitionDirector (-510), CameraRig (-500),
  // and HubAvatarRig (-490) have synced cameras and portal uniforms.
  // Resolve the live scene & tone mode synchronously from stageCameraOwnerState
  // when `battleScene` is provided so deploy-dive and exit-rise midpoints switch
  // camera and world on the exact same frame without a 1-frame React state lag.
  useFrame(() => {
    if (isBootPrewarmRenderGated(usePreloadStore.getState())) {
      return;
    }
    const bundle = bundleRef.current;
    if (bundle === null) return;
    const mountedBattle = battleSceneRef.current;
    let frameScene = activeSceneRef.current;
    let frameHubActive = hubActiveRef.current;
    if (mountedBattle !== undefined) {
      const battleOwnsFrame = mountedBattle !== null && stageCameraOwnerState.owner === 'battle';
      frameScene = battleOwnsFrame ? mountedBattle : hubSceneRef.current;
      frameHubActive = !battleOwnsFrame;
    }
    bundle.handle.setScene?.(frameScene);
    bundle.syncFrameState(cameraTransitionState.blend, frameHubActive);
    bundle.portalNode?.syncBeforeRender();
    renderIsolatedPipeline(renderer, bundle.handle.pipeline);
    reportBootFrameRendered();
  }, FRAME_PRIORITY.POST_RENDER);

  return null;
}

export function PostEffects({
  hubActive = false,
  activeScene,
  battleScene,
}: {
  readonly hubActive?: boolean;
  readonly activeScene?: THREE.Scene | undefined;
  readonly battleScene?: THREE.Scene | null | undefined;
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
      shadowsEnabled={cost.shadows}
      aaMode={aaMode}
      hubActive={hubActive}
      activeScene={activeScene ?? rootScene}
      hubScene={rootScene}
      battleScene={battleScene}
    />
  );
}
