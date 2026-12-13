import {
  createTerrainCache,
  prepareTerrainData,
  type TerrainData,
  type TerrainInputs,
} from './terrain-data';

function requestTerrain(worker: Worker, inputs: TerrainInputs, signal: AbortSignal) {
  return new Promise<TerrainData>((resolve, reject) => {
    signal.addEventListener(
      'abort',
      () => {
        reject(new DOMException('Terrain preparation cancelled', 'AbortError'));
      },
      { once: true },
    );
    worker.onmessage = (event: MessageEvent<TerrainData>) => {
      resolve(event.data);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      reject(new Error(event.message));
    };
    worker.onmessageerror = () => {
      reject(new Error('Cannot deserialize terrain data'));
    };
    worker.postMessage(inputs);
  });
}

async function bakeTerrain(inputs: TerrainInputs, signal: AbortSignal): Promise<TerrainData> {
  let worker: Worker | undefined;
  try {
    worker = new Worker(new URL('./terrain-worker.ts', import.meta.url), { type: 'module' });
    return await requestTerrain(worker, inputs, signal);
  } catch (error) {
    signal.throwIfAborted();
    // A failed worker script load must not strand the deployment in the Hub.
    console.warn('Terrain worker failed, preparing terrain locally', error);
    return prepareTerrainData(inputs);
  } finally {
    worker?.terminate();
  }
}

// All four built-in maps total about 18 MiB of static CPU buffers.
export const terrainCache = createTerrainCache(24 * 1024 * 1024, bakeTerrain);
