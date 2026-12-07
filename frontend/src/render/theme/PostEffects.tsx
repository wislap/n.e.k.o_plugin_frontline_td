// Native Three.js TSL RenderPipeline:
//   ScenePass (single-target color + depth; shares pipeline variants with ReflectorNode)
//   -> Depth-only GTAONode (half-res, Battle-only & perspective-only, linear emissive protection)
//   -> BloomNode (HDR linear threshold >= 1.05, optional)
//   -> Linear color grade (middle-gray 0.18 power-pivot contrast + saturation)
//   -> SMAANode anti-aliasing (optional; post-GTAO/Bloom/Grade, pre-sRGB per r187 SMAANode contract)
//   -> DeployPortalNode (mid-dive dual-buffer transition)
//   -> RenderPipeline.outputColorTransform (AgX tone mapping + sRGB output)
//
// Software rasterizers (SwiftShader/llvmpipe) in interactive sessions skip the
// post pipeline so R3F renders directly without starving 4-vCPU CI runners;
// capture mode (?capture=) runs the full pipeline for baseline parity.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { RenderPipeline, type Node, type WebGPURenderer } from 'three/webgpu';
import {
  dot,
  float,
  mix,
  pass,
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
import { useUiStore } from '../../client/ui-store';
import { cameraTransitionState } from '../camera-transition';
import {
  activeSceneCameraRef,
  getSceneCameras,
  renderPipelineRef,
  resyncActiveSceneCamera,
  setRenderPipeline,
  type SceneCameras,
  type StageAntialiasMode,
  type StagePipelineHandle,
} from '../composer-ref';
import { isWebGPURenderer, type StageRenderer } from '../stage-renderer';
import { deployPortal, type DeployPortalNode } from './deploy-portal-pass';
import { isSoftwareRenderer } from './software-gl';
import { VISUAL } from './visual';

const HUB_TONE_EXPOSURE = 1.12;
const HUB_CONTRAST = 1.06;
const HUB_SATURATION = 1.08;

interface PipelineBundle {
  readonly handle: StagePipelineHandle;
  readonly portalNode: DeployPortalNode;
  readonly syncFrameState: (blend: number, hubActive: boolean) => void;
  readonly readToneMappingConfig: () => {
    readonly exposure: number;
    readonly toneMapping: THREE.ToneMapping;
  };
}

function applyRendererToneMapping(
  gl: StageRenderer,
  exposure: number,
  targetToneMapping: THREE.ToneMapping,
): void {
  if (gl.toneMapping !== targetToneMapping) {
    gl.toneMapping = targetToneMapping;
  }
  if (Math.abs(gl.toneMappingExposure - exposure) > 1e-4) {
    gl.toneMappingExposure = exposure;
  }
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
  scene: THREE.Scene,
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

  const state: {
    aoActive: boolean;
    exposure: number;
    toneMapping: THREE.ToneMapping;
    exposureOverride: number | null;
    agxOverride: boolean | null;
  } = {
    aoActive: initialAoActive,
    exposure: initialHubActive ? HUB_TONE_EXPOSURE : post.exposure,
    toneMapping: initialHubActive ? THREE.AgXToneMapping : THREE.NeutralToneMapping,
    exposureOverride: null,
    agxOverride: null,
  };

  const scenePass = pass(scene, initialCamera);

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
      if (!state.aoActive) return undefined;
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

  applyRendererToneMapping(renderer, state.exposure, state.toneMapping);
  const pipeline = new RenderPipeline(renderer, portalNode);
  pipeline.outputColorTransform = true;

  const passCount =
    1 + (aoPass !== null ? 1 : 0) + (aaMode !== 'none' ? 1 : 0) + (bloomPass !== null ? 1 : 0) + 1;

  const handle: StagePipelineHandle = {
    pipeline,
    scenePass,
    passCount,
    setCamera(camera) {
      scenePass.camera = camera;
    },
    applyQuality(tier) {
      if (aoPass === null) return;
      if (tier === 'high') {
        aoPass.resolutionScale = 0.6;
        aoPass.samples.value = 12;
      } else if (tier === 'medium') {
        aoPass.resolutionScale = 0.6;
        aoPass.samples.value = 8;
      } else {
        aoPass.resolutionScale = 0.35;
        aoPass.samples.value = 6;
      }
    },
    updateControls(controls) {
      if (controls.bloomStrength !== undefined) {
        uBloomStrength.value = controls.bloomStrength;
      }
      if (controls.bloomThreshold !== undefined) {
        uBloomThreshold.value = controls.bloomThreshold;
      }
      if (controls.bloomRadius !== undefined) {
        uBloomRadius.value = controls.bloomRadius;
      }
      if (controls.aoRadius !== undefined && aoPass !== null) {
        aoPass.radius.value = controls.aoRadius;
      }
      if (controls.aoIntensity !== undefined && aoPass !== null) {
        aoPass.scale.value = controls.aoIntensity;
      }
      if (controls.exposure !== undefined) {
        state.exposureOverride = controls.exposure;
      }
      if (controls.agxToneMapping !== undefined) {
        state.agxOverride = controls.agxToneMapping;
      }
      if (controls.deployPortalIntensity !== undefined) {
        portalNode.setIntensity(controls.deployPortalIntensity);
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
      state.toneMapping =
        state.agxOverride !== null
          ? state.agxOverride
            ? THREE.AgXToneMapping
            : THREE.NoToneMapping
          : hubActive
            ? THREE.AgXToneMapping
            : THREE.NeutralToneMapping;
      state.exposure =
        state.exposureOverride !== null
          ? state.exposureOverride
          : hubActive
            ? HUB_TONE_EXPOSURE
            : post.exposure;
      const targetContrast = hubActive ? HUB_CONTRAST : post.contrast;
      const targetSaturation = hubActive ? HUB_SATURATION : post.saturation;
      if (Math.abs(uContrast.value - targetContrast) > 1e-4) {
        uContrast.value = targetContrast;
      }
      if (Math.abs(uSaturation.value - targetSaturation) > 1e-4) {
        uSaturation.value = targetSaturation;
      }
    },
    readToneMappingConfig() {
      return { exposure: state.exposure, toneMapping: state.toneMapping };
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
}: {
  readonly renderer: WebGPURenderer;
  readonly cameras: SceneCameras;
  readonly aoEnabled: boolean;
  readonly bloomEnabled: boolean;
  readonly aaMode: StageAntialiasMode;
  readonly hubActive: boolean;
}) {
  const scene = useThree((s) => s.scene);
  const bundleRef = useRef<PipelineBundle | null>(null);
  const hubActiveRef = useRef(hubActive);
  useLayoutEffect(() => {
    hubActiveRef.current = hubActive;
  }, [hubActive]);

  useLayoutEffect(() => {
    const bundle = createStagePipelineBundle(
      renderer,
      scene,
      cameras,
      aoEnabled,
      bloomEnabled,
      aaMode,
      hubActiveRef.current,
    );
    bundleRef.current = bundle;
    setRenderPipeline(bundle.handle);
    resyncActiveSceneCamera();
    return () => {
      if (renderPipelineRef.current === bundle.handle) {
        setRenderPipeline(null);
      }
      if (bundleRef.current === bundle) {
        bundleRef.current = null;
      }
      bundle.handle.dispose?.();
    };
  }, [aaMode, aoEnabled, bloomEnabled, cameras, renderer, scene]);

  // Priority 1 owns the frame render (disabling R3F's built-in gl.render) so
  // StageTransitionDirector (-510), CameraRig (-500), and HubAvatarRig (-490)
  // have already synced cameras and portal uniforms before RenderPipeline runs.
  useFrame(() => {
    const bundle = bundleRef.current;
    if (bundle === null) return;
    bundle.syncFrameState(cameraTransitionState.blend, hubActiveRef.current);
    const tone = bundle.readToneMappingConfig();
    applyRendererToneMapping(renderer, tone.exposure, tone.toneMapping);
    bundle.portalNode.syncBeforeRender();
    renderIsolatedPipeline(renderer, bundle.handle.pipeline);
  }, 1);

  return null;
}

export function PostEffects({ hubActive = false }: { readonly hubActive?: boolean }) {
  const gl = useThree((s) => s.gl);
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
      setRenderPipeline(null);
    }
  }, [software, webgpu]);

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
    />
  );
}
