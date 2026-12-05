// Scene layer contributions (ADR 0062, ADR 0073): director threat markers
// and tactical command trajectory / corridor / formation prediction layer.
import { SCENE_ORDER, type SceneLayerDef } from '../../../render/scene';
import { CommandOrderLayer } from './CommandOrderLayer';
import { ThreatsLayer } from './ThreatsLayer';

export const squadsSceneLayers: readonly SceneLayerDef[] = [
  { id: 'squads.threats', order: SCENE_ORDER.entities + 2, Component: ThreatsLayer },
  { id: 'squads.commandOrders', order: SCENE_ORDER.overlay + 2, Component: CommandOrderLayer },
];
