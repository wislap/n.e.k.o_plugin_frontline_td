import { bakeTerrainAtlas } from './terrain-atlas-data';

globalThis.onmessage = () => {
  const atlas = bakeTerrainAtlas();
  globalThis.postMessage(atlas, {
    transfer: [atlas.albedoData.buffer, atlas.nrhData.buffer, atlas.waves.buffer],
  });
};
