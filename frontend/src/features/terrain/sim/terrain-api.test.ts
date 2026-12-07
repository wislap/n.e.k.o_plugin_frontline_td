import { describe, expect, it } from 'vitest';
import { contentId } from '../../../core/index';
import type { ResolvedSurface } from '../../../content/load';
import { loadContent } from '../../../content/load';
import type { TerrainGrid } from '../content';
import { createTerrainApi } from './terrain-api';

const CLS = 0;

const SURFACES: ResolvedSurface[] = [
  { id: contentId('a:g'), index: 0, costs: [10], speedBp: 10000, color: '#000000' },
  { id: contentId('a:x'), index: 1, costs: [-1], speedBp: 10000, color: '#000000' },
  { id: contentId('a:m'), index: 2, costs: [25], speedBp: 5000, color: '#111111' },
];

function makeGrid(
  heights: number[],
  ramps: number[],
  surfaceIds: number[],
  w: number,
): TerrainGrid {
  return {
    width: w,
    height: heights.length / w,
    heights: Uint8Array.from(heights),
    surfaces: Uint16Array.from(surfaceIds),
    ramps: Uint8Array.from(ramps),
  };
}

// 3x1 strip: flat ground
const flat = createTerrainApi(makeGrid([0, 0, 0], [0, 0, 0], [0, 0, 0], 3), SURFACES);

describe('TerrainApi edge rule', () => {
  it('allows a flat orthogonal step with cost of the target cell', () => {
    expect(flat.stepCost(0, 0, 1, 0, CLS)).toBe(10);
  });

  it('rejects a cliff of |dh|>1', () => {
    const api = createTerrainApi(makeGrid([0, 2, 0], [0, 0, 0], [0, 0, 0], 3), SURFACES);
    expect(api.stepCost(0, 0, 1, 0, CLS)).toBe(-1);
  });

  it('rejects a 1-high step unless the lower cell is a ramp', () => {
    const noRamp = createTerrainApi(makeGrid([0, 1, 0], [0, 0, 0], [0, 0, 0], 3), SURFACES);
    expect(noRamp.stepCost(0, 0, 1, 0, CLS)).toBe(-1);
    // Lower cell (x=0, h=0) is a ramp: climbing up allowed.
    const rampLow = createTerrainApi(makeGrid([0, 1, 0], [1, 0, 0], [0, 0, 0], 3), SURFACES);
    expect(rampLow.stepCost(0, 0, 1, 0, CLS)).toBe(10);
    expect(rampLow.stepCost(1, 0, 0, 0, CLS)).toBe(10); // down over same ramp
    // Ramp on the HIGH cell does not help.
    const rampHigh = createTerrainApi(makeGrid([0, 1, 0], [0, 1, 0], [0, 0, 0], 3), SURFACES);
    expect(rampHigh.stepCost(0, 0, 1, 0, CLS)).toBe(-1);
  });

  it('forbids diagonal corner cutting', () => {
    // 2x2: (0,0)->(1,1) diagonal; orthogonal legs (1,0) and (0,1) are rock.
    const api = createTerrainApi(makeGrid([0, 0, 0, 0], [0, 0, 0, 0], [0, 1, 1, 0], 2), SURFACES);
    expect(api.stepCost(0, 0, 1, 1, CLS)).toBe(-1);
  });

  it('charges floorDiv(cost*14,10) for diagonal steps', () => {
    const api = createTerrainApi(makeGrid([0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], 2), SURFACES);
    expect(api.stepCost(0, 0, 1, 1, CLS)).toBe(14);
  });

  it('rejects steps onto impassable surfaces', () => {
    const api = createTerrainApi(makeGrid([0, 0], [0, 0], [0, 1], 2), SURFACES);
    expect(api.stepCost(0, 0, 1, 0, CLS)).toBe(-1);
    expect(api.passable(1, 0, CLS)).toBe(false);
  });
});

