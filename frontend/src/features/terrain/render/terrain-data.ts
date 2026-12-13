// Immutable map-derived bytes and mesh data. A renderer owns its own textures,
// attributes and materials, even when these arrays survive a match.
import { BufferAttribute, BufferGeometry } from 'three';
import { HEIGHT_STEP } from '../../../client/world';
import { buildOutskirtsGeometry, buildTerrainGeometry } from './geometry';
import { createOutskirtsField } from './outskirts-field';
import { buildSurfaceFields, type SurfaceInputs } from './surface-fields';
import { sculptTerrainFeatures } from './terrain-sculpt';

export interface TerrainInputs extends SurfaceInputs {
  readonly skirtCells: number;
  readonly sunDir: readonly [number, number, number];
}

const WATER_SURFACE_Y_OFFSET = -0.028;

// Compute the same indexed normals as the live mesh, after sculpting. The
// temporary geometry is never uploaded or retained by the map cache.
function withNormals<T extends { positions: Float32Array; indices: Uint16Array | Uint32Array }>(
  mesh: T,
) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(mesh.positions, 3));
  geometry.setIndex(new BufferAttribute(mesh.indices, 1));
  geometry.computeVertexNormals();
  const normals = geometry.getAttribute('normal').array as Float32Array;
  geometry.dispose();
  return { ...mesh, normals };
}

function buildWaterSurface(
  width: number,
  height: number,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  waterMask: ArrayLike<number>,
) {
  const isWater = (cx: number, cy: number): boolean =>
    cx >= 0 && cy >= 0 && cx < width && cy < height && (waterMask[cy * width + cx] ?? 0) > 0.15;
  const isNearWater = (cx: number, cy: number): boolean => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (isWater(cx + dx, cy + dy)) return true;
      }
    }
    return false;
  };
  const positions: number[] = [];
  const indices: number[] = [];
  const pushWaterQuad = (x0: number, x1: number, z0: number, z1: number, wy: number): void => {
    const base = positions.length / 3;
    positions.push(x0, wy, z0, x0, wy, z1, x1, wy, z1, x1, wy, z0);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      if ((ramps[cy * width + cx] ?? 0) === 1 || !isNearWater(cx, cy)) {
        continue;
      }
      const wy = (heights[cy * width + cx] ?? 0) * HEIGHT_STEP + WATER_SURFACE_Y_OFFSET;
      pushWaterQuad(cx, cx + 1, cy, cy + 1, wy);
    }
  }
  if (indices.length === 0) {
    return null;
  }
  const Index = positions.length / 3 > 65535 ? Uint32Array : Uint16Array;
  return withNormals({ positions: new Float32Array(positions), indices: new Index(indices) });
}

function prepareOutskirts({
  width,
  height,
  heights,
  ramps,
  surfaceRgba,
  skirtCells,
  sunDir,
}: TerrainInputs) {
  if (skirtCells <= 0) return null;
  const field = createOutskirtsField(width, height, heights, ramps, skirtCells, surfaceRgba);
  return {
    fields: field.bakeFields(sunDir),
    geometry: withNormals(buildOutskirtsGeometry(width, height, heights, ramps, skirtCells, field)),
  };
}

export function prepareTerrainData(inputs: TerrainInputs) {
  const { width, height, heights, ramps, surfaceRgba } = inputs;
  const waterMask = new Float32Array(width * height);
  for (let i = 0; i < waterMask.length; i++) {
    waterMask[i] = (surfaceRgba[i * 4 + 1] ?? 0) / 255;
  }
  const fields = buildSurfaceFields(inputs);
  const base = buildTerrainGeometry(width, height, heights, ramps, waterMask, 0);
  const { biome } = fields;
  return {
    fields,
    ground: withNormals(
      sculptTerrainFeatures(
        base,
        width,
        height,
        heights,
        ramps,
        waterMask,
        biome.data,
        biome.width,
        biome.height,
      ),
    ),
    water: buildWaterSurface(width, height, heights, ramps, waterMask),
    outskirts: prepareOutskirts(inputs),
  };
}

export type TerrainData = ReturnType<typeof prepareTerrainData>;

// Transfer exactly the buffers charged to the cache. The baker allocates
// independent arrays, including the two optional meshes.
export function terrainBuffers({ fields, ground, water, outskirts }: TerrainData) {
  const buffers = [
    fields.biome.data.buffer,
    fields.geo.data.buffer,
    fields.macro.data.buffer,
    ground.positions.buffer,
    ground.normals.buffer,
    ground.indices.buffer,
  ];
  if (water) buffers.push(water.positions.buffer, water.normals.buffer, water.indices.buffer);
  if (outskirts) {
    buffers.push(
      outskirts.geometry.positions.buffer,
      outskirts.geometry.normals.buffer,
      outskirts.geometry.indices.buffer,
      outskirts.fields.geoBytes.buffer,
      outskirts.fields.biomeBytes.buffer,
    );
  }
  return buffers;
}

// Compare the resolved visual masks, not content IDs or a sampled perimeter.
// Snapshot arrays are new on restart. Retain only owned copies of the inputs.
function matches(a: TerrainKey, b: TerrainInputs): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.skirtCells === b.skirtCells &&
    (a.skirtCells === 0 || a.sunDir.every((v, i) => v === b.sunDir[i])) &&
    a.surfaceRgba.every((v, i) => v === b.surfaceRgba[i]) &&
    a.heights.every((v, i) => v === b.heights[i]) &&
    a.ramps.every((v, i) => v === b.ramps[i])
  );
}

interface TerrainKey extends TerrainInputs {
  readonly heights: Uint8Array;
  readonly ramps: Uint8Array;
}

interface TerrainEntry {
  readonly key: TerrainKey;
  readonly data: TerrainData;
  readonly bytes: number;
}

// Most recently used first. Eviction only drops the cache's reference;
// a mounted mesh may still use these arrays until it is disposed.
export function createTerrainCache(
  maxBytes: number,
  build: (inputs: TerrainInputs, signal: AbortSignal) => Promise<TerrainData>,
) {
  const entries: TerrainEntry[] = [];
  let retainedBytes = 0;

  async function prepare(inputs: TerrainInputs, signal: AbortSignal): Promise<TerrainData> {
    signal.throwIfAborted();
    const index = entries.findIndex((entry) => matches(entry.key, inputs));
    const hit = entries[index];
    if (hit !== undefined) {
      if (index > 0) {
        entries.splice(index, 1);
        entries.unshift(hit);
      }
      return hit.data;
    }

    const { width, height, heights, ramps, surfaceRgba, skirtCells, sunDir } = inputs;
    const key: TerrainKey = {
      width,
      height,
      skirtCells,
      sunDir: [...sunDir],
      heights: Uint8Array.from(heights),
      ramps: Uint8Array.from(ramps),
      surfaceRgba: surfaceRgba.slice(),
    };
    const data = await build(key, signal);
    signal.throwIfAborted();
    const bytes = terrainBuffers(data).reduce(
      (total, buffer) => total + buffer.byteLength,
      key.heights.byteLength + key.ramps.byteLength + key.surfaceRgba.byteLength,
    );
    if (bytes > maxBytes) return data;
    while (retainedBytes + bytes > maxBytes) {
      const oldest = entries.pop();
      if (oldest === undefined) break;
      retainedBytes -= oldest.bytes;
    }
    entries.unshift({ key, data, bytes });
    retainedBytes += bytes;
    return data;
  }

  return {
    prepare,
    get retainedBytes() {
      return retainedBytes;
    },
  };
}
