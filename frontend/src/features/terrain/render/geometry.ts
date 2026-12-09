// Pure merged-terrain geometry builder (M2 C2): per-cell top quads at the
// cell height, sloped quads on ramp cells towards the higher neighbour,
// and vertical cliff faces where a neighbour is lower. Produces
// position/index arrays; the component turns them into a three
// BufferGeometry.
import { cellCornerHeights, HEIGHT_STEP, RAMP_DIRS } from '../../../client/world';

export interface TerrainGeometryData {
  positions: Float32Array;
  indices: Uint32Array;
}

type Corner = readonly [number, number, number];
type QuadCorners = readonly [Corner, Corner, Corner, Corner];

interface QuadCursor {
  v: number;
  i: number;
}

function writeTri(
  positions: Float32Array,
  indices: Uint32Array,
  cursor: QuadCursor,
  a: Corner,
  b: Corner,
  c: Corner,
): void {
  const base = cursor.v / 3;
  positions[cursor.v] = a[0];
  positions[cursor.v + 1] = a[1];
  positions[cursor.v + 2] = a[2];
  positions[cursor.v + 3] = b[0];
  positions[cursor.v + 4] = b[1];
  positions[cursor.v + 5] = b[2];
  positions[cursor.v + 6] = c[0];
  positions[cursor.v + 7] = c[1];
  positions[cursor.v + 8] = c[2];
  cursor.v += 9;
  indices[cursor.i] = base;
  indices[cursor.i + 1] = base + 1;
  indices[cursor.i + 2] = base + 2;
  cursor.i += 3;
}

function writeQuad(
  positions: Float32Array,
  indices: Uint32Array,
  cursor: QuadCursor,
  corners: QuadCorners,
): void {
  const base = cursor.v / 3;
  for (let k = 0; k < 4; k++) {
    const corner = corners[k];
    if (corner === undefined) {
      continue;
    }
    positions[cursor.v] = corner[0];
    positions[cursor.v + 1] = corner[1];
    positions[cursor.v + 2] = corner[2];
    cursor.v += 3;
  }
  indices[cursor.i] = base;
  indices[cursor.i + 1] = base + 1;
  indices[cursor.i + 2] = base + 2;
  indices[cursor.i + 3] = base;
  indices[cursor.i + 4] = base + 2;
  indices[cursor.i + 5] = base + 3;
  cursor.i += 6;
}

const WATER_BASIN_RECESS = -0.16;

function computeWaterVertexOffsets(
  width: number,
  height: number,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  waterMask: ArrayLike<number> | undefined,
  recessDepth: number = WATER_BASIN_RECESS,
): Float32Array | null {
  if (waterMask === undefined || width <= 1 || height <= 1) {
    return null;
  }
  const vxCount = width + 1;
  const vyCount = height + 1;
  const offsets = new Float32Array(vxCount * vyCount);
  const isWater = (cx: number, cy: number): boolean => (waterMask[cy * width + cx] ?? 0) > 0.5;
  const isRamp = (cx: number, cy: number): boolean => (ramps[cy * width + cx] ?? 0) === 1;

  const skipBorderBand = width > 4 && height > 4;
  for (let vy = 1; vy < height; vy++) {
    for (let vx = 1; vx < width; vx++) {
      // On maps larger than 4x4, keep the outermost 1-cell border ring flat so
      // perimeter water meets outskirts smoothly without a steep sky-reflecting bevel.
      if (skipBorderBand && (vx <= 1 || vx >= width - 1 || vy <= 1 || vy >= height - 1)) {
        continue;
      }
      // Interior vertex shared by 4 cells: only recess when all 4 touching
      // cells are non-ramp water at the same height level so ramp geometry,
      // cliff seams, and buildable dry cells never sink.
      const c00 = (vy - 1) * width + (vx - 1);
      const c10 = (vy - 1) * width + vx;
      const c01 = vy * width + (vx - 1);
      const c11 = vy * width + vx;
      const h0 = heights[c00] ?? 0;
      if ((heights[c10] ?? 0) !== h0 || (heights[c01] ?? 0) !== h0 || (heights[c11] ?? 0) !== h0) {
        continue;
      }
      if (isRamp(vx - 1, vy - 1) || isRamp(vx, vy - 1) || isRamp(vx - 1, vy) || isRamp(vx, vy)) {
        continue;
      }
      const waterCount =
        (isWater(vx - 1, vy - 1) ? 1 : 0) +
        (isWater(vx, vy - 1) ? 1 : 0) +
        (isWater(vx - 1, vy) ? 1 : 0) +
        (isWater(vx, vy) ? 1 : 0);
      if (waterCount === 4) {
        offsets[vy * vxCount + vx] = recessDepth;
      }
    }
  }
  return offsets;
}

