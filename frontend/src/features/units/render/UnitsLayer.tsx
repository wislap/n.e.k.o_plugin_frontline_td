// Instanced unit rendering (M2 C3, ADR 0075): splits ground robot hulls
// and hovering air drone hulls across two InstancedMeshes sharing the themed
// unit material, adds ground anchor shadows under flying units in 3D view,
// and dirty-gates uploads when paused.
import { useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { Snapshot } from '../../../core/index';
import type { SnapshotPair } from '../../../client/sim-client';
import { useSelectionStore } from '../../../client/selection-store';
import { cameraTransitionState } from '../../../render/camera-transition';
import { ChannelPositionInterpolator, interpAlpha } from '../../../client/interpolate';
import type { SceneLayerProps } from '../../../render/scene';
import { VISUAL } from '../../../render/theme/index';
import { DenseUnitsChannel, type DenseUnits } from '../protocol';
import { InstanceWriter } from '../../../render/instance-writer';
import { OVERLAY_Y } from '../../../render/overlay-elevation';
import { bindGeometry, useGpuResource } from '../../../render/use-gpu-resource';
import { airHoverOffset, terrainY } from '../../../client/world';
import { factionColorHex } from '../../../render/faction-colors';
import { buildDroneGeometry } from './drone-geometry';
import { buildRobotGeometry } from './robot-geometry';
import { createThemedUnitMaterial } from './themed-unit-material';
import { renderNowMs } from '../../../client/capture-mode';

const ATTACH_MATERIAL = 'material';
const SELECTED_BRIGHTEN = 1.7;
const UNIT_HEIGHT = 0.6;
const RING_SCALE_THEMED = 1.15;
const SHADOW_RING_SCALE = 1.05;
const EMPTY_ENERGY_DIM = 0.42;
const EMPTY_ENERGY_COLOR = VISUAL.markers.danger;
const LOW_ENERGY_COLOR = VISUAL.markers.warn;
const LOW_ENERGY_TINT = new THREE.Color(LOW_ENERGY_COLOR);

interface UnitsCache {
  latest: Snapshot | null;
  prev: Snapshot | null;
  alpha: number;
  selected: ReadonlySet<number> | null;
  info2d: number;
  info2dOn: boolean;
  localFaction: number | null;
  heights: ArrayLike<number> | null;
  capacity: number;
  geo: THREE.BufferGeometry | null;
  droneGeo: THREE.BufferGeometry | null;
  groundCount: number;
  airCount: number;
  ringCount: number;
  shadowCount: number;
  epipCount: number;
}

function makeUnitsCache(): UnitsCache {
  return {
    latest: null,
    prev: null,
    alpha: -1,
    selected: null,
    info2d: -1,
    info2dOn: false,
    localFaction: null,
    heights: null,
    capacity: 0,
    geo: null,
    droneGeo: null,
    groundCount: 0,
    airCount: 0,
    ringCount: 0,
    shadowCount: 0,
    epipCount: 0,
  };
}

function setInfo2dUniform(u: { value: number }, value: number): void {
  u.value = value;
}

function syncOpacity(mesh: THREE.InstancedMesh, opacity: number): void {
  if (mesh.material instanceof THREE.MeshBasicMaterial) {
    mesh.material.opacity = opacity;
  }
}

function commitUnitMesh(mesh: THREE.InstancedMesh, count: number): void {
  mesh.count = count;
  mesh.visible = count > 0;
  if (count > 0) {
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, count * 16);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor !== null) {
      mesh.instanceColor.clearUpdateRanges();
      mesh.instanceColor.addUpdateRange(0, count * 3);
      mesh.instanceColor.needsUpdate = true;
    }
  }
}

function commitDimAttr(attr: THREE.InstancedBufferAttribute, count: number): void {
  if (count <= 0) {
    return;
  }
  attr.clearUpdateRanges();
  attr.addUpdateRange(0, count);
  attr.needsUpdate = true;
}

function ensureUnitDimAttr(
  mesh: THREE.InstancedMesh,
  dimAttrRef: { current: THREE.InstancedBufferAttribute | null },
  capacity: number,
): THREE.InstancedBufferAttribute {
  let attr = dimAttrRef.current;
  if (attr === null || attr.count !== capacity) {
    if (attr !== null && mesh.geometry.getAttribute('aDim') === attr) {
      mesh.geometry.dispose();
    }
    attr = new THREE.InstancedBufferAttribute(new Float32Array(capacity).fill(1), 1);
    attr.setUsage(THREE.DynamicDrawUsage);
    mesh.geometry.setAttribute('aDim', attr);
    dimAttrRef.current = attr;
  } else if (mesh.geometry.getAttribute('aDim') !== attr) {
    mesh.geometry.setAttribute('aDim', attr);
  }
  return attr;
}

