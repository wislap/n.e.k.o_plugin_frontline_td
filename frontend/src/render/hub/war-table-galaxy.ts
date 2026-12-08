// 3D Holographic Star System Orrery mounted inside the War Table aperture:
// pulsing central star, 4 orbital rings, 4 distinct procedural-biome holographic
// planets driven by campaign intel, glowing border-bonus supply arcs, and
// raycastable vertical laser callout anchors.
import * as THREE from 'three';
import {
  If,
  abs,
  atan,
  clamp,
  cos,
  dot,
  float,
  floor,
  Fn,
  fract,
  max,
  mix,
  normalize,
  normalViewGeometry,
  positionLocal,
  positionViewDirection,
  pow,
  select,
  sin,
  smoothstep,
  uniform,
  varying,
  vec3,
} from 'three/tsl';
import { MeshBasicNodeMaterial, NodeMaterialInstance, type Node } from 'three/webgpu';
import type { WarTableIntel, WarTablePlanetIntel } from '../../client/war-table-store';
import type { ContentId } from '../../core/index';
import { createFlowingArcMaterial } from './war-table-hologram-fx-shaders';
import {
  HOLO_AMBER,
  HOLO_CYAN,
  HOLO_MINT,
  HOLO_RENDER_ORDER,
  setUniformFloat,
  userDataFloatRef,
} from './war-table-hologram-shaders';
import { WAR_TABLE_CENTER } from './room-layout';

const GALAXY_BASE_Y = WAR_TABLE_CENTER[1] + 0.14;

const BIOME_CODE: Readonly<Record<WarTablePlanetIntel['biome'], number>> = {
  outpost: 0,
  canyon: 1,
  citadel: 2,
  archipelago: 3,
};

interface StarCoreMaterialHandle {
  readonly material: MeshBasicNodeMaterial;
  setTime(timeSec: number): void;
}

interface PlanetHoloMaterialHandle {
  readonly material: NodeMaterialInstance;
  setTime(timeSec: number): void;
  setActive(active: number): void;
  setStatus(status: number): void;
}

const hash3 = Fn(([p]: [Node<'vec3'>]) => {
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))).mul(43758.5453));
});

const noise3 = Fn(([p]: [Node<'vec3'>]) => {
  const i = floor(p);
  const f0 = fract(p);
  const f = f0.mul(f0).mul(float(3.0).sub(f0.mul(2.0)));
  const a = mix(
    mix(hash3(i), hash3(i.add(vec3(1, 0, 0))), f.x),
    mix(hash3(i.add(vec3(0, 1, 0))), hash3(i.add(vec3(1, 1, 0))), f.x),
    f.y,
  );
  const b = mix(
    mix(hash3(i.add(vec3(0, 0, 1))), hash3(i.add(vec3(1, 0, 1))), f.x),
    mix(hash3(i.add(vec3(0, 1, 1))), hash3(i.add(vec3(1, 1, 1))), f.x),
    f.y,
  );
  return mix(a, b, f.z);
});

function createStarCoreMaterial(): StarCoreMaterialHandle {
  const uTime = uniform(0);
  const uGold = uniform(new THREE.Color('#ffcf6b'));
  const uCyan = uniform(new THREE.Color(HOLO_CYAN));

  const vLocal = varying(positionLocal, 'vGalaxyStarLocal');
  const ndotv = clamp(
    abs(dot(normalize(normalViewGeometry), normalize(positionViewDirection))),
    0.0,
    1.0,
  );
  const fres = pow(float(1.0).sub(ndotv), 1.7);
  const flare = float(0.84).add(
    float(0.16).mul(
      sin(vLocal.y.mul(45.0).sub(uTime.mul(3.4))).mul(cos(vLocal.x.mul(38.0).add(uTime.mul(2.1)))),
    ),
  );
  const col = mix(uGold, vec3(1.0, 0.94, 0.78), pow(ndotv, 2.2))
    .mul(flare)
    .add(uCyan.mul(fres.mul(0.42)));

  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  material.colorNode = col.mul(0.95);
  material.opacityNode = clamp(float(0.65).add(fres.mul(0.35)), 0.0, 0.96);

  return {
    material,
    setTime: (timeSec: number) => {
      uTime.value = timeSec;
    },
  };
}

