// Surface & deposit DataTexture builders for TerrainMesh: encodes
// continuous channel weights per surface visual kind so GPU bilinear
// filtering interpolates coastlines and biome edges smoothly without
// enum-index artifacts.
import * as THREE from 'three';
import type { SecondaryTool } from '../../../client/interaction-store';
import { terrainY } from '../../../client/world';
import type { ContentDb } from '../../../content/index';
import { evalFtdValueNoiseCpu } from '../../../render/noise';

const SHALLOW_WATER_BYTE = 136;

export function buildSurfaceRgba(
  surfaces: ArrayLike<number>,
  width: number,
  height: number,
  db: ContentDb,
): Uint8Array {
  const cells = width * height;
  const out = new Uint8Array(cells * 4);
  for (let i = 0; i < cells; i++) {
    const surf = db.surfaces.byIndex(surfaces[i] ?? 0);
    const visual = surf?.visual ?? 'meadow';
    const base = i * 4;
    out[base] = visual === 'ore' ? 255 : 0;
    out[base + 1] =
      visual === 'deep_water' ? 255 : visual === 'shallow_water' ? SHALLOW_WATER_BYTE : 0;
    out[base + 2] = visual === 'rock' ? 255 : 0;
    out[base + 3] = visual === 'forest' ? 255 : 0;
  }
  return out;
}

export function buildDepositMask(
  surfaces: ArrayLike<number>,
  width: number,
  height: number,
  db: ContentDb,
  cargoIndex: number,
): Uint8Array {
  const cells = width * height;
  const out = new Uint8Array(cells);
  for (let i = 0; i < cells; i++) {
    const surf = db.surfaces.byIndex(surfaces[i] ?? 0);
    out[i] = surf?.deposit === cargoIndex ? 255 : 0;
  }
  return out;
}

export function resolveRequiredDepositCargo(tool: SecondaryTool, db: ContentDb): number | null {
  if (tool.kind !== 'place') {
    return null;
  }
  const st = db.structures.byId(tool.structureKindId);
  if (st?.requiresDeposit === undefined || st.requiresDeposit < 0) {
    return null;
  }
  return st.requiresDeposit;
}

export function createRedDepositTexture(width: number, height: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array(width * height),
    width,
    height,
    THREE.RedFormat,
    THREE.UnsignedByteType,
  );
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

export function createRampMaskTexture(
  ramps: ArrayLike<number>,
  width: number,
  height: number,
): THREE.DataTexture {
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) {
    data[i] = (ramps[i] ?? 0) === 1 ? 255 : 0;
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RedFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

const BIOME_SUPERSAMPLE = 4;

function hash2d(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

export function valueNoise2d(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2d(ix, iy, seed);
  const b = hash2d(ix + 1, iy, seed);
  const c = hash2d(ix, iy + 1, seed);
  const d = hash2d(ix + 1, iy + 1, seed);
  return a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy;
}

function fbm2d(x: number, y: number, seed: number): number {
  return (
    valueNoise2d(x, y, seed) * 0.58 +
    valueNoise2d(x * 2.13 + 7.1, y * 2.13 + 13.7, seed + 29) * 0.28 +
    valueNoise2d(x * 4.31 + 21.4, y * 4.31 + 5.9, seed + 61) * 0.14
  );
}

export function forestWarpOffset(wx: number, wy: number): readonly [number, number] {
  const fMacroX = (fbm2d(wx * 0.11 + 71.2, wy * 0.11 + 19.8, 761) - 0.5) * 10.5;
  const fMacroY = (fbm2d(wx * 0.11 + 33.5, wy * 0.11 + 61.4, 773) - 0.5) * 10.5;
  const fDetailX = (valueNoise2d(wx * 0.34 + 7.9, wy * 0.34 + 41.2, 787) - 0.5) * 2.6;
  const fDetailY = (valueNoise2d(wx * 0.34 + 53.1, wy * 0.34 + 13.4, 797) - 0.5) * 2.6;
  return [fMacroX + fDetailX, fMacroY + fDetailY];
}

export function evalForestClearing(wx: number, wy: number): number {
  const glade =
    valueNoise2d(wx * 0.19 + 29.4, wy * 0.19 + 11.7, 811) * 0.65 +
    valueNoise2d(wx * 0.42 + 5.2, wy * 0.42 + 37.9, 823) * 0.35;
  const clearing = Math.max(0, Math.min(1, (glade - 0.25) / 0.55));
  return 0.34 + clearing * 0.86;
}

function boxBlurH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const invSpan = 1 / (r * 2 + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      sum += src[row + Math.min(w - 1, Math.max(0, k))] ?? 0;
    }
    dst[row] = sum * invSpan;
    for (let x = 1; x < w; x++) {
      const addX = Math.min(w - 1, x + r);
      const subX = Math.max(0, x - 1 - r);
      sum += (src[row + addX] ?? 0) - (src[row + subX] ?? 0);
      dst[row + x] = sum * invSpan;
    }
  }
}

