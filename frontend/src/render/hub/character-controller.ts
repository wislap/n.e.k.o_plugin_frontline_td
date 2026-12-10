// Pure 3rd-person indoor character controller + spring-arm camera math:
// 2D circle-vs-AABB sliding collision against ROOM_OBSTACLES & ROOM_BOUNDS,
// smooth accel/decel & shortest-arc yaw turn, wall-clamped spring-arm orbit,
// wheel zoom (2.4m..5.5m), and nearest Hub station proximity lookup.

import {
  DEFAULT_AVATAR_SPAWN,
  HUB_STATIONS,
  HUB_STATION_IDS,
  ROOM_BOUNDS,
  ROOM_HEIGHT,
  ROOM_OBSTACLES,
  isPointOutsideObstacles,
  type HubStationId,
  type RoomBounds,
  type RoomObstacle,
} from './room-layout';

export const AVATAR_RADIUS = 0.36;
const AVATAR_EYE_HEIGHT = 1.42;
export const AVATAR_MAX_SPEED = 4.8;
const AVATAR_ACCEL = 20;
const AVATAR_DECEL = 24;
const AVATAR_TURN_RATE = 12;

export const CAM_MIN_DIST = 2.4;
export const CAM_MAX_DIST = 6.8;
const CAM_DEFAULT_DIST = 4.1;
const CAM_MIN_PITCH = 0.12;
const CAM_MAX_PITCH = 0.92;
const CAM_DEFAULT_PITCH = 0.28;
export const CAM_WALL_MARGIN = 0.25;
const CAM_MIN_Y = 0.35;

export interface CharacterControllerState {
  readonly x: number;
  readonly z: number;
  readonly vx: number;
  readonly vz: number;
  readonly yaw: number;
  readonly speed: number;
  readonly camYaw: number;
  readonly camPitch: number;
  readonly camDist: number;
}

interface CharacterMoveInput {
  // Screen-space horizontal input: +1 = D/right, -1 = A/left.
  readonly right: number;
  // Screen-space forward input: +1 = W/forward, -1 = S/backward.
  readonly forward: number;
}

