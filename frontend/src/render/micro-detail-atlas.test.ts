import * as THREE from 'three';
import { normalWorld, positionWorld } from 'three/tsl';
import { texture } from 'three/tsl';
import { describe, expect, it } from 'vitest';
import {
  getIndustrialMicroDetailTexture,
  getTerrainMicroDetailTexture,
  MICRO_DETAIL_SIZE,
  sampleTriplanarMicroDetail,
} from './micro-detail-atlas';

function assertValidAtlasTexture(tex: THREE.DataTexture): void {
  expect(tex).toBeInstanceOf(THREE.DataTexture);
  expect(tex.image.width).toBe(MICRO_DETAIL_SIZE);
  expect(tex.image.height).toBe(MICRO_DETAIL_SIZE);
  expect(tex.colorSpace).toBe(THREE.NoColorSpace);
  expect(tex.wrapS).toBe(THREE.RepeatWrapping);
  expect(tex.wrapT).toBe(THREE.RepeatWrapping);
  expect(tex.magFilter).toBe(THREE.LinearFilter);
  expect(tex.minFilter).toBe(THREE.LinearMipmapLinearFilter);
  expect(tex.generateMipmaps).toBe(true);
  expect(tex.anisotropy).toBe(4);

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

  it('builds a valid triplanar TSL micro-detail node bundle', () => {
    const texNode = texture(getIndustrialMicroDetailTexture());
    const sample = sampleTriplanarMicroDetail(texNode, positionWorld, normalWorld, 2.5);
    expect(sample.normalOffset).toBeDefined();
    expect(sample.roughnessDelta).toBeDefined();
    expect(sample.strata).toBeDefined();
  });
});
