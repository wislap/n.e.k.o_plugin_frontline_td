// Shared handles for the TSL RenderPipeline and the per-renderer
// Perspective + Orthographic camera pair so CameraRig, PostEffects, and
// PerfProbe stay synchronized on the exact same frame without rebuilding
// pipeline nodes on camera mode switches.
import * as THREE from 'three';
import type { PassNode, RenderPipeline } from 'three/webgpu';
import {
  SPECTATE_DEFAULT_DIST,
  SPECTATE_FOV_DEG,
  perspectiveClipPlanes,
} from '../client/camera-math';

export interface SceneCameras {
  readonly persp: THREE.PerspectiveCamera;
  readonly ortho: THREE.OrthographicCamera;
}

export type StageQualityTier = 'high' | 'medium' | 'low' | 'potato';

export type StageAntialiasMode = 'traa' | 'smaa' | 'none';

export interface StagePassControls {
  readonly bloomEnabled?: boolean;
  readonly bloomStrength?: number;
  readonly bloomThreshold?: number;
  readonly bloomRadius?: number;
  readonly aoEnabled?: boolean;
  readonly aoRadius?: number;
  readonly aoIntensity?: number;
  readonly aaMode?: StageAntialiasMode;
  readonly exposure?: number;
  readonly agxToneMapping?: boolean;
  readonly deployPortalIntensity?: number;
}

export interface StagePipelineHandle {
  readonly pipeline: RenderPipeline;
  readonly scenePass: PassNode;
  readonly passCount: number;
  setCamera(camera: THREE.Camera): void;
  applyQuality?(tier: StageQualityTier): void;
  updateControls?(controls: StagePassControls): void;
  getPrewarmTargets?(): readonly PassNode[];
  dispose?(): void;
}

const camerasByRenderer = new WeakMap<object, SceneCameras>();

export function getSceneCameras(rendererKey: object): SceneCameras {
  let pair = camerasByRenderer.get(rendererKey);
  if (pair === undefined) {
    const initialClip = perspectiveClipPlanes(SPECTATE_DEFAULT_DIST, 1, 1);
    const persp = new THREE.PerspectiveCamera(
      SPECTATE_FOV_DEG,
      1,
      initialClip.near,
      initialClip.far,
    );
    persp.rotation.order = 'YXZ';
    const ortho = new THREE.OrthographicCamera();
    ortho.rotation.order = 'YXZ';
    pair = { persp, ortho };
    camerasByRenderer.set(rendererKey, pair);
  }
  return pair;
}

export const renderPipelineRef: { current: StagePipelineHandle | null } = { current: null };
export const activeSceneCameraRef: { current: THREE.Camera | null } = { current: null };

let lastSyncedPipeline: StagePipelineHandle | null = null;
let lastSyncedPipelineCamera: THREE.Camera | null = null;

function applyPipelineCamera(handle: StagePipelineHandle, camera: THREE.Camera): void {
  handle.scenePass.camera = camera;
  handle.setCamera(camera);
  lastSyncedPipeline = handle;
  lastSyncedPipelineCamera = camera;
}

export function syncActiveSceneCamera(camera: THREE.Camera): void {
  activeSceneCameraRef.current = camera;

  const pipeline = renderPipelineRef.current;
  if (
    pipeline !== null &&
    (lastSyncedPipeline !== pipeline || lastSyncedPipelineCamera !== camera)
  ) {
    applyPipelineCamera(pipeline, camera);
  }
}

/**
 * Forces the attached RenderPipeline (and any newly rebuilt passes) to apply the
 * current active scene camera even when references match the previous sync.
 */
export function resyncActiveSceneCamera(): void {
  const camera = activeSceneCameraRef.current;
  if (camera === null) return;

  const pipeline = renderPipelineRef.current;
  if (pipeline !== null) {
    applyPipelineCamera(pipeline, camera);
  }
}

export function setRenderPipeline(handle: StagePipelineHandle | null | undefined): void {
  const resolved = handle ?? null;
  renderPipelineRef.current = resolved;
  if (resolved === null) {
    lastSyncedPipeline = null;
    lastSyncedPipelineCamera = null;
    return;
  }
  if (activeSceneCameraRef.current !== null) {
    applyPipelineCamera(resolved, activeSceneCameraRef.current);
  }
}

export function updateStagePassControls(controls: StagePassControls): void {
  renderPipelineRef.current?.updateControls?.(controls);
}

export function applyStageQualityTier(tier: StageQualityTier): void {
  renderPipelineRef.current?.applyQuality?.(tier);
}

export function getPrewarmPassNodes(): readonly PassNode[] {
  const handle = renderPipelineRef.current;
  if (handle === null) return [];
  const explicit = handle.getPrewarmTargets?.();
  if (explicit !== undefined && explicit.length > 0) return explicit;
  return [handle.scenePass];
}

export function getActivePassCount(): number {
  return renderPipelineRef.current?.passCount ?? 0;
}

export function hasActivePostPipeline(): boolean {
  return renderPipelineRef.current !== null;
}
