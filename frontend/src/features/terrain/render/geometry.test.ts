import { describe, expect, it } from 'vitest';
import { buildOutskirtsGeometry, buildTerrainGeometry } from './geometry';

interface Vec {
  x: number;
  y: number;
  z: number;
}

function triNormal(positions: Float32Array, indices: Uint32Array, tri: number): Vec {
  const a = indices[tri * 3] ?? 0;
  const b = indices[tri * 3 + 1] ?? 0;
  const c = indices[tri * 3 + 2] ?? 0;
  const p = (v: number): Vec => ({
    x: positions[v * 3] ?? 0,
    y: positions[v * 3 + 1] ?? 0,
    z: positions[v * 3 + 2] ?? 0,
  });
  const pa = p(a);
  const pb = p(b);
  const pc = p(c);
  const e1 = { x: pb.x - pa.x, y: pb.y - pa.y, z: pb.z - pa.z };
  const e2 = { x: pc.x - pa.x, y: pc.y - pa.y, z: pc.z - pa.z };
  const n = {
    x: e1.y * e2.z - e1.z * e2.y,
    y: e1.z * e2.x - e1.x * e2.z,
    z: e1.x * e2.y - e1.y * e2.x,
  };
  const len = Math.hypot(n.x, n.y, n.z);
  return { x: n.x / len, y: n.y / len, z: n.z / len };
}

describe('terrain geometry winding', () => {
  it('top/ramp faces point up; cliff faces point horizontally at the lower neighbour', () => {
    // 5x5 map: plateau at (2,2) height 1, a ramp at (2,1) sloping up to it,
    // everything else flat height 0 — the plateau has a lower neighbour on
    // all four sides, so it emits one cliff face per direction.
    const width = 5;
    const height = 5;
    const heights = new Uint8Array(width * height);
    const ramps = new Uint8Array(width * height);
    heights[2 * width + 2] = 1;
    ramps[1 * width + 2] = 1;
    const geo = buildTerrainGeometry(width, height, heights, ramps);

    const triCount = geo.indices.length / 3;
    let upFaces = 0;
    const cliffDirs = new Map<string, number>();
    for (let t = 0; t < triCount; t++) {
      const n = triNormal(geo.positions, geo.indices, t);
      // No face may point downwards (back-face culling hides those).
      expect(n.y).toBeGreaterThanOrEqual(-1e-6);
      if (n.y > 0.01) {
        // Top or ramp quad: the normal has an upward component.
        upFaces += 1;
      } else {
        // Cliff quad: purely horizontal normal towards the lower neighbour.
        const key = `${Math.round(n.x)},${Math.round(n.z)}`;
        cliffDirs.set(key, (cliffDirs.get(key) ?? 0) + 1);
      }
    }

    // One top quad (two triangles) per cell.
    expect(upFaces).toBe(width * height * 2);
    // Four cliff quads around the plateau plus 1 lateral sealing triangle on
    // each exposed side (east +X, west -X) of the ramp at (2,1).
    expect(cliffDirs.get('1,0')).toBe(3);
    expect(cliffDirs.get('-1,0')).toBe(3);
    expect(cliffDirs.get('0,1')).toBe(2);
    expect(cliffDirs.get('0,-1')).toBe(2);
    expect(cliffDirs.size).toBe(4);
  });

  it('seals lateral height steps on ramp cells with non-degenerate outward triangles', () => {
    // 4x3 grid: east-facing ramp at (1,1) sloping up toward plateau (2,1);
    // north (1,0), south (1,2) and plateau's east neighbour (3,1) sit at height 0.
    const width = 4;
    const height = 3;
    const heights = new Uint8Array(width * height);
    const ramps = new Uint8Array(width * height);
    heights[1 * width + 2] = 1;
    ramps[1 * width + 1] = 1;
    const geo = buildTerrainGeometry(width, height, heights, ramps);

    const triCount = geo.indices.length / 3;
    const sideDirs = new Map<string, number>();
    for (let t = 0; t < triCount; t++) {
      const n = triNormal(geo.positions, geo.indices, t);
      expect(Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z)).toBe(true);
      expect(n.y).toBeGreaterThanOrEqual(-1e-6);
      if (n.y <= 0.01) {
        const key = `${Math.round(n.x)},${Math.round(n.z)}`;
        sideDirs.set(key, (sideDirs.get(key) ?? 0) + 1);
      }
    }
    // Plateau (2,1) emits 4 cliff quads (2 tris per cardinal side) = 2 each;
    // Ramp (1,1) adds 1 lateral sealing triangle on N (0,-1) and 1 on S (0,1).
    expect(sideDirs.get('1,0')).toBe(2);
    expect(sideDirs.get('-1,0')).toBe(2);
    expect(sideDirs.get('0,-1')).toBe(3);
    expect(sideDirs.get('0,1')).toBe(3);
  });

  it('ramp quads on every slope direction keep an upward normal', () => {
    // 4 ramps around a height-1 plateau column, each sloping towards it.
    const width = 5;
    const height = 5;
    const heights = new Uint8Array(width * height);
    const ramps = new Uint8Array(width * height);
    heights[2 * width + 2] = 1;
    for (const [rx, ry] of [
      [3, 2],
      [1, 2],
      [2, 3],
      [2, 1],
    ]) {
      ramps[(ry ?? 0) * width + (rx ?? 0)] = 1;
    }
    const geo = buildTerrainGeometry(width, height, heights, ramps);
    for (let t = 0; t < geo.indices.length / 3; t++) {
      expect(triNormal(geo.positions, geo.indices, t).y).toBeGreaterThanOrEqual(-1e-6);
    }
  });
});

