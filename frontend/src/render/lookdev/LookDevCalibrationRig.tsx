// LookDev Calibration Sphere Rig: mounts 5 physically-calibrated reference
// spheres (18% diffuse gray, satin ceramic, mirror chrome, brushed gunmetal,
// Endfield hazard paint) on a grounded dark slate plinth when ?lookdev=1 or
// ?capture=lookdev* is active. Zero impact in normal gameplay.
import { useMemo } from 'react';
import * as THREE from 'three';
import { uniform } from 'three/tsl';
import { terrainY } from '../../client/world';
import { createGroundSkirtMaterial } from '../ground-skirt-material';
import type { SceneLayerProps } from '../scene';
import { applyFtdFog, FtdStandardNodeMaterial, type FogUniforms } from '../shaders';
import { useGpuResource } from '../use-gpu-resource';
import { isLookDevMode } from './aov-debug';

interface CalibrationSphereSpec {
  readonly name: string;
  readonly color: string;
  readonly roughness: number;
  readonly metalness: number;
  readonly offsetX: number;
}

function createCalibrationMaterial(
  spec: {
    readonly color: string;
    readonly roughness: number;
    readonly metalness: number;
    readonly useColorNode?: boolean;
  },
  fog: FogUniforms,
  cacheKeyTag: string,
): FtdStandardNodeMaterial {
  const mat = new FtdStandardNodeMaterial({
    color: spec.color,
    roughness: spec.roughness,
    metalness: spec.metalness,
    ...(spec.useColorNode === true ? { colorNode: uniform(new THREE.Color(spec.color)) } : {}),
    cacheKeyTag,
  });
  applyFtdFog(mat, fog);
  return mat;
}

const SPHERE_SPECS: readonly CalibrationSphereSpec[] = [
  { name: 'cal-18pct-gray', color: '#777777', roughness: 0.88, metalness: 0.0, offsetX: -1.6 },
  { name: 'cal-satin-ceramic', color: '#d8dce0', roughness: 0.28, metalness: 0.04, offsetX: -0.8 },
  { name: 'cal-chrome', color: '#eef2f6', roughness: 0.06, metalness: 1.0, offsetX: 0.0 },
  { name: 'cal-gunmetal', color: '#4d5764', roughness: 0.34, metalness: 0.84, offsetX: 0.8 },
  { name: 'cal-hazard-yellow', color: '#FFE600', roughness: 0.32, metalness: 0.12, offsetX: 1.6 },
];

const RIG_X = 19.0;
const RIG_Z = 57.2;
const PLINTH_W = 4.2;
const PLINTH_D = 1.0;
const SKIRT_MARGIN = 0.36;
const SKIRT_W = PLINTH_W + SKIRT_MARGIN * 2;
const SKIRT_D = PLINTH_D + SKIRT_MARGIN * 2;

export function LookDevCalibrationRig({ ctx }: SceneLayerProps) {
  const active = isLookDevMode();
  const { heights, map, fog } = ctx;
  const { width, height, ramps } = map.grid;

  const baseY = useMemo(
    () => terrainY(heights, width, height, RIG_X, RIG_Z, ramps),
    [heights, width, height, ramps],
  );

  const sphereGeo = useMemo(
    () => (active ? new THREE.SphereGeometry(0.32, 32, 24) : null),
    [active],
  );
  // Sunk 0.08m into terrain (0.22m tall centered at y=0.03 -> top at 0.14m, bottom at -0.08m)
  // so shadow-map bias never produces a detached hairline underneath the front lip.
  const plinthGeo = useMemo(
    () => (active ? new THREE.BoxGeometry(PLINTH_W, 0.22, PLINTH_D) : null),
    [active],
  );
  const skirtGeo = useMemo(() => {
    if (!active) return null;
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    return geo;
  }, [active]);
  useGpuResource(sphereGeo);
  useGpuResource(plinthGeo);
  useGpuResource(skirtGeo);

  const plinthMat = useMemo(() => {
    if (!active) return null;
    return createCalibrationMaterial(
      { color: '#2e3540', roughness: 0.62, metalness: 0.26 },
      fog,
      'lookdev-plinth',
    );
  }, [active, fog]);
  const skirtMat = useMemo(() => {
    if (!active) return null;
    return createGroundSkirtMaterial({
      margin: SKIRT_MARGIN,
      fixedSize: [SKIRT_W, SKIRT_D],
      fog,
    });
  }, [active, fog]);
  useGpuResource(plinthMat);
  useGpuResource(skirtMat);

  const sphereMats = useMemo(() => {
    if (!active) return [];
    return SPHERE_SPECS.map((spec) =>
      createCalibrationMaterial({ ...spec, useColorNode: true }, fog, `lookdev-${spec.name}`),
    );
  }, [active, fog]);
  useGpuResource(sphereMats);

  if (
    !active ||
    sphereGeo === null ||
    plinthGeo === null ||
    skirtGeo === null ||
    plinthMat === null ||
    skirtMat === null
  ) {
    return null;
  }

  return (
    <group position={[RIG_X, baseY, RIG_Z]}>
      <mesh
        geometry={skirtGeo}
        material={skirtMat}
        position={[0, 0.012, 0]}
        scale={[SKIRT_W, 1, SKIRT_D]}
        receiveShadow
      />
      <mesh
        geometry={plinthGeo}
        material={plinthMat}
        position={[0, 0.03, 0]}
        castShadow
        receiveShadow
      />
      {SPHERE_SPECS.map((spec, i) => {
        const mat = sphereMats[i];
        if (mat === undefined) return null;
        return (
          <mesh
            key={spec.name}
            geometry={sphereGeo}
            material={mat}
            position={[spec.offsetX, 0.48, 0]}
            castShadow
            receiveShadow
          />
        );
      })}
    </group>
  );
}