function boxBlurV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const invSpan = 1 / (r * 2 + 1);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      sum += src[Math.min(h - 1, Math.max(0, k)) * w + x] ?? 0;
    }
    dst[x] = sum * invSpan;
    for (let y = 1; y < h; y++) {
      const addY = Math.min(h - 1, y + r);
      const subY = Math.max(0, y - 1 - r);
      sum += (src[addY * w + x] ?? 0) - (src[subY * w + x] ?? 0);
      dst[y * w + x] = sum * invSpan;
    }
  }
}

function smoothField(
  buf: Float32Array,
  tmp: Float32Array,
  w: number,
  h: number,
  r: number,
  passes: number,
): void {
  for (let p = 0; p < passes; p++) {
    boxBlurH(buf, tmp, w, h, r);
    boxBlurV(tmp, buf, w, h, r);
  }
}

function sampleBilinear(buf: Float32Array, w: number, h: number, fx: number, fy: number): number {
  const cx = Math.min(w - 1, Math.max(0, fx));
  const cy = Math.min(h - 1, Math.max(0, fy));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = cx - x0;
  const ty = cy - y0;
  const v00 = buf[y0 * w + x0] ?? 0;
  const v10 = buf[y0 * w + x1] ?? 0;
  const v01 = buf[y1 * w + x0] ?? 0;
  const v11 = buf[y1 * w + x1] ?? 0;
  return v00 + (v10 - v00) * tx + (v01 - v00 + (v00 - v10 - v01 + v11) * tx) * ty;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function createClampedLinearRgbaTexture(
  data: Uint8Array,
  width: number,
  height: number,
): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

export interface SupersampledTerrainMaps {
  readonly biomeTex: THREE.DataTexture;
  readonly geoFieldTex: THREE.DataTexture;
  readonly macroFieldTex: THREE.DataTexture;
  readonly biomeData: Uint8Array;
  readonly superWidth: number;
  readonly superHeight: number;
}

function smoothstepCpu(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function evalMacroSwellBase(wx: number, wy: number): number {
  return (
    evalFtdValueNoiseCpu(wx / 22, wy / 22) * 0.65 +
    evalFtdValueNoiseCpu(wx / 11 + 31.7, wy / 11 + 31.7) * 0.35
  );
}

/**
 * Pre-bakes static playfield macro scalar & gradient fields at 2x cell resolution:
 * - R: meadow hue/value modulation `macro` [0..1]
 * - G: lowland soil patch mask `macroDirtNoise` [0..1]
 * - B: flat-land swell finite difference `macroDx * 2 + 0.5`
 * - A: flat-land swell finite difference `macroDz * 2 + 0.5`
 * Replaces 11 per-pixel real-time `ftdValueNoise` fragment evaluations with 1 RGBA tap.
 */
export function buildMacroFieldTexture(width: number, height: number): THREE.DataTexture {
  const mw = Math.max(2, width * 2);
  const mh = Math.max(2, height * 2);
  const data = new Uint8Array(mw * mh * 4);
  for (let my = 0; my < mh; my++) {
    const wy = ((my + 0.5) / mh) * height;
    for (let mx = 0; mx < mw; mx++) {
      const wx = ((mx + 0.5) / mw) * width;
      const macro =
        evalFtdValueNoiseCpu(wx / 36, wy / 36) * 0.45 +
        evalFtdValueNoiseCpu(wx / 16 + 13.7, wy / 16 + 13.7) * 0.35 +
        evalFtdValueNoiseCpu(wx / 7.5 + 41.3, wy / 7.5 + 41.3) * 0.2;
      const dirtRaw =
        evalFtdValueNoiseCpu(wx / 12.5 + 91.3, wy / 12.5 + 91.3) * 0.68 +
        evalFtdValueNoiseCpu(wx / 3.8 + 17.7, wy / 3.8 + 17.7) * 0.32;
      const macroDirt = smoothstepCpu(0.55, 0.78, dirtRaw);
      const base = evalMacroSwellBase(wx, wy);
      const dx = evalMacroSwellBase(wx + 1.5, wy) - base;
      const dz = evalMacroSwellBase(wx, wy + 1.5) - base;
      const out = (my * mw + mx) * 4;
      data[out] = clampByte(macro * 255);
      data[out + 1] = clampByte(macroDirt * 255);
      data[out + 2] = clampByte((dx * 2 + 0.5) * 255);
      data[out + 3] = clampByte((dz * 2 + 0.5) * 255);
    }
  }
  return createClampedLinearRgbaTexture(data, mw, mh);
}

/**
 * Generates 4x-supersampled, domain-warped biome weights (R=ore, G=waterDepth,
 * B=rock, A=forest) and terrain crest/talus SDF (R=gradX, G=crestBevel,
 * B=talusCrevice, A=gradZ) so rivers, forests, and cliff rims lose all 1-cell
 * staircase artifacts while respecting shallow fords and narrow causeways.
 */
export function buildSupersampledBiomeMaps(
  surfaces: ArrayLike<number>,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  width: number,
  height: number,
  db: ContentDb,
  precomputedCellRgba?: Uint8Array,
): SupersampledTerrainMaps {
  const ss = BIOME_SUPERSAMPLE;
  const sw = width * ss;
  const sh = height * ss;
  const count = sw * sh;

  const oreSrc = new Float32Array(count);
  const waterSrc = new Float32Array(count);
  const rockSrc = new Float32Array(count);
  const forestSrc = new Float32Array(count);
  const heightExact = new Float32Array(count);
  const heightBlur = new Float32Array(count);
  const tmp = new Float32Array(count);

  const cellRgba = precomputedCellRgba ?? buildSurfaceRgba(surfaces, width, height, db);

  for (let sy = 0; sy < sh; sy++) {
    const wy = (sy + 0.5) / ss;
    const cy = Math.min(height - 1, Math.max(0, Math.floor(wy)));
    for (let sx = 0; sx < sw; sx++) {
      const wx = (sx + 0.5) / ss;
      const cx = Math.min(width - 1, Math.max(0, Math.floor(wx)));
      const cellIdx = (cy * width + cx) * 4;
      const idx = sy * sw + sx;
      oreSrc[idx] = (cellRgba[cellIdx] ?? 0) / 255;
      waterSrc[idx] = (cellRgba[cellIdx + 1] ?? 0) / 255;
      rockSrc[idx] = (cellRgba[cellIdx + 2] ?? 0) / 255;
      forestSrc[idx] = (cellRgba[cellIdx + 3] ?? 0) / 255;
      const hy = terrainY(heights, width, height, wx, wy, ramps);
      heightExact[idx] = hy;
      heightBlur[idx] = hy;
    }
  }

  // Multi-pass smoothing eliminates 90-degree corners & diagonal staircases.
  smoothField(oreSrc, tmp, sw, sh, Math.round(ss * 0.55), 2);
  smoothField(waterSrc, tmp, sw, sh, Math.round(ss * 0.72), 3);
  smoothField(rockSrc, tmp, sw, sh, Math.round(ss * 0.65), 3);
  smoothField(forestSrc, tmp, sw, sh, Math.round(ss * 1.9), 4);
  smoothField(heightBlur, tmp, sw, sh, Math.round(ss * 0.65), 2);

  const biomeData = new Uint8Array(count * 4);
  const geoFieldData = new Uint8Array(count * 4);

  for (let sy = 0; sy < sh; sy++) {
    const wy = (sy + 0.5) / ss;
    for (let sx = 0; sx < sw; sx++) {
      const wx = (sx + 0.5) / ss;
      const idx = sy * sw + sx;

      // Domain warp in cell units: medium meander + fine shoreline nibble.
      const nX =
        (fbm2d(wx * 0.34 + 11.3, wy * 0.34 + 4.7, 701) - 0.5) * 1.35 +
        (valueNoise2d(wx * 1.35 + 3.1, wy * 1.35 + 9.2, 719) - 0.5) * 0.36;
      const nY =
        (fbm2d(wx * 0.34 + 43.9, wy * 0.34 + 27.1, 733) - 0.5) * 1.35 +
        (valueNoise2d(wx * 1.35 + 17.4, wy * 1.35 + 5.6, 751) - 0.5) * 0.36;

      const fx = sx + nX * ss;
      const fy = sy + nY * ss;

      // Water keeps slightly tighter meander on narrow channels while erasing all staircases & square ponds.
      const wFx = sx + nX * ss * 0.85;
      const wFy = sy + nY * ss * 0.85;
      const wVal = sampleBilinear(waterSrc, sw, sh, wFx, wFy);
      const oreVal = sampleBilinear(oreSrc, sw, sh, fx * 0.65 + sx * 0.35, fy * 0.65 + sy * 0.35);
      const rockVal = sampleBilinear(rockSrc, sw, sh, fx * 1.2 - sx * 0.2, fy * 1.2 - sy * 0.2);
      // Broad two-scale organic meander + natural glade clearings so large forest blocks break into groves.
      const [fWarpX, fWarpY] = forestWarpOffset(wx, wy);
      const rawForest = sampleBilinear(
        forestSrc,
        sw,
        sh,
        sx + (nX + fWarpX) * ss,
        sy + (nY + fWarpY) * ss,
      );
      const forestVal = Math.max(0, Math.min(1, rawForest * evalForestClearing(wx, wy) - 0.05));

      const out = idx * 4;
      biomeData[out] = clampByte(oreVal * 255);
      biomeData[out + 1] = clampByte(wVal * 255);
      biomeData[out + 2] = clampByte(rockVal * 255);
      biomeData[out + 3] = clampByte(forestVal * 255);

      const hEx = heightExact[idx] ?? 0;
      const hBl = heightBlur[idx] ?? 0;
      const hDiff = hEx - hBl;

      // Gradient of smoothed height points downward (from plateau toward cliff drop-off).
      const xm = Math.max(0, sx - 1);
      const xp = Math.min(sw - 1, sx + 1);
      const ym = Math.max(0, sy - 1);
      const yp = Math.min(sh - 1, sy + 1);
      const gx = (heightBlur[sy * sw + xm] ?? hBl) - (heightBlur[sy * sw + xp] ?? hBl);
      const gz = (heightBlur[ym * sw + sx] ?? hBl) - (heightBlur[yp * sw + sx] ?? hBl);
      const gLen = Math.hypot(gx, gz);
      const nx = gLen > 1e-4 ? gx / gLen : 0;
      const nz = gLen > 1e-4 ? gz / gLen : 0;

      const crest = Math.max(0, Math.min(1, (hDiff - 0.008) / 0.24));
      const talus = Math.max(0, Math.min(1, (-hDiff - 0.008) / 0.26));

      geoFieldData[out] = clampByte((nx * 0.5 + 0.5) * 255);
      geoFieldData[out + 1] = clampByte(crest * 255);
      geoFieldData[out + 2] = clampByte(talus * 255);
      geoFieldData[out + 3] = clampByte((nz * 0.5 + 0.5) * 255);
    }
  }

  const biomeTex = createClampedLinearRgbaTexture(biomeData, sw, sh);
  const geoFieldTex = createClampedLinearRgbaTexture(geoFieldData, sw, sh);
  const macroFieldTex = buildMacroFieldTexture(width, height);

  return { biomeTex, geoFieldTex, macroFieldTex, biomeData, superWidth: sw, superHeight: sh };
}