describe('terrain buffer sizing & outskirts geometry', () => {
  it('builds a checkerboard 1/0 cliff map without buffer truncation', () => {
    const width = 8;
    const height = 8;
    const heights = new Uint8Array(width * height);
    const ramps = new Uint8Array(width * height);
    let expectedQuads = width * height;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if ((x + y) % 2 === 0) {
          heights[y * width + x] = 1;
        }
      }
    }
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if ((heights[y * width + x] ?? 0) === 1) {
          if (x > 0) expectedQuads += 1;
          if (x + 1 < width) expectedQuads += 1;
          if (y > 0) expectedQuads += 1;
          if (y + 1 < height) expectedQuads += 1;
        }
      }
    }
    // Exceeds the old 2 * width * height cap.
    expect(expectedQuads).toBeGreaterThan(width * height * 2);

    const geo = buildTerrainGeometry(width, height, heights, ramps);
    expect(geo.indices.length).toBe(expectedQuads * 6);
    expect(geo.positions.length).toBe(expectedQuads * 4 * 3);
  });

  it('builds outskirts skirt excluding interior cells and returning empty when skirtCells <= 0', () => {
    const width = 4;
    const height = 4;
    const heights = new Uint8Array(width * height);
    const ramps = new Uint8Array(width * height);

    const empty = buildOutskirtsGeometry(width, height, heights, ramps, 0);
    expect(empty.positions.length).toBe(0);
    expect(empty.indices.length).toBe(0);

    const skirtCells = 2;
    const skirt = buildOutskirtsGeometry(width, height, heights, ramps, skirtCells);
    // Total grid (4 + 4) * (4 + 4) = 64 quads minus inner (4 - 2) * (4 - 2) = 4 quads.
    const expectedQuads =
      (width + skirtCells * 2) * (height + skirtCells * 2) - (width - 2) * (height - 2);
    expect(skirt.indices.length).toBe(expectedQuads * 6);
    expect(skirt.positions.length % 3).toBe(0);
  });

  it('extends progressive 340m outskirts skirt to horizon ridges with compact quad budget and no sink', () => {
    const width = 80;
    const height = 80;
    const heights = new Uint8Array(width * height);
    const ramps = new Uint8Array(width * height);

    const skirt = buildOutskirtsGeometry(width, height, heights, ramps, 340);
    const quadCount = skirt.indices.length / 6;
    expect(quadCount).toBeGreaterThan(1000);
    expect(quadCount).toBeLessThan(30_000);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let rimMinY = Infinity;
    for (let i = 0; i < skirt.positions.length; i += 3) {
      const px = skirt.positions[i] ?? 0;
      const py = skirt.positions[i + 1] ?? 0;
      const pz = skirt.positions[i + 2] ?? 0;
      minX = Math.min(minX, px);
      maxX = Math.max(maxX, px);
      minY = Math.min(minY, py);
      maxY = Math.max(maxY, py);
      if (px === -340 || px === width + 340 || pz === -340 || pz === height + 340) {
        rimMinY = Math.min(rimMinY, py);
      }
    }
    expect(minX).toBe(-340);
    expect(maxX).toBe(width + 340);
    expect(minY).toBeGreaterThan(-1.2);
    expect(rimMinY).toBeGreaterThan(0.5);
    expect(maxY).toBeGreaterThan(2);
  });
});

