// Procedural tileable 256x256x5 PBR terrain material arrays (Albedo + Normal/Roughness/Height)
// for height-blend splatting:
//   Layer 0: Olive-moss frontier meadow grass
//   Layer 1: Compacted soil & angular gravel
//   Layer 2: Stratified slate / basalt cliff & rock
//   Layer 3: Wet riverbank cobble & silt
//   Layer 4: Shaded forest moss & leaf litter
import * as THREE from 'three';

const TERRAIN_ATLAS_SIZE = 256;
const TERRAIN_LAYER_COUNT = 5;

export const TERRAIN_LAYER = {
  GRASS: 0,
  DIRT: 1,
  ROCK: 2,
  COBBLE: 3,
  FOREST: 4,
} as const;

function hashPeriodic(ix: number, iy: number, period: number, seed: number): number {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let h = (wx * 374761393 + wy * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function periodicNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hashPeriodic(ix, iy, period, seed);
  const b = hashPeriodic(ix + 1, iy, period, seed);
  const c = hashPeriodic(ix, iy + 1, period, seed);
  const d = hashPeriodic(ix + 1, iy + 1, period, seed);
  return a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy;
}

function periodicFbm(
  u: number,
  v: number,
  basePeriod: number,
  octaves: number,
  seed: number,
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let period = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += periodicNoise(u, v, period, seed + o * 37) * amp;
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

// Seamless periodic Voronoi/cellular distance for cobbles, gravel, and rock plates.
function periodicCells(
  u: number,
  v: number,
  cells: number,
  seed: number,
): { d1: number; d2: number; cellVal: number } {
  const x = u * cells;
  const y = v * cells;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let d1 = 99;
  let d2 = 99;
  let cellVal = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      const cy = iy + dy;
      const jx = 0.15 + hashPeriodic(cx, cy, cells, seed) * 0.7;
      const jy = 0.15 + hashPeriodic(cx, cy, cells, seed + 17) * 0.7;
      const px = cx + jx - x;
      const py = cy + jy - y;
      const d = Math.hypot(px, py);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        cellVal = hashPeriodic(cx, cy, cells, seed + 53);
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return { d1, d2, cellVal };
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

interface LayerBuffers {
  readonly r: Float32Array;
  readonly g: Float32Array;
  readonly b: Float32Array;
  readonly rough: Float32Array;
  readonly height: Float32Array;
  readonly slopeStrength: number;
}

function createLayerBuffers(slopeStrength: number): LayerBuffers {
  const count = TERRAIN_ATLAS_SIZE * TERRAIN_ATLAS_SIZE;
  return {
    r: new Float32Array(count),
    g: new Float32Array(count),
    b: new Float32Array(count),
    rough: new Float32Array(count),
    height: new Float32Array(count),
    slopeStrength,
  };
}

function buildGrassLayer(): LayerBuffers {
  const size = TERRAIN_ATLAS_SIZE;
  const buf = createLayerBuffers(4.2);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const clump = periodicFbm(u, v, 6, 4, 101);
      // Directional fine grass blade weave + dry straw threads.
      const bladeA = periodicNoise(u * 1.0, v * 2.5, 32, 131);
      const bladeB = periodicNoise(u * 2.5, v * 1.0, 32, 149);
      const micro = periodicNoise(u, v, 64, 173);
      const straw = smoothstep(0.68, 0.88, clump * 0.55 + bladeA * 0.45);
      const loamPocket = smoothstep(0.26, 0.08, clump);

      // Endfield restrained olive-moss palette (no neon candy green).
      let r = lerp(0.22, 0.31, clump);
      let g = lerp(0.28, 0.37, clump);
      let b = lerp(0.15, 0.2, clump);

      // Blade tip variation + straw flecks.
      const bladeLift = (bladeA * 0.55 + bladeB * 0.45 - 0.5) * 0.14;
      r += bladeLift * 0.8;
      g += bladeLift;
      b += bladeLift * 0.6;
      r = lerp(r, 0.42, straw * 0.36);
      g = lerp(g, 0.4, straw * 0.32);
      b = lerp(b, 0.25, straw * 0.34);

      // Darken recessed soil pockets slightly for micro depth.
      r = lerp(r, 0.2, loamPocket * 0.45);
      g = lerp(g, 0.22, loamPocket * 0.45);
      b = lerp(b, 0.15, loamPocket * 0.45);

      const h = Math.max(
        0.04,
        Math.min(
          0.96,
          0.35 +
            clump * 0.28 +
            (bladeA * 0.5 + bladeB * 0.5) * 0.22 +
            micro * 0.1 -
            loamPocket * 0.18,
        ),
      );
      buf.r[idx] = r;
      buf.g[idx] = g;
      buf.b[idx] = b;
      buf.rough[idx] = 0.82 + (1 - h) * 0.11 + (micro - 0.5) * 0.06;
      buf.height[idx] = h;
    }
  }
  return buf;
}

function buildDirtLayer(): LayerBuffers {
  const size = TERRAIN_ATLAS_SIZE;
  const buf = createLayerBuffers(5.0);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const soil = periodicFbm(u, v, 8, 4, 211);
      const grit = periodicNoise(u, v, 64, 229);
      const pebbles = periodicCells(u, v, 14, 251);
      const pebbleMask =
        smoothstep(0.36, 0.16, pebbles.d1) * smoothstep(0.42, 0.68, pebbles.cellVal);

      // Neutral umber-slate compacted soil with scattered pale mineral pebbles.
      let r = lerp(0.28, 0.38, soil);
      let g = lerp(0.24, 0.33, soil);
      let b = lerp(0.19, 0.26, soil);

      const pebbleShade = 0.72 + pebbles.cellVal * 0.42;
      r = lerp(r, 0.39 * pebbleShade, pebbleMask * 0.8);
      g = lerp(g, 0.37 * pebbleShade, pebbleMask * 0.8);
      b = lerp(b, 0.34 * pebbleShade, pebbleMask * 0.8);

      const fine = (grit - 0.5) * 0.08;
      const h = Math.max(
        0.02,
        Math.min(0.98, 0.28 + soil * 0.32 + grit * 0.14 + pebbleMask * 0.38),
      );
      buf.r[idx] = r + fine;
      buf.g[idx] = g + fine;
      buf.b[idx] = b + fine;
      buf.rough[idx] = lerp(0.88 + (1 - soil) * 0.08, 0.72, pebbleMask);
      buf.height[idx] = h;
    }
  }
  return buf;
}

