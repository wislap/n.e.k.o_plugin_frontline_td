// Non-blocking shader pre-compilation for the isolated Level-3 Battle scene:
// compiles the real mounted `battleScene` (with its live SceneLighting lights,
// shadow caster, Fog, and cached PMREM environment) against the active
// RenderPipeline scenePass RT/MRT/contextNode while still detached during
// Deploy Dive — eliminating synthetic targetScene drift.
import type * as THREE from 'three';
import { getPrewarmPassNodes } from './composer-ref';
import {
  compileWithPassNodeAsync,
  getRendererBackendKind,
  isRendererInitialized,
  isWebGPURenderer,
  type StageRenderer,
} from './stage-renderer';

export interface PrewarmBattleOptions {
  readonly software: boolean;
  readonly signal?: AbortSignal | undefined;
}

export async function prewarmBattleGroupAsync(
  gl: StageRenderer,
  battleScene: THREE.Scene,
  camera: THREE.Camera,
  options: PrewarmBattleOptions,
): Promise<void> {
  if (options.software || options.signal?.aborted === true) {
    return;
  }

  if (!isWebGPURenderer(gl)) {
    return;
  }

  // WebGLBackend fallback compiles GLSL synchronously against a detached scene
  // missing live prePass state, freezing Deploy Dive for >3s.
  if (!isRendererInitialized(gl) || getRendererBackendKind(gl) === 'webgl-fallback') {
    return;
  }

  // WebGPURenderer uses ShadowNode (never MeshDepthMaterial) and requires matching
  // PassNode MRT/contextNode alongside renderTarget during pipeline pre-compilation.
  // Prewarm every stage pass target (scenePass + half-res normalPre) so Battle reveal
  // and first-frame GTAO never trigger synchronous shader compilation stalls.
  const targets = getPrewarmPassNodes();
  const passes = targets.length > 0 ? targets : [null];
  for (const passNode of passes) {
    await compileWithPassNodeAsync(gl, battleScene, camera, null, passNode, {
      signal: options.signal,
    });
  }
}
