// Non-blocking shader pre-compilation for Level-1/2 Command Hub:
// runs WebGPURenderer.compileAsync (using matching PassNode renderTarget, MRT,
// and contextNode, or legacy WebGL compileAsync/compile) against the live scene
// so War Table GLB, Holo-Props GLB, VRM MToonNodeMaterial, and bridge PBR/TSL
// shaders never hitch on the first revealed frame.
import * as THREE from 'three';
import { getPrewarmPassNodes, renderPipelineRef } from '../composer-ref';
import {
  compileWithPassNodeAsync,
  getRendererBackendKind,
  isRendererInitialized,
  isWebGPURenderer,
  type StageRenderer,
} from '../stage-renderer';

export interface PrewarmHubOptions {
  readonly software: boolean;
  readonly signal?: AbortSignal | undefined;
}

export async function prewarmHubSceneAsync(
  gl: StageRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: PrewarmHubOptions,
): Promise<void> {
  if (options.software || options.signal?.aborted === true) {
    return;
  }

  if (isWebGPURenderer(gl)) {
    if (!isRendererInitialized(gl) || getRendererBackendKind(gl) === 'webgl-fallback') {
      return;
    }
    const passNodes = getPrewarmPassNodes();
    const matchingPass = passNodes.find((passNode) => passNode.scene === scene);
    if (matchingPass !== undefined) {
      await matchingPass.compileAsync(gl);
      return;
    }
    const scenePass = renderPipelineRef.current?.scenePass ?? null;
    await compileWithPassNodeAsync(gl, scene, camera, null, scenePass);
    return;
  }

  const renderer = gl;
  const compileAsyncFn =
    typeof renderer.compileAsync === 'function' ? renderer.compileAsync.bind(renderer) : null;
  const compileSyncFn =
    typeof renderer.compile === 'function' ? renderer.compile.bind(renderer) : null;
  if (compileAsyncFn === null && compileSyncFn === null) {
    return;
  }

  const prevRt = gl.getRenderTarget();
  const rawTarget = renderPipelineRef.current?.scenePass.renderTarget ?? null;
  const activeTarget = rawTarget instanceof THREE.WebGLRenderTarget ? rawTarget : null;
  let compilePromise: Promise<unknown> | null = null;

  try {
    if (activeTarget !== null) {
      gl.setRenderTarget(activeTarget);
    }
    if (compileAsyncFn !== null) {
      compilePromise = compileAsyncFn(scene, camera);
    } else if (compileSyncFn !== null) {
      compileSyncFn(scene, camera);
    }
  } finally {
    gl.setRenderTarget(prevRt);
  }

  if (compilePromise !== null) {
    await compilePromise;
  }
}
