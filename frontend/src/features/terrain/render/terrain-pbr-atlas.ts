// Boot starts one bake for the lifetime of the page. Only battle layers
// wait for the textures, never the title or bridge.
import * as THREE from 'three';
import { createMicroDetailTexture } from '../../../render/micro-detail-atlas';
import { loadTerrainAtlas } from './terrain-loader';

export const TERRAIN_LAYER = {
  GRASS: 0,
  DIRT: 1,
  ROCK: 2,
  COBBLE: 3,
  FOREST: 4,
} as const;

function createPbrDataArrayTexture(
  data: Uint8Array,
  size: number,
  layers: number,
  colorSpace: THREE.ColorSpace,
): THREE.DataArrayTexture {
  const tex = new THREE.DataArrayTexture(data, size, size, layers);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.colorSpace = colorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export interface TerrainPbrAtlas {
  readonly albedoArray: THREE.DataArrayTexture;
  readonly nrhArray: THREE.DataArrayTexture;
  readonly waveTexture: THREE.DataTexture;
}

let cachedAtlas: Promise<TerrainPbrAtlas> | undefined;

async function createTerrainPbrAtlas(): Promise<TerrainPbrAtlas> {
  const { size, layers, albedoData, nrhData, waves } = await loadTerrainAtlas();
  return {
    waveTexture: createMicroDetailTexture(waves, 8),
    albedoArray: createPbrDataArrayTexture(albedoData, size, layers, THREE.SRGBColorSpace),
    nrhArray: createPbrDataArrayTexture(nrhData, size, layers, THREE.NoColorSpace),
  };
}

export function getTerrainPbrAtlas(): Promise<TerrainPbrAtlas> {
  cachedAtlas ??= createTerrainPbrAtlas();
  return cachedAtlas;
}
