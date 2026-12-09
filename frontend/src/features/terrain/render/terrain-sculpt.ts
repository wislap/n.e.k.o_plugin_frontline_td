// Post-build terrain geometry sculpting:
// 1. 4x4 (0.25m) subdivided, welded riverbed sculpted from the supersampled biome map
//    (including smooth north/south/east/west border river outlets).
// 2. Geometric welded cliff-rim bevel strips (keeping inner [0.20..0.80]
//    buildable pads 100% flat) + low-frequency rock-crag displacement & talus batter
//    that tapers smoothly into ramps with zero 1m grid seam creases.
import { HEIGHT_STEP } from '../../../client/world';
import type { TerrainGeometryData } from './geometry';

const WATER_BED_RECESS = -0.34;
const WATER_SUBDIV = 4;
const CLIFF_BEVEL_INSET = 0.2;
const CLIFF_BEVEL_DROP = 0.16;

function cragHash(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function cragNoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = cragHash(ix, iy, seed);
  const b = cragHash(ix + 1, iy, seed);
  const c = cragHash(ix, iy + 1, seed);
  const d = cragHash(ix + 1, iy + 1, seed);
  return a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy;
}

export function sculptTerrainFeatures(
  base: TerrainGeometryData,
  width: number,
  height: number,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  waterMask: ArrayLike<number>,
  biomeData: Uint8Array,
  superWidth: number,
  superHeight: number,
): TerrainGeometryData {
  const isWater = (cx: number, cy: number): boolean =>
    cx >= 0 && cy >= 0 && cx < width && cy < height && (waterMask[cy * width + cx] ?? 0) > 0.15;
  const isRamp = (cx: number, cy: number): boolean =>
    cx >= 0 && cy >= 0 && cx < width && cy < height && (ramps[cy * width + cx] ?? 0) === 1;
  const hAt = (cx: number, cy: number): number =>
    cx >= 0 && cy >= 0 && cx < width && cy < height ? (heights[cy * width + cx] ?? 0) : -1;

  const isRiverbedCell = (cx: number, cy: number): boolean => {
    if (cx < 0 || cy < 0 || cx >= width || cy >= height || isRamp(cx, cy)) return false;
    const h0 = hAt(cx, cy);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (isWater(cx + dx, cy + dy) && hAt(cx + dx, cy + dy) === h0) {
          return true;
        }
      }
    }
    return false;
  };

  const cellMask = new Uint8Array(width * height);
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      if (!isRiverbedCell(cx, cy)) continue;
      const h0 = hAt(cx, cy);
      let touchesStep = false;
      for (let dy = -1; dy <= 1 && !touchesStep; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (hAt(nx, ny) !== h0 || isRamp(nx, ny)) {
            touchesStep = true;
            break;
          }
        }
      }
      if (!touchesStep) {
        cellMask[cy * width + cx] = 1;
      }
    }
  }

  const vStride = width + 1;
  const rimMaxH = new Int16Array(vStride * (height + 1)).fill(-1);
  const rimMinH = new Int16Array(vStride * (height + 1)).fill(-1);
  const rimOutX = new Float32Array(vStride * (height + 1));
  const rimOutZ = new Float32Array(vStride * (height + 1));
  const rimCrestOff = new Float32Array(vStride * (height + 1));
  const rimFootOff = new Float32Array(vStride * (height + 1));
  const rimDrop = new Float32Array(vStride * (height + 1));

  const rampScaleNear = (vx: number, vz: number): number => {
    for (let dz = -1; dz <= 0; dz++) {
      for (let dx = -1; dx <= 0; dx++) {
        if (isRamp(vx + dx, vz + dz)) return 0;
      }
    }
    for (let dz = -2; dz <= 1; dz++) {
      for (let dx = -2; dx <= 1; dx++) {
        if (isRamp(vx + dx, vz + dz)) return 0.5;
      }
    }
    return 1;
  };

  for (let vz = 1; vz < height; vz++) {
    for (let vx = 1; vx < width; vx++) {
      const rScale = rampScaleNear(vx, vz);
      if (rScale <= 0) {
        continue;
      }
      const h00 = hAt(vx - 1, vz - 1);
      const h10 = hAt(vx, vz - 1);
      const h01 = hAt(vx - 1, vz);
      const h11 = hAt(vx, vz);
      const minH = Math.min(h00, h10, h01, h11);
      const maxH = Math.max(h00, h10, h01, h11);
      if (maxH <= minH) continue;
      const ox =
        (h00 === maxH ? 1 : 0) -
        (h10 === maxH ? 1 : 0) +
        (h01 === maxH ? 1 : 0) -
        (h11 === maxH ? 1 : 0);
      const oz =
        (h00 === maxH ? 1 : 0) +
        (h10 === maxH ? 1 : 0) -
        (h01 === maxH ? 1 : 0) -
        (h11 === maxH ? 1 : 0);
      const oLen = Math.hypot(ox, oz);
      if (oLen < 1e-4) continue;

      const vIdx = vz * vStride + vx;
      rimMaxH[vIdx] = maxH;
      rimMinH[vIdx] = minH;
      rimOutX[vIdx] = ox / oLen;
      rimOutZ[vIdx] = oz / oLen;
      // Low-frequency rock cragging (wavelength ~7m & ~3m) keeps cliff walls steep & crisp.
      const rockMacro = cragNoise(vx * 0.14 + 5.1, vz * 0.14 + 11.7, 901) - 0.5;
      const rockMid = cragNoise(vx * 0.34 + 17.3, vz * 0.34 + 3.9, 919) - 0.5;
      const crag = rockMacro * 0.72 + rockMid * 0.28;
      rimCrestOff[vIdx] = (-0.01 + crag * 0.12) * rScale;
      rimFootOff[vIdx] = (0.15 + crag * 0.08) * rScale;
      rimDrop[vIdx] = CLIFF_BEVEL_DROP * rScale;
    }
  }

  const isRimCornerFor = (vx: number, vz: number, hLevel: number): boolean => {
    if (vx <= 0 || vx >= width || vz <= 0 || vz >= height) return false;
    return rimMaxH[vz * vStride + vx] === hLevel;
  };

  const bevelCellMask = new Uint8Array(width * height);
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      if (cellMask[cy * width + cx] === 1 || isRamp(cx, cy)) continue;
      const hL = hAt(cx, cy);
      if (
        isRimCornerFor(cx, cy, hL) ||
        isRimCornerFor(cx + 1, cy, hL) ||
        isRimCornerFor(cx + 1, cy + 1, hL) ||
        isRimCornerFor(cx, cy + 1, hL)
      ) {
        bevelCellMask[cy * width + cx] = 1;
      }
    }
  }

  const ss = superWidth / width;
  const sampleWaterRaw = (wx: number, wy: number): number => {
    const fx = Math.min(superWidth - 1, Math.max(0, wx * ss - 0.5));
    const fy = Math.min(superHeight - 1, Math.max(0, wy * ss - 0.5));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(superWidth - 1, x0 + 1);
    const y1 = Math.min(superHeight - 1, y0 + 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const g00 = (biomeData[(y0 * superWidth + x0) * 4 + 1] ?? 0) / 255;
    const g10 = (biomeData[(y0 * superWidth + x1) * 4 + 1] ?? 0) / 255;
    const g01 = (biomeData[(y1 * superWidth + x0) * 4 + 1] ?? 0) / 255;
    const g11 = (biomeData[(y1 * superWidth + x1) * 4 + 1] ?? 0) / 255;
    return g00 + (g10 - g00) * tx + (g01 - g00 + (g00 - g10 - g01 + g11) * tx) * ty;
  };

  const canSinkAtWorld = (wx: number, wy: number): number => {
    const eps = 1e-4;
    const cx0 = Math.max(0, Math.min(width - 1, Math.floor(wx - eps)));
    const cx1 = Math.max(0, Math.min(width - 1, Math.floor(wx + eps)));
    const cy0 = Math.max(0, Math.min(height - 1, Math.floor(wy - eps)));
    const cy1 = Math.max(0, Math.min(height - 1, Math.floor(wy + eps)));
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        if (cellMask[cy * width + cx] === 0) {
          return 0;
        }
      }
    }
    return 1;
  };

  const outPos: number[] = [];
  const outIdx: number[] = [];
  const sharedVerts = new Map<string, number>();
  const flatVerts = new Map<string, number>();
  const pushWithMap = (map: Map<string, number>, x: number, y: number, z: number): number => {
    const key = `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)}`;
    const existing = map.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const idx = outPos.length / 3;
    outPos.push(x, y, z);
    map.set(key, idx);
    return idx;
  };
  const pushV = (x: number, y: number, z: number): number => pushWithMap(sharedVerts, x, y, z);
  const pushFlatV = (x: number, y: number, z: number): number => pushWithMap(flatVerts, x, y, z);
  const pushQ = (a: number, b: number, c: number, d: number): void => {
    outIdx.push(a, b, c, a, c, d);
  };

  const basePos = base.positions;
  const baseIdx = base.indices;
  const remapWall = new Int32Array(basePos.length / 3).fill(-1);
  const remapFlat = new Int32Array(basePos.length / 3).fill(-1);

  const displaceBaseVert = (px: number, py: number, pz: number): [number, number, number] => {
    const vx = Math.round(px);
    const vz = Math.round(pz);
    if (
      Math.abs(px - vx) > 1e-4 ||
      Math.abs(pz - vz) > 1e-4 ||
      vx <= 0 ||
      vx >= width ||
      vz <= 0 ||
      vz >= height
    ) {
      return [px, py, pz];
    }
    const vIdx = vz * vStride + vx;
    const maxH = rimMaxH[vIdx] ?? -1;
    const minH = rimMinH[vIdx] ?? -1;
    if (maxH <= minH || maxH < 0) {
      return [px, py, pz];
    }
    const ux = rimOutX[vIdx] ?? 0;
    const uz = rimOutZ[vIdx] ?? 0;
    const spanY = Math.max(1e-4, (maxH - minH) * HEIGHT_STEP);
    const heightT = Math.max(0, Math.min(1, (py - minH * HEIGHT_STEP) / spanY));
    const isCrest = Math.abs(py - maxH * HEIGHT_STEP) < 1e-4;
    const pushOut =
      (1 - heightT) * (rimFootOff[vIdx] ?? 0.15) + heightT * (rimCrestOff[vIdx] ?? -0.01);
    const outY = isCrest ? py - (rimDrop[vIdx] ?? CLIFF_BEVEL_DROP) : py;
    return [px + ux * pushOut, outY, pz + uz * pushOut];
  };

  const emitBaseVert = (vi: number, isWall: boolean): number => {
    const mapArr = isWall ? remapWall : remapFlat;
    let ni = mapArr[vi] ?? -1;
    if (ni >= 0) return ni;
    const [dx, dy, dz] = displaceBaseVert(
      basePos[vi * 3] ?? 0,
      basePos[vi * 3 + 1] ?? 0,
      basePos[vi * 3 + 2] ?? 0,
    );
    // Cliff walls share welded vertices with the bevel strip (smooth crest & horizontal wall);
    // flat valley/top quads keep split normals at the cliff foot so meadow normals stay pure +Y.
    ni = isWall ? pushV(dx, dy, dz) : pushFlatV(dx, dy, dz);
    mapArr[vi] = ni;
    return ni;
  };

  for (let t = 0; t < baseIdx.length; t += 3) {
    const ia = baseIdx[t] ?? 0;
    const ib = baseIdx[t + 1] ?? 0;
    const ic = baseIdx[t + 2] ?? 0;
    const ax = basePos[ia * 3] ?? 0;
    const az = basePos[ia * 3 + 2] ?? 0;
    const bx = basePos[ib * 3] ?? 0;
    const bz = basePos[ib * 3 + 2] ?? 0;
    const cxp = basePos[ic * 3] ?? 0;
    const czp = basePos[ic * 3 + 2] ?? 0;
    const e1x = bx - ax;
    const e1z = bz - az;
    const e2x = cxp - ax;
    const e2z = czp - az;
    const ny = e1z * e2x - e1x * e2z;
    const mx = (ax + bx + cxp) / 3;
    const mz = (az + bz + czp) / 3;
    const gcx = Math.floor(mx);
    const gcz = Math.floor(mz);
    if (
      ny > 0.05 &&
      gcx >= 0 &&
      gcx < width &&
      gcz >= 0 &&
      gcz < height &&
      (cellMask[gcz * width + gcx] === 1 || bevelCellMask[gcz * width + gcx] === 1)
    ) {
      continue;
    }
    const isWall = ny <= 0.05;
    outIdx.push(emitBaseVert(ia, isWall), emitBaseVert(ib, isWall), emitBaseVert(ic, isWall));
  }

  // Welded 4x4 riverbed quads share all cell border vertices so normals are seamless.
  const n = WATER_SUBDIV;
  const stride = n + 1;
  const bedIndices = new Int32Array(stride * stride);
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      if (cellMask[cy * width + cx] === 0) continue;
      const baseY = (heights[cy * width + cx] ?? 0) * HEIGHT_STEP;
      for (let sy = 0; sy <= n; sy++) {
        const wy = cy + sy / n;
        for (let sx = 0; sx <= n; sx++) {
          const wx = cx + sx / n;
          const sinkAllow = canSinkAtWorld(wx, wy);
          const wRaw = sampleWaterRaw(wx, wy);
          const t = Math.max(0, Math.min(1, (wRaw - 0.16) / 0.56));
          const smoothT = t * t * (3 - 2 * t);
          const wyVal = baseY + WATER_BED_RECESS * smoothT * sinkAllow;
          bedIndices[sy * stride + sx] = pushV(wx, wyVal, wy);
        }
      }
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const a = bedIndices[sy * stride + sx] ?? 0;
          const b = bedIndices[(sy + 1) * stride + sx] ?? 0;
          const c = bedIndices[(sy + 1) * stride + (sx + 1)] ?? 0;
          const d = bedIndices[sy * stride + (sx + 1)] ?? 0;
          outIdx.push(a, b, c, a, c, d);
        }
      }
    }
  }

  const outerCorner = (vx: number, vz: number, hLevel: number): [number, number, number] => {
    const h = hLevel * HEIGHT_STEP;
    if (isRimCornerFor(vx, vz, hLevel)) {
      const vIdx = vz * vStride + vx;
      const push = rimCrestOff[vIdx] ?? 0;
      const drop = rimDrop[vIdx] ?? CLIFF_BEVEL_DROP;
      return [vx + (rimOutX[vIdx] ?? 0) * push, h - drop, vz + (rimOutZ[vIdx] ?? 0) * push];
    }
    return [vx, h, vz];
  };

  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      if (bevelCellMask[cy * width + cx] === 0) continue;
      const hL = hAt(cx, cy);
      const h = hL * HEIGHT_STEP;
      const edgeW = cx > 0 && hAt(cx - 1, cy) < hL && !isRamp(cx - 1, cy);
      const edgeE = cx + 1 < width && hAt(cx + 1, cy) < hL && !isRamp(cx + 1, cy);
      const edgeN = cy > 0 && hAt(cx, cy - 1) < hL && !isRamp(cx, cy - 1);
      const edgeS = cy + 1 < height && hAt(cx, cy + 1) < hL && !isRamp(cx, cy + 1);

      const ix0 = cx + (edgeW ? CLIFF_BEVEL_INSET : 0);
      const ix1 = cx + 1 - (edgeE ? CLIFF_BEVEL_INSET : 0);
      const iz0 = cy + (edgeN ? CLIFF_BEVEL_INSET : 0);
      const iz1 = cy + 1 - (edgeS ? CLIFF_BEVEL_INSET : 0);

      const pOnw = outerCorner(cx, cy, hL);
      const pOne = outerCorner(cx + 1, cy, hL);
      const pOse = outerCorner(cx + 1, cy + 1, hL);
      const pOsw = outerCorner(cx, cy + 1, hL);

      const onw = pushV(pOnw[0], pOnw[1], pOnw[2]);
      const one = pushV(pOne[0], pOne[1], pOne[2]);
      const ose = pushV(pOse[0], pOse[1], pOse[2]);
      const osw = pushV(pOsw[0], pOsw[1], pOsw[2]);

      const inw = pushV(ix0, h, iz0);
      const ine = pushV(ix1, h, iz0);
      const ise = pushV(ix1, h, iz1);
      const isw = pushV(ix0, h, iz1);

      pushQ(inw, isw, ise, ine);
      if (iz0 > cy) pushQ(onw, inw, ine, one);
      if (iz1 < cy + 1) pushQ(isw, osw, ose, ise);
      if (ix0 > cx) pushQ(onw, osw, isw, inw);
      if (ix1 < cx + 1) pushQ(ine, ise, ose, one);
    }
  }

  return {
    positions: new Float32Array(outPos),
    indices: new Uint32Array(outIdx),
  };
}
