// Merged static terrain mesh (M2 C2): built once from the first snapshot's
// height layer; disposed on unmount. Themed worlds also get an
// out-of-bounds noise-hill skirt (never pickable) and shared uniforms
// for cursor-centered survey grid, tactical blend, water waves, and logistics cover.
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { renderNowMs } from '../../../client/capture-mode';
import { useCameraStore } from '../../../client/camera-store';
import { cursorState } from '../../../client/cursor';
import { useInteractionStore } from '../../../client/interaction-store';
import { HEIGHT_STEP } from '../../../client/world';
import type { ContentDb } from '../../../content/index';
import { cameraTransitionState } from '../../../render/camera-transition';
import { stageMaterializeState } from '../../../render/stage-transition-state';
import { VISUAL } from '../../../render/theme/index';
import { TERRAIN_HEIGHT_LAYER_ID, TERRAIN_SURFACE_LAYER_ID } from '../protocol';
import { readLayer } from '../../../core/index';
import type { SceneLayerProps } from '../../../render/scene';
import { useGpuResource } from '../../../render/use-gpu-resource';
import { buildOutskirtsGeometry, buildTerrainGeometry } from './geometry';
import {
  buildDepositMask,
  buildSupersampledBiomeMaps,
  buildSurfaceRgba,
  createRedDepositTexture,
  resolveRequiredDepositCargo,
} from './surface-texture';
import {
  createThemedTerrainMaterial,
  HEIGHT_RAMP_LEVELS,
  type ThemedTerrainUniforms,
} from './themed-material';
import { createWaterMaterial, type WaterMaterialBundle } from './water-material';

function updateTerrainDynamicUniforms(uniforms: ThemedTerrainUniforms | null): void {
  if (uniforms === null) {
    return;
  }
  const blend = cameraTransitionState.blend;
  const { mode, tool } = useInteractionStore.getState();
  uniforms.uTime.value = renderNowMs() / 1000;
  uniforms.uTacticalBlend.value = blend;
  uniforms.uTacticalGridOpacity.value = blend * (mode !== 'command' ? 0.14 : 0.04);

  const cursorTool = tool.kind === 'place' || tool.kind === 'road' || tool.kind === 'demolish';
  const ground = cursorState.ground();
  if (cursorTool && ground.valid) {
    uniforms.uCursorGridOrigin.value.set(ground.x, ground.y);
    uniforms.uCursorGridStrength.value = 1;
  } else {
    uniforms.uCursorGridStrength.value = 0;
  }
}

function updateMaterializeUniform(
  uniforms: ThemedTerrainUniforms | null,
  originLockedRef: { current: boolean },
): void {
  if (uniforms === null) {
    return;
  }
  const value = stageMaterializeState.value;
  if (value < 0.999) {
    if (!originLockedRef.current) {
      const center = useCameraStore.getState().center;
      uniforms.materializeOrigin.value.set(center.x, center.y);
      originLockedRef.current = true;
    }
  } else {
    originLockedRef.current = false;
  }
  uniforms.materialize.value = value;
}

function updateDepositHighlightUniform(
  uniforms: ThemedTerrainUniforms | null,
  depositTex: THREE.DataTexture,
  cache: { cargo: number | null; tex: THREE.DataTexture | null },
  surfaces: ArrayLike<number>,
  width: number,
  height: number,
  db: ContentDb,
): void {
  if (uniforms === null) {
    return;
  }
  const reqCargo = resolveRequiredDepositCargo(useInteractionStore.getState().tool, db);
  if (reqCargo === null) {
    uniforms.depositHighlight.value = 0;
    return;
  }
  if (cache.cargo !== reqCargo || cache.tex !== depositTex) {
    const mask = buildDepositMask(surfaces, width, height, db, reqCargo);
    (depositTex.image.data as Uint8Array).set(mask);
    depositTex.needsUpdate = true;
    cache.cargo = reqCargo;
    cache.tex = depositTex;
  }
  uniforms.depositHighlight.value = 0.78 + 0.22 * Math.sin((renderNowMs() / 1000) * 3.6);
}

const NO_RAYCAST: THREE.Object3D['raycast'] = () => {};
const WATER_SURFACE_Y_OFFSET = -0.028;
const WATER_BED_RECESS = -0.34;
const WATER_SUBDIV = 4;

/**
 * Replaces blocky 1x1 water & immediate shoreline quads with a 4x4 (0.25m)
 * subdivided riverbed sculpted directly from the 8x domain-warped biome
 * water channel (`biomeData`), while clamping outer dry-border edges to 0
 * so it stitches seamlessly to neighboring 1x1 dry terrain quads with zero cracks.
 */