function updateUnitsFrame(
  mesh: THREE.InstancedMesh,
  droneMesh: THREE.InstancedMesh,
  ring: THREE.InstancedMesh,
  shadowDisc: THREE.InstancedMesh,
  energyPip: THREE.InstancedMesh,
  robotGeo: THREE.BufferGeometry,
  droneGeo: THREE.BufferGeometry,
  dimAttrRef: { current: THREE.InstancedBufferAttribute | null },
  dimAttrDroneRef: { current: THREE.InstancedBufferAttribute | null },
  infoUniform: { value: number },
  info2dEnabled: boolean,
  pair: SnapshotPair,
  interp: ChannelPositionInterpolator<DenseUnits>,
  radii: readonly number[],
  scales: readonly number[],
  isAirByKind: readonly boolean[],
  lowThresholdBp: number,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  mapWidth: number,
  mapHeight: number,
  capacity: number,
  setCapacity: (next: number) => void,
  writer: InstanceWriter,
  color: THREE.Color,
  pipColor: THREE.Color,
  cache: UnitsCache,
): void {
  bindGeometry(mesh, robotGeo);
  bindGeometry(droneMesh, droneGeo);
  const dimAttr = ensureUnitDimAttr(mesh, dimAttrRef, capacity);
  const dimAttrDrone = ensureUnitDimAttr(droneMesh, dimAttrDroneRef, capacity);

  const info2d = info2dEnabled ? cameraTransitionState.info2d : 0;
  setInfo2dUniform(infoUniform, info2d);
  syncOpacity(ring, 0.5 * (1 - info2d));
  syncOpacity(shadowDisc, 0.32 * (1 - info2d));
  const info2dOn = info2d >= 0.98;
  const airHoverY = airHoverOffset(info2d);

  const latest = interp.update(pair);
  if (latest === null) {
    mesh.count = 0;
    mesh.visible = false;
    droneMesh.count = 0;
    droneMesh.visible = false;
    ring.count = 0;
    ring.visible = false;
    shadowDisc.count = 0;
    shadowDisc.visible = false;
    energyPip.count = 0;
    energyPip.visible = false;
    cache.latest = null;
    cache.prev = null;
    cache.alpha = -1;
    cache.info2d = -1;
    cache.groundCount = 0;
    cache.airCount = 0;
    cache.ringCount = 0;
    cache.shadowCount = 0;
    cache.epipCount = 0;
    return;
  }

  const n = latest.handles.length;
  if (n > capacity) {
    mesh.visible = false;
    droneMesh.visible = false;
    ring.visible = false;
    shadowDisc.visible = false;
    energyPip.visible = false;
    setCapacity(Math.max(capacity * 2, n));
    return;
  }

  const localFaction = pair.latest?.observer ?? null;
  const selected = useSelectionStore.getState().selected;

  if (n === 0) {
    if (
      cache.capacity === capacity &&
      cache.geo === mesh.geometry &&
      cache.droneGeo === droneMesh.geometry &&
      cache.groundCount === 0 &&
      cache.airCount === 0 &&
      cache.ringCount === 0 &&
      cache.shadowCount === 0 &&
      cache.epipCount === 0
    ) {
      mesh.visible = false;
      droneMesh.visible = false;
      ring.visible = false;
      shadowDisc.visible = false;
      energyPip.visible = false;
      cache.latest = pair.latest;
      cache.prev = pair.previous;
      cache.alpha = 1;
      return;
    }
    commitUnitMesh(mesh, 0);
    commitUnitMesh(droneMesh, 0);
    commitUnitMesh(ring, 0);
    commitUnitMesh(shadowDisc, 0);
    commitUnitMesh(energyPip, 0);
    cache.latest = pair.latest;
    cache.prev = pair.previous;
    cache.alpha = 1;
    cache.selected = selected;
    cache.info2d = info2d;
    cache.info2dOn = info2dOn;
    cache.localFaction = localFaction;
    cache.heights = heights;
    cache.capacity = capacity;
    cache.geo = mesh.geometry;
    cache.droneGeo = droneMesh.geometry;
    cache.groundCount = 0;
    cache.airCount = 0;
    cache.ringCount = 0;
    cache.shadowCount = 0;
    cache.epipCount = 0;
    return;
  }

  const alpha = interpAlpha(renderNowMs(), pair.receivedAt, pair.intervalMs);
  if (
    cache.latest === pair.latest &&
    cache.prev === pair.previous &&
    cache.alpha === 1 &&
    alpha === 1 &&
    cache.selected === selected &&
    cache.info2d === info2d &&
    cache.info2dOn === info2dOn &&
    cache.localFaction === localFaction &&
    cache.heights === heights &&
    cache.capacity === capacity &&
    cache.geo === mesh.geometry &&
    cache.droneGeo === droneMesh.geometry
  ) {
    mesh.visible = cache.groundCount > 0;
    droneMesh.visible = cache.airCount > 0;
    ring.visible = cache.ringCount > 0;
    shadowDisc.visible = cache.shadowCount > 0;
    energyPip.visible = cache.epipCount > 0;
    return;
  }

  let grounds = 0;
  let airs = 0;
  let rings = 0;
  let shadows = 0;
  let epips = 0;

  for (let i = 0; i < n; i++) {
    const handle = latest.handles[i] ?? 0;
    const { x, y } = interp.interpolated(latest, i, alpha);
    const groundY = terrainY(heights, mapWidth, mapHeight, x, y, ramps);
    const kind = latest.kind[i] ?? 0;
    const radius = radii[kind] ?? 0.35;
    const scale = scales[kind] ?? 1;
    const isAir = isAirByKind[kind] === true;
    const hoverY = isAir ? airHoverY : 0;

    const faction = latest.faction[i] ?? 0;
    color.set(factionColorHex(faction, localFaction));
    let dim = 1;
    const energyBp = latest.energyBp[i] ?? 0xffff;
    if (energyBp === 0) {
      color.multiplyScalar(EMPTY_ENERGY_DIM);
      dim = EMPTY_ENERGY_DIM;
      if (epips < capacity) {
        writer.set(energyPip, epips, x, groundY + hoverY + UNIT_HEIGHT * scale + 0.24, y);
        pipColor.set(EMPTY_ENERGY_COLOR);
        energyPip.setColorAt(epips, pipColor);
        epips += 1;
      }
    } else if (energyBp > 0 && energyBp < lowThresholdBp) {
      color.lerp(LOW_ENERGY_TINT, 0.35);
      dim = 0.8;
      if (epips < capacity) {
        writer.set(energyPip, epips, x, groundY + hoverY + UNIT_HEIGHT * scale + 0.24, y);
        pipColor.set(LOW_ENERGY_COLOR);
        energyPip.setColorAt(epips, pipColor);
        epips += 1;
      }
    }
    if (selected.has(handle)) {
      color.multiplyScalar(SELECTED_BRIGHTEN);
      dim = Math.min(SELECTED_BRIGHTEN, dim * SELECTED_BRIGHTEN);
      if (rings < capacity && !info2dOn) {
        const ringScale = radius * RING_SCALE_THEMED;
        writer.setFlat(ring, rings, x, groundY + OVERLAY_Y.unitRing, y, ringScale, ringScale);
        rings += 1;
      }
    }
    if (isAir) {
      writer.set(
        droneMesh,
        airs,
        x,
        groundY + hoverY,
        y,
        radius * 2 * scale,
        scale,
        radius * 2 * scale,
      );
      droneMesh.setColorAt(airs, color);
      dimAttrDrone.setX(airs, dim);
      airs += 1;
      if (shadows < capacity && !info2dOn) {
        const sScale = radius * SHADOW_RING_SCALE;
        writer.setFlat(shadowDisc, shadows, x, groundY + OVERLAY_Y.unitRing, y, sScale, sScale);
        shadows += 1;
      }
    } else {
      writer.set(mesh, grounds, x, groundY, y, radius * 2 * scale, scale, radius * 2 * scale);
      mesh.setColorAt(grounds, color);
      dimAttr.setX(grounds, dim);
      grounds += 1;
    }
  }

  commitUnitMesh(mesh, grounds);
  commitDimAttr(dimAttr, grounds);
  commitUnitMesh(droneMesh, airs);
  commitDimAttr(dimAttrDrone, airs);
  commitUnitMesh(ring, rings);
  commitUnitMesh(shadowDisc, shadows);
  commitUnitMesh(energyPip, epips);

  cache.latest = pair.latest;
  cache.prev = pair.previous;
  cache.alpha = alpha;
  cache.selected = selected;
  cache.info2d = info2d;
  cache.info2dOn = info2dOn;
  cache.localFaction = localFaction;
  cache.heights = heights;
  cache.capacity = capacity;
  cache.geo = mesh.geometry;
  cache.droneGeo = droneMesh.geometry;
  cache.groundCount = grounds;
  cache.airCount = airs;
  cache.ringCount = rings;
  cache.shadowCount = shadows;
  cache.epipCount = epips;
}

