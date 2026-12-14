// Canvas input dispatch (ADR 0048/0062): the canvas-dependent half of the
// single intent router. The shell keeps the camera.* cases; every other
// canvas intent is delegated to a handler from the registry assembled in
// app/ (selection, construction, logistics, squads contributions).
import * as THREE from 'three';
import {
  clampCenter,
  intersectHorizontalPlane,
  rotatePanVector,
  spectateFocusElevation,
  visibleGroundHeight,
} from '../client/camera-math';
import { useCameraStore } from '../client/camera-store';
import { renderNowMs } from '../client/capture-mode';
import type { SimClient } from '../client/sim-client';
import type { ContentDb, ResolvedMap } from '../content/index';
import type { Intent } from '../input/intents';
import { pickGround, type Ray } from '../client/picking';
import type { CanvasInputEnv, CanvasIntentHandlerDef } from '../client/canvas-input';
import { getCameraElevationField, sampleCameraElevation, terrainY } from '../client/world';
import { cameraTransitionState } from './camera-transition';

export interface DispatchEnv {
  client: SimClient;
  db: ContentDb;
  map: ResolvedMap;
  heights: ArrayLike<number>;
  isHostile?: (observer: number, faction: number) => boolean;
  camera: THREE.Camera | (() => THREE.Camera);
  // R3F replaces the size snapshot on resize, including same-aspect resizes.
  size: () => Readonly<{ width: number; height: number }>;
  // Canvas element bounds for screen → NDC/box projection.
  rect: () => { left: number; top: number; width: number; height: number };
}

type CursorPoint = Readonly<{ x: number; y: number }>;

