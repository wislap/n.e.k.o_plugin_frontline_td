import { describe, expect, it } from 'vitest';
import { resolveKeybindings } from '../../input/keymap';
import { createPanTracker } from '../../input/pan';
import {
  AVATAR_MAX_SPEED,
  AVATAR_RADIUS,
  CAM_MAX_DIST,
  CAM_MIN_DIST,
  CAM_WALL_MARGIN,
  MIN_CAMERA_AVATAR_CLEARANCE,
  computeThirdPersonCameraPose,
  createInitialCharacterState,
  findNearbyStation,
  hubMoveFromPanVector,
  orbitThirdPersonCamera,
  resolveRoomCollisions,
  shortestAngleDelta,
  stepCharacterController,
  teleportCharacterToStation,
  zoomThirdPersonCamera,
} from './character-controller';
import {
  HUB_STATIONS,
  HUB_STATION_IDS,
  ROOM_BOUNDS,
  ROOM_HEIGHT,
  ROOM_OBSTACLES,
  isInsideRoomBounds,
  isPointOutsideObstacles,
} from './room-layout';

describe('character-controller', () => {
  it('spawns inside room bounds and outside all obstacles', () => {
    const state = createInitialCharacterState();
    expect(isInsideRoomBounds(state.x, state.z, AVATAR_RADIUS)).toBe(true);
    expect(isPointOutsideObstacles(state.x, state.z, AVATAR_RADIUS)).toBe(true);
  });

  it('honors custom rebound pan/movement keys via PanTracker + hubMoveFromPanVector', () => {
    const rebound = resolveKeybindings({
      'camera.pan_up': [{ code: 'KeyI' }],
      'camera.pan_down': [{ code: 'KeyK' }],
      'camera.pan_left': [{ code: 'KeyJ' }],
      'camera.pan_right': [{ code: 'KeyL' }],
    });
    const tracker = createPanTracker(() => rebound.pan);

    // Unbound default KeyW produces zero movement once rebound to IJKL.
    tracker.handleKeyDown('KeyW');
    expect(hubMoveFromPanVector(tracker.panVector())).toEqual({ right: 0, forward: 0 });

    // Rebound KeyI (+forward) and KeyL (+right) produce normalized diagonal Hub walk input.
    tracker.handleKeyDown('KeyI');
    expect(hubMoveFromPanVector(tracker.panVector())).toEqual({ right: 0, forward: 1 });
    tracker.handleKeyDown('KeyL');
    const diag = hubMoveFromPanVector(tracker.panVector());
    expect(diag.right).toBeCloseTo(Math.SQRT1_2, 6);
    expect(diag.forward).toBeCloseTo(Math.SQRT1_2, 6);
  });

  it('accelerates smoothly toward max speed and decelerates to rest', () => {
    let state = createInitialCharacterState();
    for (let i = 0; i < 20; i += 1) {
      state = stepCharacterController(state, { right: 1, forward: 0 }, 0.05);
    }
    expect(state.speed).toBeGreaterThan(AVATAR_MAX_SPEED * 0.9);
    expect(state.x).toBeGreaterThan(0.5);

    for (let i = 0; i < 30; i += 1) {
      state = stepCharacterController(state, { right: 0, forward: 0 }, 0.05);
    }
    expect(state.speed).toBeCloseTo(0, 4);
  });

  it('slides cleanly along obstacles and never enters War Table or walls', () => {
    const warTable = ROOM_OBSTACLES[0];
    expect(warTable).toBeDefined();
    if (warTable === undefined) return;
    let state = createInitialCharacterState();
    // Walk straight forward (-Z) into the central War Table while slightly offset in +X.
    state = { ...state, x: 0.9, z: warTable.maxZ + 0.9 };
    for (let i = 0; i < 80; i += 1) {
      state = stepCharacterController(state, { right: 0.2, forward: 1 }, 0.03);
      expect(isInsideRoomBounds(state.x, state.z, AVATAR_RADIUS - 1e-4)).toBe(true);
      expect(isPointOutsideObstacles(state.x, state.z, 0)).toBe(true);
      for (const obs of ROOM_OBSTACLES) {
        const cx = Math.min(obs.maxX, Math.max(obs.minX, state.x));
        const cz = Math.min(obs.maxZ, Math.max(obs.minZ, state.z));
        expect(Math.hypot(state.x - cx, state.z - cz)).toBeGreaterThanOrEqual(AVATAR_RADIUS - 1e-4);
      }
    }
    // Character should have slid past the War Table in +X instead of getting stuck.
    expect(state.x).toBeGreaterThan(warTable.maxX + AVATAR_RADIUS - 0.05);
    expect(state.z).toBeLessThan(warTable.maxZ);
  });

  it('pushes center-overlapping positions out of obstacles and clamps to bounds', () => {
    const warTable = ROOM_OBSTACLES[0];
    expect(warTable).toBeDefined();
    if (warTable === undefined) return;
    const resolved = resolveRoomCollisions(
      (warTable.minX + warTable.maxX) / 2,
      (warTable.minZ + warTable.maxZ) / 2,
    );
    expect(isPointOutsideObstacles(resolved.x, resolved.z, AVATAR_RADIUS - 1e-4)).toBe(true);

    const wallClamped = resolveRoomCollisions(100, -100);
    expect(wallClamped.x).toBeLessThanOrEqual(ROOM_BOUNDS.maxX - AVATAR_RADIUS + 1e-6);
    expect(wallClamped.z).toBeGreaterThanOrEqual(ROOM_BOUNDS.minZ + AVATAR_RADIUS - 1e-6);
  });

  it('takes the shortest arc when turning across the +/-PI seam', () => {
    expect(shortestAngleDelta(Math.PI - 0.1, -Math.PI + 0.1)).toBeCloseTo(0.2, 5);
    expect(shortestAngleDelta(-Math.PI + 0.1, Math.PI - 0.1)).toBeCloseTo(-0.2, 5);

    let state = { ...createInitialCharacterState(), yaw: Math.PI - 0.05 };
    // Walk slightly toward +X/-Z so targetYaw crosses into negative territory near -PI.
    state = stepCharacterController(state, { right: -0.2, forward: 1 }, 0.04);
    expect(Math.abs(shortestAngleDelta(Math.PI, state.yaw))).toBeLessThan(0.5);
  });

  it('clamps wheel zoom to [CAM_MIN_DIST, CAM_MAX_DIST] and keeps camera strictly inside room walls', () => {
    let state = createInitialCharacterState();
    state = zoomThirdPersonCamera(state, -10);
    expect(state.camDist).toBe(CAM_MIN_DIST);
    state = zoomThirdPersonCamera(state, 20);
    expect(state.camDist).toBe(CAM_MAX_DIST);

    // Put character near every corner and sweep full 360 orbit + pitch extremes.
    const cornerOffsets: readonly (readonly [number, number])[] = [
      [ROOM_BOUNDS.minX + 0.5, ROOM_BOUNDS.minZ + 0.5],
      [ROOM_BOUNDS.maxX - 0.5, ROOM_BOUNDS.minZ + 0.5],
      [ROOM_BOUNDS.minX + 0.5, ROOM_BOUNDS.maxZ - 0.5],
      [ROOM_BOUNDS.maxX - 0.5, ROOM_BOUNDS.maxZ - 0.5],
    ];
    for (const [cx, cz] of cornerOffsets) {
      const nearWall = { ...state, x: cx, z: cz };
      for (let i = 0; i < 16; i += 1) {
        const orbited = orbitThirdPersonCamera(nearWall, (i * Math.PI) / 8, (i % 3) * 0.25);
        const pose = computeThirdPersonCameraPose(orbited);
        expect(pose.position[0]).toBeGreaterThanOrEqual(ROOM_BOUNDS.minX + CAM_WALL_MARGIN - 1e-6);
        expect(pose.position[0]).toBeLessThanOrEqual(ROOM_BOUNDS.maxX - CAM_WALL_MARGIN + 1e-6);
        expect(pose.position[1]).toBeGreaterThanOrEqual(0.35 - 1e-6);
        expect(pose.position[1]).toBeLessThanOrEqual(ROOM_HEIGHT - CAM_WALL_MARGIN + 1e-6);
        expect(pose.position[2]).toBeGreaterThanOrEqual(ROOM_BOUNDS.minZ + CAM_WALL_MARGIN - 1e-6);
        expect(pose.position[2]).toBeLessThanOrEqual(ROOM_BOUNDS.maxZ - CAM_WALL_MARGIN + 1e-6);
      }
    }
  });

  it('detects nearest Hub station within interactRadius and teleports cleanly', () => {
    for (const id of HUB_STATION_IDS) {
      const st = HUB_STATIONS[id];
      expect(findNearbyStation(st.position[0], st.position[2])).toBe(id);

      const teleported = teleportCharacterToStation(createInitialCharacterState(), id);
      expect(isInsideRoomBounds(teleported.x, teleported.z, AVATAR_RADIUS)).toBe(true);
      expect(isPointOutsideObstacles(teleported.x, teleported.z, AVATAR_RADIUS)).toBe(true);
      expect(findNearbyStation(teleported.x, teleported.z)).toBe(id);
    }

    // Far from any station (back-right corner).
    expect(findNearbyStation(7.2, 5.2)).toBeNull();
  });

  it('prevents third-person spring arm from clipping behind the wardrobe mirror obstacle', () => {
    const wardrobe = ROOM_OBSTACLES.find((obs) => obs.id === 'wardrobe');
    expect(wardrobe).toBeDefined();
    if (wardrobe === undefined) return;

    const atWardrobe = teleportCharacterToStation(createInitialCharacterState(), 'wardrobe');
    // Orbit camera toward -X / +Z (directly through the wardrobe mirror box).
    const facingMirror = orbitThirdPersonCamera(atWardrobe, (Math.PI * 3) / 4, -0.1);
    const pose = computeThirdPersonCameraPose(facingMirror);
    expect(pose.position[0]).toBeGreaterThanOrEqual(wardrobe.maxX - 1e-4);
    expect(pose.effectiveDist).toBeGreaterThanOrEqual(MIN_CAMERA_AVATAR_CLEARANCE);
  });

  it('never clips inside furniture AABBs when avatar stands flush against any bridge obstacle', () => {
    const obstacleHeights: Record<string, number> = {
      'war-table': 1.15,
      foundry: 2.9,
      academy: 2.8,
      contracts: 1.65,
      'nav-console': 1.65,
      wardrobe: 2.75,
    };
    const flushSpots: readonly (readonly [number, number])[] = [
      // Flush against Foundry (+X face)
      [-6.2 + AVATAR_RADIUS, -1.1],
      // Flush against Academy (-X face)
      [6.2 - AVATAR_RADIUS, -1.1],
      // Flush against Wardrobe (+X face)
      [-5.4 + AVATAR_RADIUS, 4.8],
      // Flush against Contracts (+Z face)
      [4.5, -4.6 + AVATAR_RADIUS],
      // Flush against Nav Console (+Z face)
      [-4.5, -4.6 + AVATAR_RADIUS],
    ];
    const base = createInitialCharacterState();
    for (const [ax, az] of flushSpots) {
      for (let i = 0; i < 24; i += 1) {
        const state = orbitThirdPersonCamera(
          { ...base, x: ax, z: az, camPitch: 0.14 },
          (i * Math.PI) / 12,
          0,
        );
        const pose = computeThirdPersonCameraPose(state);
        const [px, py, pz] = pose.position;
        expect(pose.effectiveDist).toBeGreaterThanOrEqual(MIN_CAMERA_AVATAR_CLEARANCE - 1e-4);
        for (const obs of ROOM_OBSTACLES) {
          const obsH = obstacleHeights[obs.id] ?? 2.5;
          const insideX = px > obs.minX + 1e-4 && px < obs.maxX - 1e-4;
          const insideZ = pz > obs.minZ + 1e-4 && pz < obs.maxZ - 1e-4;
          const insideY = py < obsH - 1e-4;
          expect(insideX && insideZ && insideY).toBe(false);
        }
      }
    }
  });

  it('maintains minimum camera-to-head clearance in every wall corner and close zoom', () => {
    const close = zoomThirdPersonCamera(createInitialCharacterState(), -10);
    const wallTargets: readonly (readonly [number, number])[] = [
      [ROOM_BOUNDS.minX + AVATAR_RADIUS, ROOM_BOUNDS.minZ + AVATAR_RADIUS],
      [ROOM_BOUNDS.maxX - AVATAR_RADIUS, ROOM_BOUNDS.minZ + AVATAR_RADIUS],
      [ROOM_BOUNDS.minX + AVATAR_RADIUS, ROOM_BOUNDS.maxZ - AVATAR_RADIUS],
      [ROOM_BOUNDS.maxX - AVATAR_RADIUS, ROOM_BOUNDS.maxZ - AVATAR_RADIUS],
      [0, ROOM_BOUNDS.maxZ - AVATAR_RADIUS],
      [0, ROOM_BOUNDS.minZ + AVATAR_RADIUS],
    ];
    for (const [wx, wz] of wallTargets) {
      for (let i = 0; i < 16; i += 1) {
        const orbited = orbitThirdPersonCamera(
          { ...close, x: wx, z: wz },
          (i * Math.PI) / 8,
          -0.15,
        );
        const pose = computeThirdPersonCameraPose(orbited);
        expect(pose.effectiveDist).toBeGreaterThanOrEqual(MIN_CAMERA_AVATAR_CLEARANCE);
        expect(pose.position[0]).toBeGreaterThanOrEqual(ROOM_BOUNDS.minX + CAM_WALL_MARGIN - 1e-6);
        expect(pose.position[0]).toBeLessThanOrEqual(ROOM_BOUNDS.maxX - CAM_WALL_MARGIN + 1e-6);
        expect(pose.position[2]).toBeGreaterThanOrEqual(ROOM_BOUNDS.minZ + CAM_WALL_MARGIN - 1e-6);
        expect(pose.position[2]).toBeLessThanOrEqual(ROOM_BOUNDS.maxZ - CAM_WALL_MARGIN + 1e-6);
      }
    }
  });
});
