// Compact 16m x 12m x 4.6m indoor command bridge spatial layout: walkable
// bounds, station obstacle AABBs, interaction triggers, focus camera poses,
// and default avatar spawn. Shared by HubCommandRoom and HubAvatarRig.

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

export const ROOM_WIDTH = 16;
export const ROOM_DEPTH = 12;
export const ROOM_HEIGHT = 4.6;

export const ROOM_BOUNDS: RoomBounds = {
  minX: -8,
  maxX: 8,
  minZ: -6,
  maxZ: 6,
};

export const WAR_TABLE_CENTER: [number, number, number] = [0, 1.05, 0];

export const DEFAULT_AVATAR_SPAWN: [number, number, number] = [0, 0, 2.6];

export const ROOM_OBSTACLES: readonly RoomObstacle[] = [
  { id: 'war-table', minX: -1.6, maxX: 1.6, minZ: -1.2, maxZ: 1.2 },
  { id: 'foundry', minX: -7.2, maxX: -4.6, minZ: -2.4, maxZ: 1.4 },
  { id: 'academy', minX: 4.6, maxX: 7.2, minZ: -2.3, maxZ: 1.3 },
  { id: 'contracts', minX: 1.8, maxX: 4.6, minZ: -5.2, maxZ: -3.5 },
  { id: 'wardrobe', minX: -6.8, maxX: -3.8, minZ: 2.8, maxZ: 5.2 },
];

export const HUB_STATIONS: Record<HubStationId, HubStationDef> = {
  'war-table': {
    id: 'war-table',
    position: [0, 0, 2.0],
    interactRadius: 1.85,
    focusCameraPos: [0, 2.25, 1.65],
    focusCameraTarget: [0, 1.02, -0.05],
  },
  foundry: {
    id: 'foundry',
    position: [-3.9, 0, -0.5],
    interactRadius: 1.8,
    focusCameraPos: [-3.1, 1.85, 0.95],
    focusCameraTarget: [-5.9, 1.15, -0.5],
  },
  academy: {
    id: 'academy',
    position: [3.9, 0, -0.5],
    interactRadius: 1.8,
    focusCameraPos: [3.1, 1.85, 0.95],
    focusCameraTarget: [5.9, 1.15, -0.5],
  },
  contracts: {
    id: 'contracts',
    position: [3.2, 0, -2.7],
    interactRadius: 1.7,
    focusCameraPos: [1.8, 1.85, -1.6],
    focusCameraTarget: [3.3, 1.15, -4.3],
  },
  wardrobe: {
    id: 'wardrobe',
    position: [-3.1, 0, 3.3],
    interactRadius: 1.7,
    focusCameraPos: [-1.8, 1.85, 1.9],
    focusCameraTarget: [-5.1, 1.25, 3.9],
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
