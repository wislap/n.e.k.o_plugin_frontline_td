// Bind cached terrain data to this mount's Three.js resources. Materialization,
// deposit highlights, fog, tactical blend and water animation remain live.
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
import { TERRAIN_SURFACE_LAYER_ID } from '../protocol';
import { readLayer } from '../../../core/index';
import type { SceneContext, SceneLayerProps } from '../../../render/scene';
import { useGpuResource } from '../../../render/use-gpu-resource';
import type { TerrainData } from './terrain-data';
import { getTerrainPbrAtlas, type TerrainPbrAtlas } from './terrain-pbr-atlas';
import { terrainCache } from './terrain-loader';
import { buildSurfaceRgba } from './surface-fields';
import { createOutskirtsTerrainMaterial, type OutskirtsTerrainUniforms } from './outskirts-shading';
import {
  buildDepositMask,
  createSurfaceTextures,
  createOutskirtsTextures,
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

function updateTerrainDynamicUniforms(uniforms: ThemedTerrainUniforms): void {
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

function updateOutskirtsDynamicUniforms(uniforms: OutskirtsTerrainUniforms): void {
  uniforms.uTime.value = renderNowMs() / 1000;
  uniforms.uTacticalBlend.value = cameraTransitionState.blend;
}

function updateMaterializeUniform(
  uniforms: ThemedTerrainUniforms,
  originLockedRef: { current: boolean },
): void {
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
  uniforms: ThemedTerrainUniforms,
  depositTex: THREE.DataTexture,
  cache: { cargo: number | null; tex: THREE.DataTexture | null },
  surfaces: ArrayLike<number>,
  width: number,
  height: number,
  db: ContentDb,
): void {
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
function createGeometry(data: {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint16Array | Uint32Array;
}) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
  geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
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

export async function prepareTerrainMesh(
  { client, db, map, heights }: SceneContext,
  software: boolean,
  signal: AbortSignal,
) {
  const { width, height, ramps } = map.grid;
  const surfaces =
    readLayer(client.snapshots().latest, TERRAIN_SURFACE_LAYER_ID) ?? map.grid.surfaces;
  const [atlas, terrain] = await Promise.all([
    getTerrainPbrAtlas(),
    terrainCache.prepare(
      {
        width,
        height,
        heights,
        ramps,
        skirtCells: software ? 0 : VISUAL.terrain.skirtCells,
        sunDir: VISUAL.lighting.sunDir,
        surfaceRgba: buildSurfaceRgba(surfaces, width, height, db),
      },
      signal,
    ),
  ]);

  return function PreparedTerrain({ ctx }: SceneLayerProps) {
    return <TerrainMesh atlas={atlas} ctx={ctx} terrain={terrain} surfaces={surfaces} />;
  };
}

function TerrainMesh({
  atlas,
  ctx,
  terrain,
  surfaces,
}: SceneLayerProps & {
  atlas: TerrainPbrAtlas;
  terrain: TerrainData;
  surfaces: ArrayLike<number>;
}) {
  const { db, map, fog, cover } = ctx;
  const { width, height, ramps } = map.grid;
  const theme = VISUAL;
  const materializeOriginLockedRef = useRef(false);
  const depositCacheRef = useRef<{ cargo: number | null; tex: THREE.DataTexture | null }>({
    cargo: null,
    tex: null,
  });
  const surfaceTextures = useMemo(() => createSurfaceTextures(terrain.fields), [terrain]);
  useGpuResource(surfaceTextures);
  const geometry = useMemo(() => createGeometry(terrain.ground), [terrain]);
  useGpuResource(geometry);
  const waterGeometry = useMemo(() => terrain.water && createGeometry(terrain.water), [terrain]);
  useGpuResource(waterGeometry);
  const outskirtsTextures = useMemo(
    () => terrain.outskirts && createOutskirtsTextures(terrain.outskirts.fields),
    [terrain],
  );
  useGpuResource(outskirtsTextures);
  const outskirtsGeometry = useMemo(
    () => terrain.outskirts && createGeometry(terrain.outskirts.geometry),
    [terrain],
  );
  useGpuResource(outskirtsGeometry);

  const depositTex = useMemo(() => createRedDepositTexture(width, height), [width, height]);
  useGpuResource(depositTex);
  const rampTex = useMemo(
    () => createRampMaskTexture(ramps, width, height),
    [ramps, width, height],
  );
  useGpuResource(rampTex);

  // Separate Playfield and Outskirts material instances keep each fragment
  // shader cleanly under WebGPU's 16 sampled-texture-per-stage hardware limit.
  const themed = useMemo(
    () =>
      createThemedTerrainMaterial(theme, {
        atlas,
        heightMin: 0,
        heightMax: HEIGHT_RAMP_LEVELS * HEIGHT_STEP,
        mapWidth: width,
        mapHeight: height,
        fog,
        cover,
        surfaceMap: surfaceTextures.biomeTex,
        geoFieldMap: surfaceTextures.geoFieldTex,
        macroFieldMap: surfaceTextures.macroFieldTex,
        rampMap: rampTex,
        depositMap: depositTex,
      }),
    [atlas, surfaceTextures, theme, width, height, fog, cover, rampTex, depositTex],
  );

  const outskirtsThemed = useMemo(() => {
    if (outskirtsTextures === null) {
      return null;
    }
    return createOutskirtsTerrainMaterial(theme, {
      atlas,
      heightMin: 0,
      heightMax: HEIGHT_RAMP_LEVELS * HEIGHT_STEP,
      mapWidth: width,
      mapHeight: height,
      fog,
      outskirts: outskirtsTextures,
    });
  }, [atlas, theme, width, height, fog, outskirtsTextures]);

  useGpuResource(themed.material);
  useGpuResource(outskirtsThemed?.material);

  const waterBundle: WaterMaterialBundle | null = useMemo(() => {
    if (waterGeometry === null) {
      return null;
    }
    return createWaterMaterial({
      atlas,
      mapWidth: width,
      mapHeight: height,
      biomeMap: surfaceTextures.biomeTex,
      fog,
    });
  }, [atlas, surfaceTextures, waterGeometry, width, height, fog]);
  useGpuResource(waterBundle?.material);

  useFrame(() => {
    const uniforms = themed.uniforms;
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

  return (
    <>
      <mesh
        geometry={geometry}
        frustumCulled={false}
        castShadow
        receiveShadow
        material={themed.material}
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
      {outskirtsGeometry !== null && outskirtsThemed !== null && (
        // No receiveShadow: projected shadows band across the rolling
        // skirt hills, and the dim/haze mixes flatten them into dirty
        // stripes — normal-based shading alone keeps the relief soft.
        <mesh
          geometry={outskirtsGeometry}
          frustumCulled={false}
          raycast={NO_RAYCAST}
          material={outskirtsThemed.material}
        />
      )}
    </>
  );
}
