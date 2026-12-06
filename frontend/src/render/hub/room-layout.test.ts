import { describe, expect, it } from 'vitest';
import {
  DEFAULT_AVATAR_SPAWN,
  HUB_STATION_IDS,
  HUB_STATIONS,
  ROOM_BOUNDS,
  ROOM_DEPTH,
  ROOM_HEIGHT,
  ROOM_OBSTACLES,
  ROOM_WIDTH,
  WAR_TABLE_CENTER,
  isInsideRoomBounds,
  isPointOutsideObstacles,
} from './room-layout';

function allFinite(vec: readonly [number, number, number]): boolean {
  return Number.isFinite(vec[0]) && Number.isFinite(vec[1]) && Number.isFinite(vec[2]);
}

describe('room-layout', () => {
  it('defines the 22m x 16m x 5.6m orbital command bridge bounds', () => {
    expect(ROOM_WIDTH).toBe(22);
    expect(ROOM_DEPTH).toBe(16);
    expect(ROOM_HEIGHT).toBe(5.6);
    expect(ROOM_BOUNDS.maxX - ROOM_BOUNDS.minX).toBe(22);
    expect(ROOM_BOUNDS.maxZ - ROOM_BOUNDS.minZ).toBe(16);
    expect(WAR_TABLE_CENTER).toEqual([0, 1.04, -1.1]);
  });

  it('places DEFAULT_AVATAR_SPAWN inside ROOM_BOUNDS and clear of ROOM_OBSTACLES', () => {
    const [x, y, z] = DEFAULT_AVATAR_SPAWN;
    expect(allFinite(DEFAULT_AVATAR_SPAWN)).toBe(true);
    expect(y).toBe(0);
    expect(isInsideRoomBounds(x, z, 0.4)).toBe(true);
    expect(isPointOutsideObstacles(x, z, 0.4)).toBe(true);
  });

  it('keeps all ROOM_OBSTACLES well-formed and inside ROOM_BOUNDS', () => {
    expect(ROOM_OBSTACLES.length).toBeGreaterThanOrEqual(5);
    for (const obs of ROOM_OBSTACLES) {
      expect(obs.minX).toBeLessThan(obs.maxX);
      expect(obs.minZ).toBeLessThan(obs.maxZ);
      expect(obs.minX).toBeGreaterThanOrEqual(ROOM_BOUNDS.minX);
      expect(obs.maxX).toBeLessThanOrEqual(ROOM_BOUNDS.maxX);
      expect(obs.minZ).toBeGreaterThanOrEqual(ROOM_BOUNDS.minZ);
      expect(obs.maxZ).toBeLessThanOrEqual(ROOM_BOUNDS.maxZ);
    }
  });

  it('ensures every station interaction point is clear of obstacles and has finite camera poses inside bounds', () => {
    for (const id of HUB_STATION_IDS) {
      const station = HUB_STATIONS[id];
      expect(station.id).toBe(id);
      expect(station.interactRadius).toBeGreaterThan(0);
      expect(allFinite(station.position)).toBe(true);
      expect(allFinite(station.focusCameraPos)).toBe(true);
      expect(allFinite(station.focusCameraTarget)).toBe(true);

      expect(isInsideRoomBounds(station.position[0], station.position[2], 0.35)).toBe(true);
      expect(isPointOutsideObstacles(station.position[0], station.position[2], 0.35)).toBe(true);
      expect(isInsideRoomBounds(station.focusCameraPos[0], station.focusCameraPos[2], 0.25)).toBe(
        true,
      );
      expect(station.focusCameraPos[1]).toBeGreaterThan(0.2);
      expect(station.focusCameraPos[1]).toBeLessThan(ROOM_HEIGHT);
    }
  });
});
