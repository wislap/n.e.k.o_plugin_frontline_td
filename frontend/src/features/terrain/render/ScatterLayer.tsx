// Deterministic world dressing (visual-slice item 3): render-only scatter
// props placed by per-cell integer hash — never Math.random, so frames
// don't shimmer. One InstancedMesh per prop type keeps draw calls bounded.
// Props are hidden under structures, roads, roadworks and salvage by an
// occupancy mask rebuilt whenever those channel identities change.
// Placement, geometries, materials and the matrix writer live in
// scatter-assets.ts.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { isSoftwareRenderer, VISUAL } from '../../../render/theme/index';
import { InstanceWriter } from '../../../render/instance-writer';
import type { SceneLayerProps } from '../../../render/scene';
import { useGpuResource } from '../../../render/use-gpu-resource';
import { useCameraStore } from '../../../client/camera-store';
import { useUiStore } from '../../../client/ui-store';
import { cameraTransitionState } from '../../../render/camera-transition';
import { RoadWorksChannel, SalvageChannel, StructuresChannel } from '../../construction/protocol';
import { ROAD_LAYER_ID } from '../../logistics/protocol';
import { VISION_STATE_LAYER_ID } from '../../vision/protocol';
import { isCaptureMode, renderNowMs } from '../../../client/capture-mode';
import {
  applyScatter,
  computeProps,
  createGrassMaterial,
  createPropMaterials,
  createScatterTransitionUniforms,
  ensureScatterInstanceColors,
  propPalette,
  SCATTER_MESH_PREFIX,
  type MeadowTint,
  type PropKind,
  type ScatterTransitionUniforms,
} from './scatter-assets';
import {
  createGrassGeometry,
  createOreClusterGeometry,
  createRockGeometry,
  createShrubGeometry,
} from './scatter-geometries';
import { HEIGHT_RAMP_LEVELS } from './themed-material';
import { readChannel, readLayer } from '../../../core/index';

const ATTACH_MATERIAL = 'material';
const NO_RAYCAST: THREE.Object3D['raycast'] = () => {};
const SCATTER_FADE_END_BLEND = 0.78;
const ALL_PROP_KINDS: readonly PropKind[] = ['grass', 'flower', 'stone', 'ore', 'shrub'];
const LANDMARK_PROP_KINDS: readonly PropKind[] = ['stone', 'ore', 'shrub'];
const MEADOW_PROP_KINDS: readonly PropKind[] = ['grass', 'flower'];
const FLOWER_ONLY_KINDS: readonly PropKind[] = ['flower'];
const GRASS_ONLY_KINDS: readonly PropKind[] = ['grass'];

interface MeadowCache {
  cameraCell: number | null;
  density: number;
  showGrass: boolean;
}

export function selectScatterKinds(
  meadow: MeadowCache,
  worldDirty: boolean,
  meadowVisible: boolean,
  cameraCell: number,
  density: number,
  showGrass: boolean,
): readonly PropKind[] | null {
  if (!meadowVisible) {
    // Tactical view updates landmarks only. Invalidate the meadow even if
    // the camera stays still until we switch back to 3D.
    if (worldDirty) meadow.cameraCell = null;
    return worldDirty ? LANDMARK_PROP_KINDS : null;
  }
  const moved = meadow.cameraCell !== cameraCell;
  const grassDirty = meadow.density !== density || meadow.showGrass !== showGrass;
  meadow.cameraCell = cameraCell;
  meadow.density = density;
  meadow.showGrass = showGrass;
  if (worldDirty) return ALL_PROP_KINDS;
  if (moved) return showGrass ? MEADOW_PROP_KINDS : FLOWER_ONLY_KINDS;
  return grassDirty ? GRASS_ONLY_KINDS : null;
}

function updateScatterTransition(
  uniforms: ScatterTransitionUniforms,
  meadowGroup: THREE.Group | null,
): boolean {
  const t = Math.max(0, Math.min(1, cameraTransitionState.blend / SCATTER_FADE_END_BLEND));
  const presence = 1 - t * t * (3 - 2 * t);
  uniforms.presence.value = presence;
  const visible = presence > 0.001;
  if (meadowGroup !== null) {
    meadowGroup.visible = visible;
  }
  return visible;
}