let planetHoloPrototype: MeshBasicNodeMaterial | null = null;

function getPlanetHoloPrototype(): MeshBasicNodeMaterial {
  if (planetHoloPrototype !== null) return planetHoloPrototype;
  const uTime = userDataFloatRef('uTime');
  const uActive = userDataFloatRef('uActive');
  const uStatus = userDataFloatRef('uStatus');
  const uBiome = userDataFloatRef('uBiome');
  const uCyan = uniform(new THREE.Color(HOLO_CYAN));
  const uMint = uniform(new THREE.Color(HOLO_MINT));
  const uAmber = uniform(new THREE.Color(HOLO_AMBER));

  const proto = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: true,
    fog: false,
  });
  proto.userData = {
    uTime: 0,
    uActive: 0,
    uStatus: 0,
    uBiome: 0,
  };
  proto.colorNode = Fn(() => {
    const vLocal = varying(normalize(positionLocal), 'vGalaxyPlanetLocal');
    const n = normalize(normalViewGeometry);
    const v = normalize(positionViewDirection);
    const ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
    const fres = pow(float(1.0).sub(ndotv), 2.2);
    const latBand = float(1.0).sub(smoothstep(0.0, 0.08, abs(fract(vLocal.y.mul(8.0)).sub(0.5))));
    const scan = float(0.9).add(float(0.1).mul(sin(vLocal.y.mul(55.0).sub(uTime.mul(3.8)))));

    const continents = noise3(vLocal.mul(3.8).add(vec3(uBiome.mul(2.7))));
    const surf = vec3(0, 0, 0).toVar('planetSurf');
    If(uBiome.lessThan(0.5), () => {
      const river = float(1.0).sub(
        smoothstep(0.04, 0.16, abs(vLocal.x.mul(0.7).add(vLocal.y.mul(0.65)))),
      );
      const base = mix(
        vec3(0.05, 0.34, 0.32),
        vec3(0.14, 0.58, 0.62),
        smoothstep(0.42, 0.68, continents),
      );
      surf.assign(mix(base, uCyan.mul(0.85), river.mul(0.75)));
    })
      .ElseIf(uBiome.lessThan(1.5), () => {
        const rift = float(1.0).sub(
          smoothstep(0.03, 0.14, abs(vLocal.y.add(sin(vLocal.x.mul(4.5)).mul(0.12)))),
        );
        const base = mix(
          vec3(0.24, 0.13, 0.08),
          vec3(0.56, 0.3, 0.14),
          smoothstep(0.38, 0.72, continents),
        );
        surf.assign(base.add(uAmber.mul(rift.mul(0.65))));
      })
      .ElseIf(uBiome.lessThan(2.5), () => {
        const grid = float(1.0).sub(
          smoothstep(0.04, 0.12, abs(fract(atan(vLocal.z, vLocal.x).mul(3.82)).sub(0.5))),
        );
        const base = mix(
          vec3(0.08, 0.19, 0.34),
          vec3(0.18, 0.44, 0.64),
          smoothstep(0.45, 0.68, continents),
        );
        surf.assign(base.add(uCyan.mul(grid.mul(0.26))));
      })
      .Else(() => {
        const islands = smoothstep(0.56, 0.74, noise3(vLocal.mul(5.2).add(4.1)));
        surf.assign(mix(vec3(0.03, 0.13, 0.32), vec3(0.16, 0.64, 0.68), islands));
      });

    const lit = float(0.52).add(
      float(0.48).mul(max(0.0, dot(n, normalize(vec3(0.55, 0.75, 0.4))))),
    );
    const rimTint = select(
      uStatus.lessThan(0.5),
      uMint,
      select(uStatus.lessThan(1.5), uCyan, vec3(0.45, 0.58, 0.72)),
    );
    const muted = select(uStatus.greaterThan(1.5), float(0.58), float(1.0));
    const rimTerm = rimTint.mul(
      fres.mul(float(0.68).add(uActive.mul(0.48))).add(latBand.mul(0.12)),
    );
    return surf.mul(lit).mul(muted).add(rimTerm).mul(scan);
  })();
  proto.opacityNode = Fn(() => {
    const n = normalize(normalViewGeometry);
    const v = normalize(positionViewDirection);
    const ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
    const fres = pow(float(1.0).sub(ndotv), 2.2);
    const alphaStatus = select(uStatus.greaterThan(2.5), float(0.72), float(0.96));
    return clamp(float(0.82).add(fres.mul(0.18)).mul(alphaStatus), 0.0, 0.98);
  })();

  planetHoloPrototype = proto;
  return proto;
}