export function UnitsLayer({ ctx }: SceneLayerProps) {
  const { client, db, heights } = ctx;
  const { width: mapWidth, height: mapHeight, ramps } = ctx.map.grid;
  const radii = useMemo(() => db.units.list.map((u) => u.radius), [db]);
  const scales = useMemo(() => db.units.list.map((u) => u.visual.scale), [db]);
  const isAirByKind = useMemo(() => db.units.list.map((u) => u.domain === 'air'), [db]);
  const lowThresholdBp = db.logistics.lowThresholdBp;
  const [capacity, setCapacity] = useState(256);
  const theme = VISUAL;
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const droneMeshRef = useRef<THREE.InstancedMesh>(null);
  const dimAttrRef = useRef<THREE.InstancedBufferAttribute | null>(null);
  const dimAttrDroneRef = useRef<THREE.InstancedBufferAttribute | null>(null);
  const ringRef = useRef<THREE.InstancedMesh>(null);
  const shadowDiscRef = useRef<THREE.InstancedMesh>(null);
  const energyPipRef = useRef<THREE.InstancedMesh>(null);
  const interp = useRef(new ChannelPositionInterpolator(DenseUnitsChannel));
  const writerRef = useRef(new InstanceWriter());
  const colorRef = useRef(new THREE.Color());
  const pipColorRef = useRef(new THREE.Color());
  const cacheRef = useRef<UnitsCache>(makeUnitsCache());

  const robotGeo = useMemo(() => buildRobotGeometry(theme.geometry.bevel), [theme.geometry.bevel]);
  useGpuResource(robotGeo);
  const droneGeo = useMemo(() => buildDroneGeometry(theme.geometry.bevel), [theme.geometry.bevel]);
  useGpuResource(droneGeo);
  const unitMat = useMemo(() => createThemedUnitMaterial(theme), [theme]);
  useGpuResource(unitMat.material);

  useFrame(() => {
    const mesh = meshRef.current;
    const droneMesh = droneMeshRef.current;
    const ring = ringRef.current;
    const shadowDisc = shadowDiscRef.current;
    const energyPip = energyPipRef.current;
    if (
      mesh === null ||
      droneMesh === null ||
      ring === null ||
      shadowDisc === null ||
      energyPip === null
    ) {
      return;
    }
    updateUnitsFrame(
      mesh,
      droneMesh,
      ring,
      shadowDisc,
      energyPip,
      robotGeo,
      droneGeo,
      dimAttrRef,
      dimAttrDroneRef,
      unitMat.uniforms.info2d,
      theme.info2d,
      client.snapshots(),
      interp.current,
      radii,
      scales,
      isAirByKind,
      lowThresholdBp,
      heights,
      ramps,
      mapWidth,
      mapHeight,
      capacity,
      setCapacity,
      writerRef.current,
      colorRef.current,
      pipColorRef.current,
      cacheRef.current,
    );
  });

  return (
    <group>
      <instancedMesh
        key={`units-${capacity}`}
        ref={meshRef}
        args={[robotGeo, undefined, capacity]}
        visible={false}
        frustumCulled={false}
        castShadow
      >
        <primitive object={unitMat.material} attach={ATTACH_MATERIAL} />
      </instancedMesh>
      <instancedMesh
        key={`drones-${capacity}`}
        ref={droneMeshRef}
        args={[droneGeo, undefined, capacity]}
        visible={false}
        frustumCulled={false}
        castShadow
      >
        <primitive object={unitMat.material} attach={ATTACH_MATERIAL} />
      </instancedMesh>
      <instancedMesh
        key={`ring-${capacity}`}
        ref={ringRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
      >
        <ringGeometry args={[0.93, 1, 24]} />
        <meshBasicMaterial
          color={theme.markers.accent}
          side={THREE.DoubleSide}
          transparent
          opacity={0.5}
          depthWrite={false}
        />
      </instancedMesh>
      <instancedMesh
        key={`shadow-${capacity}`}
        ref={shadowDiscRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
      >
        <circleGeometry args={[1, 20]} />
        <meshBasicMaterial
          color={theme.materials.unitTrim}
          side={THREE.DoubleSide}
          transparent
          opacity={0.32}
          depthWrite={false}
        />
      </instancedMesh>
      <instancedMesh
        key={`epip-${capacity}`}
        ref={energyPipRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
      >
        <octahedronGeometry args={[0.13, 0]} />
        <meshBasicMaterial />
      </instancedMesh>
    </group>
  );
}