describe('recessed water basin geometry', () => {
  it('recesses interior water vertices by -0.16, slopes shoreline banks, and never sinks dry or ramp cells', () => {
    // 6x5 grid:
    // - 3x3 water pool at x=1..3, y=1..3 (shallow at x=1, deep at x=2..3)
    // - height 1 plateau at (4,2) with east-facing ramp at (3,2) marked water in mask to verify ramp protection
    const width = 6;
    const height = 5;
    const heights = new Uint8Array(width * height);
    const ramps = new Uint8Array(width * height);
    const waterMask = new Float32Array(width * height);

    for (let y = 1; y <= 3; y++) {
      for (let x = 1; x <= 3; x++) {
        waterMask[y * width + x] = x === 1 ? 136 / 255 : 1;
      }
    }
    // Place a plateau & ramp adjacent to water: (4,2) height 1, (3,2) ramp.
    heights[2 * width + 4] = 1;
    ramps[2 * width + 3] = 1;

    const geo = buildTerrainGeometry(width, height, heights, ramps, waterMask);

    // Every triangle must still have upward/horizontal normal (never inverted).
    for (let t = 0; t < geo.indices.length / 3; t++) {
      expect(triNormal(geo.positions, geo.indices, t).y).toBeGreaterThanOrEqual(-1e-6);
    }

    // Inspect vertex Y values grouped by (x, z)
    const minYAt = (vx: number, vz: number): number => {
      let minY = Infinity;
      for (let i = 0; i < geo.positions.length; i += 3) {
        if (
          Math.abs((geo.positions[i] ?? 0) - vx) < 1e-5 &&
          Math.abs((geo.positions[i + 2] ?? 0) - vz) < 1e-5
        ) {
          minY = Math.min(minY, geo.positions[i + 1] ?? 0);
        }
      }
      return minY;
    };

    // Vertex (2, 2) touches (1,1), (2,1), (1,2), (2,2) — all water and non-ramp -> recessed -0.16!
    expect(minYAt(2, 2)).toBeCloseTo(-0.16, 5);
    // Vertex (2, 3) touches (1,2), (2,2), (1,3), (2,3) — all water and non-ramp -> recessed -0.16!
    expect(minYAt(2, 3)).toBeCloseTo(-0.16, 5);
    // Vertex (3, 2) touches ramp cell (3,2) -> MUST NOT sink!
    expect(minYAt(3, 2)).toBeCloseTo(0, 5);
    // Vertex (3, 3) touches ramp cell (3,2) -> MUST NOT sink!
    expect(minYAt(3, 3)).toBeCloseTo(0, 5);
    // Vertex (1, 1) touches dry land (0,0), (1,0), (0,1) -> MUST NOT sink!
    expect(minYAt(1, 1)).toBeCloseTo(0, 5);
    // Cell (1, 1) is a shoreline water cell: NW=(1,1) at 0, SE=(2,2) at -0.16 -> sloped bank!
    const cell11Start = (1 * width + 1) * 4 * 3;
    const ys = [
      geo.positions[cell11Start + 1] ?? 0,
      geo.positions[cell11Start + 4] ?? 0,
      geo.positions[cell11Start + 7] ?? 0,
      geo.positions[cell11Start + 10] ?? 0,
    ];
    expect(Math.max(...ys)).toBeCloseTo(0, 5);
    expect(Math.min(...ys)).toBeCloseTo(-0.16, 5);
  });

  it('skips recessing border-band water vertices on maps larger than 4x4 while recessing interior and 4x4 water', () => {
    const minYAt = (positions: Float32Array, vx: number, vz: number): number => {
      let minY = Infinity;
      for (let i = 0; i < positions.length; i += 3) {
        if (
          Math.abs((positions[i] ?? 0) - vx) < 1e-5 &&
          Math.abs((positions[i + 2] ?? 0) - vz) < 1e-5
        ) {
          minY = Math.min(minY, positions[i + 1] ?? 0);
        }
      }
      return minY;
    };

    // 6x6 map filled entirely with water: vertices within 1 cell of any outer edge
    // stay at y = 0 so perimeter water meets outskirts cleanly without a bevel glint.
    const w6 = 6;
    const h6 = 6;
    const geo6 = buildTerrainGeometry(
      w6,
      h6,
      new Uint8Array(w6 * h6),
      new Uint8Array(w6 * h6),
      new Float32Array(w6 * h6).fill(1),
    );
    expect(minYAt(geo6.positions, 1, 1)).toBeCloseTo(0, 5);
    expect(minYAt(geo6.positions, 2, 1)).toBeCloseTo(0, 5);
    expect(minYAt(geo6.positions, 1, 2)).toBeCloseTo(0, 5);
    expect(minYAt(geo6.positions, 5, 2)).toBeCloseTo(0, 5);
    expect(minYAt(geo6.positions, 2, 5)).toBeCloseTo(0, 5);
    expect(minYAt(geo6.positions, 2, 2)).toBeCloseTo(-0.16, 5);
    expect(minYAt(geo6.positions, 4, 4)).toBeCloseTo(-0.16, 5);

    // 4x4 map filled with water: border-band skip does not apply, so (1,1) recesses.
    const w4 = 4;
    const h4 = 4;
    const geo4 = buildTerrainGeometry(
      w4,
      h4,
      new Uint8Array(w4 * h4),
      new Uint8Array(w4 * h4),
      new Float32Array(w4 * h4).fill(1),
    );
    expect(minYAt(geo4.positions, 1, 1)).toBeCloseTo(-0.16, 5);
    expect(minYAt(geo4.positions, 2, 2)).toBeCloseTo(-0.16, 5);
  });
});
