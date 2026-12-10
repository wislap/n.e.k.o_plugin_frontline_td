// Pure 3D geometry & orthogonal biome DataTexture builders for the War Table
// tactical hologram diorama: generates a 2x-subdivided GPU relief mesh with
// chamfered terraces, continuous directional ramp grading, craggy rock ridges,
// recessed seabeds, cutaway geological plinth skirts, and structured instancing
// transforms for Blender-sculpted ore clusters and forest groves.
import * as THREE from 'three';
import {
  DIORAMA_BASE_Y as HOLO_BASE_Y,
  DIORAMA_MAX_RADIUS as MAX_DIORAMA_RADIUS,
  DIORAMA_PLATEAU_STEP_M as PLATEAU_STEP_M,
  HUB_SURFACE_DEEP_WATER,
  HUB_SURFACE_FOREST,
  HUB_SURFACE_GROUND,
  HUB_SURFACE_ORE,
  HUB_SURFACE_ROCK,
  HUB_SURFACE_SHALLOW_WATER,
} from '../stage-transition-state';
import {
  buildWaterSurfaceGeometry,
  finalizeSpireGeometry,
  pushTiltedCrystalPrism,
} from './war-table-hologram-water';

export interface HubTacticalMarker {
  readonly x: number;
  readonly y: number;
  readonly kind: 'hq' | 'enemy' | 'outpost' | 'rally' | 'ruin';
}

export interface HubTerrainData {
  readonly width: number;
  readonly height: number;
  readonly positions?: Float32Array | undefined;
  readonly indices?: Uint32Array | undefined;
  readonly heights?: Uint8Array | undefined;
  readonly ramps?: Uint8Array | undefined;
  readonly surfaces?: Uint8Array | undefined;
  readonly markers?: readonly HubTacticalMarker[] | undefined;
}

export interface HoloPropInstance {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly scale: number;
  readonly rotY: number;
}

export interface HoloDioramaLayout {
  readonly worldW: number;
  readonly worldD: number;
  readonly datumY: number;
  readonly baseY: number;
  readonly cellToLocal: (gx: number, gy: number) => readonly [number, number, number];
}

export interface BuildHoloDioramaOptions {
  readonly includeFallbackSpires?: boolean | undefined;
}

export interface HoloDioramaGeometries {
  readonly terrainGeo: THREE.BufferGeometry;
  readonly waterGeo: THREE.BufferGeometry | null;
  readonly surfaceTex: THREE.DataTexture;
  readonly oreInstances: readonly HoloPropInstance[];
  readonly forestInstances: readonly HoloPropInstance[];
  readonly oreSpireGeo: THREE.BufferGeometry | null;
  readonly forestSpireGeo: THREE.BufferGeometry | null;
  readonly layout: HoloDioramaLayout;
}

const DATUM_Y = -0.082;

