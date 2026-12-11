// Merged static terrain mesh (M2 C2): built once from the first snapshot's
// height layer with sculpted 4x4 riverbeds and beveled cliffs; disposed on
// unmount. Themed worlds also get a 340m outskirts terrain skirt, a dedicated
// physical water mesh, 4x supersampled biome/SDF maps, and shared uniforms
// for cursor-centered survey grid, tactical blend, water waves, and cover.
import { useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { isCaptureMode, renderNowMs } from '../../../client/capture-mode';
import { useCameraStore } from '../../../client/camera-store';
import { cursorState } from '../../../client/cursor';
import { useInteractionStore } from '../../../client/interaction-store';
import { HEIGHT_STEP } from '../../../client/world';
import type { ContentDb } from '../../../content/index';
import { cameraTransitionState } from '../../../render/camera-transition';
import { stageMaterializeState } from '../../../render/stage-transition-state';
import { isSoftwareRenderer, VISUAL } from '../../../render/theme/index';
import { TERRAIN_HEIGHT_LAYER_ID, TERRAIN_SURFACE_LAYER_ID } from '../protocol';
import { readLayer } from '../../../core/index';
import type { SceneLayerProps } from '../../../render/scene';
import { useGpuResource } from '../../../render/use-gpu-resource';
import { buildOutskirtsGeometry, buildTerrainGeometry } from './geometry';
import { createOutskirtsField } from './outskirts-field';
import { createOutskirtsTerrainMaterial, type OutskirtsTerrainUniforms } from './outskirts-shading';
import { sculptTerrainFeatures } from './terrain-sculpt';
import {
  buildDepositMask,
  buildSupersampledBiomeMaps,
  buildSurfaceRgba,
  createRampMaskTexture,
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

function updateOutskirtsDynamicUniforms(uniforms: OutskirtsTerrainUniforms | null): void {
  if (uniforms === null) {
    return;
  }
  uniforms.uTime.value = renderNowMs() / 1000;
  uniforms.uTacticalBlend.value = cameraTransitionState.blend;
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
  const pushWaterQuad = (x0: number, x1: number, z0: number, z1: number, wy: number): void => {
    const base = positions.length / 3;
    positions.push(x0, wy, z0, x0, wy, z1, x1, wy, z1, x1, wy, z0);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      if ((ramps[cy * width + cx] ?? 0) === 1 || !isNearWater(cx, cy)) {
        continue;
      }
      const wy = (heights[cy * width + cx] ?? 0) * HEIGHT_STEP + WATER_SURFACE_Y_OFFSET;
      pushWaterQuad(cx, cx + 1, cy, cy + 1, wy);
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
  const gl = useThree((s) => s.gl);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);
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
    return buildSupersampledBiomeMaps(surfaces, heights, ramps, width, height, db, surfaceRgba);
  }, [surfaces, heights, ramps, width, height, db, surfaceRgba]);
  useGpuResource(superMaps?.biomeTex);
  useGpuResource(superMaps?.geoFieldTex);
  useGpuResource(superMaps?.macroFieldTex);

  const data = useMemo(() => {
    if (heights === null || superMaps === null) {
      return null;
    }
    const base = buildTerrainGeometry(width, height, heights, ramps, waterMask, 0);
    return sculptTerrainFeatures(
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

  // Out-of-bounds geological field: ridged mountain ranges / continuous ocean +
  // extrapolated rivers + precomputed 512x512 normal/self-shadow/biome textures.
  // Skipped on interactive software rasterizers (CI SwiftShader) to avoid 512x512
  // CPU raymarch baking and full-screen outskirts shading on 4-vCPU runners.
  const outskirtsField = useMemo(() => {
    if (software || heights === null || theme.terrain.skirtCells <= 0) {
      return null;
    }
    return createOutskirtsField(
      width,
      height,
      heights,
      ramps,
      theme.terrain.skirtCells,
      surfaceRgba,
    );
  }, [software, heights, width, height, ramps, theme.terrain.skirtCells, surfaceRgba]);

  const outskirtsTextures = useMemo(() => {
    if (outskirtsField === null) {
      return null;
    }
    return outskirtsField.bakeTextures(theme.lighting.sunDir);
  }, [outskirtsField, theme.lighting.sunDir]);

  const outskirtsGeometry = useMemo(() => {
    if (heights === null || outskirtsField === null || theme.terrain.skirtCells <= 0) {
      return null;
    }
    const out = buildOutskirtsGeometry(
      width,
      height,
      heights,
      ramps,
      theme.terrain.skirtCells,
      outskirtsField,
    );
    if (out.indices.length === 0) {
      return null;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(out.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(out.indices, 1));
    geo.computeVertexNormals();
    return geo;
  }, [heights, width, height, ramps, theme.terrain.skirtCells, outskirtsField]);

  useGpuResource(geometry);

  useGpuResource(outskirtsGeometry);
  useGpuResource(outskirtsTextures);

  const depositTex = useMemo(() => createRedDepositTexture(width, height), [width, height]);
  useGpuResource(depositTex);
  const rampTex = useMemo(
    () => createRampMaskTexture(ramps, width, height),
    [ramps, width, height],
  );
  useGpuResource(rampTex);

  // Separate Playfield and Outskirts material instances keep each fragment
  // shader cleanly under WebGPU's 16 sampled-texture-per-stage hardware limit.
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
      fog,
      cover,
      surfaceMap: superMaps.biomeTex,
      geoFieldMap: superMaps.geoFieldTex,
      macroFieldMap: superMaps.macroFieldTex,
      rampMap: rampTex,
      depositMap: depositTex,
    });
  }, [hasHeights, superMaps, theme, width, height, fog, cover, rampTex, depositTex]);

  const outskirtsThemed = useMemo(() => {
    if (!hasHeights || outskirtsTextures === null) {
      return null;
    }
    return createOutskirtsTerrainMaterial(theme, {
      heightMin: 0,
      heightMax: HEIGHT_RAMP_LEVELS * HEIGHT_STEP,
      mapWidth: width,
      mapHeight: height,
      fog,
      outskirts: outskirtsTextures,
    });
  }, [hasHeights, theme, width, height, fog, outskirtsTextures]);

  useGpuResource(themed?.material);
  useGpuResource(outskirtsThemed?.material);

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
    if (outskirtsThemed !== null) {
      updateOutskirtsDynamicUniforms(outskirtsThemed.uniforms);
    }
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
          {...(outskirtsThemed !== null
            ? { material: outskirtsThemed.material }
            : themed !== null
              ? { material: themed.material }
              : {})}
        />
      )}
    </>
  );
}
