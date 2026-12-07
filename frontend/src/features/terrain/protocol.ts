// Terrain layer ids: shared by the sim layer defs and the client renderer
// (render/input may import this file but never sim/).
export const TERRAIN_HEIGHT_LAYER_ID = 'frontline_td:terrain.height';
export const TERRAIN_SURFACE_LAYER_ID = 'frontline_td:terrain.surface';
// Legacy layer id kept for non-fog synthetic placement-view tests; the terrain
// sim module intentionally does not publish this global layer to prevent
// unfiltered fog-of-war blocker leakage to clients.
export const TERRAIN_BLOCKED_LAYER_ID = 'frontline_td:terrain.blocked';