function cellHash(x: number, y: number, salt: number): number {
  let h = (x * 374761393) ^ (y * 668265263) ^ (salt * 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smoothNoise2D(x: number, y: number, salt: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = cellHash(ix, iy, salt);
  const b = cellHash(ix + 1, iy, salt);
  const c = cellHash(ix, iy + 1, salt);
  const d = cellHash(ix + 1, iy + 1, salt);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function ridgedMountainNoise(x: number, y: number): number {
  const n1 = 1.0 - Math.abs(smoothNoise2D(x * 0.16, y * 0.16, 41) * 2.0 - 1.0);
  const n2 = 1.0 - Math.abs(smoothNoise2D(x * 0.34 + 7.3, y * 0.34 - 3.1, 59) * 2.0 - 1.0);
  return n1 * n1 * 0.68 + n2 * n2 * 0.32;
}

function computeRockInteriorFactor(
  surfaces: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
): number {
  let minNonRockDist = 6;
  for (let dy = -5; dy <= 5; dy += 1) {
    const ny = cy + dy;
    for (let dx = -5; dx <= 5; dx += 1) {
      const nx = cx + dx;
      const out = nx < 0 || ny < 0 || nx >= width || ny >= height;
      const isRock = !out && (surfaces[ny * width + nx] ?? 0) === HUB_SURFACE_ROCK;
      if (!isRock) {
        const dist = Math.hypot(dx, dy);
        if (dist < minNonRockDist) {
          minNonRockDist = dist;
        }
      }
    }
  }
  return Math.min(1.0, minNonRockDist / 5.5);
}

function samplePlateauHeight(
  heights: Uint8Array | undefined,
  ramps: Uint8Array | undefined,
  width: number,
  height: number,
  cx: number,
  cy: number,
  localFx: number,
  localFy: number,
): number {
  const clampX = Math.max(0, Math.min(width - 1, cx));
  const clampY = Math.max(0, Math.min(height - 1, cy));
  const idx = clampY * width + clampX;
  const hLevel = heights?.[idx] ?? 0;
  if ((ramps?.[idx] ?? 0) === 0) {
    return hLevel * PLATEAU_STEP_M;
  }
  const hAt = (nx: number, ny: number): number =>
    heights?.[
      Math.max(0, Math.min(height - 1, ny)) * width + Math.max(0, Math.min(width - 1, nx))
    ] ?? hLevel;
  const dx = hAt(clampX + 1, clampY) - hAt(clampX - 1, clampY);
  const dy = hAt(clampX, clampY + 1) - hAt(clampX, clampY - 1);
  let t = 0.5;
  if (Math.abs(dx) >= Math.abs(dy) && dx !== 0) {
    t = dx > 0 ? 0.15 + localFx * 0.7 : 0.85 - localFx * 0.7;
  } else if (dy !== 0) {
    t = dy > 0 ? 0.15 + localFy * 0.7 : 0.85 - localFy * 0.7;
  }
  return (hLevel + t) * PLATEAU_STEP_M;
}

function computeCellElevation(
  heights: Uint8Array | undefined,
  ramps: Uint8Array | undefined,
  surfaces: Uint8Array | undefined,
  width: number,
  height: number,
  cx: number,
  cy: number,
  localFx = 0.5,
  localFy = 0.5,
): number {
  const idx = cy * width + cx;
  const surf = surfaces?.[idx] ?? HUB_SURFACE_GROUND;
  const basePlateau = samplePlateauHeight(heights, ramps, width, height, cx, cy, localFx, localFy);
  const gentleSwell = (smoothNoise2D(cx * 0.08, cy * 0.08, 17) - 0.5) * 0.008;

  if (surf === HUB_SURFACE_DEEP_WATER) return basePlateau - 0.054;
  if (surf === HUB_SURFACE_SHALLOW_WATER) return basePlateau - 0.028;
  if (surf === HUB_SURFACE_ROCK) {
    const interior =
      surfaces !== undefined ? computeRockInteriorFactor(surfaces, width, height, cx, cy) : 0.5;
    const ridge = ridgedMountainNoise(cx, cy);
    return (
      basePlateau + (0.044 + Math.pow(interior, 0.9) * 0.032) + ridge * (0.018 + interior * 0.024)
    );
  }
  if (surf === HUB_SURFACE_ORE) {
    return basePlateau + 0.012 + smoothNoise2D(cx * 0.45, cy * 0.45, 37) * 0.006;
  }
  if (surf === HUB_SURFACE_FOREST) return basePlateau + 0.007 + gentleSwell;
  return basePlateau + gentleSwell;
}

function buildSurfaceDataTexture(
  width: number,
  height: number,
  surfaces: Uint8Array | undefined,
): THREE.DataTexture {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const surf = surfaces?.[idx] ?? HUB_SURFACE_GROUND;
      const off = idx * 4;
      if (surf === HUB_SURFACE_DEEP_WATER) data[off] = 255;
      else if (surf === HUB_SURFACE_SHALLOW_WATER) data[off] = 148;
      else if (surf === HUB_SURFACE_FOREST) data[off + 1] = 255;
      else if (surf === HUB_SURFACE_ROCK) data[off + 2] = 255;
      else if (surf === HUB_SURFACE_ORE) data[off + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function buildFallbackSyntheticGrid() {
  const width = 48;
  const height = 32;
  const heights = new Uint8Array(width * height);
  const ramps = new Uint8Array(width * height);
  const surfaces = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const nx = x / width - 0.5;
      const ny = y / height - 0.5;
      if (Math.abs(nx * 0.9 + ny * 0.45 - 0.05) < 0.042) {
        surfaces[idx] = HUB_SURFACE_DEEP_WATER;
      } else if (x < 14 && y > 18) {
        heights[idx] = 1;
        surfaces[idx] =
          x >= 4 && x <= 7 && y >= 22 && y <= 24 ? HUB_SURFACE_ORE : HUB_SURFACE_GROUND;
      } else if (x === 14 && y >= 23 && y <= 25) {
        ramps[idx] = 1;
      } else if (Math.hypot(nx - 0.06, ny + 0.08) < 0.14) {
        surfaces[idx] = HUB_SURFACE_ROCK;
      } else if (Math.hypot(nx + 0.22, ny + 0.14) < 0.12) {
        surfaces[idx] = HUB_SURFACE_FOREST;
      }
    }
  }
  return { width, height, heights, ramps, surfaces };
}

export function buildFallbackSpireGeometry(
  instances: readonly HoloPropInstance[],
  kind: 'ore' | 'forest',
): THREE.BufferGeometry | null {
  if (instances.length === 0) {
    return null;
  }
  const pos: number[] = [];
  const idx: number[] = [];
  if (kind === 'ore') {
    for (const inst of instances) {
      pushTiltedCrystalPrism(
        pos,
        idx,
        inst.x,
        inst.y - 0.002,
        inst.z,
        inst.scale * 0.35,
        inst.scale * 1.4,
        5,
        0,
        0,
        inst.rotY,
      );
    }
  } else {
    for (const inst of instances) {
      pushTiltedCrystalPrism(
        pos,
        idx,
        inst.x,
        inst.y - 0.001,
        inst.z,
        inst.scale * 0.34,
        inst.scale,
        3,
        0,
        0,
        inst.rotY,
      );
    }
  }
  return finalizeSpireGeometry(pos, idx);
}

export function buildHoloDioramaGeometries(
  terrainData: HubTerrainData | null,
  software: boolean,
  options?: BuildHoloDioramaOptions,
): HoloDioramaGeometries {
  const fallback = terrainData === null ? buildFallbackSyntheticGrid() : null;
  const width = terrainData?.width ?? fallback?.width ?? 48;
  const height = terrainData?.height ?? fallback?.height ?? 32;
  const heights = terrainData?.heights ?? fallback?.heights;
  const ramps = terrainData?.ramps ?? fallback?.ramps;
  const surfaces = terrainData?.surfaces ?? fallback?.surfaces;

  const diag = Math.hypot(width, height);
  const scale = (MAX_DIORAMA_RADIUS * 2) / Math.max(1, diag);
  const worldW = width * scale;
  const worldD = height * scale;

  const subdiv = software ? 1 : 2;
  const gxCount = Math.max(2, width * subdiv);
  const gyCount = Math.max(2, height * subdiv);

  const elevGrid = new Float32Array((gxCount + 1) * (gyCount + 1));
  const surfGrid = new Uint8Array((gxCount + 1) * (gyCount + 1));

  for (let iy = 0; iy <= gyCount; iy += 1) {
    // Map normalized grid coordinates consistently into [0, height] / [0, width]
    // with Math.floor so 2x-subdivided ramp cells interpolate monotonically across
    // [0, 1] and align 1:1 with surfaceTex and waterGeo.
    const fCellY = (iy / gyCount) * height;
    const cy = Math.min(height - 1, Math.floor(fCellY));
    const localFy = Math.max(0, Math.min(1, fCellY - cy));
    for (let ix = 0; ix <= gxCount; ix += 1) {
      const fCellX = (ix / gxCount) * width;
      const cx = Math.min(width - 1, Math.floor(fCellX));
      const localFx = Math.max(0, Math.min(1, fCellX - cx));
      const vi = iy * (gxCount + 1) + ix;
      elevGrid[vi] = computeCellElevation(
        heights,
        ramps,
        surfaces,
        width,
        height,
        cx,
        cy,
        localFx,
        localFy,
      );
      surfGrid[vi] = surfaces?.[cy * width + cx] ?? HUB_SURFACE_GROUND;
    }
  }

  const smoothElev = new Float32Array(elevGrid);
  for (let iy = 1; iy < gyCount; iy += 1) {
    for (let ix = 1; ix < gxCount; ix += 1) {
      const vi = iy * (gxCount + 1) + ix;
      const e0 = elevGrid[vi] ?? 0;
      const avg =
        ((elevGrid[vi - 1] ?? e0) +
          (elevGrid[vi + 1] ?? e0) +
          (elevGrid[vi - (gxCount + 1)] ?? e0) +
          (elevGrid[vi + (gxCount + 1)] ?? e0)) *
        0.25;
      const s0 = surfGrid[vi] ?? 0;
      const weight = s0 === HUB_SURFACE_DEEP_WATER || s0 === HUB_SURFACE_ROCK ? 0.42 : 0.24;
      smoothElev[vi] = e0 * (1.0 - weight) + avg * weight;
    }
  }

  const topVertCount = (gxCount + 1) * (gyCount + 1);
  const perimEdges = gxCount * 2 + gyCount * 2;
  const totalVerts = topVertCount + perimEdges * 4;
  const totalTris = gxCount * gyCount * 2 + perimEdges * 2;

  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const elevAttr = new Float32Array(totalVerts);
  const skirtAttr = new Float32Array(totalVerts);
  const indices = new Uint32Array(totalTris * 3);

  for (let iy = 0; iy <= gyCount; iy += 1) {
    const vNorm = iy / gyCount;
    const vz = (vNorm - 0.5) * worldD;
    for (let ix = 0; ix <= gxCount; ix += 1) {
      const uNorm = ix / gxCount;
      const vx = (uNorm - 0.5) * worldW;
      const vi = iy * (gxCount + 1) + ix;
      const vy = smoothElev[vi] ?? 0;
      positions[vi * 3] = vx;
      positions[vi * 3 + 1] = vy;
      positions[vi * 3 + 2] = vz;
      uvs[vi * 2] = uNorm;
      uvs[vi * 2 + 1] = vNorm;
      elevAttr[vi] = vy;
      skirtAttr[vi] = 0;
    }
  }

  let iCur = 0;
  for (let iy = 0; iy < gyCount; iy += 1) {
    for (let ix = 0; ix < gxCount; ix += 1) {
      const a = iy * (gxCount + 1) + ix;
      const b = a + 1;
      const c = a + (gxCount + 1);
      const d = c + 1;
      indices[iCur++] = a;
      indices[iCur++] = c;
      indices[iCur++] = b;
      indices[iCur++] = b;
      indices[iCur++] = c;
      indices[iCur++] = d;
    }
  }

  let vCur = topVertCount;
  const pushSkirtQuad = (idxA: number, idxB: number): void => {
    const ax = positions[idxA * 3] ?? 0;
    const ay = positions[idxA * 3 + 1] ?? 0;
    const az = positions[idxA * 3 + 2] ?? 0;
    const au = uvs[idxA * 2] ?? 0;
    const av = uvs[idxA * 2 + 1] ?? 0;
    const bx = positions[idxB * 3] ?? 0;
    const by = positions[idxB * 3 + 1] ?? 0;
    const bz = positions[idxB * 3 + 2] ?? 0;
    const bu = uvs[idxB * 2] ?? 0;
    const bv = uvs[idxB * 2 + 1] ?? 0;

    const base = vCur;
    const coords: readonly [number, number, number, number, number, number][] = [
      [ax, ay, az, au, av, ay],
      [bx, by, bz, bu, bv, by],
      [bx, DATUM_Y, bz, bu, bv, DATUM_Y],
      [ax, DATUM_Y, az, au, av, DATUM_Y],
    ];
    for (const [px, py, pz, pu, pv, ev] of coords) {
      positions[vCur * 3] = px;
      positions[vCur * 3 + 1] = py;
      positions[vCur * 3 + 2] = pz;
      uvs[vCur * 2] = pu;
      uvs[vCur * 2 + 1] = pv;
      elevAttr[vCur] = ev;
      skirtAttr[vCur] = 1;
      vCur += 1;
    }
    indices[iCur++] = base;
    indices[iCur++] = base + 1;
    indices[iCur++] = base + 2;
    indices[iCur++] = base;
    indices[iCur++] = base + 2;
    indices[iCur++] = base + 3;
  };

  for (let ix = 0; ix < gxCount; ix += 1) {
    const row = gyCount * (gxCount + 1);
    pushSkirtQuad(row + ix, row + ix + 1);
  }
  for (let ix = gxCount - 1; ix >= 0; ix -= 1) pushSkirtQuad(ix + 1, ix);
  for (let iy = gyCount - 1; iy >= 0; iy -= 1) {
    pushSkirtQuad((iy + 1) * (gxCount + 1) + gxCount, iy * (gxCount + 1) + gxCount);
  }
  for (let iy = 0; iy < gyCount; iy += 1) {
    pushSkirtQuad(iy * (gxCount + 1), (iy + 1) * (gxCount + 1));
  }

  const terrainGeo = new THREE.BufferGeometry();
  terrainGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  terrainGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  terrainGeo.setAttribute('aElev', new THREE.BufferAttribute(elevAttr, 1));
  terrainGeo.setAttribute('aSkirt', new THREE.BufferAttribute(skirtAttr, 1));
  terrainGeo.setIndex(new THREE.BufferAttribute(indices, 1));
  terrainGeo.computeVertexNormals();

  const oreInstances: HoloPropInstance[] = [];
  const forestInstances: HoloPropInstance[] = [];

  if (surfaces !== undefined) {
    for (let cy = 0; cy < height; cy += 1) {
      for (let cx = 0; cx < width; cx += 1) {
        const surf = surfaces[cy * width + cx] ?? HUB_SURFACE_GROUND;
        const lx = ((cx + 0.5) / width - 0.5) * worldW;
        const lz = ((cy + 0.5) / height - 0.5) * worldD;
        const ly = computeCellElevation(heights, ramps, surfaces, width, height, cx, cy);

        if (surf === HUB_SURFACE_ORE && (cx + cy) % 2 === 0) {
          const rot = cellHash(cx, cy, 67) * Math.PI * 2;
          const sc = 0.024 + cellHash(cx, cy, 73) * 0.011;
          oreInstances.push({ x: lx, y: ly - 0.002, z: lz, scale: sc, rotY: rot });
        } else if (
          surf === HUB_SURFACE_FOREST &&
          (cx + cy) % 2 === 0 &&
          cellHash(cx, cy, 83) > 0.3
        ) {
          const jx = (cellHash(cx, cy, 89) - 0.5) * scale * 0.55;
          const jz = (cellHash(cx, cy, 97) - 0.5) * scale * 0.55;
          const rot = cellHash(cx, cy, 107) * Math.PI * 2;
          const sc = 0.02 + cellHash(cx, cy, 103) * 0.011;
          forestInstances.push({ x: lx + jx, y: ly - 0.001, z: lz + jz, scale: sc, rotY: rot });
        }
      }
    }
  }

  const includeFallbackSpires = options?.includeFallbackSpires !== false;

  const cellToLocal = (gx: number, gy: number): readonly [number, number, number] => {
    const cx = Math.max(0, Math.min(width - 1, Math.round(gx)));
    const cy = Math.max(0, Math.min(height - 1, Math.round(gy)));
    const lx = ((gx + 0.5) / width - 0.5) * worldW;
    const lz = ((gy + 0.5) / height - 0.5) * worldD;
    const ly = computeCellElevation(heights, ramps, surfaces, width, height, cx, cy);
    return [lx, ly, lz];
  };

  return {
    terrainGeo,
    waterGeo: buildWaterSurfaceGeometry(
      gxCount,
      gyCount,
      subdiv,
      width,
      height,
      worldW,
      worldD,
      heights,
      surfaces,
    ),
    surfaceTex: buildSurfaceDataTexture(width, height, surfaces),
    oreInstances,
    forestInstances,
    oreSpireGeo: includeFallbackSpires ? buildFallbackSpireGeometry(oreInstances, 'ore') : null,
    forestSpireGeo: includeFallbackSpires
      ? buildFallbackSpireGeometry(forestInstances, 'forest')
      : null,
    layout: { worldW, worldD, datumY: DATUM_Y, baseY: HOLO_BASE_Y, cellToLocal },
  };
}