function buildRockLayer(): LayerBuffers {
  const size = TERRAIN_ATLAS_SIZE;
  const buf = createLayerBuffers(6.2);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const warp = (periodicFbm(u, v, 4, 3, 307) - 0.5) * 0.14;
      const strata = 0.5 + 0.5 * Math.sin((v + warp) * 7.0 * Math.PI * 2);
      const fractures = periodicCells(u, v + warp * 0.4, 8, 331);
      const crack = smoothstep(0.09, 0.015, fractures.d2 - fractures.d1);
      const grain = periodicNoise(u, v, 48, 353);

      // Cool-warm slate basalt with horizontal sedimentary bands and deep fractures.
      const bandShade = lerp(0.84, 1.14, strata * 0.6 + fractures.cellVal * 0.4);
      let r = 0.34 * bandShade + (grain - 0.5) * 0.06;
      let g = 0.34 * bandShade + (grain - 0.5) * 0.06;
      let b = 0.32 * bandShade + (grain - 0.5) * 0.05;

      // Subtle warm ochre mineral vein + dark crack crevice.
      const ochre = smoothstep(0.75, 0.96, strata) * 0.18;
      r = lerp(r, 0.48, ochre);
      g = lerp(g, 0.42, ochre);
      b = lerp(b, 0.32, ochre);

      r = lerp(r, 0.16, crack * 0.85);
      g = lerp(g, 0.17, crack * 0.85);
      b = lerp(b, 0.18, crack * 0.85);

      const h = Math.max(
        0.02,
        Math.min(
          0.98,
          0.46 + strata * 0.24 + fractures.cellVal * 0.16 + grain * 0.08 - crack * 0.42,
        ),
      );
      buf.r[idx] = r;
      buf.g[idx] = g;
      buf.b[idx] = b;
      buf.rough[idx] = lerp(0.68 + (1 - strata) * 0.14, 0.92, crack);
      buf.height[idx] = h;
    }
  }
  return buf;
}

