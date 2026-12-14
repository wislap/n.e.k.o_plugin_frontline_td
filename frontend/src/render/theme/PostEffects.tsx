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
import { useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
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
  getSceneCameras,
  getActiveSceneCamera,
  type SceneCameras,
} from '../composer-ref';
import { isWebGPURenderer, type StageRenderer } from '../stage-renderer';
import { stageCameraOwnerState, stageDiveState } from '../stage-transition-state';
import { getAovMode } from '../lookdev/aov-debug';
import { resolvePostConfig } from './post-config';
import { createPostPipeline } from './post-pipeline';
import { applyStageToneMapping } from './stage-tone';
import { isSoftwareRenderer } from './software-gl';

// Resolve at draw time, including the frame before React commits the midpoint.
function frameScene(hub: THREE.Scene, battle: THREE.Scene | null): THREE.Scene {
  return battle !== null && stageCameraOwnerState.owner === 'battle' ? battle : hub;
}

// Arm once per deployment in perf:probe. This marks submission, independently
// of the HUD commit and any subsequent portal animation.
function reportStageFrame(gl: StageRenderer, battle: boolean): void {
  if (battle && gl.domElement.hasAttribute('data-await-battle-frame')) {
    gl.domElement.removeAttribute('data-await-battle-frame');
    performance.mark('ftd-battle-frame');
  }
  reportBootFrameRendered();
}

function SoftwareDirectRender({ battleScene }: { readonly battleScene: THREE.Scene | null }) {
  const sparseDrawing = Reflect.get(globalThis, '__ftdE2eInteractive') === true;
  const frames = useRef(0);
  const presented = useRef({ width: 0, height: 0 });
  useFrame(({ gl, scene, camera }) => {
    // Resizing clears the backing buffer. Redraw the Hub once at the new
    // size even if the detached battle layers are still mounting.
    const { width, height } = gl.domElement;
    const sameSize = presented.current.width === width && presented.current.height === height;
    if (sameSize && stageDiveState.holdFrame) return;
    // Throttle only opt-in UI tests, never the debug panel's draw telemetry.
    if (
      sameSize &&
      sparseDrawing &&
      !useUiStore.getState().debugPanelOpen &&
      frames.current++ % 6 !== 0
    )
      return;
    const world = frameScene(scene, battleScene);
    applyStageToneMapping(gl, world === scene);
    gl.render(world, getActiveSceneCamera(gl) ?? camera);
    presented.current.width = width;
    presented.current.height = height;
    reportStageFrame(gl, world === battleScene);
  }, FRAME_PRIORITY.POST_RENDER);
  return null;
}

function PostEffectsPipeline({
  renderer,
  cameras,
  config,
  hubScene,
  battleScene,
}: {
  readonly renderer: WebGPURenderer;
  readonly cameras: SceneCameras;
  readonly config: ReturnType<typeof resolvePostConfig>;
  readonly hubScene: THREE.Scene;
  readonly battleScene: THREE.Scene | null;
}) {
  const pipeline = useMemo(() => createPostPipeline(renderer, cameras), [renderer, cameras]);
  useLayoutEffect(() => {
    pipeline.configure(frameScene(hubScene, battleScene), config.layout);
  }, [pipeline, hubScene, battleScene, config.layout]);
  useLayoutEffect(
    () => () => {
      pipeline.dispose();
    },
    [pipeline],
  );

  useFrame(() => {
    if (stageDiveState.holdFrame || isBootPrewarmRenderGated(usePreloadStore.getState())) return;
    const world = frameScene(hubScene, battleScene);
    const rendered = pipeline.render(
      world,
      cameraTransitionState.blend,
      world === hubScene,
      config.lighting,
    );
    if (rendered) reportStageFrame(renderer, world === battleScene);
  }, FRAME_PRIORITY.POST_RENDER);
  return null;
}

export function PostEffects({ battleScene }: { readonly battleScene: THREE.Scene | null }) {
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

  if (software) return <SoftwareDirectRender battleScene={battleScene} />;
  if (!webgpu) return null;

  return (
    <PostEffectsPipeline
      renderer={stageRenderer}
      cameras={cameras}
      config={resolvePostConfig(cost, getAovMode())}
      hubScene={rootScene}
      battleScene={battleScene}
    />
  );
}
