// Procedural studio PMREM IBL builder for the Level-1/2 V1 Dark-Titanium
// Orbital Command Bridge (symmetric counterpart to `theme/battle-env.ts`):
// bakes a deep-space dark base with a narrow golden terminator horizon rim bar,
// twin overhead strip reflectors, aft bounce plane, and cyan holographic table
// bounce sphere.
import * as THREE from 'three';
import {
  generatePmremFromScene,
  type StagePmremRenderTarget,
  type StageRenderer,
} from '../stage-renderer';
import { HUB_SPACE_BG_HEX } from '../theme/index';

export function buildHubBridgeEnvRt(gl: StageRenderer): StagePmremRenderTarget | null {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(HUB_SPACE_BG_HEX);

  const horizonGeo = new THREE.PlaneGeometry(24, 2.2);
  const horizonMat = new THREE.MeshBasicMaterial({
    name: 'PMREM_HubEnv',
    color: new THREE.Color('#ffd4a6').multiplyScalar(0.55),
    side: THREE.DoubleSide,
  });
  const horizonMesh = new THREE.Mesh(horizonGeo, horizonMat);
  horizonMesh.position.set(0, 1.5, -16);
  envScene.add(horizonMesh);

  const stripGeo = new THREE.PlaneGeometry(0.45, 16);
  const stripMat = new THREE.MeshBasicMaterial({
    name: 'PMREM_HubEnv',
    color: '#9cc8f0',
    side: THREE.DoubleSide,
  });
  for (const sx of [-4.8, 4.8]) {
    const strip = new THREE.Mesh(stripGeo, stripMat);
    strip.position.set(sx, 8.5, 0);
    strip.rotation.x = Math.PI / 2;
    envScene.add(strip);
  }

  const holoGeo = new THREE.SphereGeometry(1.6, 12, 10);
  const holoMat = new THREE.MeshBasicMaterial({
    name: 'PMREM_HubEnv',
    color: new THREE.Color('#54f0ff').multiplyScalar(0.72),
  });
  const holoMesh = new THREE.Mesh(holoGeo, holoMat);
  holoMesh.position.set(0, -2, 0);
  envScene.add(holoMesh);

  const aftGeo = new THREE.PlaneGeometry(18, 4);
  const aftMat = new THREE.MeshBasicMaterial({
    name: 'PMREM_HubEnv',
    color: new THREE.Color('#5a7ea8').multiplyScalar(0.45),
    side: THREE.DoubleSide,
  });
  const aftMesh = new THREE.Mesh(aftGeo, aftMat);
  aftMesh.position.set(0, 3.5, 14);
  envScene.add(aftMesh);

  try {
    return generatePmremFromScene(gl, envScene, 0.04);
  } finally {
    horizonGeo.dispose();
    horizonMat.dispose();
    stripGeo.dispose();
    stripMat.dispose();
    holoGeo.dispose();
    holoMat.dispose();
    aftGeo.dispose();
    aftMat.dispose();
  }
}
