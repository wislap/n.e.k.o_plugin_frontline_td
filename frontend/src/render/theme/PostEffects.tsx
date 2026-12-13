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
import { useEffect, useLayoutEffect, useMemo } from 'react';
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
  setRenderPipeline,
  type SceneCameras,
} from '../composer-ref';
import { isWebGPURenderer, type StageRenderer } from '../stage-renderer';
import { stageCameraOwnerState } from '../stage-transition-state';
import { getAovMode } from '../lookdev/aov-debug';
import { resolvePostConfig } from './post-config';
import { createPostPipeline } from './post-pipeline';
import { isSoftwareRenderer } from './software-gl';

function PostEffectsPipeline({
  renderer,
  cameras,
  config,
  hubActive,
  activeScene,
  hubScene,
  battleScene,
}: {
  readonly renderer: WebGPURenderer;
  readonly cameras: SceneCameras;
  readonly config: ReturnType<typeof resolvePostConfig>;
  readonly hubActive: boolean;
  readonly activeScene: THREE.Scene;
  readonly hubScene: THREE.Scene;
  readonly battleScene: THREE.Scene | null | undefined;
}) {
  const pipeline = useMemo(() => createPostPipeline(renderer, cameras), [renderer, cameras]);
  useLayoutEffect(() => {
    pipeline.configure(activeScene, config.layout);
  }, [pipeline, activeScene, config.layout]);
  useLayoutEffect(
    () => () => {
      pipeline.dispose();
    },
    [pipeline],
  );

  // The transition director owns the midpoint frame. React's visible scene
  // may still refer to the previous world until its next commit.
  useFrame(() => {
    if (isBootPrewarmRenderGated(usePreloadStore.getState())) return;
    const battleOwnsFrame = battleScene != null && stageCameraOwnerState.owner === 'battle';
    const frameScene =
      battleScene === undefined ? activeScene : battleOwnsFrame ? battleScene : hubScene;
    const frameHubActive = battleScene === undefined ? hubActive : !battleOwnsFrame;
    const rendered = pipeline.render(
      frameScene,
      cameraTransitionState.blend,
      frameHubActive,
      config.lighting,
    );
    if (rendered) reportBootFrameRendered();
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
      config={resolvePostConfig(cost, getAovMode())}
      hubActive={hubActive}
      activeScene={activeScene ?? rootScene}
      hubScene={rootScene}
      battleScene={battleScene}
    />
  );
}
