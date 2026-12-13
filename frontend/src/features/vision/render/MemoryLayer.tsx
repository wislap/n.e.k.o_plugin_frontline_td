// Remembered-structure overlay (M5 batch D): dim translucent hologram boxes
// at the last-seen positions from the 'frontline_td:vision.memory' channel.
// Height/footprint come directly from the content db — the same geometry
// rules the live StructuresLayer uses.
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { renderNowMs } from '../../../client/capture-mode';
import type { SceneLayerProps } from '../../../render/scene';
import { createMemoryHoloMaterial } from '../../../render/holo-material';
import { getAovMode } from '../../../render/lookdev/aov-debug';
import { terrainY } from '../../../client/world';
import { commitInstancedAttr, commitInstancedMesh } from '../../../render/instanced-mesh';
import { InstanceWriter } from '../../../render/instance-writer';
import { markBuilt, useGpuResource } from '../../../render/use-gpu-resource';
import {
  STATE_BLUEPRINT,
  STATE_RUIN,
  STATE_SITE,
  STATE_WAITING,
} from '../../construction/protocol';
import { VisionMemoryChannel } from '../protocol';
import { readChannel } from '../../../core/index';

const ATTACH_MATERIAL = 'material';
const CAP = 4096;

function syncHoloTime(uTime: { value: number }, nowSec: number): void {
  uTime.value = nowSec;
}

export function MemoryLayer({ ctx }: SceneLayerProps) {
  const { client, db, heights, fog } = ctx;
  const { width: mapWidth, height: mapHeight, ramps } = ctx.map.grid;
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const builtFor = useRef<ArrayLike<number> | null>(null);
  const builtForHeights = useRef<ArrayLike<number> | null>(null);
  const writer = useMemo(() => new InstanceWriter(), []);

  const holoMat = useMemo(() => createMemoryHoloMaterial(fog), [fog]);
  useGpuResource(holoMat);
  const { geometry, landmarks } = useMemo(() => {
    const geometry = new THREE.BoxGeometry();
    const landmarks = new THREE.InstancedBufferAttribute(new Float32Array(CAP), 1);
    geometry.setAttribute('aLandmark', landmarks);
    return { geometry, landmarks };
  }, []);
  useGpuResource(geometry);

  useFrame(() => {
    syncHoloTime(holoMat.uniforms.uTime, renderNowMs() / 1000);
    const mesh = meshRef.current;
    if (mesh === null) {
      return;
    }
    const memory = readChannel(client.snapshots().latest, VisionMemoryChannel) ?? undefined;
    if (memory === undefined) {
      builtFor.current = null;
      commitInstancedMesh(mesh, 0);
      return;
    }
    const freshMemory = markBuilt(builtFor, memory.handles);
    const freshHeights = markBuilt(builtForHeights, heights);
    if (!freshMemory && !freshHeights) {
      return;
    }
    let count = 0;
    for (let i = 0; i < memory.handles.length && count < CAP; i++) {
      const kind = db.structures.byIndex(memory.kind[i] ?? -1);
      if (kind === undefined) {
        continue;
      }
      const w = kind.footprint.w;
      const h = kind.footprint.h;
      const cx = (memory.x[i] ?? 0) + w / 2;
      const cy = (memory.y[i] ?? 0) + h / 2;
      const state = memory.state[i] ?? 0;
      const full = kind.visual.height;
      const height =
        state === STATE_RUIN
          ? 0.35
          : state === STATE_BLUEPRINT || state === STATE_WAITING || state === STATE_SITE
            ? full * 0.5
            : full;
      writer.set(
        mesh,
        count,
        cx,
        terrainY(heights, mapWidth, mapHeight, cx, cy, ramps) + height / 2,
        cy,
        w * 0.9,
        height,
        h * 0.9,
      );
      landmarks.setX(count, kind.visionLandmark === true ? 1 : 0);
      count += 1;
    }
    commitInstancedAttr(landmarks, count);
    commitInstancedMesh(mesh, count);
  });

  if (getAovMode() !== 'beauty') {
    return null;
  }

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, CAP]}
      visible={false}
      renderOrder={3}
      geometry={geometry}
      frustumCulled={false}
    >
      <primitive object={holoMat} attach={ATTACH_MATERIAL} />
    </instancedMesh>
  );
}
