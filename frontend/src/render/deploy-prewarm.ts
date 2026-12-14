// One detached battle scene per deploy-dive. A hidden scene during exit-rise
// must never enqueue work or publish another match's readiness.
import * as THREE from 'three';
import {
  SPECTATE_FOV_DEG,
  SPECTATE_PITCH_DEG,
  orbitalCameraPose,
  perspectiveClipPlanes,
} from '../client/camera-math';
import { useHubStageStore, type HubStageState } from '../client/hub-stage-store';
import { prewarmBattleGroupAsync } from './battle-prewarm';
import { getSceneCameras } from './composer-ref';
import type { StageRenderer } from './stage-renderer';
import {
  settleBattlePrewarm,
  stageCameraOwnerState,
  stageDiveState,
} from './stage-transition-state';

export function isDeployingMatch({ transition }: HubStageState, matchKey: number): boolean {
  return (
    transition.kind === 'deploy-dive' &&
    (transition.matchKey === undefined || transition.matchKey === matchKey)
  );
}

// A commit can precede the director's first frame, so mount readiness is
// independent of resetStageDiveState and belongs to this renderer and match.
const battleLayersByRenderer = new WeakMap<object, number>();

export function mountBattleLayers(renderer: object, matchKey: number): () => void {
  battleLayersByRenderer.set(renderer, matchKey);
  return () => {
    if (hasBattleLayers(renderer, matchKey)) battleLayersByRenderer.delete(renderer);
  };
}

export function hasBattleLayers(renderer: object, matchKey: number): boolean {
  return battleLayersByRenderer.get(renderer) === matchKey;
}

function createPrewarmCamera(
  gl: StageRenderer,
  width: number,
  height: number,
): THREE.PerspectiveCamera {
  const { persp } = getSceneCameras(gl);
  const mapDist = Math.max(40, Math.hypot(width, height) * 0.9);
  const clip = perspectiveClipPlanes(mapDist, width, height);
  const prewarmCam = new THREE.PerspectiveCamera(
    SPECTATE_FOV_DEG,
    persp.aspect > 0 ? persp.aspect : 16 / 9,
    clip.near,
    clip.far,
  );
  prewarmCam.rotation.order = 'YXZ';
  const pose = orbitalCameraPose(
    { x: width * 0.5, y: height * 0.5 },
    0,
    mapDist,
    0,
    SPECTATE_PITCH_DEG,
  );
  prewarmCam.position.set(pose.position.x, pose.position.y, pose.position.z);
  prewarmCam.rotation.set(pose.eulerYXZ.x, pose.eulerYXZ.y, 0);
  prewarmCam.updateProjectionMatrix();
  prewarmCam.updateMatrixWorld();
  return prewarmCam;
}

export function startBattlePrewarm({
  gl,
  scene,
  matchKey,
  width,
  height,
}: {
  readonly gl: StageRenderer;
  readonly scene: THREE.Scene;
  readonly matchKey: number;
  readonly width: number;
  readonly height: number;
}): () => void {
  const abort = new AbortController();
  const canStart = (): boolean =>
    !abort.signal.aborted &&
    isDeployingMatch(useHubStageStore.getState(), matchKey) &&
    stageDiveState.matchKey === matchKey &&
    stageCameraOwnerState.owner === 'hub';

  let unmount: (() => void) | undefined;
  const run = async (): Promise<void> => {
    if (!canStart()) return;
    // The two seed frames are required even if compilation has already timed out.
    unmount = mountBattleLayers(gl, matchKey);
    try {
      const result = await prewarmBattleGroupAsync(
        gl,
        scene,
        createPrewarmCamera(gl, width, height),
        {
          software: false,
          signal: abort.signal,
          canStart,
        },
      );
      if (canStart()) settleBattlePrewarm(matchKey, result);
    } catch (error) {
      if (!canStart()) return;
      // First draw can compile lazily if an optional warmup fails.
      console.warn('[Deploy] Battle prewarm failed, deferring compilation to first draw', error);
      settleBattlePrewarm(matchKey, 'degraded');
    }
  };

  // Seed frame 1 may resize instanced meshes. Frame 2 fills the new buffers
  // before variant discovery visits the detached scene.
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      void run();
    });
  });
  return () => {
    unmount?.();
    abort.abort();
    cancelAnimationFrame(frame);
  };
}
