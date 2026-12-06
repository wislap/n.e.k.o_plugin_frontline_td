// Shared HP-bar renderer (M3 D): instanced camera-facing quads over
// damaged entities. Callers supply a collector that reads the latest
// snapshot channels each frame; units and structures use the same layer.
import { useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { SnapshotPair } from '../client/sim-client';
import type { SimClient } from '../client/sim-client';
import { activeSceneCameraRef } from './composer-ref';
import { InstanceWriter } from './instance-writer';
import { interpAlpha } from '../client/interpolate';
import { terrainY } from '../client/world';
import { renderNowMs } from '../client/capture-mode';

export interface HpBarSink {
  reset(): void;
  push(x: number, y: number, top: number, w: number, bp: number): void;
}

export type HpBarCollector = (pair: SnapshotPair, alpha: number, sink: HpBarSink) => void;

interface HpBarItem {
  // Map coordinates of the entity centre.
  x: number;
  y: number;
  // Scene height above the terrain surface (top of the entity + offset).
  top: number;
  // Bar width in cells.
  w: number;
  // hp fraction bp (0..10000).
  bp: number;
}

class PooledHpBarSink implements HpBarSink {
  readonly items: HpBarItem[] = [];
  count = 0;

  reset(): void {
    this.count = 0;
  }

  push(x: number, y: number, top: number, w: number, bp: number): void {
    if (bp >= 10000) {
      return;
    }
    let slot = this.items[this.count];
    if (slot === undefined) {
      slot = { x, y, top, w, bp };
      this.items.push(slot);
    } else {
      slot.x = x;
      slot.y = y;
      slot.top = top;
      slot.w = w;
      slot.bp = bp;
    }
    this.count += 1;
  }
}

const BAR_BG = '#1a1a1a';
const BAR_HEIGHT = 0.12;
const BAR_OFFSET = 0.25;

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
): void {
  const count = sink.count;
  for (let i = 0; i < count; i++) {
    const item = sink.items[i];
    if (item === undefined) {
      continue;
    }
    const y = terrainY(heights, mapWidth, mapHeight, item.x, item.y, ramps) + item.top + BAR_OFFSET;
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
    color.setRGB(1 - bp, bp, 0.15);
    fg.setColorAt(i, color);
  }
  bg.count = count;
  fg.count = count;
  const visible = count > 0;
  bg.visible = visible;
  fg.visible = visible;
  if (visible) {
    bg.instanceMatrix.clearUpdateRanges();
    bg.instanceMatrix.addUpdateRange(0, count * 16);
    bg.instanceMatrix.needsUpdate = true;
    fg.instanceMatrix.clearUpdateRanges();
    fg.instanceMatrix.addUpdateRange(0, count * 16);
    fg.instanceMatrix.needsUpdate = true;
    if (fg.instanceColor !== null) {
      fg.instanceColor.clearUpdateRanges();
      fg.instanceColor.addUpdateRange(0, count * 3);
      fg.instanceColor.needsUpdate = true;
    }
  }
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

  useFrame((state) => {
    const bg = bgRef.current;
    const fg = fgRef.current;
    if (bg === null || fg === null) {
      return;
    }
    const pair = client.snapshots();
    const alpha = interpAlpha(renderNowMs(), pair.receivedAt, pair.intervalMs);
    const sink = sinkRef.current;
    sink.reset();
    collect(pair, alpha, sink);
    if (sink.count > capacity) {
      let next = capacity;
      while (next < sink.count) {
        next *= 2;
      }
      setCapacity(next);
      return;
    }
    const activeCamera = activeSceneCameraRef.current ?? state.camera;
    writeHpBarInstances(
      bg,
      fg,
      sink,
      heights,
      ramps,
      mapWidth,
      mapHeight,
      activeCamera.quaternion,
      writerRef.current,
      colorRef.current,
      offsetRef.current,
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