function sculptSmoothRiverbed(
  base: { positions: Float32Array; indices: Uint32Array },
  width: number,
  height: number,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  waterMask: ArrayLike<number>,
  biomeData: Uint8Array,
  superWidth: number,
  superHeight: number,
): { positions: Float32Array; indices: Uint32Array } {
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
          // Only subdivide flat dry cells if all same-level neighbors match height (avoid cliff seams).
          return true;
        }
      }
    }
    return false;
  };

  // Pre-mark riverbed cells and compute safe vertex deformability (0 on any outer dry edge
  // or height-step/ramp boundary so 0.25m sub-edges stay flush with adjacent 1x1 quads).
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

  // Identify boundary edges where a subdivided cell meets a non-subdivided cell:
  // vertices on that boundary cannot move vertically.
  const canSinkAtWorld = (wx: number, wy: number): number => {
    const eps = 1e-4;
    // Outermost map border stays flat so outskirts match cleanly.
    if (wx <= 1 + eps || wx >= width - 1 - eps || wy <= 1 + eps || wy >= height - 1 - eps) {
      return 0;
    }
    const cx0 = Math.floor(wx - eps);
    const cx1 = Math.floor(wx + eps);
    const cy0 = Math.floor(wy - eps);
    const cy1 = Math.floor(wy + eps);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        if (cx < 0 || cy < 0 || cx >= width || cy >= height || cellMask[cy * width + cx] === 0) {
          return 0;
        }
      }
    }
    return 1;
  };

  // Keep non-subdivided triangles from `base` (skipping only top quads of riverbed cells).
  // In buildTerrainGeometry, cell (cx,cy)'s top quad is emitted first in each cell's iteration,
  // or we can simply check each triangle's centroid & normal.y > 0.5 to filter out top quads of cellMask===1!
  const outPos: number[] = [];
  const outIdx: number[] = [];
  const basePos = base.positions;
  const baseIdx = base.indices;
  const remap = new Int32Array(basePos.length / 3).fill(-1);
  const emitBaseVert = (vi: number): number => {
    let ni = remap[vi] ?? -1;
    if (ni >= 0) return ni;
    ni = outPos.length / 3;
    outPos.push(basePos[vi * 3] ?? 0, basePos[vi * 3 + 1] ?? 0, basePos[vi * 3 + 2] ?? 0);
    remap[vi] = ni;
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
    // Check upward-facing top quad inside a marked riverbed cell.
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
      cellMask[gcz * width + gcx] === 1
    ) {
      continue;
    }
    outIdx.push(emitBaseVert(ia), emitBaseVert(ib), emitBaseVert(ic));
  }

  // Emit 4x4 subdivided quads for every riverbed cell.
  const n = WATER_SUBDIV;
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      if (cellMask[cy * width + cx] === 0) continue;
      const baseY = (heights[cy * width + cx] ?? 0) * HEIGHT_STEP;
      const gridStart = outPos.length / 3;
      for (let sy = 0; sy <= n; sy++) {
        const wy = cy + sy / n;
        for (let sx = 0; sx <= n; sx++) {
          const wx = cx + sx / n;
          const sinkAllow = canSinkAtWorld(wx, wy);
          const wRaw = sampleWaterRaw(wx, wy);
          const t = Math.max(0, Math.min(1, (wRaw - 0.16) / 0.56));
          const smoothT = t * t * (3 - 2 * t);
          const wyVal = baseY + WATER_BED_RECESS * smoothT * sinkAllow;
          outPos.push(wx, wyVal, wy);
        }
      }
      const stride = n + 1;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const a = gridStart + sy * stride + sx;
          const b = gridStart + (sy + 1) * stride + sx;
          const c = gridStart + (sy + 1) * stride + (sx + 1);
          const d = gridStart + sy * stride + (sx + 1);
          outIdx.push(a, b, c, a, c, d);
        }
      }
    }
  }

  const outPositions = new Float32Array(outPos);
  // Batter non-ramp cliff bases outward (~0.22m) with subtle organic rock variation
  // while keeping plateau tops flat and every shared (vx, y, vz) vertex 100% watertight.
  for (let i = 0; i < outPositions.length; i += 3) {
    const px = outPositions[i] ?? 0;
    const py = outPositions[i + 1] ?? 0;
    const pz = outPositions[i + 2] ?? 0;
    const vx = Math.round(px);
    const vz = Math.round(pz);
    if (
      Math.abs(px - vx) > 1e-4 ||
      Math.abs(pz - vz) > 1e-4 ||
      vx <= 1 ||
      vx >= width - 1 ||
      vz <= 1 ||
      vz >= height - 1
    ) {
      continue;
    }
    if (isRamp(vx - 1, vz - 1) || isRamp(vx, vz - 1) || isRamp(vx - 1, vz) || isRamp(vx, vz)) {
      continue;
    }
    const h00 = hAt(vx - 1, vz - 1);
    const h10 = hAt(vx, vz - 1);
    const h01 = hAt(vx - 1, vz);
    const h11 = hAt(vx, vz);
    const minH = Math.min(h00, h10, h01, h11);
    const maxH = Math.max(h00, h10, h01, h11);
    if (maxH <= minH) continue;

    // Outward normal pointing from high plateau cells toward low ground.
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
    const ux = ox / oLen;
    const uz = oz / oLen;

    const hash = Math.sin(vx * 127.1 + vz * 311.7) * 43758.5453;
    const rockRand = hash - Math.floor(hash) - 0.5;
    const spanY = Math.max(1e-4, (maxH - minH) * HEIGHT_STEP);
    const heightT = Math.max(0, Math.min(1, (py - minH * HEIGHT_STEP) / spanY));
    // Foot pushes +0.22m outward into valley talus; crest keeps buildable plateau safe (-0.03m).
    const pushOut = (1 - heightT) * (0.22 + rockRand * 0.08) - heightT * (0.035 + rockRand * 0.03);
    outPositions[i] = px + ux * pushOut;
    outPositions[i + 2] = pz + uz * pushOut;
  }

  return {
    positions: outPositions,
    indices: new Uint32Array(outIdx),
  };
}

