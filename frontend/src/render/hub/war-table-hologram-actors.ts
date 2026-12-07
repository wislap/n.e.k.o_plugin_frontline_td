// Diorama tactical landmark, orbital drop-pod, threat-lane trajectory, and
// instanced cluster assembly builders extracted cleanly from war-table-hologram.ts.
import * as THREE from 'three';
import type { WarTablePoiIntel } from '../../client/war-table-store';
import type { HoloPropsLibrary } from './holo-props-glb';
import type { HoloPropInstance, HubTacticalMarker } from './war-table-hologram-geo';
import { HOLO_RENDER_ORDER } from './war-table-hologram-shaders';

export interface MovingArcActor {
  readonly curve: THREE.CatmullRomCurve3;
  readonly offset: number;
  readonly speed: number;
  readonly scale: number;
}

export interface SpinNode {
  readonly obj: THREE.Object3D;
  readonly baseY: number;
  readonly spinY: number;
  readonly spinX: number;
  readonly bobAmp: number;
  readonly phase: number;
}

export interface DioramaMaterialsBundle {
  readonly hqMat: THREE.Material;
  readonly hqShieldMat: THREE.Material;
  readonly enemyMat: THREE.Material;
  readonly outpostMat: THREE.Material;
  readonly ruinMat: THREE.Material;
  readonly dropPodMat: THREE.Material;
  readonly thrusterMat: THREE.Material;
  readonly bracketMat: THREE.Material;
  readonly markerRingMat: THREE.Material;
  readonly enemyRingMat: THREE.Material;
  readonly ruinRingMat: THREE.Material;
  readonly threatArcMat: THREE.Material;
  readonly dropArcMat: THREE.Material;
  readonly shockwaveMat: THREE.Material;
  readonly craftAllyMat: THREE.Material;
  readonly craftEnemyMat: THREE.Material;
}

export interface BuiltLandmarksResult {
  readonly spinNodes: readonly SpinNode[];
  readonly allyActors: readonly MovingArcActor[];
  readonly enemyActors: readonly MovingArcActor[];
  readonly allyCraftInst: THREE.InstancedMesh | null;
  readonly enemyCraftInst: THREE.InstancedMesh | null;
  readonly hqRingMesh: THREE.Mesh;
  readonly hqInnerRingMesh: THREE.Mesh;
  readonly dropPodGroup: THREE.Group;
  readonly dropThrusterMesh: THREE.Mesh;
  readonly shockwaveMesh: THREE.Mesh;
  readonly dropCurve: THREE.CatmullRomCurve3;
}

export function resolveSectorMarkers(
  markers: readonly HubTacticalMarker[] | undefined,
  gridWidth: number,
  gridHeight: number,
): readonly HubTacticalMarker[] {
  if (markers !== undefined && markers.length > 0) {
    return markers;
  }
  return [
    { x: gridWidth * 0.14, y: gridHeight * 0.78, kind: 'hq' },
    { x: gridWidth * 0.34, y: gridHeight * 0.1, kind: 'enemy' },
    { x: gridWidth * 0.88, y: gridHeight * 0.5, kind: 'enemy' },
  ];
}

export function buildCornerBracketFrame(
  worldW: number,
  worldD: number,
  datumY: number,
  mat: THREE.Material,
  disposables: { dispose(): void }[],
): THREE.Group {
  const frameGroup = new THREE.Group();
  const hw = worldW * 0.5 + 0.025;
  const hd = worldD * 0.5 + 0.025;
  const armLen = 0.14;
  const thick = 0.005;
  const vH = 0.1;

  const hBarXGeo = new THREE.BoxGeometry(armLen, thick, thick);
  const hBarZGeo = new THREE.BoxGeometry(thick, thick, armLen);
  const vPostGeo = new THREE.BoxGeometry(thick, vH, thick);
  disposables.push(hBarXGeo, hBarZGeo, vPostGeo);

  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      const bx = new THREE.Mesh(hBarXGeo, mat);
      bx.position.set(sx * (hw - armLen * 0.5), datumY, sz * hd);
      bx.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
      const bz = new THREE.Mesh(hBarZGeo, mat);
      bz.position.set(sx * hw, datumY, sz * (hd - armLen * 0.5));
      bz.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
      const vp = new THREE.Mesh(vPostGeo, mat);
      vp.position.set(sx * hw, datumY + vH * 0.5, sz * hd);
      vp.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
      frameGroup.add(bx, bz, vp);
    }
  }
  return frameGroup;
}