export function buildTerrainGeometry(
  width: number,
  height: number,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  waterMask?: ArrayLike<number>,
  waterRecessDepth: number = WATER_BASIN_RECESS,
): TerrainGeometryData {
  // Up to 1 top/ramp quad + 4 cliff quads per cell.
  const maxQuads = width * height * 5;
  const positions = new Float32Array(maxQuads * 4 * 3);
  const indices = new Uint32Array(maxQuads * 6);
  const cursor: QuadCursor = { v: 0, i: 0 };
  const waterOffsets = computeWaterVertexOffsets(
    width,
    height,
    heights,
    ramps,
    waterMask,
    waterRecessDepth,
  );
  const vStride = width + 1;
  const vertexOffset = (vx: number, vy: number): number =>
    waterOffsets === null ? 0 : (waterOffsets[vy * vStride + vx] ?? 0);

  const pushQuad = (corners: QuadCorners): void => {
    writeQuad(positions, indices, cursor, corners);
  };

  // Emit a quad or single non-degenerate outward triangle sealing a height gap along a cell edge.
  const pushSideWall = (aTop: Corner, bTop: Corner, bBot: Corner, aBot: Corner): void => {
    const aOpen = aTop[1] > aBot[1] + 1e-4;
    const bOpen = bTop[1] > bBot[1] + 1e-4;
    if (!aOpen && !bOpen) {
      return;
    }
    if (!aOpen) {
      writeTri(positions, indices, cursor, aTop, bTop, bBot);
      return;
    }
    if (!bOpen) {
      writeTri(positions, indices, cursor, aTop, bTop, aBot);
      return;
    }
    pushQuad([aTop, bTop, bBot, aBot]);
  };

  const heightAt = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= width || y >= height ? -1 : (heights[y * width + x] ?? 0);

  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      const idx = cy * width + cx;
      const hLevel = heights[idx] ?? 0;
      const h = hLevel * HEIGHT_STEP;
      const ch = cellCornerHeights(cx, cy, width, height, heights, ramps);

      if (ch.isRamp) {
        pushQuad([
          [cx, ch.nw, cy],
          [cx, ch.sw, cy + 1],
          [cx + 1, ch.se, cy + 1],
          [cx + 1, ch.ne, cy],
        ]);
        // Seal lateral height steps where an adjacent cell's shared edge sits below this ramp edge.
        if (cx + 1 < width) {
          const n = cellCornerHeights(cx + 1, cy, width, height, heights, ramps);
          pushSideWall(
            [cx + 1, ch.ne, cy],
            [cx + 1, ch.se, cy + 1],
            [cx + 1, Math.min(ch.se, n.sw), cy + 1],
            [cx + 1, Math.min(ch.ne, n.nw), cy],
          );
        }
        if (cx > 0) {
          const n = cellCornerHeights(cx - 1, cy, width, height, heights, ramps);
          pushSideWall(
            [cx, ch.sw, cy + 1],
            [cx, ch.nw, cy],
            [cx, Math.min(ch.nw, n.ne), cy],
            [cx, Math.min(ch.sw, n.se), cy + 1],
          );
        }
        if (cy + 1 < height) {
          const n = cellCornerHeights(cx, cy + 1, width, height, heights, ramps);
          pushSideWall(
            [cx + 1, ch.se, cy + 1],
            [cx, ch.sw, cy + 1],
            [cx, Math.min(ch.sw, n.nw), cy + 1],
            [cx + 1, Math.min(ch.se, n.ne), cy + 1],
          );
        }
        if (cy > 0) {
          const n = cellCornerHeights(cx, cy - 1, width, height, heights, ramps);
          pushSideWall(
            [cx, ch.nw, cy],
            [cx + 1, ch.ne, cy],
            [cx + 1, Math.min(ch.ne, n.se), cy],
            [cx, Math.min(ch.nw, n.sw), cy],
          );
        }
      } else {
        const yNW = h + vertexOffset(cx, cy);
        const ySW = h + vertexOffset(cx, cy + 1);
        const ySE = h + vertexOffset(cx + 1, cy + 1);
        const yNE = h + vertexOffset(cx + 1, cy);
        pushQuad([
          [cx, yNW, cy],
          [cx, ySW, cy + 1],
          [cx + 1, ySE, cy + 1],
          [cx + 1, yNE, cy],
        ]);
      }

      // Cliff faces towards each lower neighbour.
      for (const d of RAMP_DIRS) {
        const nh = heightAt(cx + d.dx, cy + d.dy);
        if (nh < 0 || nh >= hLevel) {
          continue;
        }
        const low = nh * HEIGHT_STEP;
        const face: QuadCorners =
          d.dx === 1
            ? [
                [cx + 1, h, cy],
                [cx + 1, h, cy + 1],
                [cx + 1, low, cy + 1],
                [cx + 1, low, cy],
              ]
            : d.dx === -1
              ? [
                  [cx, h, cy + 1],
                  [cx, h, cy],
                  [cx, low, cy],
                  [cx, low, cy + 1],
                ]
              : d.dy === 1
                ? [
                    [cx + 1, h, cy + 1],
                    [cx, h, cy + 1],
                    [cx, low, cy + 1],
                    [cx + 1, low, cy + 1],
                  ]
                : [
                    [cx, h, cy],
                    [cx + 1, h, cy],
                    [cx + 1, low, cy],
                    [cx, low, cy],
                  ];
        pushQuad(face);
      }
    }
  }

  return {
    positions: positions.subarray(0, cursor.v),
    indices: indices.subarray(0, cursor.i),
  };
}

