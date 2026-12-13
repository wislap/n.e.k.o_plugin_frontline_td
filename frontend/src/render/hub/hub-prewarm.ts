// Non-blocking shader pre-compilation for Level-1/2 Command Hub:
// runs WebGPURenderer.compileAsync (using matching PassNode renderTarget, MRT,
// and contextNode, or legacy WebGL compileAsync/compile) against the live scene
// so War Table GLB, Holo-Props GLB, VRM MToonNodeMaterial, and bridge PBR/TSL
// shaders never hitch on the first revealed frame.
import * as THREE from 'three';
import { useHubStageStore, type HubStageState } from '../../client/hub-stage-store';
import { getPrewarmPassNodes, renderPipelineRef } from '../composer-ref';
import {
  compileWithPassNodeAsync,
  getRendererBackendKind,
  isRendererContextLost,
  isRendererInitialized,
  isWebGPURenderer,
  type StageRenderer,
} from '../stage-renderer';

export function isHubIdle(stage: HubStageState = useHubStageStore.getState()): boolean {
  return stage.screen !== 'match' && stage.transition.kind === 'idle';
}

export interface PrewarmHubOptions {
  readonly software: boolean;
  readonly signal?: AbortSignal | undefined;
  readonly includeHiddenWarTable?: boolean | undefined;
}

// Hidden Hub holographic subtrees (e.g. tactical diorama, spatial HUD, deploy pad)
// are skipped by WebGPURenderer's DrawingPipeline.project() when visible === false.
// Temporarily reveal only these known Hub subtrees during prewarm (never touching
// sibling hidden battle groups) and always restore visibility in finally.
const HUB_PREWARM_SUBTREE_NAMES = new Set<string>([
  'WarTableSectorDiorama',
  'WarTableGalaxyOrrery',
  'WarTableSpatialHoloHud',
  'WarTableDeployPad',
]);

function revealHiddenHubPrewarmTargets(scene: THREE.Scene): () => void {
  const hiddenObjects: THREE.Object3D[] = [];
  scene.traverse((obj) => {
    if (!HUB_PREWARM_SUBTREE_NAMES.has(obj.name)) {
      return;
    }
    obj.traverse((child) => {
      if (!child.visible) {
        hiddenObjects.push(child);
        child.visible = true;
      }
    });
  });
  return () => {
    for (let i = hiddenObjects.length - 1; i >= 0; i -= 1) {
      const obj = hiddenObjects[i];
      if (obj !== undefined) {
        obj.visible = false;
      }
    }
  };
}

export async function prewarmHubSceneAsync(
  gl: StageRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: PrewarmHubOptions,
): Promise<boolean> {
  if (options.software || options.signal?.aborted === true || isRendererContextLost(gl)) {
    return false;
  }

  if (isWebGPURenderer(gl)) {
    if (!isRendererInitialized(gl) || getRendererBackendKind(gl) === 'webgl-fallback') {
      return false;
    }
    const passNodes = getPrewarmPassNodes();
    const targetPass =
      passNodes.find((passNode) => passNode.scene === scene) ??
      renderPipelineRef.current?.scenePass ??
      null;
    // The queue restores visibility synchronously, before compileAsync yields.
    let restore: (() => void) | undefined;
    return compileWithPassNodeAsync(gl, scene, camera, null, targetPass, {
      signal: options.signal,
      ...(options.includeHiddenWarTable === true
        ? {
            canStart: isHubIdle,
            beforeSyncCompile: () => {
              restore = revealHiddenHubPrewarmTargets(scene);
            },
            afterSyncCompile: () => restore?.(),
          }
        : {}),
    });
  }

  const renderer = gl;
  const compileAsyncFn =
    typeof renderer.compileAsync === 'function' ? renderer.compileAsync.bind(renderer) : null;
  const compileSyncFn =
    typeof renderer.compile === 'function' ? renderer.compile.bind(renderer) : null;
  if (compileAsyncFn === null && compileSyncFn === null) {
    return false;
  }

  const prevRt = gl.getRenderTarget();
  const rawTarget = renderPipelineRef.current?.scenePass.renderTarget ?? null;
  const activeTarget = rawTarget instanceof THREE.WebGLRenderTarget ? rawTarget : null;
  let restoreHidden: (() => void) | null = null;
  let compilePromise: Promise<unknown> | null = null;

  try {
    if (activeTarget !== null) {
      gl.setRenderTarget(activeTarget);
    }
    if (options.includeHiddenWarTable === true) {
      restoreHidden = revealHiddenHubPrewarmTargets(scene);
    }
    try {
      if (compileAsyncFn !== null) {
        compilePromise = compileAsyncFn(scene, camera);
      } else if (compileSyncFn !== null) {
        compileSyncFn(scene, camera);
      }
    } finally {
      restoreHidden?.();
      restoreHidden = null;
    }
    if (compilePromise !== null) {
      await compilePromise;
    }
    return true;
  } finally {
    gl.setRenderTarget(prevRt);
    restoreHidden?.();
  }
}
