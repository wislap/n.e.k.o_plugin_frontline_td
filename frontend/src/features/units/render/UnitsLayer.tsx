// Instanced unit rendering (M2 C3, ADR 0075): splits ground robot hulls
// and hovering air drone hulls across two InstancedMeshes sharing the themed
// unit material, adds ground anchor shadows under flying units in 3D view,
// and dirty-gates uploads when paused.
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { Snapshot } from '../../../core/index';
import type { SnapshotPair } from '../../../client/sim-client';
import { useSelectionStore } from '../../../client/selection-store';
import { cameraTransitionState } from '../../../render/camera-transition';
import { ChannelPositionInterpolator, interpAlpha } from '../../../client/interpolate';
import type { SceneLayerProps } from '../../../render/scene';
import { VISUAL } from '../../../render/theme/index';
import { AttributeWriter } from '../../../render/attribute-writer';
import { DenseUnitsChannel } from '../protocol';
import {
  createInstanceBatch,
  ensureInstanceColor,
  ensureInstancedAttr,
} from '../../../render/instanced-mesh';
import { InstanceWriter } from '../../../render/instance-writer';
import { OVERLAY_Y } from '../../../render/overlay-elevation';
import { useGpuResource } from '../../../render/use-gpu-resource';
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

function syncOpacity(mesh: THREE.InstancedMesh, opacity: number): void {
  if (mesh.material instanceof THREE.MeshBasicMaterial) {
    mesh.material.opacity = opacity;
  }
}

interface UnitMeshes {
  readonly robot: THREE.InstancedMesh;
  readonly drone: THREE.InstancedMesh;
  readonly ring: THREE.InstancedMesh;
  readonly shadow: THREE.InstancedMesh;
  readonly energy: THREE.InstancedMesh;
}

interface UnitVisual {
  readonly radius: number;
  readonly scale: number;
  readonly air: boolean;
}

function createHull(mesh: THREE.InstancedMesh) {
  const color = new AttributeWriter(ensureInstanceColor(mesh));
  const dim = new AttributeWriter(
    ensureInstancedAttr(mesh, 'aDim', mesh.instanceMatrix.count, undefined, { fill: 1 }),
  );
  return { ...createInstanceBatch(mesh, color, dim), color, dim };
}

// The binding lifetime matches the keyed meshes. Resizing replaces the writers
// and invalidates the settled-frame cache before the next portal seed frame.
export function createUnitInstances(
  meshes: UnitMeshes,
  kinds: readonly UnitVisual[],
  lowThresholdBp: number,
  grid: { width: number; height: number; ramps: ArrayLike<number> },
) {
  const capacity = meshes.robot.instanceMatrix.count;
  const robot = createHull(meshes.robot);
  const drone = createHull(meshes.drone);
  const ring = createInstanceBatch(meshes.ring);
  const shadow = createInstanceBatch(meshes.shadow);
  const energyColor = new AttributeWriter(ensureInstanceColor(meshes.energy));
  const energy = createInstanceBatch(meshes.energy, energyColor);
  const batches = [robot, drone, ring, shadow, energy];
  const interp = new ChannelPositionInterpolator(DenseUnitsChannel);
  const writer = new InstanceWriter();
  const color = new THREE.Color();
  const emptyTint = new THREE.Color(EMPTY_ENERGY_COLOR);
  let settled: Snapshot | null = null;
  let lastSelected: ReadonlySet<number> | null = null;
  let lastHeights: ArrayLike<number> | null = null;
  let lastBlend = -1;

  return function update(
    pair: SnapshotPair,
    selected: ReadonlySet<number>,
    heights: ArrayLike<number>,
    blend: number,
    nowMs: number,
  ): number {
    const latest = interp.update(pair);
    const count = latest?.handles.length ?? 0;
    if (latest === null || count === 0 || count > capacity) {
      for (const batch of batches) batch.commit(0);
      settled = null;
      return count;
    }

    const alpha = interpAlpha(nowMs, pair.receivedAt, pair.intervalMs);
    if (
      alpha === 1 &&
      settled === pair.latest &&
      lastSelected === selected &&
      lastBlend === blend &&
      lastHeights === heights
    ) {
      for (const { mesh } of batches) mesh.visible = mesh.count > 0;
      return count;
    }
    syncOpacity(meshes.ring, 0.5 * (1 - blend * 0.4));
    syncOpacity(meshes.shadow, 0.32 * (1 - blend * 0.65));
    const airHoverY = airHoverOffset(blend);
    const observer = pair.latest?.observer ?? null;
    let grounds = 0;
    let airs = 0;
    let rings = 0;
    let pips = 0;

    for (let i = 0; i < count; i++) {
      const { x, y } = interp.interpolated(latest, i, alpha);
      const groundY = terrainY(heights, grid.width, grid.height, x, y, grid.ramps);
      const kind = kinds[latest.kind[i] ?? 0];
      const radius = kind?.radius ?? 0.35;
      const scale = kind?.scale ?? 1;
      const air = kind?.air === true;
      const hullY = groundY + (air ? airHoverY : 0);
      color.set(factionColorHex(latest.faction[i] ?? 0, observer));
      let dim = 1;
      const energyBp = latest.energyBp[i] ?? 0xffff;
      if (energyBp === 0 || energyBp < lowThresholdBp) {
        const empty = energyBp === 0;
        const tint = empty ? emptyTint : LOW_ENERGY_TINT;
        if (empty) color.multiplyScalar(EMPTY_ENERGY_DIM);
        else color.lerp(tint, 0.35);
        dim = empty ? EMPTY_ENERGY_DIM : 0.8;
        writer.set(energy.matrix, pips, x, hullY + UNIT_HEIGHT * scale + 0.24, y);
        energyColor.setXYZ(pips, tint.r, tint.g, tint.b);
        pips++;
      }
      if (selected.has(latest.handles[i] ?? 0)) {
        color.multiplyScalar(SELECTED_BRIGHTEN);
        dim = Math.min(SELECTED_BRIGHTEN, dim * SELECTED_BRIGHTEN);
        const size = radius * RING_SCALE_THEMED;
        writer.setFlat(ring.matrix, rings++, x, groundY + OVERLAY_Y.unitRing, y, size, size);
      }
      const hull = air ? drone : robot;
      const slot = air ? airs++ : grounds++;
      const diameter = radius * 2 * scale;
      writer.set(hull.matrix, slot, x, hullY, y, diameter, scale, diameter);
      hull.color.setXYZ(slot, color.r, color.g, color.b);
      hull.dim.setX(slot, dim);
      if (air) {
        const size = radius * SHADOW_RING_SCALE;
        writer.setFlat(shadow.matrix, slot, x, groundY + OVERLAY_Y.airShadow, y, size, size);
      }
    }
    robot.commit(grounds);
    drone.commit(airs);
    ring.commit(rings);
    shadow.commit(airs);
    energy.commit(pips);
    settled = alpha === 1 ? pair.latest : null;
    lastSelected = selected;
    lastBlend = blend;
    lastHeights = heights;
    return count;
  };
}

