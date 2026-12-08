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
  buildSurfaceRgba,
  createRedDepositTexture,
  createRgbaSurfaceTexture,
  resolveRequiredDepositCargo,
} from './surface-texture';
import {
  createThemedTerrainMaterial,
  HEIGHT_RAMP_LEVELS,
  type ThemedTerrainUniforms,
} from './themed-material';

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

  const data = useMemo(() => {
    if (heights === null) {
      return null;
    }
    return buildTerrainGeometry(width, height, heights, ramps, waterMask);
  }, [heights, width, height, ramps, waterMask]);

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

  const surfaceTex = useMemo(
    () => createRgbaSurfaceTexture(surfaceRgba, width, height),
    [surfaceRgba, width, height],
  );
  useGpuResource(surfaceTex);

  const depositTex = useMemo(() => createRedDepositTexture(width, height), [width, height]);
  useGpuResource(depositTex);

  // The same material instance serves the outskirts skirt mesh (in-bounds
  // cells see dOut = 0 so the haze fade is a no-op there).
  const hasHeights = heights !== null;
  const themed = useMemo(() => {
    if (!hasHeights) {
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
      surfaceMap: surfaceTex,
      depositMap: depositTex,
    });
  }, [hasHeights, theme, width, height, fog, cover, surfaceTex, depositTex]);

  useGpuResource(themed?.material);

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