export function ScatterLayer({ ctx }: SceneLayerProps) {
  const { client, db, map, heights, fog } = ctx;
  const theme = VISUAL;
  const gl = useThree((s) => s.gl);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);
  // Debug-panel render-cost toggle for the meadow grass mesh.
  const showGrass = useUiStore((s) => s.renderCost.scatter);
  const effectiveShowGrass = showGrass && !software;
  const groupRef = useRef<THREE.Group>(null);
  const meadowGroupRef = useRef<THREE.Group>(null);
  const writerRef = useRef(new InstanceWriter());
  const colorRef = useRef(new THREE.Color());
  const occupiedRef = useRef<Uint8Array | null>(null);
  const meadowRef = useRef<MeadowCache>({ cameraCell: null, density: 0, showGrass: false });
  const watchedRef = useRef<readonly unknown[]>([]);
  const grassTimeRef = useRef<{ value: number } | null>(null);

  // Terrain-matched grass tint: locked to TerrainMesh's fixed multi-level elevation ramp.
  const meadowTint = useMemo(
    (): MeadowTint => ({
      rampLow: new THREE.Color(theme.terrain.rampLow),
      rampHigh: new THREE.Color(theme.terrain.rampHigh),
      hMin: 0,
      hMax: HEIGHT_RAMP_LEVELS,
    }),
    [theme.terrain.rampLow, theme.terrain.rampHigh],
  );

  const palette = useMemo(() => propPalette(theme), [theme]);
  const scatterTransition = useMemo(() => createScatterTransitionUniforms(), []);
  const grassGeo = useMemo(() => createGrassGeometry(), []);
  const stoneGeo = useMemo(() => createRockGeometry(0.13, 53), []);
  const oreGeo = useMemo(() => createOreClusterGeometry(), []);
  const shrubGeo = useMemo(() => createShrubGeometry(), []);
  const { material: grassMat, uTime: grassTimeUniform } = useMemo(
    () => createGrassMaterial(palette.grass, fog, scatterTransition),
    [palette.grass, fog, scatterTransition],
  );
  const propMats = useMemo(
    () => createPropMaterials(palette, fog, scatterTransition),
    [palette, fog, scatterTransition],
  );

  useEffect(() => {
    grassTimeRef.current = grassTimeUniform;
  }, [grassTimeUniform]);
  useGpuResource(grassMat);
  useGpuResource(propMats);
  useGpuResource(grassGeo);
  useGpuResource(stoneGeo);
  useGpuResource(oreGeo);
  useGpuResource(shrubGeo);

  const grid = map.grid;

  const props = useMemo(
    () => computeProps(theme.scatter.density, grid, db),
    [theme.scatter.density, grid, db],
  );

  // Pre-allocate instanceColor buffers before WebGPURenderer's first render or
  // prewarm so fog-hidden meshes never lock a color-less pipeline variant.
  useLayoutEffect(() => {
    ensureScatterInstanceColors(groupRef.current);
  }, [props, effectiveShowGrass]);

  useFrame(() => {
    const latest = client.snapshots().latest;
    const group = groupRef.current;
    if (latest === null || group === null) {
      return;
    }
    // Fade ONLY decorative grass & flowers smoothly into the ground as
    // cameraTransitionState.blend goes 0 -> 0.78; landmarks stay visible.
    const meadowVisible = updateScatterTransition(scatterTransition, meadowGroupRef.current);
    const structures = readChannel(latest, StructuresChannel) ?? undefined;
    const salvage = readChannel(latest, SalvageChannel) ?? undefined;
    const roadworks = readChannel(latest, RoadWorksChannel) ?? undefined;
    const road = readLayer(latest, ROAD_LAYER_ID) ?? undefined;
    const vision = readLayer(latest, `${VISION_STATE_LAYER_ID}#${latest.observer}`) ?? undefined;
    // Re-filter distance-culled meadow props when the camera focus crosses
    // ~4 cells, without rebuilding occupancy or re-uploading static landmarks.
    const camState = useCameraStore.getState();
    const camCenter = camState.center;
    const camQ = Math.floor(camCenter.x / 4) * 4096 + Math.floor(camCenter.y / 4);
    const grassDensity = useUiStore.getState().grassDensity;
    const watched = watchedRef.current;
    const occDirty =
      occupiedRef.current === null ||
      watched[0] !== structures ||
      watched[1] !== salvage ||
      watched[2] !== roadworks ||
      watched[3] !== road;
    const worldDirty =
      occDirty || watched[4] !== vision || watched[5] !== heights || watched[6] !== props;
    const kinds = selectScatterKinds(
      meadowRef.current,
      worldDirty,
      meadowVisible,
      camQ,
      grassDensity,
      effectiveShowGrass,
    );
    if (meadowVisible && grassTimeRef.current !== null) {
      grassTimeRef.current.value = renderNowMs() / 1000;
    }
    if (kinds === null) return;
    if (worldDirty) {
      watchedRef.current = [structures, salvage, roadworks, road, vision, heights, props];
    }

    const cells = grid.width * grid.height;
    const occupied = (occupiedRef.current ??= new Uint8Array(cells));
    if (occDirty) {
      occupied.fill(0);
      if (structures !== undefined) {
        for (let i = 0; i < structures.handles.length; i++) {
          const k = db.structures.byIndex(structures.kind[i] ?? 0);
          if (k === undefined) {
            continue;
          }
          const x0 = structures.x[i] ?? 0;
          const y0 = structures.y[i] ?? 0;
          for (let dy = 0; dy < k.footprint.h; dy++) {
            for (let dx = 0; dx < k.footprint.w; dx++) {
              const cx = x0 + dx;
              const cy = y0 + dy;
              if (cx >= 0 && cx < grid.width && cy >= 0 && cy < grid.height) {
                occupied[cy * grid.width + cx] = 1;
              }
            }
          }
        }
      }
      if (road !== undefined) {
        for (let i = 0; i < cells && i < road.length; i++) {
          if ((road[i] ?? 0) >= 1) {
            occupied[i] = 1;
          }
        }
      }
      if (roadworks !== undefined) {
        const proj = roadworks.projects;
        for (let i = 0; i < proj.cells.length; i++) {
          const c = proj.cells[i] ?? 0;
          if (c >= 0 && c < cells) {
            occupied[c] = 1;
          }
        }
      }
      if (salvage !== undefined) {
        for (let i = 0; i < salvage.handles.length; i++) {
          const cx = Math.floor(salvage.x[i] ?? 0);
          const cy = Math.floor(salvage.y[i] ?? 0);
          if (cx >= 0 && cx < grid.width && cy >= 0 && cy < grid.height) {
            occupied[cy * grid.width + cx] = 1;
          }
        }
      }
    }
    applyScatter(
      group,
      props,
      occupied,
      vision,
      heights,
      grid.width,
      grid.height,
      writerRef.current,
      colorRef.current,
      effectiveShowGrass ? grassDensity : 0,
      meadowTint,
      camCenter.x,
      camCenter.y,
      { ramps: grid.ramps, kinds },
    );
  });

  const cap = (k: PropKind) => Math.max(1, props[k].length);

  return (
    <group ref={groupRef}>
      <group ref={meadowGroupRef}>
        {effectiveShowGrass && (
          <instancedMesh
            name={`${SCATTER_MESH_PREFIX}grass`}
            raycast={NO_RAYCAST}
            args={[undefined, undefined, cap('grass')]}
            frustumCulled={false}
            visible={false}
            receiveShadow
            geometry={grassGeo}
          >
            <primitive object={grassMat} attach={ATTACH_MATERIAL} />
          </instancedMesh>
        )}
        <instancedMesh
          name={`${SCATTER_MESH_PREFIX}flower`}
          raycast={NO_RAYCAST}
          args={[undefined, undefined, cap('flower')]}
          frustumCulled={false}
          visible={false}
          receiveShadow
          material={propMats.flower}
        >
          <octahedronGeometry args={[0.07, 0]} />
        </instancedMesh>
      </group>
      <instancedMesh
        name={`${SCATTER_MESH_PREFIX}stone`}
        raycast={NO_RAYCAST}
        args={[undefined, undefined, cap('stone')]}
        frustumCulled={false}
        visible={false}
        receiveShadow
        geometry={stoneGeo}
        material={propMats.stone}
      />
      <instancedMesh
        name={`${SCATTER_MESH_PREFIX}ore`}
        raycast={NO_RAYCAST}
        args={[undefined, undefined, cap('ore')]}
        frustumCulled={false}
        visible={false}
        castShadow
        receiveShadow
        geometry={oreGeo}
        material={propMats.ore}
      />
      <instancedMesh
        name={`${SCATTER_MESH_PREFIX}shrub`}
        raycast={NO_RAYCAST}
        args={[undefined, undefined, cap('shrub')]}
        frustumCulled={false}
        visible={false}
        receiveShadow
        geometry={shrubGeo}
        material={propMats.shrub}
      />
    </group>
  );
}
