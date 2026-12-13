import { describe, expect, it } from 'vitest';
import { createTerrainCache } from './terrain-data';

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

describe('terrain preparation across deployments', () => {
  it('reuses newly allocated snapshot layers by value without retaining mutable keys', () => {
    const cache = createTerrainCache(1024 * 1024);
    const input = flat();
    const original = cache.prepare(input);
    const bytes = cache.retainedBytes;
    expect(bytes).toBeGreaterThan(0);
    expect(original.outskirts).toBeNull();
    expect(original.water).toBeNull();
    expect(cache.prepare(flat())).toBe(original);
    expect(cache.retainedBytes).toBe(bytes);

    input.heights[0] = 1;
    const plateau = cache.prepare(input);
    expect(plateau).not.toBe(original);
    expect(plateau.ground.positions).not.toEqual(original.ground.positions);
    input.ramps[1] = 1;
    expect(cache.prepare(input)).not.toBe(plateau);
    input.surfaceRgba[4 * 80 + 1] = 255;
    expect(cache.prepare(input).water).not.toBeNull();
    expect(cache.prepare(flat())).toBe(original);
    expect(cache.prepare(flat(16, 32))).not.toBe(cache.prepare(flat(32, 16)));
  });

  it('tracks exact border data, skirt extent and lighting for baked outskirts', () => {
    const cache = createTerrainCache(16 * 1024 * 1024);
    const input = { ...flat(), skirtCells: 120 };
    const first = cache.prepare(input);
    expect(first.outskirts).not.toBeNull();
    const changed = { ...input, surfaceRgba: input.surfaceRgba.slice() };
    // Border forest placement was absent from the sampled perimeter key.
    for (let x = 2; x < 12; x++) changed.surfaceRgba[x * 4 + 3] = 255;
    const forest = cache.prepare(changed);
    expect(forest).not.toBe(first);
    expect(forest.outskirts?.fields.biomeBytes).not.toEqual(first.outskirts?.fields.biomeBytes);
    expect(cache.prepare({ ...input, skirtCells: 80 })).not.toBe(first);
    expect(cache.prepare({ ...input, sunDir: [0.58, 0.54, -0.44] })).not.toBe(first);
    expect(cache.prepare({ ...flat(), skirtCells: 120 })).toBe(first);
  });

  it('evicts by retained bytes and recency without invalidating active arrays', () => {
    const a = flat();
    const b = flat();
    const c = flat();
    b.surfaceRgba[0] = 255;
    c.surfaceRgba[2] = 255;
    const probe = createTerrainCache(1024 * 1024);
    const { fields, ground } = probe.prepare(a);
    const bytes =
      a.heights.byteLength +
      a.ramps.byteLength +
      a.surfaceRgba.byteLength +
      fields.biome.data.byteLength +
      fields.geo.data.byteLength +
      fields.macro.data.byteLength +
      ground.positions.buffer.byteLength +
      ground.indices.buffer.byteLength;
    expect(probe.retainedBytes).toBe(bytes);
    const cache = createTerrainCache(bytes * 2);
    const original = cache.prepare(a);
    const evicted = cache.prepare(b);
    const indices = evicted.ground.indices.slice();
    expect(cache.prepare(a)).toBe(original);
    cache.prepare(c);
    expect(cache.retainedBytes).toBe(2 * bytes);
    expect(cache.prepare(a)).toBe(original);
    expect(cache.prepare(b)).not.toBe(evicted);
    expect(evicted.ground.indices).toEqual(indices);
    const oversized = flat(48, 48);
    const current = cache.prepare(b);
    expect(cache.prepare(oversized)).not.toBe(cache.prepare(oversized));
    expect(cache.prepare(b)).toBe(current);
    expect(cache.retainedBytes).toBe(2 * bytes);
  });
});
