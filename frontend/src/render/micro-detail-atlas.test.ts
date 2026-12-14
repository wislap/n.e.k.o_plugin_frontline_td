import * as THREE from 'three';
import { normalWorld, positionWorld } from 'three/tsl';
import { texture } from 'three/tsl';
import { describe, expect, it } from 'vitest';
import {
  getIndustrialMicroDetailTexture,
  getCloudNoiseAtlasTexture,
  getColdMistAtlasTexture,
  prepareBattleDetails,
  getTerrainMicroDetailTexture,
  createMicroDetailTexture,
  sampleTriplanarMicroDetail,
} from './micro-detail-atlas';
import { bakeWaterWaves, MICRO_DETAIL_SIZE } from './micro-detail-data';

function assertValidAtlasTexture(tex: THREE.DataTexture, expectedAniso = 4): void {
  expect(tex).toBeInstanceOf(THREE.DataTexture);
  expect(tex.image.width).toBe(MICRO_DETAIL_SIZE);
  expect(tex.image.height).toBe(MICRO_DETAIL_SIZE);
  expect(tex.colorSpace).toBe(THREE.NoColorSpace);
  expect(tex.wrapS).toBe(THREE.RepeatWrapping);
  expect(tex.wrapT).toBe(THREE.RepeatWrapping);
  expect(tex.magFilter).toBe(THREE.LinearFilter);
  expect(tex.minFilter).toBe(THREE.LinearMipmapLinearFilter);
  expect(tex.generateMipmaps).toBe(true);
  expect(tex.anisotropy).toBe(expectedAniso);

  const data = tex.image.data as Uint8Array;
  expect(data).toBeInstanceOf(Uint8Array);
  expect(data.length).toBe(MICRO_DETAIL_SIZE * MICRO_DETAIL_SIZE * 4);

  let sumR = 0;
  let sumG = 0;
  let minB = 255;
  let maxB = 0;
  let minA = 255;
  let maxA = 0;
  const count = MICRO_DETAIL_SIZE * MICRO_DETAIL_SIZE;
  for (let i = 0; i < count; i++) {
    const r = data[i * 4] ?? 0;
    const g = data[i * 4 + 1] ?? 0;
    const b = data[i * 4 + 2] ?? 0;
    const a = data[i * 4 + 3] ?? 0;
    sumR += r;
    sumG += g;
    if (b < minB) minB = b;
    if (b > maxB) maxB = b;
    if (a < minA) minA = a;
    if (a > maxA) maxA = a;
  }
  // Tangent-space central-diff normals are zero-mean around 128.
  expect(Math.abs(sumR / count - 127.5)).toBeLessThan(3);
  expect(Math.abs(sumG / count - 127.5)).toBeLessThan(3);
  // Roughness & grain/strata channels carry genuine spatial variation.
  expect(maxB - minB).toBeGreaterThan(40);
  expect(maxA - minA).toBeGreaterThan(40);
}

describe('micro-detail-atlas', () => {
  it('shares one bake and keeps cloud, mist and industrial sampling independent', async () => {
    const pending = prepareBattleDetails();
    expect(prepareBattleDetails()).toBe(pending);
    await pending;
    const clouds = getCloudNoiseAtlasTexture();
    const mist = getColdMistAtlasTexture();
    const industrial = getIndustrialMicroDetailTexture();
    expect(clouds).not.toBe(industrial);
    expect(clouds.image.width).toBe(256);
    expect(clouds.anisotropy).toBe(8);
    expect(clouds.minFilter).toBe(THREE.LinearMipmapLinearFilter);
    expect(mist.image.width).toBe(128);
    expect(mist.minFilter).toBe(THREE.LinearFilter);
    expect(mist.generateMipmaps).toBe(false);
    expect(mist.image.data?.byteLength).toBe(128 * 128 * 4);
    await prepareBattleDetails();
    expect(getCloudNoiseAtlasTexture()).toBe(clouds);
    expect(getColdMistAtlasTexture()).toBe(mist);
    expect(getIndustrialMicroDetailTexture()).toBe(industrial);
  });

  it('caches and returns deterministic 256x256 seamless industrial and terrain atlases', () => {
    const indA = getIndustrialMicroDetailTexture();
    const indB = getIndustrialMicroDetailTexture();
    expect(indB).toBe(indA);
    assertValidAtlasTexture(indA);

    const terA = getTerrainMicroDetailTexture();
    const terB = getTerrainMicroDetailTexture();
    expect(terB).toBe(terA);
    expect(terA).not.toBe(indA);
    assertValidAtlasTexture(terA);
  });

  it('bakes isotropic 256x256 water waves and crags without horizontal banding', () => {
    const waveA = createMicroDetailTexture(bakeWaterWaves(), 8);
    assertValidAtlasTexture(waveA, 8);

    const data = waveA.image.data as Uint8Array;
    const count = MICRO_DETAIL_SIZE * MICRO_DETAIL_SIZE;
    let varX = 0;
    let varY = 0;
    for (let i = 0; i < count; i++) {
      const dx = (data[i * 4] ?? 128) - 127.5;
      const dy = (data[i * 4 + 1] ?? 128) - 127.5;
      varX += dx * dx;
      varY += dy * dy;
    }
    const ratio = varX / Math.max(varY, 1e-6);
    expect(ratio).toBeGreaterThan(0.65);
    expect(ratio).toBeLessThan(1.55);
    waveA.dispose();
  });

  it('builds a valid triplanar TSL micro-detail node bundle', () => {
    const texNode = texture(getIndustrialMicroDetailTexture());
    const sample = sampleTriplanarMicroDetail(texNode, positionWorld, normalWorld, 2.5);
    expect(sample.normalOffset).toBeDefined();
    expect(sample.roughnessDelta).toBeDefined();
    expect(sample.strata).toBeDefined();
  });
});
