// Native Three.js TSL RenderPipeline:
//   ScenePass (+ optional aoMask MRT when GTAO is active; depth-reconstructed GTAO eliminates opaque pre-pass)
//   -> SMAA anti-aliasing (optional; avoids full-res velocity MRT bandwidth on iGPUs)
//   -> Depth-only GTAONode (half-res, perspective-only, respects `cannotReceiveAO` + emissive guard)
//   -> BloomNode (HDR linear threshold >= 1.05, optional)
//   -> Linear color grade (middle-gray 0.18 power-pivot contrast + saturation)
//   -> DeployPortalNode (mid-dive dual-buffer transition)
//   -> RenderPipeline.outputColorTransform (AgX tone mapping + sRGB output)
//
// Software rasterizers (SwiftShader/llvmpipe) in interactive sessions skip the
// post pipeline so R3F renders directly without starving 4-vCPU CI runners;
// capture mode (?capture=) runs the full pipeline for baseline parity.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { Node, RenderPipeline, type NodeBuilder, type WebGPURenderer } from 'three/webgpu';
import {
  context,
  dot,
  float,
  mix,
  mrt,
  output,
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

class AoMaskNode extends Node {
  constructor() {
    super('vec4');
  }

  override setup(builder: NodeBuilder): Node {
    const skip =
      builder.object.userData['cannotReceiveAO'] === true ||
      (builder.material.transparent && builder.material.opacity > 0.35);
    return skip ? vec4(0, 0, 0, 0) : vec4(1, 1, 1, 1);
  }
}

interface PipelineBundle {
  readonly handle: StagePipelineHandle;
  readonly portalNode: DeployPortalNode;
  readonly syncFrameState: (blend: number) => void;
  readonly readToneMappingConfig: () => { readonly exposure: number; readonly agx: boolean };
}

function applyRendererToneMapping(gl: StageRenderer, exposure: number, agxEnabled: boolean): void {
  const targetToneMapping = agxEnabled ? THREE.AgXToneMapping : THREE.NoToneMapping;
  if (gl.toneMapping !== targetToneMapping) {
    gl.toneMapping = targetToneMapping;
  }
  if (Math.abs(gl.toneMappingExposure - exposure) > 1e-4) {
    gl.toneMappingExposure = exposure;
  }
}

const EMPTY_RENDERER_CONTEXT = context();

function renderIsolatedPipeline(renderer: WebGPURenderer, pipeline: RenderPipeline): void {
  const prevRt = renderer.getRenderTarget();
  const prevMrt = renderer.getMRT();
  const prevContextNode = renderer.contextNode;
  renderer.setRenderTarget(null);
  renderer.setMRT(null);
  renderer.contextNode = EMPTY_RENDERER_CONTEXT;
  try {
    pipeline.render();
  } finally {
    renderer.setRenderTarget(prevRt);
    renderer.setMRT(prevMrt);
    renderer.contextNode = prevContextNode;
  }
}

function createStagePipelineBundle(
  renderer: WebGPURenderer,
  scene: THREE.Scene,
  cameras: SceneCameras,
  aoEnabled: boolean,
  bloomEnabled: boolean,
  aaMode: StageAntialiasMode,
): PipelineBundle {
  const { post } = VISUAL;
  const initialCamera = activeSceneCameraRef.current ?? cameras.persp;

  const uAoBlend = uniform(aoEnabled && cameraTransitionState.blend < 1 ? 1 : 0);
  const uBloomStrength = uniform(post.bloomIntensity);
  const uBloomRadius = uniform(post.bloomRadius);
  const uBloomThreshold = uniform(post.bloomThreshold);
  const uContrast = uniform(post.contrast);
  const uSaturation = uniform(post.saturation);

  const state = {
    aoActive: aoEnabled && cameraTransitionState.blend < 1,
    exposure: post.exposure,
    agx: true,
  };

  const scenePass = pass(scene, initialCamera);
  if (aoEnabled) {
    const sceneMrt = mrt({ output, aoMask: new AoMaskNode() });
    sceneMrt.setClearColor('aoMask', 0xffffff, 1);
    scenePass.setMRT(sceneMrt);
  }

  let aoPass: ReturnType<typeof ao> | null = null;
  if (aoEnabled) {
    const sceneDepth = scenePass.getTextureNode('depth');
    const gtao = ao(sceneDepth, sceneDepth, cameras.persp);
    // @types/three types ao's normalNode as non-null even though GTAONode reconstructs
    // normals from depth when normalNode === null; clear before setup() builds the shader.
    Reflect.set(gtao, 'normalNode', null);
    gtao.resolutionScale = 0.5;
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
  let smaaPass: ReturnType<typeof smaa> | null = null;
  let aaNode: Node<'vec4'> = sceneColor;

  if (aaMode === 'smaa') {
    smaaPass = smaa(sceneColor);
    aaNode = smaaPass.getTextureNode();
  }

  let aoLitNode: Node<'vec4'> = aaNode;
  if (aoPass !== null) {
    const aoSample = aoPass.getTextureNode().sample(screenUV).r;
    const aoMaskSample = scenePass.getTextureNode('aoMask').sample(screenUV).r;
    const luma = dot(aaNode.rgb, vec3(0.2126, 0.7152, 0.0722));
    const emissiveGuard = smoothstep(0.65, 1.35, luma).oneMinus();
    const effectiveAo = mix(float(1.0), aoSample, uAoBlend.mul(aoMaskSample).mul(emissiveGuard));
    aoLitNode = vec4(aaNode.rgb.mul(effectiveAo), aaNode.a);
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
  const portalNode = deployPortal(gradedNode);

  applyRendererToneMapping(renderer, state.exposure, state.agx);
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
        aoPass.resolutionScale = 0.5;
        aoPass.samples.value = 12;
      } else if (tier === 'medium') {
        aoPass.resolutionScale = 0.5;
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
        state.exposure = controls.exposure;
      }
      if (controls.agxToneMapping !== undefined) {
        state.agx = controls.agxToneMapping;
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
      bloomPass?.dispose();
      smaaPass?.dispose();
      aoPass?.dispose();
      scenePass.dispose();
      pipeline.dispose();
    },
  };

  return {
    handle,
    portalNode,
    syncFrameState(blend) {
      const aoActive = aoEnabled && blend < 1;
      state.aoActive = aoActive;
      const targetBlend = aoActive ? 1 - blend : 0;
      if (Math.abs(uAoBlend.value - targetBlend) > 1e-4) {
        uAoBlend.value = targetBlend;
      }
    },
    readToneMappingConfig() {
      return { exposure: state.exposure, agx: state.agx };
    },
  };
}

function PostEffectsPipeline({
  renderer,
  cameras,
  aoEnabled,
  bloomEnabled,
  aaMode,
}: {
  readonly renderer: WebGPURenderer;
  readonly cameras: SceneCameras;
  readonly aoEnabled: boolean;
  readonly bloomEnabled: boolean;
  readonly aaMode: StageAntialiasMode;
}) {
  const scene = useThree((s) => s.scene);
  const bundleRef = useRef<PipelineBundle | null>(null);

  useLayoutEffect(() => {
    const bundle = createStagePipelineBundle(
      renderer,
      scene,
      cameras,
      aoEnabled,
      bloomEnabled,
      aaMode,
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
  // CameraRig (-500), StageTransitionDirector (-495), and HubAvatarRig (-490)
  // have already synced cameras and portal uniforms before RenderPipeline runs.
  useFrame(() => {
    const bundle = bundleRef.current;
    if (bundle === null) return;
    const tone = bundle.readToneMappingConfig();
    applyRendererToneMapping(renderer, tone.exposure, tone.agx);
    bundle.syncFrameState(cameraTransitionState.blend);
    bundle.portalNode.syncBeforeRender();
    renderIsolatedPipeline(renderer, bundle.handle.pipeline);
  }, 1);

  return null;
}

export function PostEffects() {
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
    />
  );
}