function buildCobbleLayer(): LayerBuffers {
  const size = TERRAIN_ATLAS_SIZE;
  const buf = createLayerBuffers(6.5);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const cobble = periodicCells(u, v, 12, 401);
      const silt = periodicFbm(u, v, 12, 3, 421);
      const dome = Math.max(0, 1 - (cobble.d1 / 0.44) ** 2);
      const edgeGap = smoothstep(0.06, 0.0, cobble.d2 - cobble.d1);

      const stoneTint = 0.72 + cobble.cellVal * 0.46;
      // Wet dark slate-ochre riverbed cobbles in damp silt.
      let r = 0.23 * stoneTint;
      let g = 0.225 * stoneTint;
      let b = 0.205 * stoneTint;
      // Slight warm quartz/sandstone pebbles mixed in.
      if (cobble.cellVal > 0.72) {
        r *= 1.12;
        g *= 1.05;
        b *= 0.92;
      }
      r = lerp(r, 0.14 + silt * 0.05, edgeGap * 0.72);
      g = lerp(g, 0.145 + silt * 0.05, edgeGap * 0.72);
      b = lerp(b, 0.13 + silt * 0.04, edgeGap * 0.72);

      const h = Math.max(0.02, Math.min(0.98, 0.18 + dome * 0.68 + silt * 0.1 - edgeGap * 0.2));
      buf.r[idx] = r;
      buf.g[idx] = g;
      buf.b[idx] = b;
      buf.rough[idx] = lerp(0.36, 0.18, dome);
      buf.height[idx] = h;
    }
  }
  return buf;
}

function buildForestLayer(): LayerBuffers {
  const size = TERRAIN_ATLAS_SIZE;
  const buf = createLayerBuffers(4.5);
  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const moss = periodicFbm(u, v, 6, 4, 503);
      const needles = periodicNoise(u * 2.0, v * 0.8, 48, 521);
      const humus = periodicNoise(u, v, 64, 541);
      const mossPatch = smoothstep(0.38, 0.68, moss);

      // Rich deep moss pads over dark pine needle humus.
      let r = lerp(0.16, 0.18, mossPatch);
      let g = lerp(0.16, 0.26, mossPatch);
      let b = lerp(0.11, 0.13, mossPatch);

      const needleFleck = smoothstep(0.68, 0.9, needles) * (1 - mossPatch * 0.6);
      r = lerp(r, 0.28, needleFleck * 0.55);
      g = lerp(g, 0.23, needleFleck * 0.55);
      b = lerp(b, 0.16, needleFleck * 0.55);

      const h = Math.max(
        0.04,
        Math.min(0.95, 0.26 + mossPatch * 0.42 + humus * 0.18 + needles * 0.12),
      );
      buf.r[idx] = r;
      buf.g[idx] = g;
      buf.b[idx] = b;
      buf.rough[idx] = 0.84 + (1 - mossPatch) * 0.1;
      buf.height[idx] = h;
    }
  }
  return buf;
}

export interface TerrainPbrArrays {
  readonly albedoArray: THREE.DataArrayTexture;
  readonly nrhArray: THREE.DataArrayTexture;
}

let cachedArrays: TerrainPbrArrays | null = null;

