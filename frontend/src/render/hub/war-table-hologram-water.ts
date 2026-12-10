// Auxiliary geometry builders for War Table hologram diorama: translucent
// sea-level water mesh (waterGeo) and procedural crystal/forest spire fallbacks.
import * as THREE from 'three';
import {
  DIORAMA_PLATEAU_STEP_M as PLATEAU_STEP_M,
  HUB_SURFACE_DEEP_WATER,
  HUB_SURFACE_SHALLOW_WATER,
} from '../stage-transition-state';

const WATER_LEVEL_OFFSET = -0.012;

export function pushTiltedCrystalPrism(
  pos: number[],
  idx: number[],
  cx: number,
  baseY: number,
  cz: number,
  radius: number,
  spireHeight: number,
  sides: number,
  tiltX: number,
  tiltZ: number,
  rotY: number,
): void {
  const tipX = cx + tiltX * spireHeight;
  const tipY = baseY + spireHeight;
  const tipZ = cz + tiltZ * spireHeight;
  for (let i = 0; i < sides; i += 1) {
    const a0 = rotY + (i / sides) * Math.PI * 2;
    const a1 = rotY + ((i + 1) / sides) * Math.PI * 2;
    const baseVert = pos.length / 3;
    pos.push(
      tipX,
      tipY,
      tipZ,
      cx + Math.cos(a1) * radius,
      baseY,
      cz + Math.sin(a1) * radius,
      cx + Math.cos(a0) * radius,
      baseY,
      cz + Math.sin(a0) * radius,
    );
    idx.push(baseVert, baseVert + 1, baseVert + 2);
  }
}

export function finalizeSpireGeometry(pos: number[], idx: number[]): THREE.BufferGeometry | null {
  if (idx.length === 0) {
    return null;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

export function buildWaterSurfaceGeometry(
  gxCount: number,
  gyCount: number,
  subdiv: number,
  width: number,
  height: number,
  worldW: number,
  worldD: number,
  heights: Uint8Array | undefined,
  surfaces: Uint8Array | undefined,
): THREE.BufferGeometry | null {
  if (surfaces === undefined) {
    return null;
  }
  const hasWater = surfaces.some(
    (s) => s === HUB_SURFACE_DEEP_WATER || s === HUB_SURFACE_SHALLOW_WATER,
  );
  if (!hasWater) {
    return null;
  }

  const wPos: number[] = [];
  const wUv: number[] = [];
  const wDepth: number[] = [];
  const wIdx: number[] = [];
  const vertIndexMap = new Int32Array((gxCount + 1) * (gyCount + 1)).fill(-1);

  const cellIsWater = (cx: number, cy: number): number => {
    const s = surfaces[cy * width + cx] ?? 0;
    return s === HUB_SURFACE_DEEP_WATER ? 1.0 : s === HUB_SURFACE_SHALLOW_WATER ? 0.55 : 0.0;
  };

  const ensureVert = (ix: number, iy: number): number => {
    const gIdx = iy * (gxCount + 1) + ix;
    const existing = vertIndexMap[gIdx] ?? -1;
    if (existing >= 0) {
      return existing;
    }
    const u = ix / gxCount;
    const v = iy / gyCount;
    const step = Math.max(1, subdiv);
    const fx = ix / step;
    const fy = iy / step;
    // Sample all map cells incident to vertex (ix, iy): vertices lying on a cell
    // seam touch both adjacent cells; interior vertices touch only their owning cell.
    // Avoids the prior * 0.9999 bias that skipped west/north water shoreline cells.
    const xMax = Math.min(width - 1, Math.floor(fx));
    const xMin = ix % step === 0 ? Math.max(0, Math.round(fx) - 1) : xMax;
    const yMax = Math.min(height - 1, Math.floor(fy));
    const yMin = iy % step === 0 ? Math.max(0, Math.round(fy) - 1) : yMax;
    let hMin = Number.POSITIVE_INFINITY;
    let maxW = 0;
    for (let sy = yMin; sy <= yMax; sy += 1) {
      for (let sx = xMin; sx <= xMax; sx += 1) {
        const wv = cellIsWater(sx, sy);
        if (wv > 0) {
          maxW = Math.max(maxW, wv);
          hMin = Math.min(hMin, heights?.[sy * width + sx] ?? 0);
        }
      }
    }
    if (!Number.isFinite(hMin)) {
      hMin = heights?.[yMax * width + xMax] ?? 0;
    }
    const newId = wPos.length / 3;
    vertIndexMap[gIdx] = newId;
    wPos.push((u - 0.5) * worldW, hMin * PLATEAU_STEP_M + WATER_LEVEL_OFFSET, (v - 0.5) * worldD);
    wUv.push(u, v);
    wDepth.push(maxW);
    return newId;
  };

  for (let iy = 0; iy < gyCount; iy += 1) {
    const cy = Math.min(height - 1, Math.floor((iy + 0.5) / subdiv));
    for (let ix = 0; ix < gxCount; ix += 1) {
      const cx = Math.min(width - 1, Math.floor((ix + 0.5) / subdiv));
      if (cellIsWater(cx, cy) <= 0) {
        continue;
      }
      const a = ensureVert(ix, iy);
      const b = ensureVert(ix + 1, iy);
      const c = ensureVert(ix, iy + 1);
      const d = ensureVert(ix + 1, iy + 1);
      wIdx.push(a, c, b, b, c, d);
    }
  }

  if (wIdx.length === 0) {
    return null;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(wPos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(wUv, 2));
  geo.setAttribute('aWaterDepth', new THREE.Float32BufferAttribute(wDepth, 1));
  geo.setIndex(wIdx);
  geo.computeVertexNormals();
  return geo;
}