export function UnitsLayer({ ctx }: SceneLayerProps) {
  const { client, db, heights, fog } = ctx;
  const { grid } = ctx.map;
  const [capacity, setCapacity] = useState(256);
  const theme = VISUAL;
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const droneMeshRef = useRef<THREE.InstancedMesh>(null);
  const ringRef = useRef<THREE.InstancedMesh>(null);
  const shadowDiscRef = useRef<THREE.InstancedMesh>(null);
  const energyPipRef = useRef<THREE.InstancedMesh>(null);
  const updateRef = useRef<ReturnType<typeof createUnitInstances> | null>(null);

  const robotGeo = useMemo(() => buildRobotGeometry(theme.geometry.bevel), [theme.geometry.bevel]);
  useGpuResource(robotGeo);
  const droneGeo = useMemo(() => buildDroneGeometry(theme.geometry.bevel), [theme.geometry.bevel]);
  useGpuResource(droneGeo);
  const unitMat = useMemo(() => createThemedUnitMaterial(theme, fog), [theme, fog]);
  useGpuResource(unitMat);

  useLayoutEffect(() => {
    const robot = meshRef.current;
    const drone = droneMeshRef.current;
    const ring = ringRef.current;
    const shadow = shadowDiscRef.current;
    const energy = energyPipRef.current;
    if (!robot || !drone || !ring || !shadow || !energy) return;
    const kinds = db.units.list.map((u) => ({
      radius: u.radius,
      scale: u.visual.scale,
      air: u.domain === 'air',
    }));
    updateRef.current = createUnitInstances(
      { robot, drone, ring, shadow, energy },
      kinds,
      db.logistics.lowThresholdBp,
      grid,
    );
    return () => {
      updateRef.current = null;
    };
  }, [capacity, droneGeo, robotGeo, db, grid]);

  useFrame(() => {
    const update = updateRef.current;
    if (update === null) return;
    const count = update(
      client.snapshots(),
      useSelectionStore.getState().selected,
      heights,
      cameraTransitionState.blend,
      renderNowMs(),
    );
    if (count > capacity) setCapacity(Math.max(capacity * 2, count));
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
        receiveShadow
      >
        <primitive object={unitMat} attach={ATTACH_MATERIAL} />
      </instancedMesh>
      <instancedMesh
        key={`drones-${capacity}`}
        ref={droneMeshRef}
        args={[droneGeo, undefined, capacity]}
        visible={false}
        frustumCulled={false}
        castShadow
        receiveShadow
      >
        <primitive object={unitMat} attach={ATTACH_MATERIAL} />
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
