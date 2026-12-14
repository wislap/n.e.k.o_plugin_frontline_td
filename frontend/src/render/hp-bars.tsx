// Shared HP-bar renderer (M3 D): instanced camera-facing quads over
// damaged entities. Callers supply a collector that reads the latest
// snapshot channels each frame; units and structures use the same layer.
import { useLayoutEffect, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { Snapshot } from '../core/index';
import type { SnapshotPair, SimClient } from '../client/sim-client';
import { getActiveSceneCamera } from './composer-ref';
import { commitInstancedMesh, ensureInstanceColor } from './instanced-mesh';
import { InstanceWriter } from './instance-writer';
import { interpAlpha } from '../client/interpolate';
import { cameraTransitionState } from './camera-transition';
import { airHoverOffset, terrainY } from '../client/world';
import { renderNowMs } from '../client/capture-mode';

export interface HpBarSink {
  reset(): void;
  push(x: number, y: number, top: number, w: number, bp: number, airborne?: boolean): void;
}

export type HpBarCollector = (pair: SnapshotPair, alpha: number, sink: HpBarSink) => void;

interface HpBarItem {
  // Map coordinates of the entity centre.
  x: number;
  y: number;
  // Scene height above the terrain surface (top of the entity + offset).
  top: number;
  airborne: boolean;
  // Bar width in cells.
  w: number;
  // hp fraction bp (0..10000).
  bp: number;
}

export class PooledHpBarSink implements HpBarSink {
  readonly items: HpBarItem[] = [];
  count = 0;
  hasAir = false;

  reset(): void {
    this.count = 0;
    this.hasAir = false;
  }

  push(x: number, y: number, top: number, w: number, bp: number, airborne = false): void {
    if (bp >= 10000) {
      return;
    }
    this.hasAir ||= airborne;
    let slot = this.items[this.count];
    if (slot === undefined) {
      slot = { x, y, top, w, bp, airborne };
      this.items.push(slot);
    } else {
      slot.x = x;
      slot.y = y;
      slot.top = top;
      slot.airborne = airborne;
      slot.w = w;
      slot.bp = bp;
    }
    this.count += 1;
  }
}

const BAR_BG = '#1a1a1a';
const BAR_HEIGHT = 0.12;
const BAR_OFFSET = 0.25;
const QUAT_EPSILON = 1e-5;

export interface HpBarsCache {
  latest: Snapshot | null;
  prev: Snapshot | null;
  alpha: number;
  heights: ArrayLike<number> | null;
  ramps: ArrayLike<number> | undefined;
  capacity: number;
  collect: HpBarCollector | null;
  hoverY: number;
  camQx: number;
  camQy: number;
  camQz: number;
  camQw: number;
}

export function makeHpBarsCache(): HpBarsCache {
  return {
    latest: null,
    prev: null,
    alpha: -1,
    heights: null,
    ramps: undefined,
    capacity: 0,
    collect: null,
    hoverY: NaN,
    camQx: NaN,
    camQy: NaN,
    camQz: NaN,
    camQw: NaN,
  };
}

function sameCameraQuat(cache: HpBarsCache, q: THREE.Quaternion): boolean {
  return (
    Math.abs(cache.camQx - q.x) <= QUAT_EPSILON &&
    Math.abs(cache.camQy - q.y) <= QUAT_EPSILON &&
    Math.abs(cache.camQz - q.z) <= QUAT_EPSILON &&
    Math.abs(cache.camQw - q.w) <= QUAT_EPSILON
  );
}

function writeHpBarInstances(
  bg: THREE.InstancedMesh,
  fg: THREE.InstancedMesh,
  sink: PooledHpBarSink,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number> | undefined,
  mapWidth: number,
  mapHeight: number,
  cameraQuat: THREE.Quaternion,
  writer: InstanceWriter,
  color: THREE.Color,
  offset: THREE.Vector3,
  hoverY: number,
  updateColor: boolean,
): void {
  const count = sink.count;
  for (let i = 0; i < count; i++) {
    const item = sink.items[i];
    if (item === undefined) {
      continue;
    }
    const y =
      terrainY(heights, mapWidth, mapHeight, item.x, item.y, ramps) +
      item.top +
      (item.airborne ? hoverY : 0) +
      BAR_OFFSET;
    // Background: full-width dark bar.
    writer.setQuat(bg, i, item.x, y, item.y, cameraQuat, item.w, 1, 1);
    // Foreground: width scaled by hp, left-aligned against the bg edge.
    const bp = Math.max(0, Math.min(10000, item.bp)) / 10000;
    const fw = item.w * bp;
    // Shift left in the bar's local X so the filled part hugs the edge.
    offset.set(-(item.w - fw) / 2, 0, 0.001);
    offset.applyQuaternion(cameraQuat);
    writer.setQuat(
      fg,
      i,
      item.x + offset.x,
      y + offset.y,
      item.y + offset.z,
      cameraQuat,
      Math.max(fw, 0.001),
      1,
      1,
    );
    if (updateColor) {
      color.setRGB(1 - bp, bp, 0.15);
      fg.setColorAt(i, color);
    }
  }
  commitInstancedMesh(bg, count);
  commitInstancedMesh(fg, count, { color: updateColor });
}

export function stepHpBarsFrame(
  bg: THREE.InstancedMesh,
  fg: THREE.InstancedMesh,
  pair: SnapshotPair,
  alpha: number,
  collect: HpBarCollector,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number> | undefined,
  mapWidth: number,
  mapHeight: number,
  capacity: number,
  setCapacity: (next: number) => void,
  cameraQuat: THREE.Quaternion,
  sink: PooledHpBarSink,
  writer: InstanceWriter,
  color: THREE.Color,
  offset: THREE.Vector3,
  cache: HpBarsCache,
): void {
  if (pair.latest === null) {
    if (cache.latest !== null || bg.visible || fg.visible) {
      commitInstancedMesh(bg, 0);
      commitInstancedMesh(fg, 0, { color: true });
      cache.latest = null;
      cache.prev = null;
      cache.alpha = -1;
    }
    return;
  }

  const sameWorld =
    cache.latest === pair.latest &&
    cache.prev === pair.previous &&
    cache.alpha === 1 &&
    alpha === 1 &&
    cache.heights === heights &&
    cache.ramps === ramps &&
    cache.capacity === capacity &&
    cache.collect === collect;

  // Cache the snapshot and the camera-dependent pose separately. A paused
  // aircraft still changes altitude during tactical camera transitions.
  if (!sameWorld) {
    sink.reset();
    collect(pair, alpha, sink);
    if (sink.count > capacity) {
      bg.visible = false;
      fg.visible = false;
      let next = capacity;
      while (next < sink.count) next *= 2;
      setCapacity(next);
      return;
    }
  }
  const hoverY = sink.hasAir ? airHoverOffset(cameraTransitionState.blend) : 0;
  if (
    sameWorld &&
    (sink.count === 0 || (cache.hoverY === hoverY && sameCameraQuat(cache, cameraQuat)))
  ) {
    bg.visible = fg.visible = sink.count > 0;
    return;
  }
  writeHpBarInstances(
    bg,
    fg,
    sink,
    heights,
    ramps,
    mapWidth,
    mapHeight,
    cameraQuat,
    writer,
    color,
    offset,
    hoverY,
    !sameWorld,
  );
  cache.hoverY = hoverY;
  cache.latest = pair.latest;
  cache.prev = pair.previous;
  cache.alpha = alpha;
  cache.heights = heights;
  cache.ramps = ramps;
  cache.capacity = capacity;
  cache.collect = collect;
  cache.camQx = cameraQuat.x;
  cache.camQy = cameraQuat.y;
  cache.camQz = cameraQuat.z;
  cache.camQw = cameraQuat.w;
}

export function HpBars({
  client,
  heights,
  ramps,
  mapWidth,
  mapHeight,
  collect,
}: {
  client: SimClient;
  heights: ArrayLike<number>;
  ramps?: ArrayLike<number>;
  mapWidth: number;
  mapHeight: number;
  // Collects damaged entities from the snapshot pair each frame.
  collect: HpBarCollector;
}) {
  const [capacity, setCapacity] = useState(64);
  const bgRef = useRef<THREE.InstancedMesh>(null);
  const fgRef = useRef<THREE.InstancedMesh>(null);
  const writerRef = useRef(new InstanceWriter());
  const colorRef = useRef(new THREE.Color());
  const offsetRef = useRef(new THREE.Vector3());
  const sinkRef = useRef(new PooledHpBarSink());
  const cacheRef = useRef<HpBarsCache>(makeHpBarsCache());

  useLayoutEffect(() => {
    if (fgRef.current !== null) {
      ensureInstanceColor(fgRef.current);
    }
  }, [capacity]);

  useFrame((state) => {
    const bg = bgRef.current;
    const fg = fgRef.current;
    if (bg === null || fg === null) {
      return;
    }
    const pair = client.snapshots();
    const alpha = interpAlpha(renderNowMs(), pair.receivedAt, pair.intervalMs);
    const activeCamera = getActiveSceneCamera(state.gl) ?? state.camera;
    stepHpBarsFrame(
      bg,
      fg,
      pair,
      alpha,
      collect,
      heights,
      ramps,
      mapWidth,
      mapHeight,
      capacity,
      setCapacity,
      activeCamera.quaternion,
      sinkRef.current,
      writerRef.current,
      colorRef.current,
      offsetRef.current,
      cacheRef.current,
    );
  });

  return (
    <group>
      <instancedMesh
        key={`bg-${capacity}`}
        ref={bgRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
      >
        <planeGeometry args={[1, BAR_HEIGHT]} />
        <meshBasicMaterial
          color={BAR_BG}
          transparent
          opacity={0.8}
          depthTest={false}
          depthWrite={false}
        />
      </instancedMesh>
      <instancedMesh
        key={`fg-${capacity}`}
        ref={fgRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
      >
        <planeGeometry args={[1, BAR_HEIGHT * 0.7]} />
        <meshBasicMaterial transparent opacity={0.95} depthTest={false} depthWrite={false} />
      </instancedMesh>
    </group>
  );
}
