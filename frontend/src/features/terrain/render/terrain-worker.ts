// A dedicated worker owns one cold bake. Only the result changes ownership.
// The main thread keeps the input key for future cache lookups.
import { prepareTerrainData, terrainBuffers, type TerrainInputs } from './terrain-data';

globalThis.onmessage = ({ data }: MessageEvent<TerrainInputs>) => {
  const terrain = prepareTerrainData(data);
  globalThis.postMessage(terrain, { transfer: terrainBuffers(terrain) });
};
