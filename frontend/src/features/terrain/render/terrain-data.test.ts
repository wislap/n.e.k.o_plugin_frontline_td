import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createTerrainCache, prepareTerrainData, terrainBuffers } from './terrain-data';

function flat(width = 16, height = 16) {
  return {
    width,
    height,
    heights: new Uint8Array(width * height),
    ramps: new Uint8Array(width * height),
    surfaceRgba: new Uint8Array(width * height * 4),
    skirtCells: 0,
    sunDir: [-0.58, 0.54, -0.44] as const,
  };
}

function testCache(bytes: number) {
  const cache = createTerrainCache(bytes, (inputs) => Promise.resolve(prepareTerrainData(inputs)));
  const signal = new AbortController().signal;
  return {
    prepare: (inputs: Parameters<typeof prepareTerrainData>[0]) => cache.prepare(inputs, signal),
    get retainedBytes() {
      return cache.retainedBytes;
    },
  };
}

describe('terrain preparation across deployments', () => {
  it('reuses newly allocated snapshot layers by value without retaining mutable keys', async () => {
    const cache = testCache(1024 * 1024);
    const input = flat();
    const original = await cache.prepare(input);
    const bytes = cache.retainedBytes;
    expect(bytes).toBeGreaterThan(0);
    expect(original.outskirts).toBeNull();
    expect(original.water).toBeNull();
    expect(await cache.prepare(flat())).toBe(original);
    expect(cache.retainedBytes).toBe(bytes);

    input.heights[0] = 1;
    const plateau = await cache.prepare(input);
    expect(plateau).not.toBe(original);
    expect(plateau.ground.positions).not.toEqual(original.ground.positions);
    input.ramps[1] = 1;
    expect(await cache.prepare(input)).not.toBe(plateau);
    input.surfaceRgba[4 * 80 + 1] = 255;
    expect((await cache.prepare(input)).water).not.toBeNull();
    expect(await cache.prepare(flat())).toBe(original);
    expect(await cache.prepare(flat(16, 32))).not.toBe(await cache.prepare(flat(32, 16)));
  });

  it('tracks exact border data, skirt extent and lighting for baked outskirts', async () => {
    const cache = testCache(16 * 1024 * 1024);
    const input = { ...flat(), skirtCells: 120 };
    const first = await cache.prepare(input);
    expect(first.outskirts).not.toBeNull();
    const changed = { ...input, surfaceRgba: input.surfaceRgba.slice() };
    // Border forest placement was absent from the sampled perimeter key.
    for (let x = 2; x < 12; x++) changed.surfaceRgba[x * 4 + 3] = 255;
    const forest = await cache.prepare(changed);
    expect(forest).not.toBe(first);
    expect(forest.outskirts?.fields.biomeBytes).not.toEqual(first.outskirts?.fields.biomeBytes);
    expect(await cache.prepare({ ...input, skirtCells: 80 })).not.toBe(first);
    expect(await cache.prepare({ ...input, sunDir: [0.58, 0.54, -0.44] })).not.toBe(first);
    expect(await cache.prepare({ ...flat(), skirtCells: 120 })).toBe(first);
  });

  it('evicts by retained bytes and recency without invalidating active arrays', async () => {
    const a = flat();
    const b = flat();
    const c = flat();
    b.surfaceRgba[0] = 255;
    c.surfaceRgba[2] = 255;
    const probe = testCache(1024 * 1024);
    const { fields, ground } = await probe.prepare(a);
    const bytes =
      a.heights.byteLength +
      a.ramps.byteLength +
      a.surfaceRgba.byteLength +
      fields.biome.data.byteLength +
      fields.geo.data.byteLength +
      fields.macro.data.byteLength +
      ground.positions.buffer.byteLength +
      ground.indices.buffer.byteLength +
      ground.normals.buffer.byteLength;
    expect(probe.retainedBytes).toBe(bytes);
    const cache = testCache(bytes * 2);
    const original = await cache.prepare(a);
    const evicted = await cache.prepare(b);
    const indices = evicted.ground.indices.slice();
    expect(await cache.prepare(a)).toBe(original);
    await cache.prepare(c);
    expect(cache.retainedBytes).toBe(2 * bytes);
    expect(await cache.prepare(a)).toBe(original);
    expect(await cache.prepare(b)).not.toBe(evicted);
    expect(evicted.ground.indices).toEqual(indices);
    const oversized = flat(48, 48);
    const current = await cache.prepare(b);
    expect(await cache.prepare(oversized)).not.toBe(await cache.prepare(oversized));
    expect(await cache.prepare(b)).toBe(current);
    expect(cache.retainedBytes).toBe(2 * bytes);
  });

  it('transfers the full result without detaching any input or retaining worker copies', () => {
    const input = { ...flat(), skirtCells: 80 };
    input.surfaceRgba[1] = 255;
    input.heights[102] = 2;
    const data = prepareTerrainData(input);
    const buffers = terrainBuffers(data);
    expect(buffers).toHaveLength(14);
    const copy = structuredClone(data, { transfer: buffers });
    expect(buffers.every((b) => b.byteLength === 0)).toBe(true);
    expect(terrainBuffers(copy).every((b) => b.byteLength > 0)).toBe(true);
    for (const mesh of [copy.ground, copy.water, copy.outskirts?.geometry]) {
      if (!mesh) throw new Error('expected ground, water and outskirts');
      const reference = new THREE.BufferGeometry();
      reference.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
      reference.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      reference.computeVertexNormals();
      expect(mesh.normals.length).toBe(mesh.positions.length);
      const expected = reference.getAttribute('normal').array;
      expect(mesh.normals.every((value, index) => value === expected[index])).toBe(true);
      reference.dispose();
    }
    expect(input.surfaceRgba[1]).toBe(255);
    expect(input.heights.length).toBe(256);
  });

  it('discards cancelled results even when baking finished before the abort', async () => {
    const cache = createTerrainCache(1024 * 1024, (inputs) =>
      Promise.resolve(prepareTerrainData(inputs)),
    );
    const controller = new AbortController();
    const pending = cache.prepare(flat(), controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(cache.retainedBytes).toBe(0);
  });
});
