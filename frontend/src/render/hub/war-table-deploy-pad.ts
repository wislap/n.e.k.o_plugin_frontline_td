// Diegetic 3D Deploy Launch Pad mounted cleanly along the camera-facing front
// bevel of the War Table: glows luminous orbital cyan when sector launch is
// armed, glows subdued amber when locked, depresses mechanically on click, and
// feeds a raycast target + world projection anchor for sharp HUD typography.
import * as THREE from 'three';
import { shortestAngleDelta } from './character-controller';
import { WAR_TABLE_CENTER } from './room-layout';
import { HOLO_AMBER, HOLO_CYAN } from './war-table-hologram-shaders';

const PAD_RIM_RADIUS = 1.14;
const PAD_HEIGHT_Y = WAR_TABLE_CENTER[1] - 0.145;

export interface WarTableDeployPad {
  readonly group: THREE.Group;
  update(
    timeSec: number,
    dt: number,
    camAzimuth: number,
    visible: boolean,
    enabled: boolean,
    hovered: boolean,
    pressedAtMs: number,
  ): void;
  getHitMesh(): THREE.Object3D;
  getAnchorWorldPos(out: THREE.Vector3): boolean;
  dispose(): void;
}

export function createWarTableDeployPad(): WarTableDeployPad {
  const group = new THREE.Group();
  group.name = 'WarTableDeployPad';

  const padMount = new THREE.Group();
  padMount.position.set(0, 0, PAD_RIM_RADIUS);
  padMount.rotation.x = -0.42;

  const baseGeo = new THREE.BoxGeometry(0.42, 0.036, 0.14);
  const baseMat = new THREE.MeshStandardMaterial({
    color: '#111a28',
    roughness: 0.36,
    metalness: 0.78,
  });
  const baseMesh = new THREE.Mesh(baseGeo, baseMat);

  const plateGeo = new THREE.BoxGeometry(0.37, 0.018, 0.102);
  const plateMat = new THREE.MeshStandardMaterial({
    color: '#0e364c',
    emissive: HOLO_CYAN,
    emissiveIntensity: 0.9,
    roughness: 0.25,
    metalness: 0.3,
  });
  const plateMesh = new THREE.Mesh(plateGeo, plateMat);
  plateMesh.position.y = 0.022;

  const bracketGeo = new THREE.BoxGeometry(0.39, 0.01, 0.12);
  const bracketMat = new THREE.MeshBasicMaterial({
    color: HOLO_CYAN,
    transparent: true,
    opacity: 0.65,
    wireframe: true,
  });
  const bracketMesh = new THREE.Mesh(bracketGeo, bracketMat);
  bracketMesh.position.y = 0.024;

  const hitGeo = new THREE.BoxGeometry(0.46, 0.11, 0.2);
  const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const hitMesh = new THREE.Mesh(hitGeo, hitMat);
  hitMesh.position.y = 0.02;
  hitMesh.userData = { warTableHit: { kind: 'deploy', id: 'deploy' } };

  padMount.add(baseMesh, plateMesh, bracketMesh, hitMesh);
  group.position.set(WAR_TABLE_CENTER[0], PAD_HEIGHT_Y, WAR_TABLE_CENTER[2]);
  group.add(padMount);

  const anchorScratch = new THREE.Vector3();
  let padAzimuth = -0.78;
  let visibleBlend = 0;

  return {
    group,
    update: (timeSec, dt, camAzimuth, visible, enabled, hovered, pressedAtMs) => {
      visibleBlend += ((visible ? 1 : 0) - visibleBlend) * (1 - Math.exp(-dt * 12));
      group.visible = visibleBlend > 0.02;
      if (!group.visible) {
        padAzimuth = camAzimuth;
        return;
      }

      padAzimuth += shortestAngleDelta(padAzimuth, camAzimuth) * (1 - Math.exp(-dt * 9.5));
      group.rotation.y = padAzimuth;

      const pressAgeMs =
        pressedAtMs > 0
          ? (typeof performance !== 'undefined' ? performance.now() : Date.now()) - pressedAtMs
          : 9999;
      const depress =
        pressAgeMs >= 0 && pressAgeMs < 240 ? Math.sin((pressAgeMs / 240) * Math.PI) : 0;

      const tint = enabled ? HOLO_CYAN : HOLO_AMBER;
      plateMat.emissive.set(tint);
      bracketMat.color.set(tint);

      const pulse = 0.85 + 0.15 * Math.sin(timeSec * 3.1);
      plateMat.emissiveIntensity = enabled ? (hovered ? 1.55 : 0.95) * pulse : 0.42;
      bracketMat.opacity = (hovered ? 0.92 : 0.6) * visibleBlend;

      padMount.position.y = -depress * 0.012 + (visibleBlend - 1) * 0.04;
      padMount.scale.setScalar(0.88 + 0.12 * visibleBlend);
      // Sync group & child world matrices immediately so getAnchorWorldPos() and
      // raycasting in the same frame observe the updated padAzimuth with zero lag.
      group.updateMatrixWorld();
    },
    getHitMesh: () => hitMesh,
    getAnchorWorldPos: (out) => {
      if (!group.visible) return false;
      anchorScratch.set(0, 0.045, PAD_RIM_RADIUS);
      group.localToWorld(anchorScratch);
      out.copy(anchorScratch);
      return true;
    },
    dispose: () => {
      baseGeo.dispose();
      baseMat.dispose();
      plateGeo.dispose();
      plateMat.dispose();
      bracketGeo.dispose();
      bracketMat.dispose();
      hitGeo.dispose();
      hitMat.dispose();
    },
  };
}
