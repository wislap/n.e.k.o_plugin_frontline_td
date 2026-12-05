// Drone air unit silhouette (ADR 0075): twin-wing VTOL / quad-rotor
// scout hull sharing the `aSlot` convention of robot-geometry.ts
// (0 body, 1 trim, 2 faction accent, 3 emissive) in unit-box space
// (x,z in [-0.5,0.5], base at y=0) so themed material slots apply directly.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

type PartSlot = 0 | 1 | 2 | 3;

function part(
  geo: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  slot: PartSlot,
): THREE.BufferGeometry {
  if (geo.index !== null) {
    const ni = geo.toNonIndexed();
    geo.dispose();
    geo = ni;
  }
  geo.translate(x, y, z);
  const count = geo.getAttribute('position').count;
  const slots = new Float32Array(count);
  slots.fill(slot);
  geo.setAttribute('aSlot', new THREE.BufferAttribute(slots, 1));
  return geo;
}

export function buildDroneGeometry(bevel: number): THREE.BufferGeometry {
  const r = (a: number, b: number, c: number) => Math.min(bevel, Math.min(a, b, c) * 0.12);
  const parts: THREE.BufferGeometry[] = [
    // Central fuselage pod (white shell).
    part(new RoundedBoxGeometry(0.24, 0.14, 0.54, 2, r(0.24, 0.14, 0.54)), 0, 0.24, 0, 0),
    // Under-slung sensor / weapon mount (graphite trim).
    part(new THREE.BoxGeometry(0.14, 0.08, 0.28), 0, 0.14, 0.06, 1),
    // Forward emissive sensor eye slit.
    part(new THREE.BoxGeometry(0.14, 0.05, 0.04), 0, 0.24, 0.28, 3),
    // Twin swept wing spars (graphite trim).
    part(new THREE.BoxGeometry(0.86, 0.05, 0.14), 0, 0.26, -0.02, 1),
    // Faction accent wingtip pods (left & right).
    part(new RoundedBoxGeometry(0.12, 0.1, 0.3, 2, r(0.12, 0.1, 0.3)), -0.41, 0.26, -0.02, 2),
    part(new RoundedBoxGeometry(0.12, 0.1, 0.3, 2, r(0.12, 0.1, 0.3)), 0.41, 0.26, -0.02, 2),
    // Top rotor discs (flat graphite cylinders at wingtips).
    part(new THREE.CylinderGeometry(0.16, 0.16, 0.025, 10), -0.41, 0.33, -0.02, 1),
    part(new THREE.CylinderGeometry(0.16, 0.16, 0.025, 10), 0.41, 0.33, -0.02, 1),
    // Dorsal tail fin + faction dorsal spine.
    part(new THREE.BoxGeometry(0.06, 0.12, 0.22), 0, 0.36, -0.18, 2),
  ];
  const merged = mergeGeometries(parts, false);
  for (const p of parts) {
    p.dispose();
  }
  merged.userData['shared'] = true;
  return merged;
}
