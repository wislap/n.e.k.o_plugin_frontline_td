import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { normalizeAssaultCraftOrientation } from './holo-props-glb';
import { buildHoloDioramaGeometries, type HubTerrainData } from './war-table-hologram-geo';

function makeSampleTerrain(): HubTerrainData {
  const width = 24;
  const height = 16;
  const heights = new Uint8Array(width * height);
  const ramps = new Uint8Array(width * height);
  const surfaces = new Uint8Array(width * height);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      if (x >= 10 && x <= 12) {
        surfaces[idx] = 1; // deep_water river
      } else if (x === 13 && y >= 6 && y <= 9) {
        surfaces[idx] = 2; // shallow_water ford
      } else if (x < 6 && y > 10) {
        heights[idx] = 1; // elevated plateau
        surfaces[idx] = x === 2 && y === 12 ? 5 : 0; // ore on plateau
      } else if (x === 6 && y >= 12 && y <= 14) {
        ramps[idx] = 1; // sloped ramp onto plateau
      } else if (x >= 16 && x <= 21 && y >= 4 && y <= 10) {
        surfaces[idx] = 4; // rock ridge massif
      } else if (x >= 2 && x <= 6 && y >= 2 && y <= 6) {
        surfaces[idx] = 3; // forest patch
      }
    }
  }

  return {
    width,
    height,
    positions: new Float32Array(0),
    indices: new Uint32Array(0),
    heights,
    ramps,
    surfaces,
    markers: [
      { x: 3, y: 12, kind: 'hq' },
      { x: 20, y: 2, kind: 'enemy' },
      { x: 14, y: 12, kind: 'ruin' },
    ],
  };
}

