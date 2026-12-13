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

export type StageAntialiasMode = 'smaa' | 'none';

export interface StagePipelineHandle {
  readonly supportsDeployPortal?: boolean;
  readonly pipeline: RenderPipeline;
  readonly scenePass: PassNode;
  readonly passCount: number;
  setCamera(camera: THREE.Camera): void;
  setScene?(scene: THREE.Scene): void;
  getPrewarmTargets?(): readonly PassNode[];
  dispose?(): void;
}

interface RendererStageSlot {
  pipeline: StagePipelineHandle | null;
  activeCamera: THREE.Camera | null;
  lastSyncedPipeline: StagePipelineHandle | null;
  lastSyncedPipelineCamera: THREE.Camera | null;
}

const DEFAULT_STAGE_KEY: object = {};
const camerasByRenderer = new WeakMap<object, SceneCameras>();
const stageSlotByRenderer = new WeakMap<object, RendererStageSlot>();
let activeRendererKey: object = DEFAULT_STAGE_KEY;

function createEmptySlot(): RendererStageSlot {
  return {
    pipeline: null,
    activeCamera: null,
    lastSyncedPipeline: null,
    lastSyncedPipelineCamera: null,
  };
}

function resolveStageSlot(rendererKey?: object | null): RendererStageSlot {
  const key = rendererKey ?? activeRendererKey;
  let slot = stageSlotByRenderer.get(key);
  if (slot === undefined) {
    slot = createEmptySlot();
    stageSlotByRenderer.set(key, slot);
  }
  return slot;
}

/**
 * Selects the active renderer key for `<Canvas>` lifecycle transitions so
 * remounted or concurrent canvases start with clean WeakMap-isolated state.
 */
export function activateStageRenderer(rendererKey: object | null): void {
  activeRendererKey = rendererKey ?? DEFAULT_STAGE_KEY;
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

export const renderPipelineRef: { current: StagePipelineHandle | null } = {
  get current() {
    return resolveStageSlot().pipeline;
  },
  set current(handle: StagePipelineHandle | null) {
    resolveStageSlot().pipeline = handle;
  },
};

export const activeSceneCameraRef: { current: THREE.Camera | null } = {
  get current() {
    return resolveStageSlot().activeCamera;
  },
  set current(camera: THREE.Camera | null) {
    resolveStageSlot().activeCamera = camera;
  },
};

function applyPipelineCamera(
  slot: RendererStageSlot,
  handle: StagePipelineHandle,
  camera: THREE.Camera,
): void {
  handle.scenePass.camera = camera;
  handle.setCamera(camera);
  slot.lastSyncedPipeline = handle;
  slot.lastSyncedPipelineCamera = camera;
}

export function syncActiveSceneCamera(camera: THREE.Camera, rendererKey?: object | null): void {
  const slot = resolveStageSlot(rendererKey);
  slot.activeCamera = camera;

  const pipeline = slot.pipeline;
  if (
    pipeline !== null &&
    (slot.lastSyncedPipeline !== pipeline || slot.lastSyncedPipelineCamera !== camera)
  ) {
    applyPipelineCamera(slot, pipeline, camera);
  }
}

/**
 * Forces the attached RenderPipeline (and any newly rebuilt passes) to apply the
 * current active scene camera even when references match the previous sync.
 */
export function resyncActiveSceneCamera(rendererKey?: object | null): void {
  const slot = resolveStageSlot(rendererKey);
  const camera = slot.activeCamera;
  if (camera === null) return;

  const pipeline = slot.pipeline;
  if (pipeline !== null) {
    applyPipelineCamera(slot, pipeline, camera);
  }
}

export function setRenderPipeline(
  handle: StagePipelineHandle | null | undefined,
  rendererKey?: object | null,
): void {
  const slot = resolveStageSlot(rendererKey);
  const resolved = handle ?? null;
  slot.pipeline = resolved;
  if (resolved === null) {
    slot.lastSyncedPipeline = null;
    slot.lastSyncedPipelineCamera = null;
    return;
  }
  if (slot.activeCamera !== null) {
    applyPipelineCamera(slot, resolved, slot.activeCamera);
  }
}

export function clearRenderPipelineIfMatch(
  handle: StagePipelineHandle,
  rendererKey?: object | null,
): void {
  const slot = resolveStageSlot(rendererKey);
  if (slot.pipeline === handle) {
    slot.pipeline = null;
    slot.lastSyncedPipeline = null;
    slot.lastSyncedPipelineCamera = null;
  }
}

export function getPrewarmPassNodes(rendererKey?: object | null): readonly PassNode[] {
  const handle = resolveStageSlot(rendererKey).pipeline;
  if (handle === null) return [];
  const explicit = handle.getPrewarmTargets?.();
  if (explicit !== undefined && explicit.length > 0) return explicit;
  return [handle.scenePass];
}

export function getActivePassCount(rendererKey?: object | null): number {
  return resolveStageSlot(rendererKey).pipeline?.passCount ?? 0;
}

export function hasActivePostPipeline(rendererKey?: object | null): boolean {
  return resolveStageSlot(rendererKey).pipeline !== null;
}