function createTerrainPbrArrays(): TerrainPbrArrays {
  const size = TERRAIN_ATLAS_SIZE;
  const layerPixels = size * size;
  const mask = size - 1;
  const layers = [
    buildGrassLayer(),
    buildDirtLayer(),
    buildRockLayer(),
    buildCobbleLayer(),
    buildForestLayer(),
  ];

  const albedoData = new Uint8Array(layerPixels * 4 * TERRAIN_LAYER_COUNT);
  const nrhData = new Uint8Array(layerPixels * 4 * TERRAIN_LAYER_COUNT);

  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l];
    if (layer === undefined) continue;
    const layerOffset = l * layerPixels * 4;
    for (let y = 0; y < size; y++) {
      const ym = (y - 1) & mask;
      const yp = (y + 1) & mask;
      for (let x = 0; x < size; x++) {
        const xm = (x - 1) & mask;
        const xp = (x + 1) & mask;
        const idx = y * size + x;
        const out = layerOffset + idx * 4;

        // Convert linear authoring color to sRGB byte for SRGBColorSpace DataArrayTexture.
        const toSrgbByte = (lin: number): number =>
          clampByte(Math.pow(Math.max(0, Math.min(1, lin)), 1 / 2.2) * 255);
        albedoData[out] = toSrgbByte(layer.r[idx] ?? 0);
        albedoData[out + 1] = toSrgbByte(layer.g[idx] ?? 0);
        albedoData[out + 2] = toSrgbByte(layer.b[idx] ?? 0);
        albedoData[out + 3] = 255;

        const dhdx =
          ((layer.height[y * size + xp] ?? 0) - (layer.height[y * size + xm] ?? 0)) * 0.5;
        const dhdy =
          ((layer.height[yp * size + x] ?? 0) - (layer.height[ym * size + x] ?? 0)) * 0.5;
        const nx = -dhdx * layer.slopeStrength;
        const ny = -dhdy * layer.slopeStrength;
        const invLen = 1 / Math.hypot(nx, ny, 1);

        nrhData[out] = clampByte((nx * invLen * 0.5 + 0.5) * 255);
        nrhData[out + 1] = clampByte((ny * invLen * 0.5 + 0.5) * 255);
        nrhData[out + 2] = clampByte((layer.rough[idx] ?? 0.85) * 255);
        nrhData[out + 3] = clampByte((layer.height[idx] ?? 0.5) * 255);
      }
    }
  }

  const albedoArray = new THREE.DataArrayTexture(albedoData, size, size, TERRAIN_LAYER_COUNT);
  albedoArray.format = THREE.RGBAFormat;
  albedoArray.type = THREE.UnsignedByteType;
  albedoArray.colorSpace = THREE.SRGBColorSpace;
  albedoArray.wrapS = THREE.RepeatWrapping;
  albedoArray.wrapT = THREE.RepeatWrapping;
  albedoArray.magFilter = THREE.LinearFilter;
  albedoArray.minFilter = THREE.LinearMipmapLinearFilter;
  albedoArray.generateMipmaps = true;
  albedoArray.anisotropy = 8;
  albedoArray.needsUpdate = true;

  const nrhArray = new THREE.DataArrayTexture(nrhData, size, size, TERRAIN_LAYER_COUNT);
  nrhArray.format = THREE.RGBAFormat;
  nrhArray.type = THREE.UnsignedByteType;
  nrhArray.colorSpace = THREE.NoColorSpace;
  nrhArray.wrapS = THREE.RepeatWrapping;
  nrhArray.wrapT = THREE.RepeatWrapping;
  nrhArray.magFilter = THREE.LinearFilter;
  nrhArray.minFilter = THREE.LinearMipmapLinearFilter;
  nrhArray.generateMipmaps = true;
  nrhArray.anisotropy = 8;
  nrhArray.needsUpdate = true;

  return { albedoArray, nrhArray };
}

export function getTerrainPbrArrays(): TerrainPbrArrays {
  cachedArrays ??= createTerrainPbrArrays();
  return cachedArrays;
}