function buildWaterSurfaceGeometry(
  width: number,
  height: number,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  waterMask: ArrayLike<number>,
): THREE.BufferGeometry | null {
  const isWater = (cx: number, cy: number): boolean =>
    cx >= 0 && cy >= 0 && cx < width && cy < height && (waterMask[cy * width + cx] ?? 0) > 0.15;
  const isNearWater = (cx: number, cy: number): boolean => {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (isWater(cx + dx, cy + dy)) return true;
      }
    }
    return false;
  };
  const positions: number[] = [];
  const indices: number[] = [];
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      if ((ramps[cy * width + cx] ?? 0) === 1 || !isNearWater(cx, cy)) {
        continue;
      }
      const wy = (heights[cy * width + cx] ?? 0) * HEIGHT_STEP + WATER_SURFACE_Y_OFFSET;
      const base = positions.length / 3;
      positions.push(cx, wy, cy, cx, wy, cy + 1, cx + 1, wy, cy + 1, cx + 1, wy, cy);
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  if (indices.length === 0) {
    return null;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function syncWaterUniforms(
  bundle: WaterMaterialBundle | null,
  nowSec: number,
  tacticalBlend: number,
): void {
  if (bundle !== null) {
    bundle.uTime.value = nowSec;
    bundle.uTacticalBlend.value = tacticalBlend;
  }
}

export function TerrainMesh({ ctx }: SceneLayerProps) {
  const { db, map, fog, cover } = ctx;
  const { width, height, ramps } = map.grid;
  const theme = VISUAL;
  const meshRef = useRef<THREE.Mesh>(null);
  const materializeOriginLockedRef = useRef(false);
  const depositCacheRef = useRef<{ cargo: number | null; tex: THREE.DataTexture | null }>({
    cargo: null,
    tex: null,
  });
  // Same read GameCanvas used to do and pass as a prop: this layer only
  // mounts after the ready gate, so the latest snapshot is populated.
  // Re-render semantics are unchanged (the component still re-renders
  // whenever GameCanvas does).
  const snapshot = ctx.client.snapshots().latest;
  const heights = readLayer(snapshot, TERRAIN_HEIGHT_LAYER_ID);
  const surfaces = readLayer(snapshot, TERRAIN_SURFACE_LAYER_ID) ?? map.grid.surfaces;

  const surfaceRgba = useMemo(
    () => buildSurfaceRgba(surfaces, width, height, db),
    [surfaces, width, height, db],
  );
  const waterMask = useMemo(() => {
    const cells = width * height;
    const mask = new Float32Array(cells);
    for (let i = 0; i < cells; i++) {
      mask[i] = (surfaceRgba[i * 4 + 1] ?? 0) / 255;
    }
    return mask;
  }, [surfaceRgba, width, height]);

  const superMaps = useMemo(() => {
    if (heights === null) {
      return null;
    }
    return buildSupersampledBiomeMaps(surfaces, heights, ramps, width, height, db);
  }, [surfaces, heights, ramps, width, height, db]);
  useGpuResource(superMaps?.biomeTex);
  useGpuResource(superMaps?.geoFieldTex);

  const data = useMemo(() => {
    if (heights === null || superMaps === null) {
      return null;
    }
    const base = buildTerrainGeometry(width, height, heights, ramps, waterMask, 0);
    return sculptSmoothRiverbed(
      base,
      width,
      height,
      heights,
      ramps,
      waterMask,
      superMaps.biomeData,
      superMaps.superWidth,
      superMaps.superHeight,
    );
  }, [heights, superMaps, width, height, ramps, waterMask]);

  const geometry = useMemo(() => {
    if (data === null) {
      return null;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
    geo.computeVertexNormals();
    return geo;
  }, [data]);

  const waterGeometry = useMemo(() => {
    if (heights === null) {
      return null;
    }
    return buildWaterSurfaceGeometry(width, height, heights, ramps, waterMask);
  }, [heights, width, height, ramps, waterMask]);
  useGpuResource(waterGeometry);

  // Out-of-bounds noise-hill ring (visual-languages): same themed ramp
  // material, faded toward the horizon haze by distance past the border.
  const outskirtsGeometry = useMemo(() => {
    if (heights === null || theme.terrain.skirtCells <= 0) {
      return null;
    }
    const out = buildOutskirtsGeometry(width, height, heights, ramps, theme.terrain.skirtCells);
    if (out.indices.length === 0) {
      return null;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(out.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(out.indices, 1));
    geo.computeVertexNormals();
    return geo;
  }, [heights, width, height, ramps, theme]);

  useGpuResource(geometry);

  useGpuResource(outskirtsGeometry);

  const depositTex = useMemo(() => createRedDepositTexture(width, height), [width, height]);
  useGpuResource(depositTex);

  // The same material instance serves the outskirts skirt mesh (in-bounds
  // cells see dOut = 0 so the haze fade is a no-op there).
  const hasHeights = heights !== null;
  const themed = useMemo(() => {
    if (!hasHeights || superMaps === null) {
      return null;
    }
    return createThemedTerrainMaterial(theme, {
      heightMin: 0,
      heightMax: HEIGHT_RAMP_LEVELS * HEIGHT_STEP,
      mapWidth: width,
      mapHeight: height,
      hazeFade:
        theme.terrain.skirtCells > 0 && theme.background.haze !== ''
          ? {
              color: theme.background.haze,
              start: theme.terrain.skirtCells * 0.3,
              end: theme.terrain.skirtCells * 0.95,
            }
          : undefined,
      fog,
      cover,
      surfaceMap: superMaps.biomeTex,
      geoFieldMap: superMaps.geoFieldTex,
      depositMap: depositTex,
    });
  }, [hasHeights, superMaps, theme, width, height, fog, cover, depositTex]);

  useGpuResource(themed?.material);

  const waterBundle: WaterMaterialBundle | null = useMemo(() => {
    if (!hasHeights || superMaps === null || waterGeometry === null) {
      return null;
    }
    return createWaterMaterial({
      mapWidth: width,
      mapHeight: height,
      biomeMap: superMaps.biomeTex,
      fog,
    });
  }, [hasHeights, superMaps, waterGeometry, width, height, fog]);
  useGpuResource(waterBundle?.material);

  useFrame(() => {
    const uniforms = themed?.uniforms ?? null;
    updateTerrainDynamicUniforms(uniforms);
    updateMaterializeUniform(uniforms, materializeOriginLockedRef);
    updateDepositHighlightUniform(
      uniforms,
      depositTex,
      depositCacheRef.current,
      surfaces,
      width,
      height,
      db,
    );
    syncWaterUniforms(waterBundle, renderNowMs() / 1000, cameraTransitionState.blend);
  });

  if (geometry === null) {
    return null;
  }
  return (
    <>
      <mesh
        ref={meshRef}
        geometry={geometry}
        frustumCulled={false}
        castShadow
        receiveShadow
        {...(themed !== null ? { material: themed.material } : {})}
      />
      {waterGeometry !== null && waterBundle !== null && (
        <mesh
          geometry={waterGeometry}
          material={waterBundle.material}
          frustumCulled={false}
          raycast={NO_RAYCAST}
          renderOrder={1}
        />
      )}
      {outskirtsGeometry !== null && (
        // No receiveShadow: projected shadows band across the rolling
        // skirt hills, and the dim/haze mixes flatten them into dirty
        // stripes — normal-based shading alone keeps the relief soft.
        <mesh
          geometry={outskirtsGeometry}
          frustumCulled={false}
          raycast={NO_RAYCAST}
          {...(themed !== null ? { material: themed.material } : {})}
        />
      )}
    </>
  );
}
