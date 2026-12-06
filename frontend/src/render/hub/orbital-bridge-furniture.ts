// Orbital bridge furniture assemblies: lightweight procedural War Table
// loading-fallback chassis (swapped seamlessly to the Cycles-baked Blender
// hero .glb once parsed), open C-frame backlit aerospace consoles with 768x384
// FUI displays, and illuminated commander wardrobe dais.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  createConsoleKeyboardTexture,
  createFuiScreenTexture,
  type FuiScreenKind,
} from './orbital-bridge-textures';
import { HUB_STATION_IDS, HUB_STATIONS, type HubStationId } from './room-layout';

export function mergeStaticGroupMeshes(
  root: THREE.Object3D,
  disposables: { dispose(): void }[],
  exclude?: ReadonlySet<THREE.Object3D>,
): void {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const relMatrix = new THREE.Matrix4();
  interface MergeBucket {
    readonly material: THREE.Material;
    readonly castShadow: boolean;
    readonly receiveShadow: boolean;
    readonly renderOrder: number;
    readonly meshes: THREE.Mesh[];
  }
  const buckets = new Map<string, MergeBucket>();
  const candidates: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (!('isMesh' in obj) || (obj as { isMesh?: unknown }).isMesh !== true) return;
    const mesh = obj as THREE.Mesh;
    if (exclude?.has(mesh) || Array.isArray(mesh.material)) return;
    candidates.push(mesh);
  });
  for (const mesh of candidates) {
    const mat = mesh.material as THREE.Material;
    const key = `${mat.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}`;
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        material: mat,
        castShadow: mesh.castShadow,
        receiveShadow: mesh.receiveShadow,
        renderOrder: mesh.renderOrder,
        meshes: [],
      };
      buckets.set(key, bucket);
    }
    bucket.meshes.push(mesh);
  }
  for (const bucket of buckets.values()) {
    if (bucket.meshes.length < 2) continue;
    let hasIndexed = false;
    let hasNonIndexed = false;
    let commonAttrs: string[] | null = null;
    for (const m of bucket.meshes) {
      if (m.geometry.index !== null) hasIndexed = true;
      else hasNonIndexed = true;
      const keys = Object.keys(m.geometry.attributes);
      commonAttrs = commonAttrs === null ? keys : commonAttrs.filter((k) => keys.includes(k));
    }
    const mustDeindex = hasIndexed && hasNonIndexed;
    const keepAttrs = new Set(commonAttrs ?? ['position']);
    const baked: THREE.BufferGeometry[] = [];
    for (const m of bucket.meshes) {
      const src = m.geometry;
      const g = mustDeindex && src.index !== null ? src.toNonIndexed() : src.clone();
      for (const attrName of Object.keys(g.attributes)) {
        if (!keepAttrs.has(attrName)) g.deleteAttribute(attrName);
      }
      relMatrix.multiplyMatrices(invRoot, m.matrixWorld);
      g.applyMatrix4(relMatrix);
      baked.push(g);
    }
    const merged = mergeGeometries(baked, false) as THREE.BufferGeometry | null;
    for (const g of baked) g.dispose();
    if (merged === null) continue;
    merged.computeBoundingSphere();
    for (const m of bucket.meshes) m.removeFromParent();
    const mergedMesh = new THREE.Mesh(merged, bucket.material);
    mergedMesh.castShadow = bucket.castShadow;
    mergedMesh.receiveShadow = bucket.receiveShadow;
    mergedMesh.renderOrder = bucket.renderOrder;
    disposables.push(merged);
    root.add(mergedMesh);
  }
}

export interface FurnitureAssembly {
  readonly group: THREE.Group;
  dispose(): void;
}

function createOctagonRingShape(outerR: number, innerR: number): THREE.Shape {
  const shape = new THREE.Shape();
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const x = Math.cos(a) * outerR;
    const y = Math.sin(a) * outerR;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();

  const hole = new THREE.Path();
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const x = Math.cos(a) * innerR;
    const y = Math.sin(a) * innerR;
    if (i === 0) hole.moveTo(x, y);
    else hole.lineTo(x, y);
  }
  hole.closePath();
  shape.holes.push(hole);
  return shape;
}