interface CameraPose {
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
  readonly effectiveDist: number;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function normalizeAngle(rad: number): number {
  let a = (rad + Math.PI) % (Math.PI * 2);
  if (a < 0) {
    a += Math.PI * 2;
  }
  return a - Math.PI;
}

export function shortestAngleDelta(fromRad: number, toRad: number): number {
  return normalizeAngle(toRad - fromRad);
}

// Converts screen-space PanTracker direction (+x right, +y down/backward)
// into 3rd-person Hub character movement (+right, +forward).
export function hubMoveFromPanVector(pan: {
  readonly x: number;
  readonly y: number;
}): CharacterMoveInput {
  return {
    right: pan.x === 0 ? 0 : pan.x,
    forward: pan.y === 0 ? 0 : -pan.y,
  };
}

export function createInitialCharacterState(): CharacterControllerState {
  return {
    x: DEFAULT_AVATAR_SPAWN[0],
    z: DEFAULT_AVATAR_SPAWN[2],
    vx: 0,
    vz: 0,
    // VRM models face +Z at yaw=0 after VRMUtils.rotateVRM0; Math.PI faces -Z (War Table & window).
    yaw: Math.PI,
    speed: 0,
    camYaw: 0,
    camPitch: CAM_DEFAULT_PITCH,
    camDist: CAM_DEFAULT_DIST,
  };
}

function pushOutOfAabb(
  x: number,
  z: number,
  radius: number,
  obs: RoomObstacle,
): { readonly x: number; readonly z: number } {
  const cx = clamp(x, obs.minX, obs.maxX);
  const cz = clamp(z, obs.minZ, obs.maxZ);
  const dx = x - cx;
  const dz = z - cz;
  const distSq = dx * dx + dz * dz;

  if (distSq >= radius * radius) {
    return { x, z };
  }

  if (distSq > 1e-10) {
    const dist = Math.sqrt(distSq);
    const push = radius - dist;
    return {
      x: x + (dx / dist) * push,
      z: z + (dz / dist) * push,
    };
  }

  // Center is inside the AABB: push out along the nearest face.
  const penLeft = x - obs.minX;
  const penRight = obs.maxX - x;
  const penTop = z - obs.minZ;
  const penBottom = obs.maxZ - z;
  const minPen = Math.min(penLeft, penRight, penTop, penBottom);

  if (minPen === penLeft) {
    return { x: obs.minX - radius, z };
  }
  if (minPen === penRight) {
    return { x: obs.maxX + radius, z };
  }
  if (minPen === penTop) {
    return { x, z: obs.minZ - radius };
  }
  return { x, z: obs.maxZ + radius };
}

export function resolveRoomCollisions(
  x: number,
  z: number,
  radius: number = AVATAR_RADIUS,
  bounds: RoomBounds = ROOM_BOUNDS,
  obstacles: readonly RoomObstacle[] = ROOM_OBSTACLES,
): { readonly x: number; readonly z: number } {
  const minX = bounds.minX + radius;
  const maxX = bounds.maxX - radius;
  const minZ = bounds.minZ + radius;
  const maxZ = bounds.maxZ - radius;

  let rx = clamp(x, minX, maxX);
  let rz = clamp(z, minZ, maxZ);

  for (let pass = 0; pass < 3; pass += 1) {
    for (const obs of obstacles) {
      const pushed = pushOutOfAabb(rx, rz, radius, obs);
      rx = clamp(pushed.x, minX, maxX);
      rz = clamp(pushed.z, minZ, maxZ);
    }
  }

  return { x: rx, z: rz };
}

function approachAxis(current: number, target: number, maxDelta: number): number {
  const diff = target - current;
  if (Math.abs(diff) <= maxDelta) {
    return target;
  }
  return current + Math.sign(diff) * maxDelta;
}

export function stepCharacterController(
  state: CharacterControllerState,
  input: CharacterMoveInput,
  dtSec: number,
  bounds: RoomBounds = ROOM_BOUNDS,
  obstacles: readonly RoomObstacle[] = ROOM_OBSTACLES,
): CharacterControllerState {
  const dt = clamp(dtSec, 0, 0.05);
  if (dt <= 0) {
    return state;
  }

  const inLen = Math.hypot(input.right, input.forward);
  const normRight = inLen > 1 ? input.right / inLen : input.right;
  const normForward = inLen > 1 ? input.forward / inLen : input.forward;

  // Camera forward on XZ is (sin(camYaw), -cos(camYaw)); right is (cos(camYaw), sin(camYaw)).
  const fwdX = Math.sin(state.camYaw);
  const fwdZ = -Math.cos(state.camYaw);
  const rightX = Math.cos(state.camYaw);
  const rightZ = Math.sin(state.camYaw);

  const wishX = rightX * normRight + fwdX * normForward;
  const wishZ = rightZ * normRight + fwdZ * normForward;
  const wishLen = Math.hypot(wishX, wishZ);
  const hasInput = wishLen > 1e-4;

  const targetVx = hasInput ? (wishX / wishLen) * AVATAR_MAX_SPEED : 0;
  const targetVz = hasInput ? (wishZ / wishLen) * AVATAR_MAX_SPEED : 0;
  const rate = hasInput ? AVATAR_ACCEL : AVATAR_DECEL;
  const nextVx = approachAxis(state.vx, targetVx, rate * dt);
  const nextVz = approachAxis(state.vz, targetVz, rate * dt);

  const rawX = state.x + nextVx * dt;
  const rawZ = state.z + nextVz * dt;
  const resolved = resolveRoomCollisions(rawX, rawZ, AVATAR_RADIUS, bounds, obstacles);

  // Project out blocked velocity component so sliding against walls stays crisp.
  const actualVx = (resolved.x - state.x) / dt;
  const actualVz = (resolved.z - state.z) / dt;
  const speed = Math.hypot(actualVx, actualVz);

  let nextYaw = state.yaw;
  if (hasInput) {
    const targetYaw = Math.atan2(wishX, wishZ);
    const deltaYaw = shortestAngleDelta(state.yaw, targetYaw);
    const turnAlpha = 1 - Math.exp(-AVATAR_TURN_RATE * dt);
    nextYaw = normalizeAngle(state.yaw + deltaYaw * turnAlpha);
  }

  return {
    ...state,
    x: resolved.x,
    z: resolved.z,
    vx: Math.abs(resolved.x - rawX) > 1e-4 ? actualVx : nextVx,
    vz: Math.abs(resolved.z - rawZ) > 1e-4 ? actualVz : nextVz,
    yaw: nextYaw,
    speed,
  };
}

export function orbitThirdPersonCamera(
  state: CharacterControllerState,
  deltaYaw: number,
  deltaPitch: number,
): CharacterControllerState {
  return {
    ...state,
    camYaw: normalizeAngle(state.camYaw + deltaYaw),
    camPitch: clamp(state.camPitch + deltaPitch, CAM_MIN_PITCH, CAM_MAX_PITCH),
  };
}

export function zoomThirdPersonCamera(
  state: CharacterControllerState,
  deltaDist: number,
): CharacterControllerState {
  return {
    ...state,
    camDist: clamp(state.camDist + deltaDist, CAM_MIN_DIST, CAM_MAX_DIST),
  };
}

const OBSTACLE_HEIGHTS: Readonly<Record<string, number>> = {
  'war-table': 1.15,
  foundry: 2.9,
  academy: 2.8,
  contracts: 1.65,
  'nav-console': 1.65,
  wardrobe: 2.75,
};
const DEFAULT_OBSTACLE_HEIGHT = 2.5;
const MIN_SPRING_ARM_DIST = 0.92;
export const MIN_CAMERA_AVATAR_CLEARANCE = 0.82;
export const MAX_HUB_ORBIT_STEP_RAD = 0.28;
const MIN_WALL_HORIZ_CLEARANCE = 0.36;

function rayLimit(origin: number, offset: number, minBound: number, maxBound: number): number {
  if (offset < -1e-6) {
    return (minBound - origin) / offset;
  }
  if (offset > 1e-6) {
    return (maxBound - origin) / offset;
  }
  return 1;
}

function intersectRayAabbEntry(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number,
): number | null {
  let tEnter = 0;
  let tExit = 1;

  const axes: readonly (readonly [number, number, number, number])[] = [
    [ox, dx, minX, maxX],
    [oy, dy, minY, maxY],
    [oz, dz, minZ, maxZ],
  ];
  for (const [o, d, bMin, bMax] of axes) {
    if (Math.abs(d) < 1e-8) {
      if (o < bMin || o > bMax) {
        return null;
      }
    } else {
      const inv = 1 / d;
      const t0 = (bMin - o) * inv;
      const t1 = (bMax - o) * inv;
      const near = t0 < t1 ? t0 : t1;
      const far = t0 < t1 ? t1 : t0;
      if (near > tEnter) tEnter = near;
      if (far < tExit) tExit = far;
      if (tEnter > tExit) {
        return null;
      }
    }
  }
  return tEnter > 0 && tEnter <= tExit ? tEnter : null;
}

export function computeThirdPersonCameraPose(
  state: Pick<CharacterControllerState, 'x' | 'z' | 'camYaw' | 'camPitch' | 'camDist'>,
  bounds: RoomBounds = ROOM_BOUNDS,
  obstacles: readonly RoomObstacle[] = ROOM_OBSTACLES,
): CameraPose {
  const targetX = state.x;
  const targetY = AVATAR_EYE_HEIGHT;
  const targetZ = state.z;

  const cosPitch = Math.cos(state.camPitch);
  const sinPitch = Math.sin(state.camPitch);
  const offsetX = -Math.sin(state.camYaw) * cosPitch * state.camDist;
  const offsetY = sinPitch * state.camDist;
  const offsetZ = Math.cos(state.camYaw) * cosPitch * state.camDist;

  const innerMinX = bounds.minX + CAM_WALL_MARGIN;
  const innerMaxX = bounds.maxX - CAM_WALL_MARGIN;
  const innerMinY = CAM_MIN_Y;
  const innerMaxY = ROOM_HEIGHT - CAM_WALL_MARGIN;
  const innerMinZ = bounds.minZ + CAM_WALL_MARGIN;
  const innerMaxZ = bounds.maxZ - CAM_WALL_MARGIN;

  const tx = rayLimit(targetX, offsetX, innerMinX, innerMaxX);
  const ty = rayLimit(targetY, offsetY, innerMinY, innerMaxY);
  const tz = rayLimit(targetZ, offsetZ, innerMinZ, innerMaxZ);
  let t = clamp(Math.min(1, tx, ty, tz), 0, 1);

  for (const obs of obstacles) {
    const obsHeight = OBSTACLE_HEIGHTS[obs.id] ?? DEFAULT_OBSTACLE_HEIGHT;
    const hitT = intersectRayAabbEntry(
      targetX,
      targetY,
      targetZ,
      offsetX,
      offsetY,
      offsetZ,
      obs.minX - CAM_WALL_MARGIN,
      obs.maxX + CAM_WALL_MARGIN,
      0,
      obsHeight + CAM_WALL_MARGIN,
      obs.minZ - CAM_WALL_MARGIN,
      obs.maxZ + CAM_WALL_MARGIN,
    );
    if (hitT !== null && hitT < t) {
      t = hitT;
    }
  }

  // Obstacle ray hits are a hard upper bound on the spring arm: never clamp t back
  // up to minT (which pushed the camera >52cm inside furniture AABBs). Instead let
  // the crane/lateral clearance pass below maintain MIN_SPRING_ARM_DIST in free space.
  let px = clamp(targetX + offsetX * t, innerMinX, innerMaxX);
  let py = clamp(targetY + offsetY * t, innerMinY, innerMaxY);
  let pz = clamp(targetZ + offsetZ * t, innerMinZ, innerMaxZ);

  // When wall/obstacle clamping compresses the spring arm inside MIN_SPRING_ARM_DIST,
  // first ensure a small non-zero horizontal offset (avoiding lookAt gimbal lock and
  // staying strictly inside room bounds & outside obstacles), then crane py upward so
  // the camera never collapses into the avatar's head/near-plane.
  const horizDist = Math.hypot(px - targetX, pz - targetZ);
  if (Math.hypot(px - targetX, py - targetY, pz - targetZ) < MIN_SPRING_ARM_DIST) {
    if (horizDist < MIN_WALL_HORIZ_CLEARANCE) {
      const horizLen = Math.hypot(offsetX, offsetZ);
      const dirX = horizLen > 1e-5 ? offsetX / horizLen : 0;
      const dirZ = horizLen > 1e-5 ? offsetZ / horizLen : 1;
      const midX = (bounds.minX + bounds.maxX) * 0.5;
      const midZ = (bounds.minZ + bounds.maxZ) * 0.5;
      const inwardX = targetX <= midX ? 1 : -1;
      const inwardZ = targetZ <= midZ ? 1 : -1;
      const invSqrt2 = Math.SQRT1_2;
      const candidates: readonly (readonly [number, number])[] = [
        [-dirZ, dirX],
        [dirZ, -dirX],
        [inwardX, 0],
        [0, inwardZ],
        [inwardX * invSqrt2, inwardZ * invSqrt2],
      ];
      for (const [cxDir, czDir] of candidates) {
        const candX = clamp(targetX + cxDir * MIN_WALL_HORIZ_CLEARANCE, innerMinX, innerMaxX);
        const candZ = clamp(targetZ + czDir * MIN_WALL_HORIZ_CLEARANCE, innerMinZ, innerMaxZ);
        const candHoriz = Math.hypot(candX - targetX, candZ - targetZ);
        if (
          candHoriz > horizDist + 0.05 &&
          isPointOutsideObstacles(candX, candZ, CAM_WALL_MARGIN * 0.5, obstacles)
        ) {
          px = candX;
          pz = candZ;
          break;
        }
      }
    }
    const horizSq = (px - targetX) ** 2 + (pz - targetZ) ** 2;
    const reqDy = Math.sqrt(Math.max(0, MIN_SPRING_ARM_DIST * MIN_SPRING_ARM_DIST - horizSq));
    py = clamp(Math.max(py, targetY + reqDy), innerMinY, innerMaxY);
  }

  return {
    position: [px, py, pz],
    target: [targetX, targetY, targetZ],
    effectiveDist: Math.hypot(px - targetX, py - targetY, pz - targetZ),
  };
}

export function findNearbyStation(x: number, z: number): HubStationId | null {
  let bestId: HubStationId | null = null;
  let bestDistSq = Number.POSITIVE_INFINITY;

  for (const id of HUB_STATION_IDS) {
    const station = HUB_STATIONS[id];
    const dx = x - station.position[0];
    const dz = z - station.position[2];
    const distSq = dx * dx + dz * dz;
    if (distSq <= station.interactRadius * station.interactRadius && distSq < bestDistSq) {
      bestDistSq = distSq;
      bestId = id;
    }
  }

  return bestId;
}

export function teleportCharacterToStation(
  state: CharacterControllerState,
  stationId: HubStationId,
): CharacterControllerState {
  const station = HUB_STATIONS[stationId];
  const resolved = resolveRoomCollisions(station.position[0], station.position[2]);
  const lookDx = station.focusCameraTarget[0] - resolved.x;
  const lookDz = station.focusCameraTarget[2] - resolved.z;
  const yaw = Math.hypot(lookDx, lookDz) > 1e-4 ? Math.atan2(lookDx, lookDz) : state.yaw;
  return {
    ...state,
    x: resolved.x,
    z: resolved.z,
    vx: 0,
    vz: 0,
    speed: 0,
    yaw,
  };
}
