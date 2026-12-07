// Spacious 22m x 16m x 5.6m orbital flagship command bridge spatial layout:
// walkable bounds, station obstacle AABBs, interaction triggers, focus camera
// poses, default avatar spawn, and the swappable Route-B bridge shell contract.
// Shared by HubCommandRoom, orbital-bridge-shell, and HubAvatarRig.
import type * as THREE from 'three';

export type HubStationId = 'war-table' | 'foundry' | 'academy' | 'contracts' | 'wardrobe';

export interface RoomBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface RoomObstacle {
  readonly id: string;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface HubStationDef {
  readonly id: HubStationId;
  readonly position: [number, number, number];
  readonly interactRadius: number;
  readonly focusCameraPos: [number, number, number];
  readonly focusCameraTarget: [number, number, number];
}

// Swappable static architecture shell contract (Route A procedural shell now;
// future Route B Cycles-baked .glb shell plugs directly into this slot).
export interface HubBridgeShellHandle {
  readonly group: THREE.Group;
  readonly reflectiveFloor: THREE.Mesh;
  setReflectionActive(enabled: boolean): void;
  dispose(): void;
}

export const ROOM_WIDTH = 22;
export const ROOM_DEPTH = 16;
export const ROOM_HEIGHT = 5.6;

export const ROOM_BOUNDS: RoomBounds = {
  minX: -11,
  maxX: 11,
  minZ: -8,
  maxZ: 8,
};

export const WAR_TABLE_CENTER: [number, number, number] = [0, 1.04, -1.1];

export const DEFAULT_AVATAR_SPAWN: [number, number, number] = [0.65, 0, 2.35];

export const ROOM_OBSTACLES: readonly RoomObstacle[] = [
  { id: 'war-table', minX: -1.75, maxX: 1.75, minZ: -2.85, maxZ: 0.65 },
  { id: 'foundry', minX: -9.8, maxX: -6.2, minZ: -3.6, maxZ: 1.4 },
  { id: 'academy', minX: 6.2, maxX: 9.8, minZ: -3.6, maxZ: 1.4 },
  { id: 'contracts', minX: 2.8, maxX: 6.2, minZ: -6.8, maxZ: -4.6 },
  { id: 'wardrobe', minX: -9.2, maxX: -5.4, minZ: 3.1, maxZ: 6.6 },
  { id: 'nav-console', minX: -6.2, maxX: -2.8, minZ: -6.8, maxZ: -4.6 },
];

export const HUB_STATIONS: Record<HubStationId, HubStationDef> = {
  'war-table': {
    id: 'war-table',
    position: [0, 0, 1.45],
    interactRadius: 2.15,
    focusCameraPos: [-2.45, 2.02, 2.15],
    focusCameraTarget: [0.32, 0.96, -1.25],
  },
  foundry: {
    id: 'foundry',
    position: [-5.1, 0, -1.1],
    interactRadius: 2.1,
    focusCameraPos: [-3.9, 2.05, 1.5],
    focusCameraTarget: [-7.8, 1.15, -1.1],
  },
  academy: {
    id: 'academy',
    position: [5.1, 0, -1.1],
    interactRadius: 2.1,
    focusCameraPos: [3.9, 2.05, 1.5],
    focusCameraTarget: [7.8, 1.15, -1.1],
  },
  contracts: {
    id: 'contracts',
    position: [4.3, 0, -3.55],
    interactRadius: 2.0,
    focusCameraPos: [2.4, 1.95, -2.1],
    focusCameraTarget: [4.5, 1.18, -5.7],
  },
  wardrobe: {
    id: 'wardrobe',
    position: [-4.4, 0, 4.5],
    interactRadius: 2.0,
    focusCameraPos: [-2.4, 1.95, 2.7],
    focusCameraTarget: [-7.2, 1.25, 5.0],
  },
};

export const HUB_STATION_IDS: readonly HubStationId[] = [
  'war-table',
  'foundry',
  'academy',
  'contracts',
  'wardrobe',
];

export function isInsideRoomBounds(x: number, z: number, margin = 0): boolean {
  return (
    x >= ROOM_BOUNDS.minX + margin &&
    x <= ROOM_BOUNDS.maxX - margin &&
    z >= ROOM_BOUNDS.minZ + margin &&
    z <= ROOM_BOUNDS.maxZ - margin
  );
}

export function isPointOutsideObstacles(
  x: number,
  z: number,
  radius = 0,
  obstacles: readonly RoomObstacle[] = ROOM_OBSTACLES,
): boolean {
  for (const obs of obstacles) {
    if (
      x > obs.minX - radius &&
      x < obs.maxX + radius &&
      z > obs.minZ - radius &&
      z < obs.maxZ + radius
    ) {
      return false;
    }
  }
  return true;
}
