import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import {
  buildDepositMask,
  buildSupersampledBiomeMaps,
  buildSurfaceRgba,
  createRampMaskTexture,
  resolveRequiredDepositCargo,
} from './surface-texture';

const db = loadContent();
const map = db.maps.byId('frontline_td:proto_01');
const oreCargo = db.cargos.byId('frontline_td:ore');
if (map === undefined || oreCargo === undefined) {
  throw new Error('required content missing');
}

describe('surface-texture', () => {
  it('encodes all 6 surface visual categories into continuous RGBA channel weights', () => {
    const surfaceIds = [
      'frontline_td:ground',
      'frontline_td:ore_field',
      'frontline_td:shallow_water',
      'frontline_td:deep_water',
      'frontline_td:rock',
      'frontline_td:forest',
    ];
    const indices = surfaceIds.map((id) => {
      const s = db.surfaces.byId(id);
      if (s === undefined) {
        throw new Error(`missing surface ${id}`);
      }
      return s.index;
    });
    const rgba = buildSurfaceRgba(indices, 6, 1, db);
    // ground -> (0, 0, 0, 0)
    expect(Array.from(rgba.slice(0, 4))).toEqual([0, 0, 0, 0]);
    // ore_field -> (255, 0, 0, 0)
    expect(Array.from(rgba.slice(4, 8))).toEqual([255, 0, 0, 0]);
    // shallow_water -> (0, 136, 0, 0)
    expect(Array.from(rgba.slice(8, 12))).toEqual([0, 136, 0, 0]);
    // deep_water -> (0, 255, 0, 0)
    expect(Array.from(rgba.slice(12, 16))).toEqual([0, 255, 0, 0]);
    // rock -> (0, 0, 255, 0)
    expect(Array.from(rgba.slice(16, 20))).toEqual([0, 0, 255, 0]);
    // forest -> (0, 0, 0, 255)
    expect(Array.from(rgba.slice(20, 24))).toEqual([0, 0, 0, 255]);
  });

  it('builds a deposit mask matching proto_01 ore_field cells such as (6..8, 46..48)', () => {
    const { width, height, surfaces } = map.grid;
    const rgba = buildSurfaceRgba(surfaces, width, height, db);
    const mask = buildDepositMask(surfaces, width, height, db, oreCargo.index);

    const oreCell = 46 * width + 6;
    expect(rgba[oreCell * 4]).toBe(255);
    expect(mask[oreCell]).toBe(255);

    // Adjacent ground cell (5, 46) must not be marked as ore
    const groundCell = 46 * width + 5;
    expect(rgba[groundCell * 4]).toBe(0);
    expect(mask[groundCell]).toBe(0);
  });

  it('resolves required deposit cargo only for requiresDeposit placement tools', () => {
    expect(resolveRequiredDepositCargo({ kind: 'none' }, db)).toBeNull();
    expect(resolveRequiredDepositCargo({ kind: 'demolish' }, db)).toBeNull();
    expect(
      resolveRequiredDepositCargo({ kind: 'place', structureKindId: 'frontline_td:turret' }, db),
    ).toBeNull();
    expect(
      resolveRequiredDepositCargo({ kind: 'place', structureKindId: 'frontline_td:miner' }, db),
    ).toBe(oreCargo.index);
  });

  it('rounds isolated canyon_02 shallow_water ponds and breaks up proto_01 forest corners organically', () => {
    const canyon = db.maps.byId('frontline_td:canyon_02');
    if (canyon === undefined) {
      throw new Error('missing canyon_02');
    }
    const canyonMaps = buildSupersampledBiomeMaps(
      canyon.grid.surfaces,
      canyon.grid.heights,
      canyon.grid.ramps,
      canyon.grid.width,
      canyon.grid.height,
      db,
    );
    const cw = canyonMaps.superWidth;
    const ss = cw / canyon.grid.width;
    const waterAt = (wx: number, wy: number) =>
      (canyonMaps.biomeData[(Math.floor(wy * ss) * cw + Math.floor(wx * ss)) * 4 + 1] ?? 0) / 255;

    // 4x4 pond center (21, 10) remains shallow water while raw box corner (19.05, 8.05) is eroded rounded.
    expect(waterAt(21, 10)).toBeGreaterThan(0.35);
    expect(waterAt(19.05, 8.05)).toBeLessThan(waterAt(21, 10));

    // 3x4 pond center (73.5, 50) remains intact while raw box corner (72.05, 48.05) is eroded rounded.
    expect(waterAt(73.5, 50)).toBeGreaterThan(0.32);
    expect(waterAt(72.05, 48.05)).toBeLessThan(waterAt(73.5, 50));

    const protoMaps = buildSupersampledBiomeMaps(
      map.grid.surfaces,
      map.grid.heights,
      map.grid.ramps,
      map.grid.width,
      map.grid.height,
      db,
    );
    const pw = protoMaps.superWidth;
    const forestAt = (wx: number, wy: number) =>
      (protoMaps.biomeData[(Math.floor(wy * ss) * pw + Math.floor(wx * ss)) * 4 + 3] ?? 0) / 255;

    // Bottom-right forest block (70..80, 40..47) dissolves corners and varies organically inside.
    let cornerMax = 0;
    for (const [cx, cy] of [
      [70.1, 40.1],
      [80.9, 40.1],
      [70.1, 47.9],
      [80.9, 47.9],
    ] as const) {
      cornerMax = Math.max(cornerMax, forestAt(cx, cy));
    }
    expect(cornerMax).toBeLessThan(0.65);
    expect(forestAt(75.5, 44.0)).toBeGreaterThan(0.35);

    canyonMaps.biomeTex.dispose();
    canyonMaps.geoFieldTex.dispose();
    protoMaps.biomeTex.dispose();
    protoMaps.geoFieldTex.dispose();
  });

  it('builds nearest-filtered RedFormat ramp mask and 4x supersampled biome/geoField textures', () => {
    const ramps = new Uint8Array([0, 1, 0, 1]);
    const rampTex = createRampMaskTexture(ramps, 2, 2);
    expect(rampTex.format).toBe(THREE.RedFormat);
    expect(rampTex.magFilter).toBe(THREE.NearestFilter);
    expect(rampTex.minFilter).toBe(THREE.NearestFilter);
    expect(Array.from(rampTex.image.data as Uint8Array)).toEqual([0, 255, 0, 255]);
    rampTex.dispose();

    const maps = buildSupersampledBiomeMaps(
      map.grid.surfaces,
      map.grid.heights,
      map.grid.ramps,
      map.grid.width,
      map.grid.height,
      db,
    );
    expect(maps.superWidth).toBe(map.grid.width * 4);
    expect(maps.superHeight).toBe(map.grid.height * 4);
    expect(maps.biomeTex.image.width).toBe(map.grid.width * 4);
    expect(maps.biomeTex.image.height).toBe(map.grid.height * 4);
    expect((maps.geoFieldTex.image.data as Uint8Array).length).toBe(
      map.grid.width * 4 * (map.grid.height * 4) * 4,
    );

    const precomputed = buildSurfaceRgba(map.grid.surfaces, map.grid.width, map.grid.height, db);
    const reusedMaps = buildSupersampledBiomeMaps(
      map.grid.surfaces,
      map.grid.heights,
      map.grid.ramps,
      map.grid.width,
      map.grid.height,
      db,
      precomputed,
    );
    expect(reusedMaps.biomeTex.image.data).toEqual(maps.biomeTex.image.data);
    expect(reusedMaps.geoFieldTex.image.data).toEqual(maps.geoFieldTex.image.data);
    reusedMaps.biomeTex.dispose();
    reusedMaps.geoFieldTex.dispose();
    maps.biomeTex.dispose();
    maps.geoFieldTex.dispose();
  });
});