export function buildWarTableFallbackChassis(
  darkMetalMat: THREE.Material,
  brushedHullMat: THREE.Material,
  software: boolean,
): FurnitureAssembly {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];

  const baseCollarGeo = new THREE.CylinderGeometry(1.26, 1.44, 0.14, 8);
  const baseCollar = new THREE.Mesh(baseCollarGeo, darkMetalMat);
  baseCollar.position.y = 0.07;
  baseCollar.castShadow = !software;
  baseCollar.receiveShadow = true;
  disposables.push(baseCollarGeo);
  group.add(baseCollar);

  const corePedestalGeo = new THREE.CylinderGeometry(0.74, 0.92, 0.62, 8);
  const corePedestal = new THREE.Mesh(corePedestalGeo, brushedHullMat);
  corePedestal.position.y = 0.38;
  corePedestal.castShadow = !software;
  corePedestal.receiveShadow = true;
  disposables.push(corePedestalGeo);
  group.add(corePedestal);

  const collarShape = createOctagonRingShape(1.64, 1.1);
  const collarGeo = new THREE.ExtrudeGeometry(collarShape, {
    depth: 0.14,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.025,
    bevelSegments: 2,
  });
  collarGeo.rotateX(Math.PI / 2);
  const collarMesh = new THREE.Mesh(collarGeo, brushedHullMat);
  collarMesh.position.y = 0.87;
  collarMesh.castShadow = !software;
  collarMesh.receiveShadow = true;
  disposables.push(collarGeo);
  group.add(collarMesh);

  const lensGeo = new THREE.CylinderGeometry(1.1, 1.02, 0.04, 16);
  const lensMat = new THREE.MeshStandardMaterial({
    color: '#030811',
    roughness: 0.72,
    metalness: 0.12,
  });
  const lensMesh = new THREE.Mesh(lensGeo, lensMat);
  lensMesh.position.y = 0.76;
  disposables.push(lensGeo, lensMat);
  group.add(lensMesh);

  mergeStaticGroupMeshes(group, disposables);

  return {
    group,
    dispose: () => {
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}

export function buildBridgeConsole(
  side: -1 | 1,
  screenKindA: FuiScreenKind,
  screenKindB: FuiScreenKind,
  accentHex: string,
  hazardHex: string,
  holoHex: string,
  darkMetalMat: THREE.Material,
  hullMat: THREE.Material,
  accentMat: THREE.Material,
  software: boolean,
): FurnitureAssembly {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];

  const legGeo = new THREE.BoxGeometry(0.16, 0.84, 0.22);
  const kickGeo = new THREE.BoxGeometry(0.05, 0.03, 2.0);
  const footGeo = new THREE.BoxGeometry(0.95, 0.08, 0.26);
  disposables.push(legGeo, kickGeo, footGeo);

  for (const lz of [-0.88, 0.88]) {
    const leg = new THREE.Mesh(legGeo, darkMetalMat);
    leg.position.set(side * 0.22, 0.42, lz);
    leg.rotation.z = side * 0.12;
    leg.castShadow = !software;
    group.add(leg);

    const foot = new THREE.Mesh(footGeo, darkMetalMat);
    foot.position.set(0, 0.04, lz);
    foot.castShadow = !software;
    foot.receiveShadow = true;
    group.add(foot);
  }

  const spineGeo = new THREE.BoxGeometry(0.42, 0.56, 1.95);
  const spine = new THREE.Mesh(spineGeo, hullMat);
  spine.position.set(side * 0.24, 0.44, 0);
  spine.castShadow = !software;
  disposables.push(spineGeo);
  group.add(spine);

  const underLight = new THREE.Mesh(kickGeo, accentMat);
  underLight.position.set(side * -0.45, 0.05, 0);
  group.add(underLight);

  const deskGeo = new THREE.BoxGeometry(1.12, 0.065, 2.32);
  const desk = new THREE.Mesh(deskGeo, darkMetalMat);
  desk.position.set(side * -0.08, 0.87, 0);
  desk.rotation.z = side * 0.06;
  desk.castShadow = !software;
  desk.receiveShadow = true;
  disposables.push(deskGeo);
  group.add(desk);

  const deskRimGeo = new THREE.BoxGeometry(0.025, 0.02, 2.26);
  const deskRim = new THREE.Mesh(deskRimGeo, accentMat);
  deskRim.position.set(side * -0.64, 0.85, 0);
  disposables.push(deskRimGeo);
  group.add(deskRim);

  const kbTex = createConsoleKeyboardTexture(accentHex, hazardHex);
  const kbMat = new THREE.MeshStandardMaterial({
    map: kbTex.map,
    emissiveMap: kbTex.emissiveMap,
    emissive: '#ffffff',
    emissiveIntensity: 1.0,
    roughness: 0.35,
    metalness: 0.4,
  });
  const kbPlaneGeo = new THREE.PlaneGeometry(0.86, 0.44);
  disposables.push(kbTex, kbMat, kbPlaneGeo);

  for (const kz of [-0.52, 0.54]) {
    const kbMesh = new THREE.Mesh(kbPlaneGeo, kbMat);
    kbMesh.position.set(side * -0.18, 0.905, kz);
    kbMesh.rotation.order = 'YXZ';
    kbMesh.rotation.y = side === -1 ? Math.PI / 2 : -Math.PI / 2;
    kbMesh.rotation.x = -Math.PI / 2 + 0.06;
    group.add(kbMesh);
  }

  const texA = createFuiScreenTexture(screenKindA, accentHex, hazardHex);
  const texB = createFuiScreenTexture(screenKindB, holoHex, hazardHex);
  const scrMatA = new THREE.MeshStandardMaterial({
    map: texA,
    emissiveMap: texA,
    emissive: '#ffffff',
    emissiveIntensity: 1.05,
    roughness: 0.16,
  });
  const scrMatB = new THREE.MeshStandardMaterial({
    map: texB,
    emissiveMap: texB,
    emissive: '#ffffff',
    emissiveIntensity: 1.05,
    roughness: 0.16,
  });
  const armGeo = new THREE.CylinderGeometry(0.025, 0.032, 0.36, 8);
  disposables.push(texA, texB, scrMatA, scrMatB, armGeo);

  const addMonitor = (zPos: number, width: number, mat: THREE.Material): void => {
    const arm = new THREE.Mesh(armGeo, darkMetalMat);
    arm.position.set(side * 0.24, 1.04, zPos);
    group.add(arm);

    const mount = new THREE.Group();
    mount.position.set(side * 0.16, 1.24, zPos);
    mount.rotation.order = 'YXZ';
    mount.rotation.y = side === -1 ? Math.PI / 2 : -Math.PI / 2;
    mount.rotation.x = -0.26;
    group.add(mount);

    const frameGeo = new THREE.BoxGeometry(width + 0.05, 0.5, 0.035);
    const glassGeo = new THREE.PlaneGeometry(width, 0.45);
    disposables.push(frameGeo, glassGeo);
    const frame = new THREE.Mesh(frameGeo, darkMetalMat);
    const glass = new THREE.Mesh(glassGeo, mat);
    glass.position.z = 0.022;
    mount.add(frame, glass);
  };

  addMonitor(-0.54, 0.94, scrMatA);
  addMonitor(0.56, 0.88, scrMatB);

  mergeStaticGroupMeshes(group, disposables);

  return {
    group,
    dispose: () => {
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}

export function buildWardrobeDais(
  accentHex: string,
  darkMetalMat: THREE.Material,
  hullMat: THREE.Material,
  accentMat: THREE.Material,
  software: boolean,
): FurnitureAssembly {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];

  const daisBaseGeo = new THREE.CylinderGeometry(1.42, 1.56, 0.14, 24);
  const daisBase = new THREE.Mesh(daisBaseGeo, darkMetalMat);
  daisBase.position.y = 0.07;
  daisBase.receiveShadow = true;
  disposables.push(daisBaseGeo);
  group.add(daisBase);

  const daisTopGeo = new THREE.CylinderGeometry(1.26, 1.32, 0.04, 24);
  const daisTop = new THREE.Mesh(daisTopGeo, hullMat);
  daisTop.position.y = 0.16;
  daisTop.receiveShadow = true;
  disposables.push(daisTopGeo);
  group.add(daisTop);

  const ringGeo = new THREE.RingGeometry(1.22, 1.28, 36);
  const ringMat = new THREE.MeshBasicMaterial({
    color: accentHex,
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.184;
  disposables.push(ringGeo, ringMat);
  group.add(ring);

  const mirrorGroup = new THREE.Group();
  mirrorGroup.position.set(-0.72, 1.48, 0.78);
  mirrorGroup.rotation.y = 0.64;
  group.add(mirrorGroup);

  const frameGeo = new THREE.BoxGeometry(1.44, 2.58, 0.12);
  const frame = new THREE.Mesh(frameGeo, darkMetalMat);
  frame.castShadow = !software;
  disposables.push(frameGeo);
  mirrorGroup.add(frame);

  const glassGeo = new THREE.PlaneGeometry(1.22, 2.34);
  const mirrorMat = new THREE.MeshStandardMaterial({
    color: '#9ec8e8',
    roughness: 0.14,
    metalness: 0.86,
    emissive: accentHex,
    emissiveIntensity: 0.12,
  });
  const glass = new THREE.Mesh(glassGeo, mirrorMat);
  glass.position.z = 0.064;
  disposables.push(glassGeo, mirrorMat);
  mirrorGroup.add(glass);

  const headerBarGeo = new THREE.BoxGeometry(1.36, 0.045, 0.05);
  const headerBar = new THREE.Mesh(headerBarGeo, accentMat);
  headerBar.position.set(0, 1.31, 0.04);
  disposables.push(headerBarGeo);
  mirrorGroup.add(headerBar);

  mergeStaticGroupMeshes(group, disposables);

  return {
    group,
    dispose: () => {
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}

export interface StaticStationShowcaseItem {
  readonly unlocked: boolean;
  readonly geometry: THREE.BufferGeometry;
}

const PILLAR_Z_OFFSETS = [-1.05, 0, 1.05] as const;

export function buildStationArchitectureAssembly(
  showcase: readonly StaticStationShowcaseItem[],
  doctrineCounts: readonly [number, number, number],
  mats: {
    readonly darkMetalMat: THREE.Material;
    readonly warmAccentMat: THREE.Material;
    readonly pedestalMetal: THREE.Material;
    readonly brushedBrass: THREE.Material;
    readonly foundryUnlocked: THREE.Material;
    readonly pillarActive: readonly THREE.Material[];
    readonly pillarDim: readonly THREE.Material[];
  },
  software: boolean,
): FurnitureAssembly {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];

  // Foundry bay static gantry, pedestals, and unlocked showcase models
  const foundryGroup = new THREE.Group();
  foundryGroup.position.set(-7.8, 0, -1.1);
  group.add(foundryGroup);

  const foundryPedGeo = new THREE.BoxGeometry(2.5, 0.32, 4.4);
  const foundryPed = new THREE.Mesh(foundryPedGeo, mats.pedestalMetal);
  foundryPed.position.set(-0.35, 0.16, 0);
  foundryPed.receiveShadow = true;
  foundryPed.castShadow = !software;
  foundryGroup.add(foundryPed);

  const gantryWallGeo = new THREE.BoxGeometry(0.24, 3.2, 4.3);
  const gantryWall = new THREE.Mesh(gantryWallGeo, mats.darkMetalMat);
  gantryWall.position.set(-1.45, 1.75, 0);
  foundryGroup.add(gantryWall);

  const gantryCanopyGeo = new THREE.BoxGeometry(2.0, 0.16, 4.3);
  const gantryCanopy = new THREE.Mesh(gantryCanopyGeo, mats.darkMetalMat);
  gantryCanopy.position.set(-0.55, 3.3, 0);
  foundryGroup.add(gantryCanopy);

  const gantryLightGeo = new THREE.BoxGeometry(0.14, 0.04, 3.7);
  const gantryLight = new THREE.Mesh(gantryLightGeo, mats.warmAccentMat);
  gantryLight.position.set(-0.35, 3.2, 0);
  foundryGroup.add(gantryLight);

  const showcasePedGeo = new THREE.CylinderGeometry(0.3, 0.35, 0.24, 12);
  disposables.push(foundryPedGeo, gantryWallGeo, gantryCanopyGeo, gantryLightGeo, showcasePedGeo);

  const limit = Math.min(6, showcase.length);
  for (let idx = 0; idx < limit; idx += 1) {
    const item = showcase[idx];
    if (item === undefined) continue;
    const slot = new THREE.Group();
    slot.position.set(-0.8 + (idx % 2) * 0.85, 0.36, (Math.floor(idx / 2) - 1) * 1.28);
    foundryGroup.add(slot);

    const brassPed = new THREE.Mesh(showcasePedGeo, mats.brushedBrass);
    brassPed.position.set(0, 0.12, 0);
    slot.add(brassPed);

    if (item.unlocked) {
      const model = new THREE.Mesh(item.geometry, mats.foundryUnlocked);
      model.position.set(0, 0.28, 0);
      model.scale.setScalar(0.22);
      model.castShadow = !software;
      slot.add(model);
    }
  }

  // Academy pedestal, brass bases, and doctrine pillars
  const academyGroup = new THREE.Group();
  academyGroup.position.set(7.8, 0, -1.1);
  group.add(academyGroup);

  const academyPedGeo = new THREE.BoxGeometry(2.3, 0.32, 4.3);
  const academyPed = new THREE.Mesh(academyPedGeo, mats.pedestalMetal);
  academyPed.position.set(0.45, 0.16, 0);
  academyPed.receiveShadow = true;
  academyPed.castShadow = !software;
  academyGroup.add(academyPed);

  const academyBrassGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.16, 16);
  disposables.push(academyPedGeo, academyBrassGeo);

  for (let idx = 0; idx < PILLAR_Z_OFFSETS.length; idx += 1) {
    const pz = PILLAR_Z_OFFSETS[idx];
    if (pz === undefined) continue;
    const count = doctrineCounts[idx] ?? 0;
    const activeCol = count > 0;
    const pillarH = activeCol ? 1.15 + Math.min(3, count) * 0.28 : 0.65;
    const pillarMat =
      (activeCol ? mats.pillarActive[idx] : mats.pillarDim[idx]) ?? mats.darkMetalMat;

    const slot = new THREE.Group();
    slot.position.set(0.72, 0.34, pz);
    academyGroup.add(slot);

    const base = new THREE.Mesh(academyBrassGeo, mats.brushedBrass);
    base.position.set(0, 0.08, 0);
    slot.add(base);

    const pillarGeo = new THREE.CylinderGeometry(0.17, 0.2, pillarH, 16);
    disposables.push(pillarGeo);
    const pillar = new THREE.Mesh(pillarGeo, pillarMat);
    pillar.position.set(0, 0.16 + pillarH / 2, 0);
    slot.add(pillar);
  }

  mergeStaticGroupMeshes(group, disposables);

  return {
    group,
    dispose: () => {
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}

export function buildStationRingsAssembly(
  ringActive: THREE.Material,
  ringIdle: THREE.Material,
  activeStation: HubStationId | null,
  nearbyStation: HubStationId | null,
): FurnitureAssembly {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];
  const outerGeo = new THREE.RingGeometry(0.48, 0.505, 48);
  const innerGeo = new THREE.RingGeometry(0.38, 0.392, 48);
  disposables.push(outerGeo, innerGeo);

  for (const id of HUB_STATION_IDS) {
    const station = HUB_STATIONS[id];
    const highlighted = activeStation === id || nearbyStation === id;
    const mat = highlighted ? ringActive : ringIdle;
    for (const geo of [outerGeo, innerGeo]) {
      const ring = new THREE.Mesh(geo, mat);
      ring.position.set(station.position[0], 0.014, station.position[2]);
      ring.rotation.set(-Math.PI / 2, 0, 0);
      group.add(ring);
    }
  }

  mergeStaticGroupMeshes(group, disposables);

  return {
    group,
    dispose: () => {
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}