export function createCanvasInput(
  env: DispatchEnv,
  canvasIntents: ReadonlyMap<Intent['kind'], CanvasIntentHandlerDef>,
): { dispatch: (intent: Intent) => void; syncCursor: (point: CursorPoint | null) => void } {
  const { client, db, map, heights } = env;
  const { width: mapWidth, height: mapHeight, ramps } = map.grid;
  const raycaster = new THREE.Raycaster();
  const camOrGetter = env.camera;
  const getCamera: () => THREE.Camera =
    typeof camOrGetter === 'function' ? camOrGetter : () => camOrGetter;
  let panPlaneY = 0;

  const rayAt = (sx: number, sy: number): Ray => {
    const rect = env.rect();
    const ndc = new THREE.Vector2(
      rect.width > 0 ? ((sx - rect.left) / rect.width) * 2 - 1 : 0,
      rect.height > 0 ? -((sy - rect.top) / rect.height) * 2 + 1 : 0,
    );
    raycaster.setFromCamera(ndc, getCamera());
    return {
      origin: {
        x: raycaster.ray.origin.x,
        y: raycaster.ray.origin.y,
        z: raycaster.ray.origin.z,
      },
      dir: {
        x: raycaster.ray.direction.x,
        y: raycaster.ray.direction.y,
        z: raycaster.ray.direction.z,
      },
    };
  };

  const groundAt = (sx: number, sy: number): { x: number; y: number } | null => {
    return pickGround(rayAt(sx, sy), heights, mapWidth, mapHeight, undefined, ramps);
  };

  // Screen-pixel projection of a world point (box selection), checking frustum Z depth.
  const project = (
    x: number,
    y: number,
    elevOffset = 0,
  ): { x: number; y: number; inFront: boolean } => {
    const rect = env.rect();
    const v = new THREE.Vector3(
      x,
      terrainY(heights, mapWidth, mapHeight, x, y, ramps) + elevOffset,
      y,
    );
    v.project(getCamera());
    return {
      x: ((v.x + 1) / 2) * rect.width + rect.left,
      y: ((1 - v.y) / 2) * rect.height + rect.top,
      inFront: v.z >= -1 && v.z <= 1,
    };
  };

  const inputEnv: CanvasInputEnv = {
    client,
    db,
    map,
    heights,
    ...(env.isHostile !== undefined ? { isHostile: env.isHostile } : {}),
    rayAt,
    groundAt,
    project,
    tacticalBlend: () => cameraTransitionState.blend,
  };

  // Pointer events can arrive between frames. Remember the actual camera used
  // by the last pick, including intermediate poses during damping and zoom.
  const world = new THREE.Matrix4();
  const projection = new THREE.Matrix4();
  let lastSize: ReturnType<DispatchEnv['size']> | null = null;
  let lastPoint: CursorPoint | null = null;
  const dispatch = (intent: Intent): void => {
    const now = renderNowMs();
    switch (intent.kind) {
      case 'camera.zoom': {
        const cam = useCameraStore.getState();
        // While CameraRig is blending between 3D perspective and 2D ortho (or
        // on the frame immediately after a mode flip), live rays use the
        // transitioning camera rather than settled target-mode math; zoom
        // smoothly around the current center to avoid erratic anchor drift.
        const settled =
          (cam.mode === 'tactical' && cameraTransitionState.blend >= 1 - 1e-3) ||
          (cam.mode === 'spectate' && cameraTransitionState.blend <= 1e-3);
        if (!settled) {
          cam.zoomToward(intent.delta, null);
          return;
        }
        const ground = groundAt(intent.x, intent.y);
        const rect = env.rect();
        const ndcX = rect.width > 0 ? ((intent.x - rect.left) / rect.width) * 2 - 1 : 0;
        const ndcY = rect.height > 0 ? -((intent.y - rect.top) / rect.height) * 2 + 1 : 0;
        const aspect = rect.height > 0 && rect.width > 0 ? rect.width / rect.height : 16 / 9;
        const elevField = getCameraElevationField(heights, mapWidth, mapHeight);
        const localSmoothY = sampleCameraElevation(elevField, cam.center.x, cam.center.y);
        const centerY = spectateFocusElevation(cam.zoom, elevField.baseY, localSmoothY);
        const planeY =
          ground !== null
            ? terrainY(heights, mapWidth, mapHeight, ground.x, ground.y, ramps)
            : centerY;
        cam.zoomToward(intent.delta, ground, {
          ndcX,
          ndcY,
          aspect,
          centerY,
          baseY: elevField.baseY,
          localSmoothY,
          planeY,
        });
        const next = useCameraStore.getState();
        next.setCenter(clampCenter(next.center, mapWidth, mapHeight));
        return;
      }
      case 'camera.pan_start': {
        const g = groundAt(intent.x, intent.y);
        const cam = useCameraStore.getState();
        if (g !== null) {
          panPlaneY = terrainY(heights, mapWidth, mapHeight, g.x, g.y, ramps);
        } else {
          const elevField = getCameraElevationField(heights, mapWidth, mapHeight);
          panPlaneY = spectateFocusElevation(
            cam.zoom,
            elevField.baseY,
            sampleCameraElevation(elevField, cam.center.x, cam.center.y),
          );
        }
        return;
      }
      case 'camera.pan_px': {
        const cam = useCameraStore.getState();
        const hit0 = intersectHorizontalPlane(rayAt(intent.prevX, intent.prevY), panPlaneY);
        const hit1 = intersectHorizontalPlane(rayAt(intent.x, intent.y), panPlaneY);
        const extent = visibleGroundHeight(cam.mode, cam.zoom, cam.pitchOffsetDeg);
        let dx: number;
        let dy: number;
        if (hit0 !== null && hit1 !== null) {
          dx = hit0.x - hit1.x;
          dy = hit0.y - hit1.y;
          const step = Math.hypot(dx, dy);
          const maxStep = Math.max(4, extent * 0.75);
          if (step > maxStep) {
            const s = maxStep / step;
            dx *= s;
            dy *= s;
          }
        } else {
          const rectH = env.rect().height;
          const fallbackH = env.size().height;
          const cpp = extent / Math.max(1, rectH > 0 ? rectH : fallbackH);
          const fallback = rotatePanVector(
            { x: (intent.prevX - intent.x) * cpp, y: (intent.prevY - intent.y) * cpp },
            cam.yaw,
          );
          dx = fallback.x;
          dy = fallback.y;
        }
        cam.setCenter(
          clampCenter({ x: cam.center.x + dx, y: cam.center.y + dy }, mapWidth, mapHeight),
        );
        return;
      }
      default: {
        if (intent.kind === 'cursor.move') {
          const camera = getCamera();
          world.copy(camera.matrixWorld);
          projection.copy(camera.projectionMatrix);
          lastSize = env.size();
          lastPoint = intent;
        } else if (intent.kind === 'cursor.leave') {
          lastPoint = null;
        }
        canvasIntents.get(intent.kind)?.handle(intent, inputEnv, now);
        return;
      }
    }
  };

  const syncCursor = (point: CursorPoint | null): void => {
    if (point === null) {
      if (lastPoint !== null) dispatch({ kind: 'cursor.leave' });
      return;
    }
    const camera = getCamera();
    if (
      lastPoint?.x === point.x &&
      lastPoint.y === point.y &&
      lastSize === env.size() &&
      world.equals(camera.matrixWorld) &&
      projection.equals(camera.projectionMatrix)
    ) {
      return;
    }
    dispatch({ kind: 'cursor.move', x: point.x, y: point.y });
  };
  return { dispatch, syncCursor };
}
