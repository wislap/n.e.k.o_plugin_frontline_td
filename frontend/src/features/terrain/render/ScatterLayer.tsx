// Deterministic world dressing (visual-slice item 3): render-only scatter
// props placed by per-cell integer hash — never Math.random, so frames
// don't shimmer. One InstancedMesh per prop type keeps draw calls bounded.
// Scatter instances own snapshot comparisons and the compacted mesh buffers.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { isSoftwareRenderer, VISUAL } from '../../../render/theme/index';
import { waitForSceneFrame, type SceneContext, type SceneLayerProps } from '../../../render/scene';
import { useGpuResource } from '../../../render/use-gpu-resource';
import { useCameraStore } from '../../../client/camera-store';
import { useUiStore } from '../../../client/ui-store';
import { cameraTransitionState } from '../../../render/camera-transition';
import { isCaptureMode, renderNowMs } from '../../../client/capture-mode';
import {
  computeProps,
  createGrassMaterial,
  createPropMaterials,
  createScatterTransitionUniforms,
  propPalette,
  type PropKind,
  type ScatterTransitionUniforms,
} from './scatter-assets';
import {
  createGrassGeometry,
  createOreClusterGeometry,
  createRockGeometry,
  createShrubGeometry,
} from './scatter-geometries';
import { createScatterInstances, SCATTER_MESH_PREFIX, type MeadowTint } from './scatter-instances';
import { HEIGHT_RAMP_LEVELS } from './themed-material';

const ATTACH_MATERIAL = 'material';
const NO_RAYCAST: THREE.Object3D['raycast'] = () => {};
const SCATTER_FADE_END_BLEND = 0.78;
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

// Placement only depends on static map content. Compute it while the map
// worker is busy, outside both the initial lighting setup and overlay mount.
export async function prepareScatterLayer(
  ctx: SceneContext,
  software: boolean,
  signal: AbortSignal,
) {
  if (!software) await waitForSceneFrame(signal);
  signal.throwIfAborted();
  const props = computeProps(VISUAL.scatter.density, ctx.map.grid, ctx.db);
  return function PreparedScatter({ ctx }: SceneLayerProps) {
    return <ScatterLayer ctx={ctx} props={props} />;
  };
}

function ScatterLayer({
  ctx,
  props,
}: SceneLayerProps & { props: ReturnType<typeof computeProps> }) {
  const { client, db, map, heights, fog } = ctx;
  const theme = VISUAL;
  const gl = useThree((s) => s.gl);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);
  // Debug-panel render-cost toggle for the meadow grass mesh.
  const showGrass = useUiStore((s) => s.renderCost.scatter);
  const effectiveShowGrass = showGrass && !software;
  const groupRef = useRef<THREE.Group>(null);
  const meadowGroupRef = useRef<THREE.Group>(null);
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

  const grassTimeRef = useRef(grassTimeUniform);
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

  const instances = useMemo(
    () => createScatterInstances({ db, grid, heights, props, meadowTint }),
    [db, grid, heights, props, meadowTint],
  );

  useLayoutEffect(() => {
    if (groupRef.current !== null) instances.bind(groupRef.current);
  }, [instances, effectiveShowGrass]);

  useFrame(() => {
    const latest = client.snapshots().latest;
    if (latest === null) return;
    const meadowVisible = updateScatterTransition(scatterTransition, meadowGroupRef.current);
    if (meadowVisible) grassTimeRef.current.value = renderNowMs() / 1000;
    instances.update(
      latest,
      useCameraStore.getState().center,
      useUiStore.getState().grassDensity,
      meadowVisible,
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
