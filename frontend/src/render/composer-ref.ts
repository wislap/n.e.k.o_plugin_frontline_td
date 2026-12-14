// Shared per-renderer handles for the TSL RenderPipeline, Perspective +
// Orthographic camera pair, and canonical useFrame priority order so
// StageTransitionDirector, CameraRig, HubAvatarRig, PostEffects, and PerfProbe
// stay synchronized on the same frame and isolated across <Canvas> remounts.
import * as THREE from 'three';
import type { PassNode, RenderPipeline } from 'three/webgpu';
import {
  SPECTATE_DEFAULT_DIST,
  SPECTATE_FOV_DEG,
  perspectiveClipPlanes,
} from '../client/camera-math';

/** Single source of truth for R3F useFrame ordering across the 3-tier stage. */
export const FRAME_PRIORITY = {
  PERF_BEGIN: -1000,
  TRANSITION_DIRECTOR: -510,
  BATTLE_CAMERA: -500,
  HUB_CAMERA: -490,
  CURSOR_PICK: -480,
  DEFAULT: 0,
  POST_RENDER: 1,
  PERF_END: 1000,
} as const;

export interface SceneCameras {
  readonly persp: THREE.PerspectiveCamera;
  readonly ortho: THREE.OrthographicCamera;
}

export interface StagePipelineHandle {
  readonly supportsDeployPortal?: boolean;
  readonly pipeline: RenderPipeline;
  readonly scenePass: PassNode;
  readonly passCount: number;
  setCamera(camera: THREE.Camera): void;
  getPrewarmTargets?(): readonly PassNode[];
}

interface RendererStageSlot {
  pipeline: StagePipelineHandle | null;
  activeCamera: THREE.Camera | null;
}

const camerasByRenderer = new WeakMap<object, SceneCameras>();
const stageSlotByRenderer = new WeakMap<object, RendererStageSlot>();

function resolveStageSlot(renderer: object): RendererStageSlot {
  let slot = stageSlotByRenderer.get(renderer);
  if (slot === undefined) {
    slot = { pipeline: null, activeCamera: null };
    stageSlotByRenderer.set(renderer, slot);
  }
  return slot;
}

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

export function getRenderPipeline(renderer: object): StagePipelineHandle | null {
  return stageSlotByRenderer.get(renderer)?.pipeline ?? null;
}

export function getActiveSceneCamera(renderer: object): THREE.Camera | null {
  return stageSlotByRenderer.get(renderer)?.activeCamera ?? null;
}

// Each half of the pair binds on change, regardless of which mounts first.
// Only the scene passes know how to update all the camera-dependent inputs.
export function syncActiveSceneCamera(camera: THREE.Camera, renderer: object): void {
  const slot = resolveStageSlot(renderer);
  if (slot.activeCamera === camera) return;
  slot.activeCamera = camera;
  slot.pipeline?.setCamera(camera);
}

export function setRenderPipeline(handle: StagePipelineHandle, renderer: object): void {
  const slot = resolveStageSlot(renderer);
  if (slot.pipeline === handle) return;
  slot.pipeline = handle;
  if (slot.activeCamera !== null) handle.setCamera(slot.activeCamera);
}

export function clearRenderPipelineIfMatch(handle: StagePipelineHandle, renderer: object): void {
  const slot = stageSlotByRenderer.get(renderer);
  if (slot?.pipeline === handle) slot.pipeline = null;
}

export function getPrewarmPassNodes(rendererKey: object): readonly PassNode[] {
  const handle = getRenderPipeline(rendererKey);
  if (handle === null) return [];
  const explicit = handle.getPrewarmTargets?.();
  if (explicit !== undefined && explicit.length > 0) return explicit;
  return [handle.scenePass];
}

export function getActivePassCount(rendererKey: object): number {
  return getRenderPipeline(rendererKey)?.passCount ?? 0;
}

export function hasActivePostPipeline(rendererKey: object): boolean {
  return getRenderPipeline(rendererKey) !== null;
}
