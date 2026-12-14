import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { getTerrainPbrAtlas, TERRAIN_LAYER } from './terrain-pbr-atlas';

function layerStats(albedoData: Uint8Array, nrhData: Uint8Array, layerIndex: number, size: number) {
  const layerPixels = size * size;
  const offset = layerIndex * layerPixels * 4;
  let minAlpha = 255;
  let sumNx = 0;
  let sumNy = 0;
  let sumRough = 0;
  let minRough = 255;
  let maxRough = 0;
  let minHeight = 255;
  let maxHeight = 0;

  for (let i = 0; i < layerPixels; i++) {
    const idx = offset + i * 4;
    const alpha = albedoData[idx + 3] ?? 0;
    const nx = nrhData[idx] ?? 0;
    const ny = nrhData[idx + 1] ?? 0;
    const rough = nrhData[idx + 2] ?? 0;
    const height = nrhData[idx + 3] ?? 0;

    if (alpha < minAlpha) minAlpha = alpha;
    sumNx += nx;
    sumNy += ny;
    sumRough += rough;
    if (rough < minRough) minRough = rough;
    if (rough > maxRough) maxRough = rough;
    if (height < minHeight) minHeight = height;
    if (height > maxHeight) maxHeight = height;
  }

  return {
    minAlpha,
    meanNx: sumNx / layerPixels,
    meanNy: sumNy / layerPixels,
    meanRough: sumRough / layerPixels / 255,
    roughSpread: maxRough - minRough,
    heightSpread: maxHeight - minHeight,
  };
}

describe('terrain-pbr-atlas', () => {
  it('shares one in-flight bake between boot and battle and memoizes the 256x256x5 textures', async () => {
    const pending = getTerrainPbrAtlas();
    expect(pending).toBeInstanceOf(Promise);
    expect(getTerrainPbrAtlas()).toBe(pending);
    const first = await pending;
    const second = await getTerrainPbrAtlas();
    expect(second).toBe(first);
    expect(second.waveTexture).toBeInstanceOf(THREE.DataTexture);
    expect(second.waveTexture).toBe(first.waveTexture);
    expect(second.waveTexture.anisotropy).toBe(8);

    for (const tex of [first.albedoArray, first.nrhArray]) {
      expect(tex).toBeInstanceOf(THREE.DataArrayTexture);
      expect(tex.image.width).toBe(256);
      expect(tex.image.height).toBe(256);
      expect(tex.image.depth).toBe(5);
      expect(tex.wrapS).toBe(THREE.RepeatWrapping);
      expect(tex.wrapT).toBe(THREE.RepeatWrapping);
      expect(tex.magFilter).toBe(THREE.LinearFilter);
      expect(tex.minFilter).toBe(THREE.LinearMipmapLinearFilter);
      expect(tex.generateMipmaps).toBe(true);
      expect(tex.anisotropy).toBe(4);
    }

    expect(first.albedoArray.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(first.nrhArray.colorSpace).toBe(THREE.NoColorSpace);
  });

  it('authoring produces opaque albedo, centered normals, height relief, and wet cobble roughness separation', async () => {
    const { albedoArray, nrhArray } = await getTerrainPbrAtlas();
    const albedoData = albedoArray.image.data as Uint8Array;
    const nrhData = nrhArray.image.data as Uint8Array;
    expect(albedoData.length).toBe(256 * 256 * 5 * 4);
    expect(nrhData.length).toBe(256 * 256 * 5 * 4);

    const statsByLayer = new Map<number, ReturnType<typeof layerStats>>();
    for (const layerIdx of Object.values(TERRAIN_LAYER)) {
      const stats = layerStats(albedoData, nrhData, layerIdx, 256);
      statsByLayer.set(layerIdx, stats);
      expect(stats.minAlpha).toBe(255);
      expect(Math.abs(stats.meanNx - 127.5)).toBeLessThan(3);
      expect(Math.abs(stats.meanNy - 127.5)).toBeLessThan(3);
      expect(stats.roughSpread).toBeGreaterThan(20);
      expect(stats.heightSpread).toBeGreaterThan(60);
    }

    const cobble = statsByLayer.get(TERRAIN_LAYER.COBBLE);
    const grass = statsByLayer.get(TERRAIN_LAYER.GRASS);
    const dirt = statsByLayer.get(TERRAIN_LAYER.DIRT);
    expect(cobble).toBeDefined();
    expect(grass).toBeDefined();
    expect(dirt).toBeDefined();
    if (cobble !== undefined && grass !== undefined && dirt !== undefined) {
      expect(cobble.meanRough).toBeLessThan(grass.meanRough);
      expect(cobble.meanRough).toBeLessThan(dirt.meanRough);
    }
  });
});