describe('proto_01', () => {
  it('decodes and both enemy points are reachable for ground', () => {
    const db = loadContent();
    const map = db.maps.byId('frontline_td:proto_01');
    expect(map).toBeDefined();
    if (map === undefined) {
      return;
    }
    const groundCls = db.movementClasses.byId('frontline_td:ground')?.index;
    expect(groundCls).toBeDefined();
    if (groundCls === undefined) {
      return;
    }
    const api = createTerrainApi(map.grid, db.surfaces.list, db.movementClasses.list);
    const start = map.points['player_start'];
    expect(start).toBeDefined();
    if (start === undefined) {
      return;
    }
    // BFS over the terrain api using the real ground movement class.
    const w = map.grid.width;
    const seen = new Set<number>([start.y * w + start.x]);
    const queue = [start];
    const DIRS = [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
      [1, -1],
      [1, 1],
      [-1, 1],
      [-1, -1],
    ] as const;
    while (queue.length > 0) {
      const cur = queue.pop();
      if (cur === undefined) {
        break;
      }
      for (const [dx, dy] of DIRS) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        const key = ny * w + nx;
        if (seen.has(key) || api.stepCost(cur.x, cur.y, nx, ny, groundCls) < 0) {
          continue;
        }
        seen.add(key);
        queue.push({ x: nx, y: ny });
      }
    }
    // Sanity check: ground class must actually block impassable cells on proto_01.
    let impassableCount = 0;
    for (let y = 0; y < map.grid.height; y++) {
      for (let x = 0; x < w; x++) {
        if (!api.passable(x, y, groundCls)) {
          impassableCount += 1;
          expect(seen.has(y * w + x)).toBe(false);
        }
      }
    }
    expect(impassableCount).toBeGreaterThan(0);
    for (const name of ['enemy_north', 'enemy_east']) {
      const p = map.points[name];
      expect(p, `point ${name}`).toBeDefined();
      if (p !== undefined) {
        expect(seen.has(p.y * w + p.x), `${name} reachable`).toBe(true);
      }
    }
  });
});

describe('TerrainApi diagonal symmetry & bounds safety', () => {
  it('keeps diagonal stepCost symmetric across ramp/cliff quads (checks all 4 orthogonal legs)', () => {
    // 2x2 quad: (0,0) is a ramp at h=0, (1,0) and (0,1) are flat h=0 (not ramps),
    // and (1,1) is an un-ramped cliff plateau at h=1.
    // Stepping (0,0)->(1,1) must be rejected because flanks (1,0)->(1,1) and (0,1)->(1,1)
    // are impassable cliffs, matching the reverse (1,1)->(0,0) = -1.
    const api = createTerrainApi(makeGrid([0, 0, 0, 1], [1, 0, 0, 0], [0, 0, 0, 0], 2), SURFACES);
    expect(api.stepCost(0, 0, 1, 1, CLS)).toBe(-1);
    expect(api.stepCost(1, 1, 0, 0, CLS)).toBe(-1);

    // When both flanks are ramps, all 4 orthogonal legs are passable so diagonal is symmetric.
    const ramped = createTerrainApi(
      makeGrid([0, 0, 0, 1], [1, 1, 1, 0], [0, 0, 0, 0], 2),
      SURFACES,
    );
    expect(ramped.stepCost(0, 0, 1, 1, CLS)).toBe(14);
    expect(ramped.stepCost(1, 1, 0, 0, CLS)).toBe(14);
  });

  it('guards heightAt, surfaceAt, depositAt, and speedBpAt against out-of-bounds X wrap', () => {
    const api = createTerrainApi(makeGrid([1, 2, 3, 4], [0, 0, 0, 0], [0, 2, 1, 0], 2), SURFACES);
    expect(api.heightAt(-1, 1)).toBe(0);
    expect(api.heightAt(2, 0)).toBe(0);
    expect(api.surfaceAt(-1, 1)).toBe(0);
    expect(api.depositAt(2, 0)).toBe(-1);
    expect(api.speedBpAt(-1, 1, CLS)).toBe(0);
    expect(api.speedBpAt(2, 0, CLS)).toBe(0);
  });
});
