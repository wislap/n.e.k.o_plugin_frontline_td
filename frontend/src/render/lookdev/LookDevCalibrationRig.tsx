// LookDev Calibration Sphere Rig: mounts 5 physically-calibrated reference
// spheres (18% diffuse gray, satin ceramic, mirror chrome, brushed gunmetal,
// Endfield hazard paint) on a dark slate plinth when ?lookdev=1 or
// ?capture=lookdev* is active. Zero impact in normal gameplay.
import { useMemo } from 'react';
import * as THREE from 'three';
import { uniform } from 'three/tsl';
import { terrainY } from '../../client/world';
import type { SceneLayerProps } from '../scene';
import { applyFtdFog, FtdStandardNodeMaterial } from '../shaders';
import { useGpuResource } from '../use-gpu-resource';
import { isLookDevMode } from './aov-debug';

interface CalibrationSphereSpec {
  readonly name: string;
  readonly color: string;
  readonly roughness: number;
  readonly metalness: number;
  readonly offsetX: number;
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
  const plinthGeo = useMemo(
    () => (active ? new THREE.BoxGeometry(4.2, 0.14, 1.0) : null),
    [active],
  );
  useGpuResource(sphereGeo);
  useGpuResource(plinthGeo);

  const plinthMat = useMemo(() => {
    if (!active) return null;
    const mat = new FtdStandardNodeMaterial({
      color: '#232830',
      roughness: 0.65,
      metalness: 0.25,
      cacheKeyTag: 'lookdev-plinth',
    });
    applyFtdFog(mat, fog);
    return mat;
  }, [active, fog]);
  useGpuResource(plinthMat);

  const sphereMats = useMemo(() => {
    if (!active) return [];
    return SPHERE_SPECS.map((spec) => {
      const uCol = uniform(new THREE.Color(spec.color));
      const mat = new FtdStandardNodeMaterial({
        color: spec.color,
        roughness: spec.roughness,
        metalness: spec.metalness,
        colorNode: uCol,
        cacheKeyTag: `lookdev-${spec.name}`,
      });
      applyFtdFog(mat, fog);
      return mat;
    });
  }, [active, fog]);
  useGpuResource(sphereMats);

  if (!active || sphereGeo === null || plinthGeo === null || plinthMat === null) {
    return null;
  }

  return (
    <group position={[RIG_X, baseY, RIG_Z]}>
      <mesh
        geometry={plinthGeo}
        material={plinthMat}
        position={[0, 0.07, 0]}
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
