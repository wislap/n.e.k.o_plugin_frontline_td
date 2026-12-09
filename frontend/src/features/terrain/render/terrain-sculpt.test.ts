import { describe, expect, it } from 'vitest';
import { HEIGHT_STEP } from '../../../client/world';
import { loadContent } from '../../../content/index';
import { buildTerrainGeometry } from './geometry';
import { buildSupersampledBiomeMaps, buildSurfaceRgba } from './surface-texture';
import { sculptTerrainFeatures } from './terrain-sculpt';

const db = loadContent();

function surfIdx(id: string): number {
  const s = db.surfaces.byId(id);
  if (s === undefined) {
    throw new Error(`missing surface ${id}`);
  }
  return s.index;
}

function triNormal(positions: Float32Array, indices: Uint32Array, tri: number) {
  const a = indices[tri * 3] ?? 0;
  const b = indices[tri * 3 + 1] ?? 0;
  const c = indices[tri * 3 + 2] ?? 0;
  const ax = positions[a * 3] ?? 0;
  const ay = positions[a * 3 + 1] ?? 0;
  const az = positions[a * 3 + 2] ?? 0;
  const bx = positions[b * 3] ?? 0;
  const by = positions[b * 3 + 1] ?? 0;
  const bz = positions[b * 3 + 2] ?? 0;
  const cx = positions[c * 3] ?? 0;
  const cy = positions[c * 3 + 1] ?? 0;
  const cz = positions[c * 3 + 2] ?? 0;
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz);
  return { nx: nx / len, ny: ny / len, nz: nz / len };
}

function collectYAt(positions: Float32Array, tx: number, tz: number): number[] {
  const ys: number[] = [];
  for (let i = 0; i < positions.length; i += 3) {
    if (
      Math.abs((positions[i] ?? 0) - tx) < 1e-4 &&
      Math.abs((positions[i + 2] ?? 0) - tz) < 1e-4
    ) {
      ys.push(positions[i + 1] ?? 0);
    }
  }
  return ys;
}

function minYInCell(positions: Float32Array, cx: number, cz: number, pad = 0.05): number {
  let minY = Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const px = positions[i] ?? 0;
    const py = positions[i + 1] ?? 0;
    const pz = positions[i + 2] ?? 0;
    if (px >= cx + pad && px <= cx + 1 - pad && pz >= cz + pad && pz <= cz + 1 - pad) {
      minY = Math.min(minY, py);
    }
  }
  return minY;
}

describe('sculptTerrainFeatures', () => {
  it('bevels plateau cliff rims while keeping inner [0.20..0.80] build pads flat and ramp corners seamless', () => {
    const width = 6;
    const height = 6;
    const ground = surfIdx('frontline_td:ground');
    const surfaces = new Uint16Array(width * height).fill(ground);
    const heights = new Uint8Array(width * height);
    const ramps = new Uint8Array(width * height);

    // Central 2x1 plateau at (2,3) and (3,3), with north ramp ascending from (2,2) to (2,3).
    heights[3 * width + 2] = 1;
    heights[3 * width + 3] = 1;
    ramps[2 * width + 2] = 1;

    const waterMask = new Float32Array(width * height);
    const superMaps = buildSupersampledBiomeMaps(surfaces, heights, ramps, width, height, db);
    const base = buildTerrainGeometry(width, height, heights, ramps, waterMask, 0);
    const sculpted = sculptTerrainFeatures(
      base,
      width,
      height,
      heights,
      ramps,
      waterMask,
      superMaps.biomeData,
      superMaps.superWidth,
      superMaps.superHeight,
    );

    superMaps.biomeTex.dispose();
    superMaps.geoFieldTex.dispose();

    const triCount = sculpted.indices.length / 3;
    for (let t = 0; t < triCount; t++) {
      const n = triNormal(sculpted.positions, sculpted.indices, t);
      expect(Number.isFinite(n.nx) && Number.isFinite(n.ny) && Number.isFinite(n.nz)).toBe(true);
      expect(n.ny).toBeGreaterThanOrEqual(-1e-6);
    }

    // Inner build pad vertices on (3,3) sit strictly at plateau height.
    for (const [ix, iz] of [
      [3.0, 3.2],
      [3.8, 3.2],
      [3.8, 3.8],
      [3.0, 3.8],
    ] as const) {
      const ys = collectYAt(sculpted.positions, ix, iz);
      expect(ys.length).toBeGreaterThan(0);
      for (const y of ys) {
        expect(y).toBeCloseTo(HEIGHT_STEP, 5);
      }
    }

    // Exposed plateau corner (4,3) (away from ramp) gets dropped bevel rim.
    let droppedRimCount = 0;
    for (let i = 0; i < sculpted.positions.length; i += 3) {
      const px = sculpted.positions[i] ?? 0;
      const py = sculpted.positions[i + 1] ?? 0;
      const pz = sculpted.positions[i + 2] ?? 0;
      if (Math.hypot(px - 4, pz - 3) < 0.25 && py < HEIGHT_STEP - 0.05 && py > HEIGHT_STEP * 0.5) {
        droppedRimCount += 1;
      }
    }
    expect(droppedRimCount).toBeGreaterThan(0);

    // Ramp-adjacent plateau corner (2,3) does NOT drop (rampScaleNear === 0), keeping ramp join flush.
    const rampJoinYs = collectYAt(sculpted.positions, 2, 3);
    expect(rampJoinYs.some((y) => Math.abs(y - HEIGHT_STEP) < 1e-5)).toBe(true);
    for (const y of rampJoinYs) {
      expect(y === 0 || Math.abs(y - HEIGHT_STEP) < 1e-5).toBe(true);
    }
  });

  it('sculpts a welded 4x4 riverbed basin for water while sparing dry cells and cliff-step neighbors', () => {
    const width = 7;
    const height = 7;
    const ground = surfIdx('frontline_td:ground');
    const deepWater = surfIdx('frontline_td:deep_water');
    const surfaces = new Uint16Array(width * height).fill(ground);
    for (let y = 1; y <= 5; y++) {
      for (let x = 1; x <= 5; x++) {
        surfaces[y * width + x] = deepWater;
      }
    }

    const heights = new Uint8Array(width * height);
    const ramps = new Uint8Array(width * height);
    const rgba = buildSurfaceRgba(surfaces, width, height, db);
    const waterMask = new Float32Array(width * height);
    for (let i = 0; i < waterMask.length; i++) {
      waterMask[i] = (rgba[i * 4 + 1] ?? 0) / 255;
    }

    const superMaps = buildSupersampledBiomeMaps(surfaces, heights, ramps, width, height, db);
    const base = buildTerrainGeometry(width, height, heights, ramps, waterMask, 0);
    const sculpted = sculptTerrainFeatures(
      base,
      width,
      height,
      heights,
      ramps,
      waterMask,
      superMaps.biomeData,
      superMaps.superWidth,
      superMaps.superHeight,
    );

    superMaps.biomeTex.dispose();
    superMaps.geoFieldTex.dispose();

    // Interior deep-water cell (3,3) is sculpted into a 4x4 riverbed below -0.15m.
    expect(minYInCell(sculpted.positions, 3, 3)).toBeLessThan(-0.15);
    // Border vertex at (0,0) on dry land stays at y = 0.
    expect(collectYAt(sculpted.positions, 0, 0)).toEqual([0]);
  });
});
