// Remembered structures, shared vision texture and the 3D cold-mist veil.
import { SCENE_ORDER, type SceneLayerDef } from '../../../render/scene';
import { FogOfWar } from './fog-of-war';
import { MemoryLayer } from './MemoryLayer';

export const visionSceneLayers: readonly SceneLayerDef[] = [
  { id: 'vision.memory', order: SCENE_ORDER.overlay + 8, Component: MemoryLayer },
  { id: 'vision.fog', order: SCENE_ORDER.fog, Component: FogOfWar },
];