function createPlanetHoloMaterial(biome: WarTablePlanetIntel['biome']): PlanetHoloMaterialHandle {
  const material = new NodeMaterialInstance(getPlanetHoloPrototype());
  material.userData['uTime'] = 0;
  material.userData['uActive'] = 0;
  material.userData['uStatus'] = 0;
  material.userData['uBiome'] = BIOME_CODE[biome];

  return {
    material,
    setTime: (timeSec: number) => {
      material.userData['uTime'] = timeSec;
    },
    setActive: (active: number) => {
      material.userData['uActive'] = active;
    },
    setStatus: (status: number) => {
      material.userData['uStatus'] = status;
    },
  };
}

interface PlanetVisualNode {
  readonly scenarioId: ContentId;
  readonly root: THREE.Group;
  readonly sphere: THREE.Mesh;
  readonly sphereHolo: PlanetHoloMaterialHandle;
  readonly ring: THREE.Mesh;
  readonly ringMat: THREE.MeshBasicMaterial;
  readonly haloRing: THREE.Mesh;
  readonly haloMat: THREE.MeshBasicMaterial;
  readonly stem: THREE.Mesh;
  readonly stemMat: THREE.MeshBasicMaterial;
  readonly hitMesh: THREE.Mesh;
  readonly scoutDot: THREE.Mesh;
  readonly localX: number;
  readonly localZ: number;
  readonly anchorOffsetY: number;
}

export interface WarTableGalaxySystem {
  readonly group: THREE.Group;
  syncIntel(
    intel: WarTableIntel | null,
    selectedPlanetId: ContentId | null,
    hoveredPlanetId: ContentId | null,
  ): void;
  update(timeSec: number, visible: boolean): void;
  getRaycastTargets(): readonly THREE.Object3D[];
  getPlanetAnchorWorldPos(scenarioId: ContentId, out: THREE.Vector3): boolean;
  dispose(): void;
}