export function buildInstancedClusterMesh(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  instances: readonly HoloPropInstance[],
  disposables: { dispose(): void }[],
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, instances.length);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < instances.length; i += 1) {
    const inst = instances[i];
    if (inst === undefined) continue;
    dummy.position.set(inst.x, inst.y, inst.z);
    dummy.rotation.set(0, inst.rotY, 0);
    dummy.scale.setScalar(inst.scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.renderOrder = HOLO_RENDER_ORDER.PROPS;
  disposables.push(mesh);
  return mesh;
}

export function buildSectorLandmarks(
  sectorGroup: THREE.Group,
  markers: readonly HubTacticalMarker[],
  cellToLocal: (gx: number, gy: number) => readonly [number, number, number],
  hqLocal: readonly [number, number, number],
  propsLib: HoloPropsLibrary | null,
  mats: DioramaMaterialsBundle,
  disposables: { dispose(): void }[],
): BuiltLandmarksResult {
  const spinNodes: SpinNode[] = [];
  const allyActors: MovingArcActor[] = [];
  const enemyActors: MovingArcActor[] = [];

  const fallbackDiamondGeo = new THREE.OctahedronGeometry(0.028, 0);
  const fallbackPodGeo = new THREE.ConeGeometry(0.015, 0.04, 6);
  fallbackPodGeo.rotateX(Math.PI);
  const thrusterConeGeo = new THREE.ConeGeometry(0.012, 0.036, 8);
  thrusterConeGeo.translate(0, 0.056, 0);
  const hqRingGeo = new THREE.RingGeometry(0.088, 0.098, 32);
  const hqInnerRingGeo = new THREE.RingGeometry(0.056, 0.064, 6);
  const enemyRingGeo = new THREE.RingGeometry(0.052, 0.062, 6);
  const ruinRingGeo = new THREE.RingGeometry(0.042, 0.05, 4);
  const shockwaveGeo = new THREE.PlaneGeometry(0.28, 0.28);
  disposables.push(
    fallbackDiamondGeo,
    fallbackPodGeo,
    thrusterConeGeo,
    hqRingGeo,
    hqInnerRingGeo,
    enemyRingGeo,
    ruinRingGeo,
    shockwaveGeo,
  );

  // HQ Citadel + Spinning Parabolic Radar + Geodesic Shield Canopy + Dual Recon CAP Loops
  const hqRingMesh = new THREE.Mesh(hqRingGeo, mats.markerRingMat);
  hqRingMesh.rotation.x = -Math.PI / 2;
  hqRingMesh.position.set(hqLocal[0], hqLocal[1] + 0.008, hqLocal[2]);
  hqRingMesh.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
  const hqInnerRingMesh = new THREE.Mesh(hqInnerRingGeo, mats.markerRingMat);
  hqInnerRingMesh.rotation.x = -Math.PI / 2;
  hqInnerRingMesh.position.set(hqLocal[0], hqLocal[1] + 0.011, hqLocal[2]);
  hqInnerRingMesh.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
  sectorGroup.add(hqRingMesh, hqInnerRingMesh);

  if (propsLib !== null) {
    const citadel = new THREE.Mesh(propsLib.hqCitadel, mats.hqMat);
    citadel.position.set(hqLocal[0], hqLocal[1] - 0.002, hqLocal[2]);
    citadel.scale.setScalar(0.064);
    citadel.renderOrder = HOLO_RENDER_ORDER.PROPS;
    const dish = new THREE.Mesh(propsLib.hqRadarDish, mats.hqMat);
    dish.position.set(hqLocal[0], hqLocal[1] + 0.041, hqLocal[2]);
    dish.scale.setScalar(0.036);
    dish.renderOrder = HOLO_RENDER_ORDER.PROPS;
    const dome = new THREE.Mesh(propsLib.hqShieldDome, mats.hqShieldMat);
    dome.position.set(hqLocal[0], hqLocal[1] - 0.002, hqLocal[2]);
    dome.scale.setScalar(0.098);
    dome.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
    sectorGroup.add(citadel, dish, dome);
    spinNodes.push({
      obj: dish,
      baseY: hqLocal[1] + 0.041,
      spinY: 1.35,
      spinX: 0,
      bobAmp: 0,
      phase: 0,
    });
  } else {
    const hqSpire = new THREE.Mesh(fallbackDiamondGeo, mats.hqMat);
    hqSpire.scale.set(1, 1.5, 1);
    hqSpire.position.set(hqLocal[0], hqLocal[1] + 0.06, hqLocal[2]);
    hqSpire.renderOrder = HOLO_RENDER_ORDER.PROPS;
    sectorGroup.add(hqSpire);
    spinNodes.push({
      obj: hqSpire,
      baseY: hqLocal[1] + 0.06,
      spinY: 1.0,
      spinX: 0,
      bobAmp: 0.006,
      phase: 0,
    });
  }

  for (let p = 0; p < 2; p += 1) {
    const pts: THREE.Vector3[] = [];
    const rad = 0.145 + p * 0.032;
    const alt = hqLocal[1] + 0.1 + p * 0.022;
    for (let k = 0; k < 8; k += 1) {
      const ang = (k / 8) * Math.PI * 2 * (p === 0 ? 1 : -1);
      pts.push(
        new THREE.Vector3(hqLocal[0] + Math.cos(ang) * rad, alt, hqLocal[2] + Math.sin(ang) * rad),
      );
    }
    allyActors.push({
      curve: new THREE.CatmullRomCurve3(pts, true),
      offset: p * 0.5,
      speed: 0.13 + p * 0.03,
      scale: 0.033,
    });
  }

  const dropCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(hqLocal[0] - 0.17, hqLocal[1] + 0.34, hqLocal[2] - 0.28),
    new THREE.Vector3(hqLocal[0] - 0.1, hqLocal[1] + 0.23, hqLocal[2] - 0.15),
    new THREE.Vector3(hqLocal[0] - 0.035, hqLocal[1] + 0.11, hqLocal[2] - 0.05),
    new THREE.Vector3(hqLocal[0], hqLocal[1] + 0.015, hqLocal[2]),
  ]);
  const dropArcGeo = new THREE.TubeGeometry(dropCurve, 32, 0.0048, 6, false);
  disposables.push(dropArcGeo);
  const dropPodGroup = new THREE.Group();
  const podMesh = new THREE.Mesh(
    propsLib !== null ? propsLib.dropPod : fallbackPodGeo,
    mats.dropPodMat,
  );
  if (propsLib !== null) podMesh.scale.setScalar(0.038);
  podMesh.renderOrder = HOLO_RENDER_ORDER.PROPS;
  const dropThrusterMesh = new THREE.Mesh(thrusterConeGeo, mats.thrusterMat);
  dropThrusterMesh.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
  dropPodGroup.add(podMesh, dropThrusterMesh);

  const dropArcMesh = new THREE.Mesh(dropArcGeo, mats.dropArcMat);
  dropArcMesh.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
  const shockwaveMesh = new THREE.Mesh(shockwaveGeo, mats.shockwaveMat);
  shockwaveMesh.rotation.x = -Math.PI / 2;
  shockwaveMesh.position.set(hqLocal[0], hqLocal[1] + 0.009, hqLocal[2]);
  shockwaveMesh.renderOrder = HOLO_RENDER_ORDER.SHOCKWAVE;
  sectorGroup.add(dropArcMesh, dropPodGroup, shockwaveMesh);

  const rallyMarker = markers.find((m) => m.kind === 'rally');
  const rallyLocal = rallyMarker !== undefined ? cellToLocal(rallyMarker.x, rallyMarker.y) : null;

  let markerIdx = 0;
  for (const m of markers) {
    markerIdx += 1;
    if (m.kind === 'hq' || m.kind === 'rally') continue;
    const pos = cellToLocal(m.x, m.y);
    if (m.kind === 'enemy') {
      const ring = new THREE.Mesh(enemyRingGeo, mats.enemyRingMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(pos[0], pos[1] + 0.008, pos[2]);
      ring.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
      sectorGroup.add(ring);

      if (propsLib !== null) {
        const spire = new THREE.Mesh(propsLib.enemyBreachSpire, mats.enemyMat);
        spire.position.set(pos[0], pos[1] - 0.002, pos[2]);
        spire.scale.setScalar(0.058);
        spire.rotation.y = markerIdx * 0.9;
        spire.renderOrder = HOLO_RENDER_ORDER.PROPS;
        const core = new THREE.Mesh(propsLib.enemyBreachCore, mats.enemyMat);
        core.position.set(pos[0], pos[1] + 0.05, pos[2]);
        core.scale.setScalar(0.035);
        core.renderOrder = HOLO_RENDER_ORDER.PROPS;
        sectorGroup.add(spire, core);
        spinNodes.push({
          obj: core,
          baseY: pos[1] + 0.05,
          spinY: -1.8,
          spinX: 0.95,
          bobAmp: 0.005,
          phase: markerIdx * 1.4,
        });
      } else {
        const spire = new THREE.Mesh(fallbackDiamondGeo, mats.enemyMat);
        spire.position.set(pos[0], pos[1] + 0.055, pos[2]);
        spire.renderOrder = HOLO_RENDER_ORDER.PROPS;
        sectorGroup.add(spire);
      }

      const targetPos = rallyLocal ?? hqLocal;
      const threatCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(pos[0], pos[1] + 0.036, pos[2]),
        new THREE.Vector3(
          (pos[0] + targetPos[0]) * 0.5,
          Math.max(pos[1], targetPos[1]) + 0.19,
          (pos[2] + targetPos[2]) * 0.5,
        ),
        new THREE.Vector3(targetPos[0], targetPos[1] + 0.036, targetPos[2]),
      ]);
      const threatGeo = new THREE.TubeGeometry(threatCurve, 32, 0.0056, 6, false);
      disposables.push(threatGeo);
      const threatMesh = new THREE.Mesh(threatGeo, mats.threatArcMat);
      threatMesh.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
      sectorGroup.add(threatMesh);

      for (let k = 0; k < 2; k += 1) {
        enemyActors.push({
          curve: threatCurve,
          offset: (k * 0.5 + markerIdx * 0.21) % 1,
          speed: 0.15,
          scale: 0.033,
        });
      }
    } else if (m.kind === 'ruin') {
      const ring = new THREE.Mesh(ruinRingGeo, mats.ruinRingMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(pos[0], pos[1] + 0.008, pos[2]);
      ring.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
      sectorGroup.add(ring);

      if (propsLib !== null) {
        const arch = new THREE.Mesh(propsLib.ruinRelic, mats.ruinMat);
        arch.position.set(pos[0], pos[1] - 0.002, pos[2]);
        arch.scale.setScalar(0.052);
        arch.rotation.y = markerIdx * 0.7;
        arch.renderOrder = HOLO_RENDER_ORDER.PROPS;
        const relicGem = new THREE.Mesh(fallbackDiamondGeo, mats.ruinMat);
        relicGem.position.set(pos[0], pos[1] + 0.032, pos[2]);
        relicGem.scale.set(0.42, 0.65, 0.42);
        relicGem.renderOrder = HOLO_RENDER_ORDER.PROPS;
        sectorGroup.add(arch, relicGem);
        spinNodes.push({
          obj: relicGem,
          baseY: pos[1] + 0.032,
          spinY: 1.1,
          spinX: 0,
          bobAmp: 0.004,
          phase: markerIdx * 1.1,
        });
      }
    } else if (propsLib !== null) {
      const tower = new THREE.Mesh(propsLib.outpostTower, mats.outpostMat);
      tower.position.set(pos[0], pos[1] - 0.002, pos[2]);
      tower.scale.setScalar(0.05);
      tower.renderOrder = HOLO_RENDER_ORDER.PROPS;
      const scanner = new THREE.Mesh(propsLib.outpostScanner, mats.outpostMat);
      scanner.position.set(pos[0], pos[1] + 0.052, pos[2]);
      scanner.scale.setScalar(0.038);
      scanner.renderOrder = HOLO_RENDER_ORDER.PROPS;
      sectorGroup.add(tower, scanner);
      spinNodes.push({
        obj: scanner,
        baseY: pos[1] + 0.052,
        spinY: 1.65,
        spinX: 0,
        bobAmp: 0,
        phase: markerIdx * 0.9,
      });
    }
  }

  let allyCraftInst: THREE.InstancedMesh | null = null;
  let enemyCraftInst: THREE.InstancedMesh | null = null;
  if (propsLib !== null) {
    if (allyActors.length > 0) {
      allyCraftInst = new THREE.InstancedMesh(
        propsLib.assaultCraft,
        mats.craftAllyMat,
        allyActors.length,
      );
      allyCraftInst.frustumCulled = false;
      allyCraftInst.renderOrder = HOLO_RENDER_ORDER.PROPS;
      disposables.push(allyCraftInst);
      sectorGroup.add(allyCraftInst);
    }
    if (enemyActors.length > 0) {
      enemyCraftInst = new THREE.InstancedMesh(
        propsLib.assaultCraft,
        mats.craftEnemyMat,
        enemyActors.length,
      );
      enemyCraftInst.frustumCulled = false;
      enemyCraftInst.renderOrder = HOLO_RENDER_ORDER.PROPS;
      disposables.push(enemyCraftInst);
      sectorGroup.add(enemyCraftInst);
    }
  }

  return {
    spinNodes,
    allyActors,
    enemyActors,
    allyCraftInst,
    enemyCraftInst,
    hqRingMesh,
    hqInnerRingMesh,
    dropPodGroup,
    dropThrusterMesh,
    shockwaveMesh,
    dropCurve,
  };
}

