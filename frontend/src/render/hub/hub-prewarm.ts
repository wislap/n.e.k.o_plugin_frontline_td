// Non-blocking WebGL shader pre-compilation for Level-1/2 Command Hub:
// runs gl.compileAsync (falling back to synchronous gl.compile when missing)
// against the live scene + EffectComposer inputBuffer so War Table GLB,
// Holo-Props GLB, VRM MToon materials, and bridge PBR/FUI shaders never
// hitch on the first revealed frame.
import type * as THREE from 'three';
import { effectComposerRef } from '../composer-ref';

export interface PrewarmHubOptions {
  readonly software: boolean;
  readonly signal?: AbortSignal | undefined;
}

type RendererWithCompile = THREE.WebGLRenderer & {
  compileAsync?: (
    scene: THREE.Object3D,
    camera: THREE.Camera,
    targetScene?: THREE.Scene,
  ) => Promise<THREE.Object3D>;
  compile?: (scene: THREE.Object3D, camera: THREE.Camera, targetScene?: THREE.Scene) => void;
};

export async function prewarmHubSceneAsync(
  gl: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: PrewarmHubOptions,
): Promise<void> {
  if (options.software || options.signal?.aborted === true) {
    return;
  }

  const renderer = gl as RendererWithCompile;
  const compileAsyncFn =
    typeof renderer.compileAsync === 'function' ? renderer.compileAsync.bind(renderer) : null;
  const compileSyncFn =
    typeof renderer.compile === 'function' ? renderer.compile.bind(renderer) : null;
  if (compileAsyncFn === null && compileSyncFn === null) {
    return;
  }

  const prevRt = gl.getRenderTarget();
  const composerRt = effectComposerRef.current?.inputBuffer ?? null;
  let compilePromise: Promise<unknown> | null = null;

  try {
    if (composerRt !== null) {
      gl.setRenderTarget(composerRt);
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