export function createWarTableGalaxySystem(software: boolean): WarTableGalaxySystem {
  const group = new THREE.Group();
  group.name = 'WarTableGalaxyOrrery';
  group.position.set(WAR_TABLE_CENTER[0], GALAXY_BASE_Y, WAR_TABLE_CENTER[2]);

  const staticDisposables: { dispose(): void }[] = [];
  let dynamicDisposables: { dispose(): void }[] = [];

  // Pulsing solar core + corona halo
  const starGeo = new THREE.SphereGeometry(0.088, software ? 18 : 32, software ? 12 : 24);
  const starHolo = createStarCoreMaterial();
  const starMesh = new THREE.Mesh(starGeo, starHolo.material);
  starMesh.renderOrder = HOLO_RENDER_ORDER.PROPS;
  const coronaGeo = new THREE.RingGeometry(0.11, 0.155, software ? 32 : 56);
  const coronaMat = new THREE.MeshBasicMaterial({
    color: HOLO_AMBER,
    transparent: true,
    opacity: 0.44,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const coronaMesh = new THREE.Mesh(coronaGeo, coronaMat);
  coronaMesh.rotation.x = -Math.PI / 2;
  coronaMesh.renderOrder = HOLO_RENDER_ORDER.PROPS;

  const gimbalGeo = new THREE.TorusGeometry(0.135, 0.0028, 6, 48);
  const gimbalMat = new THREE.MeshBasicMaterial({
    color: HOLO_CYAN,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const gimbalA = new THREE.Mesh(gimbalGeo, gimbalMat);
  const gimbalB = new THREE.Mesh(gimbalGeo, gimbalMat);
  gimbalA.rotation.set(0.55, 0.2, 0);
  gimbalB.rotation.set(-0.62, 0.4, 0.3);
  gimbalA.renderOrder = HOLO_RENDER_ORDER.PROPS;
  gimbalB.renderOrder = HOLO_RENDER_ORDER.PROPS;

  group.add(starMesh, coronaMesh, gimbalA, gimbalB);
  staticDisposables.push(starGeo, starHolo.material, coronaGeo, coronaMat, gimbalGeo, gimbalMat);

  // Cardinal hairline spokes on the star map plane
  const spokePts: THREE.Vector3[] = [];
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2;
    spokePts.push(new THREE.Vector3(Math.cos(a) * 0.16, 0, Math.sin(a) * 0.16));
    spokePts.push(new THREE.Vector3(Math.cos(a) * 0.94, 0, Math.sin(a) * 0.94));
  }
  const spokeGeo = new THREE.BufferGeometry().setFromPoints(spokePts);
  const spokeMat = new THREE.LineBasicMaterial({
    color: HOLO_CYAN,
    transparent: true,
    opacity: 0.14,
  });
  const spokeLines = new THREE.LineSegments(spokeGeo, spokeMat);
  spokeLines.renderOrder = HOLO_RENDER_ORDER.WATER;
  group.add(spokeLines);
  staticDisposables.push(spokeGeo, spokeMat);

  // Outer astrolabe graduation ring
  const outerRingGeo = new THREE.RingGeometry(0.92, 0.932, 64);
  const outerRingMat = new THREE.MeshBasicMaterial({
    color: HOLO_CYAN,
    transparent: true,
    opacity: 0.28,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const outerRing = new THREE.Mesh(outerRingGeo, outerRingMat);
  outerRing.rotation.x = -Math.PI / 2;
  outerRing.renderOrder = HOLO_RENDER_ORDER.WATER;
  group.add(outerRing);
  staticDisposables.push(outerRingGeo, outerRingMat);

  const dynamicGroup = new THREE.Group();
  group.add(dynamicGroup);

  const sphereGeo = new THREE.SphereGeometry(0.058, software ? 18 : 28, software ? 14 : 20);
  const selectRingGeo = new THREE.RingGeometry(0.088, 0.104, 36);
  const haloRingGeo = new THREE.RingGeometry(0.072, 0.08, 32);
  const stemGeo = new THREE.CylinderGeometry(0.0022, 0.0022, 1, 6);
  const hitGeo = new THREE.SphereGeometry(0.115, 12, 10);
  const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
  const scoutGeo = new THREE.OctahedronGeometry(0.011, 0);
  const scoutMat = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    transparent: true,
    opacity: 0.9,
  });
  const arcMat = createFlowingArcMaterial(HOLO_CYAN, 0.72, 4.5);
  const bonusArcMat = createFlowingArcMaterial(HOLO_MINT, 0.56, 3.5);
  staticDisposables.push(
    sphereGeo,
    selectRingGeo,
    haloRingGeo,
    stemGeo,
    hitGeo,
    hitMat,
    scoutGeo,
    scoutMat,
    arcMat,
    bonusArcMat,
  );

  let planetNodes: PlanetVisualNode[] = [];
  let planetById = new Map<ContentId, PlanetVisualNode>();
  let lastIntelSignature = '';

  const clearDynamic = (): void => {
    while (dynamicGroup.children.length > 0) {
      const c = dynamicGroup.children[0];
      if (c !== undefined) dynamicGroup.remove(c);
    }
    for (const d of dynamicDisposables) d.dispose();
    dynamicDisposables = [];
    planetNodes = [];
    planetById = new Map();
  };

  const applySelectionState = (
    selectedPlanetId: ContentId | null,
    hoveredPlanetId: ContentId | null,
  ): void => {
    for (const node of planetNodes) {
      const isSelected = node.scenarioId === selectedPlanetId;
      const isHovered = node.scenarioId === hoveredPlanetId;
      const active = isSelected ? 1 : isHovered ? 0.55 : 0;
      node.sphereHolo.setActive(active);
      node.sphere.scale.setScalar(isSelected ? 1.18 : isHovered ? 1.1 : 1.0);
      node.ring.visible = isSelected || isHovered;
      node.ring.scale.setScalar(isSelected ? 1.06 : 0.96);
      node.ringMat.opacity = isSelected ? 0.92 : 0.58;
      node.stemMat.opacity = isSelected ? 0.85 : isHovered ? 0.65 : 0.32;
    }
  };

  return {
    group,
    syncIntel: (intel, selectedPlanetId, hoveredPlanetId) => {
      if (intel === null) {
        clearDynamic();
        lastIntelSignature = '';
        return;
      }
      const sig = intel.planets
        .map((p) => `${p.scenarioId}:${p.status}:${p.neighborIds.join(',')}`)
        .join('|');
      if (sig === lastIntelSignature) {
        applySelectionState(selectedPlanetId, hoveredPlanetId);
        return;
      }
      lastIntelSignature = sig;
      clearDynamic();

      const posMap = new Map<ContentId, THREE.Vector3>();
      for (const p of intel.planets) {
        // Orbit tracks
        const trackGeo = new THREE.RingGeometry(p.orbitRadius - 0.0025, p.orbitRadius + 0.0025, 64);
        const trackMat = new THREE.MeshBasicMaterial({
          color: p.status === 'other_contract' ? '#587898' : HOLO_CYAN,
          transparent: true,
          opacity: p.status === 'other_contract' ? 0.16 : 0.34,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const trackMesh = new THREE.Mesh(trackGeo, trackMat);
        trackMesh.rotation.x = -Math.PI / 2;
        trackMesh.renderOrder = HOLO_RENDER_ORDER.WATER;
        dynamicGroup.add(trackMesh);
        dynamicDisposables.push(trackGeo, trackMat);

        const lx = Math.cos(p.orbitAngleRad) * p.orbitRadius;
        const lz = Math.sin(p.orbitAngleRad) * p.orbitRadius;
        const ly = p.status === 'available' ? 0.055 : p.status === 'conquered' ? 0.042 : 0.025;
        posMap.set(p.scenarioId, new THREE.Vector3(lx, ly, lz));

        const root = new THREE.Group();
        root.position.set(lx, ly, lz);

        const sphereHolo = createPlanetHoloMaterial(p.biome);
        const statusVal =
          p.status === 'conquered'
            ? 0
            : p.status === 'available'
              ? 1
              : p.status === 'locked'
                ? 2
                : 3;
        sphereHolo.setStatus(statusVal);
        const sphere = new THREE.Mesh(sphereGeo, sphereHolo.material);
        sphere.renderOrder = HOLO_RENDER_ORDER.PROPS;
        dynamicDisposables.push(sphereHolo.material);

        const ringColor =
          p.status === 'conquered' ? HOLO_MINT : p.status === 'available' ? HOLO_CYAN : HOLO_AMBER;
        const ringMat = new THREE.MeshBasicMaterial({
          color: ringColor,
          transparent: true,
          opacity: 0.8,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        });
        const ring = new THREE.Mesh(selectRingGeo, ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
        dynamicDisposables.push(ringMat);

        const haloMat = new THREE.MeshBasicMaterial({
          color: ringColor,
          transparent: true,
          opacity: p.status === 'other_contract' ? 0.25 : 0.65,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const haloRing = new THREE.Mesh(haloRingGeo, haloMat);
        haloRing.rotation.x = -Math.PI / 2 + (p.biome === 'canyon' ? 0.35 : 0.15);
        haloRing.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
        dynamicDisposables.push(haloMat);

        const stemH = p.status === 'available' ? 0.19 : 0.145;
        const stemMat = new THREE.MeshBasicMaterial({
          color: ringColor,
          transparent: true,
          opacity: 0.45,
          depthWrite: false,
        });
        const stem = new THREE.Mesh(stemGeo, stemMat);
        stem.scale.set(1, stemH, 1);
        stem.position.y = 0.06 + stemH * 0.5;
        stem.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
        dynamicDisposables.push(stemMat);

        const scoutDot = new THREE.Mesh(scoutGeo, scoutMat);
        scoutDot.visible = p.status === 'available';
        scoutDot.renderOrder = HOLO_RENDER_ORDER.OVERLAY;

        const hitMesh = new THREE.Mesh(hitGeo, hitMat);
        hitMesh.userData = { warTableHit: { kind: 'planet', id: p.scenarioId } };

        root.add(sphere, ring, haloRing, stem, scoutDot, hitMesh);
        dynamicGroup.add(root);

        const node: PlanetVisualNode = {
          scenarioId: p.scenarioId,
          root,
          sphere,
          sphereHolo,
          ring,
          ringMat,
          haloRing,
          haloMat,
          stem,
          stemMat,
          hitMesh,
          scoutDot,
          localX: lx,
          localZ: lz,
          anchorOffsetY: 0.065 + stemH,
        };
        planetNodes.push(node);
        planetById.set(p.scenarioId, node);
      }

      // Inter-planet supply / border-bonus arcs
      for (const p of intel.planets) {
        const fromPos = posMap.get(p.scenarioId);
        if (fromPos === undefined) continue;
        for (const targetId of p.neighborIds) {
          const toPos = posMap.get(targetId);
          if (toPos === undefined) continue;
          const mid = new THREE.Vector3(
            (fromPos.x + toPos.x) * 0.5,
            Math.max(fromPos.y, toPos.y) + 0.08,
            (fromPos.z + toPos.z) * 0.5,
          );
          const curve = new THREE.QuadraticBezierCurve3(fromPos, mid, toPos);
          const tubeGeo = new THREE.TubeGeometry(curve, 24, 0.0032, 6, false);
          const mat = p.status === 'conquered' ? bonusArcMat : arcMat;
          const arcMesh = new THREE.Mesh(tubeGeo, mat);
          arcMesh.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
          dynamicGroup.add(arcMesh);
          dynamicDisposables.push(tubeGeo);
        }
      }

      applySelectionState(selectedPlanetId, hoveredPlanetId);
    },
    update: (timeSec, visible) => {
      group.visible = visible;
      if (!visible) return;

      starHolo.setTime(timeSec);
      setUniformFloat(arcMat, 'uTime', timeSec);
      setUniformFloat(bonusArcMat, 'uTime', timeSec);
      gimbalA.rotation.y = timeSec * 0.42;
      gimbalB.rotation.z = -timeSec * 0.35;
      coronaMesh.rotation.z = timeSec * 0.18;

      for (let i = 0; i < planetNodes.length; i += 1) {
        const node = planetNodes[i];
        if (node === undefined) continue;
        node.sphereHolo.setTime(timeSec);
        node.sphere.rotation.y = timeSec * (0.24 + i * 0.05);
        node.ring.rotation.z = -timeSec * 0.45;
        node.root.position.y =
          (node.anchorOffsetY > 0.22 ? 0.055 : 0.036) + Math.sin(timeSec * 1.6 + i * 1.3) * 0.008;
        if (node.scoutDot.visible) {
          const a = timeSec * 1.45 + i;
          node.scoutDot.position.set(Math.cos(a) * 0.085, 0.015, Math.sin(a) * 0.085);
        }
      }
    },
    getRaycastTargets: () => planetNodes.map((n) => n.hitMesh),
    getPlanetAnchorWorldPos: (scenarioId, out) => {
      const node = planetById.get(scenarioId);
      if (node === undefined) return false;
      out.set(
        WAR_TABLE_CENTER[0] + node.localX,
        GALAXY_BASE_Y + node.root.position.y + node.anchorOffsetY,
        WAR_TABLE_CENTER[2] + node.localZ,
      );
      return true;
    },
    dispose: () => {
      clearDynamic();
      for (const d of staticDisposables) d.dispose();
    },
  };
}
