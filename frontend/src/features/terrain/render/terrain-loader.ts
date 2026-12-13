import { runBake } from '../../../render/run-bake';
import { bakeTerrainAtlas } from './terrain-atlas-data';
import { createTerrainCache, prepareTerrainData } from './terrain-data';

export function loadTerrainAtlas() {
  return runBake(
    () => new Worker(new URL('./terrain-atlas-worker.ts', import.meta.url), { type: 'module' }),
    null,
    bakeTerrainAtlas,
  );
}

// All four built-in maps total about 20.4 MiB of static CPU buffers.
export const terrainCache = createTerrainCache(24 * 1024 * 1024, (inputs, signal) =>
  runBake(
    () => new Worker(new URL('./terrain-worker.ts', import.meta.url), { type: 'module' }),
    inputs,
    prepareTerrainData,
    signal,
  ),
);