describe('war-table-hologram-geo', () => {
  it('fits every vertex strictly inside the R=1.08m War Table optical aperture well', () => {
    const diorama = buildHoloDioramaGeometries(makeSampleTerrain(), false);
    const pos = diorama.terrainGeo.getAttribute('position');
    expect(pos.count).toBeGreaterThan(0);

    let maxRadius = 0;
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      expect(Number.isFinite(z)).toBe(true);
      const r = Math.hypot(x, z);
      if (r > maxRadius) {
        maxRadius = r;
      }
    }
    expect(maxRadius).toBeLessThanOrEqual(0.91);
    expect(diorama.terrainGeo.getAttribute('uv').count).toBe(pos.count);
    expect(diorama.terrainGeo.getAttribute('aElev').count).toBe(pos.count);
    expect(diorama.terrainGeo.getAttribute('aSkirt').count).toBe(pos.count);

    diorama.terrainGeo.dispose();
    diorama.waterGeo?.dispose();
    diorama.surfaceTex.dispose();
    diorama.oreSpireGeo?.dispose();
    diorama.forestSpireGeo?.dispose();
  });

  it('carves water, slopes ramps cleanly between lowland and plateau, builds waterGeo & prop instances', () => {
    const diorama = buildHoloDioramaGeometries(makeSampleTerrain(), false);
    const riverPt = diorama.layout.cellToLocal(11, 8);
    const groundPt = diorama.layout.cellToLocal(8, 8);
    const rampPt = diorama.layout.cellToLocal(6, 13);
    const plateauPt = diorama.layout.cellToLocal(3, 13);
    const rockPt = diorama.layout.cellToLocal(18, 7);

    expect(riverPt[1]).toBeLessThan(groundPt[1] - 0.03);
    expect(rampPt[1]).toBeGreaterThan(groundPt[1] + 0.015);
    expect(rampPt[1]).toBeLessThan(plateauPt[1] - 0.015);
    expect(plateauPt[1]).toBeGreaterThan(groundPt[1] + 0.04);
    expect(rockPt[1]).toBeGreaterThan(groundPt[1] + 0.05);
    expect(diorama.waterGeo).not.toBeNull();
    expect(diorama.waterGeo?.getAttribute('aWaterDepth').count).toBeGreaterThan(0);
    expect(diorama.oreInstances.length).toBeGreaterThan(0);
    expect(diorama.forestInstances.length).toBeGreaterThan(0);
    expect(diorama.oreSpireGeo).not.toBeNull();
    expect(diorama.forestSpireGeo).not.toBeNull();

    diorama.terrainGeo.dispose();
    diorama.waterGeo?.dispose();
    diorama.surfaceTex.dispose();
    diorama.oreSpireGeo?.dispose();
    diorama.forestSpireGeo?.dispose();
  });

  it('packs orthogonal RGBA biome channels in surfaceTex with zero cross-biome leakage', () => {
    const sample = makeSampleTerrain();
    const diorama = buildHoloDioramaGeometries(sample, false);
    const data = diorama.surfaceTex.image.data as Uint8Array;
    const pixelAt = (x: number, y: number) => {
      const off = (y * sample.width + x) * 4;
      return [data[off], data[off + 1], data[off + 2], data[off + 3]];
    };

    // Deep water: R=255, G=0, B=0, A=0
    expect(pixelAt(11, 8)).toEqual([255, 0, 0, 0]);
    // Shallow water: R=148, G=0, B=0, A=0
    expect(pixelAt(13, 7)).toEqual([148, 0, 0, 0]);
    // Forest: G=255 only (zero water leakage)
    expect(pixelAt(4, 4)).toEqual([0, 255, 0, 0]);
    // Rock: B=255 only (zero water/forest leakage)
    expect(pixelAt(18, 7)).toEqual([0, 0, 255, 0]);
    // Ore: A=255 only (zero water/rock leakage)
    expect(pixelAt(2, 12)).toEqual([0, 0, 0, 255]);
    // Plain ground: all zeros
    expect(pixelAt(8, 8)).toEqual([0, 0, 0, 0]);

    diorama.terrainGeo.dispose();
    diorama.surfaceTex.dispose();
    diorama.oreSpireGeo?.dispose();
    diorama.forestSpireGeo?.dispose();
  });

  it('produces valid fallback synthetic diorama when terrainData is null or bare', () => {
    const nullFallback = buildHoloDioramaGeometries(null, true);
    expect(nullFallback.terrainGeo.getAttribute('position').count).toBeGreaterThan(0);
    expect(nullFallback.terrainGeo.getIndex()?.count ?? 0).toBeGreaterThan(0);
    nullFallback.terrainGeo.dispose();
    nullFallback.surfaceTex.dispose();
    nullFallback.oreSpireGeo?.dispose();
    nullFallback.forestSpireGeo?.dispose();

    const bare = buildHoloDioramaGeometries(
      {
        width: 8,
        height: 8,
        positions: new Float32Array(0),
        indices: new Uint32Array(0),
      },
      false,
    );
    expect(bare.oreSpireGeo).toBeNull();
    expect(bare.forestSpireGeo).toBeNull();
    bare.terrainGeo.dispose();
    bare.surfaceTex.dispose();
  });

  it('interpolates 2x-subdivided ramp heights monotonically with zero sawtooth inversion', () => {
    const sample = makeSampleTerrain();
    const diorama = buildHoloDioramaGeometries(sample, false);
    const pos = diorama.terrainGeo.getAttribute('position');
    const gxCount = sample.width * 2;
    const iy = 13 * 2 + 1; // Center of ramp band y=12..14
    // Plateau x=5 (ix=10,11) -> descending ramp x=6 (ix=12,13) -> lowland x=7 (ix=14,15)
    const ys: number[] = [];
    for (let ix = 10; ix <= 15; ix += 1) {
      ys.push(pos.getY(iy * (gxCount + 1) + ix));
    }
    for (let i = 1; i < ys.length; i += 1) {
      const cur = ys[i];
      const prev = ys[i - 1];
      if (cur === undefined || prev === undefined) {
        throw new Error('Expected ramp vertex sample');
      }
      expect(cur).toBeLessThanOrEqual(prev + 1e-5);
    }
    const firstY = ys[0] ?? 0;
    const lastY = ys[ys.length - 1] ?? 0;
    expect(firstY - lastY).toBeGreaterThan(0.05);

    diorama.terrainGeo.dispose();
    diorama.waterGeo?.dispose();
    diorama.surfaceTex.dispose();
    diorama.oreSpireGeo?.dispose();
    diorama.forestSpireGeo?.dispose();
  });

  it('keeps west and north water shoreline vertices flat and wet next to elevated cliffs', () => {
    const width = 12;
    const height = 12;
    const heights = new Uint8Array(width * height);
    const surfaces = new Uint8Array(width * height);
    // Elevate west (x < 5) and north (y < 5) cells to plateau tier 1; put deep water at [5..8, 5..8].
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const idx = y * width + x;
        if (x < 5 || y < 5) {
          heights[idx] = 1;
        } else if (x <= 8 && y <= 8) {
          surfaces[idx] = 1;
        }
      }
    }
    const diorama = buildHoloDioramaGeometries({ width, height, heights, surfaces }, false);
    const waterGeo = diorama.waterGeo;
    expect(waterGeo).not.toBeNull();
    if (waterGeo === null) return;
    const wPos = waterGeo.getAttribute('position');
    const wDepth = waterGeo.getAttribute('aWaterDepth');
    for (let i = 0; i < wPos.count; i += 1) {
      // Every water vertex (including west/north shoreline seams) must stay at sea level (-0.012)
      // and carry positive water depth instead of climbing +0.062m onto the adjacent plateau.
      expect(wPos.getY(i)).toBeCloseTo(-0.012, 4);
      expect(wDepth.getX(i)).toBeGreaterThan(0.5);
    }

    diorama.terrainGeo.dispose();
    diorama.waterGeo?.dispose();
    diorama.surfaceTex.dispose();
    diorama.oreSpireGeo?.dispose();
    diorama.forestSpireGeo?.dispose();
  });

  it('normalizes legacy -Z Holo_AssaultCraft geometry to +Z nose-forward idempotently', () => {
    const geo = new THREE.BufferGeometry();
    // Legacy orientation: nose at z = -1.02, tail at z = +0.60
    geo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, -1.02, -0.8, 0, 0.6, 0.8, 0, 0.6], 3),
    );
    normalizeAssaultCraftOrientation(geo);
    expect(geo.boundingBox?.max.z).toBeCloseTo(1.02, 4);
    expect(geo.boundingBox?.min.z).toBeCloseTo(-0.6, 4);

    // Calling again on already-normalized +Z craft is a strict no-op.
    normalizeAssaultCraftOrientation(geo);
    expect(geo.boundingBox?.max.z).toBeCloseTo(1.02, 4);
    expect(geo.boundingBox?.min.z).toBeCloseTo(-0.6, 4);
    geo.dispose();
  });
});