export interface PoiAnchorEntry {
  readonly localX: number;
  readonly localZ: number;
  readonly anchorLocalY: number;
  readonly stemMat: THREE.MeshBasicMaterial;
  readonly hitMesh: THREE.Mesh;
}

export function rebuildPoiAnchorsMesh(
  poiGroup: THREE.Group,
  pois: readonly WarTablePoiIntel[],
  cellToLocal: ((gx: number, gy: number) => readonly [number, number, number]) | null,
  stemGeo: THREE.BufferGeometry,
  hitGeo: THREE.BufferGeometry,
  hitMat: THREE.Material,
  poiDisposables: { dispose(): void }[],
  palette: {
    readonly mint: string;
    readonly danger: string;
    readonly gold: string;
    readonly cyan: string;
  },
): Map<string, PoiAnchorEntry> {
  while (poiGroup.children.length > 0) {
    const ch = poiGroup.children[0];
    if (ch !== undefined) poiGroup.remove(ch);
  }
  for (const d of poiDisposables) d.dispose();
  poiDisposables.length = 0;

  const map = new Map<string, PoiAnchorEntry>();
  if (cellToLocal === null) return map;

  for (const poi of pois) {
    const pt = cellToLocal(poi.x, poi.y);
    const stemH = poi.kind === 'hq' || poi.kind === 'enemy' ? 0.165 : 0.125;
    const color =
      poi.kind === 'hq'
        ? palette.mint
        : poi.kind === 'enemy'
          ? palette.danger
          : poi.kind === 'ruin'
            ? palette.gold
            : palette.cyan;
    const stemMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    const stem = new THREE.Mesh(stemGeo, stemMat);
    stem.scale.set(1, stemH, 1);
    stem.position.set(pt[0], pt[1] + 0.03 + stemH * 0.5, pt[2]);
    stem.renderOrder = HOLO_RENDER_ORDER.OVERLAY;

    const hitMesh = new THREE.Mesh(hitGeo, hitMat);
    hitMesh.position.set(pt[0], pt[1] + 0.06, pt[2]);
    hitMesh.userData = { warTableHit: { kind: 'poi', id: poi.id } };

    poiGroup.add(stem, hitMesh);
    poiDisposables.push(stemMat);
    map.set(poi.id, {
      localX: pt[0],
      localZ: pt[2],
      anchorLocalY: pt[1] + 0.035 + stemH,
      stemMat,
      hitMesh,
    });
  }
  return map;
}