// Out-of-bounds terrain skirt (visual-languages): a progressive ring of
// rolling countryside hills and distant highland ridges extending past the map
// rect to the horizon (~340m), seamless at 1m step around the border and
// coarsening outward for compact vertex counts. Render-only — never pickable.
function outskirtsHash(x: number, y: number): number {
  let h = (x * 73856093) ^ (y * 19349663) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

function outskirtsNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = outskirtsHash(ix, iy);
  const b = outskirtsHash(ix + 1, iy);
  const c = outskirtsHash(ix, iy + 1);
  const d = outskirtsHash(ix + 1, iy + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function buildSkirtAxisCoords(span: number, skirtExtent: number): number[] {
  const innerLimit = Math.min(Math.floor(skirtExtent), 12);
  const dList: number[] = [];
  for (let k = 1; k <= innerLimit; k++) {
    dList.push(k);
  }
  let extraIdx = 0;
  while ((dList[dList.length - 1] ?? 0) < skirtExtent) {
    const prev = dList[dList.length - 1] ?? 0;
    const step = Math.min(22, 1.4 + extraIdx * 0.9);
    const next = Math.min(skirtExtent, prev + step);
    if (next <= prev + 1e-6) {
      break;
    }
    dList.push(next);
    extraIdx += 1;
  }
  const coords: number[] = [];
  for (let i = dList.length - 1; i >= 0; i--) {
    coords.push(-(dList[i] ?? 0));
  }
  for (let x = 0; x <= span; x++) {
    coords.push(x);
  }
  for (let i = 0; i < dList.length; i++) {
    coords.push(span + (dList[i] ?? 0));
  }
  return coords;
}

export function buildOutskirtsGeometry(
  width: number,
  height: number,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  skirtCells: number,
  waterMask?: ArrayLike<number>,
): TerrainGeometryData {
  if (width <= 0 || height <= 0 || skirtCells <= 0) {
    return {
      positions: new Float32Array(0),
      indices: new Uint32Array(0),
    };
  }
  const xs = buildSkirtAxisCoords(width, skirtCells);
  const ys = buildSkirtAxisCoords(height, skirtCells);
  const nx = xs.length - 1;
  const ny = ys.length - 1;
  // Grid nodes indexed (iy * (nx + 1) + ix); -1 = unused.
  const nodeIndex = new Int32Array((nx + 1) * (ny + 1)).fill(-1);
  const positions: number[] = [];
  const indices: number[] = [];

  // Height on the map boundary itself: bilinear over the edge cell's real
  // corner heights (cellCornerHeights) so ramp border cells — whose outer
  // corners sit a full step above the cell level — meet the skirt with no
  // vertical step. Without this the mismatch painted a lit cliff band.
  const edgeH = (x: number, y: number): number => {
    const bx = Math.min(Math.max(x, 0), width);
    const by = Math.min(Math.max(y, 0), height);
    const cx = Math.min(Math.floor(bx), width - 1);
    const cy = Math.min(Math.floor(by), height - 1);
    const fx = bx - cx;
    const fy = by - cy;
    const c = cellCornerHeights(cx, cy, width, height, heights, ramps);
    const north = c.nw + (c.ne - c.nw) * fx;
    const south = c.sw + (c.se - c.sw) * fx;
    return north + (south - north) * fy;
  };
  const distOutside = (x: number, y: number): number => Math.max(-x, x - width, -y, y - height, 0);

  const nodeY = (ix: number, iy: number): number => {
    const x = xs[ix] ?? 0;
    const y = ys[iy] ?? 0;
    const d = distOutside(x, y);
    // Continue the terrain's edge slope outward for a few cells instead of
    // clamping to the border height: a flat clamp against a sloped border
    // cell creases the shading at the seam (a lit lip along the edge).
    const bx = Math.min(Math.max(x, 0), width);
    const by = Math.min(Math.max(y, 0), height);
    let base = edgeH(bx, by);
    if (d > 0) {
      const ux = (x - bx) / d;
      const uy = (y - by) / d;
      const slope = edgeH(bx, by) - edgeH(bx - ux, by - uy);
      base += slope * d * Math.max(0, 1 - d / 4);
    }
    const nearAmp = Math.min(d * 0.35, 2.1) * Math.min(Math.max((d - 1) / 4, 0), 1);
    const nearHills =
      (outskirtsNoise(x * 0.075, y * 0.075) * 0.62 +
        outskirtsNoise(x * 0.23, y * 0.23) * 0.38 -
        0.5) *
      nearAmp;
    const farRamp = Math.min(Math.max((d - 42) / 135, 0), 1);
    const farSmooth = farRamp * farRamp * (3 - 2 * farRamp);
    const ridge =
      outskirtsNoise(x * 0.014 + 11.3, y * 0.014 + 7.9) * 0.65 +
      outskirtsNoise(x * 0.036 + 31.7, y * 0.036 + 19.1) * 0.35;
    const farHills = farSmooth * (1.2 + ridge * 9.5);
    // Continue border rivers smoothly into the outskirts valley (~14m) with zero dam at d=0.
    let riverRecess = 0;
    let riverSuppress = 1;
    if (waterMask !== undefined && d < 16) {
      const clampX = Math.min(width - 1, Math.max(0, Math.floor(bx)));
      const clampY = Math.min(height - 1, Math.max(0, Math.floor(by)));
      let wSample = 0;
      for (let ox = -1; ox <= 1; ox++) {
        const sx = Math.min(width - 1, Math.max(0, clampX + ox));
        const w = waterMask[clampY * width + sx] ?? 0;
        wSample = Math.max(wSample, w * (ox === 0 ? 1 : 0.45));
      }
      if (wSample > 0.2 && (ramps[clampY * width + clampX] ?? 0) === 0) {
        const fade = Math.max(0, 1 - d / 15);
        riverRecess = -0.34 * Math.min(1, wSample) * fade * fade;
        riverSuppress = Math.max(0, 1 - Math.min(1, wSample * 1.4) * fade);
      }
    }
    // The outermost in-map ring is drawn by this skirt too (see the quad
    // test below) and must tuck just under the terrain surface so the two
    // meshes overlap without z-fighting: no sub-pixel crack can show sky.
    const strictlyInside = x > 0 && y > 0 && x < width && y < height;
    return base + nearHills * riverSuppress + farHills + riverRecess - (strictlyInside ? 0.035 : 0);
  };

  const emitNode = (ix: number, iy: number): number => {
    const key = iy * (nx + 1) + ix;
    let idx = nodeIndex[key] ?? -1;
    if (idx >= 0) {
      return idx;
    }
    const y = nodeY(ix, iy);
    idx = positions.length / 3;
    positions.push(xs[ix] ?? 0, y, ys[iy] ?? 0);
    nodeIndex[key] = idx;
    return idx;
  };

  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      // Quad cells fully inside the map rect are covered by TerrainMesh —
      // except the outermost ring, which this skirt also draws (tucked
      // 0.035 under the terrain) so the mesh boundary overlaps instead of
      // cracking open to the sky at grazing angles.
      const x0 = xs[ix] ?? 0;
      const y0 = ys[iy] ?? 0;
      const inside = x0 >= 1 && y0 >= 1 && x0 < width - 1 && y0 < height - 1;
      if (inside) {
        continue;
      }
      const a = emitNode(ix, iy);
      const b = emitNode(ix, iy + 1);
      const c = emitNode(ix + 1, iy + 1);
      const d = emitNode(ix + 1, iy);
      indices.push(a, b, c, a, c, d);
    }
  }

  return {
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
  };
}
