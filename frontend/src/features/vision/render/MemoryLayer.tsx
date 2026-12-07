// Remembered-structure overlay (M5 batch D): dim translucent boxes at
// the last-seen positions from the 'frontline_td:vision.memory' channel.
// Height/footprint come directly from the content db — the same geometry
// rules the live StructuresLayer uses.
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { SceneLayerProps } from '../../../render/scene';
import { terrainY } from '../../../client/world';
import { commitInstancedMesh } from '../../../render/instanced-mesh';
import { InstanceWriter } from '../../../render/instance-writer';
import { markBuilt } from '../../../render/use-gpu-resource';
import {
  STATE_BLUEPRINT,
  STATE_RUIN,
  STATE_SITE,
  STATE_WAITING,
} from '../../construction/protocol';
import { VisionMemoryChannel } from '../protocol';
import { readChannel } from '../../../core/index';

const MEMORY_COLOR = '#5a6478';
const MEMORY_OPACITY = 0.35;
const CAP = 4096;

export function MemoryLayer({ ctx }: SceneLayerProps) {
  const { client, db, heights } = ctx;
  const { width: mapWidth, height: mapHeight, ramps } = ctx.map.grid;
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const builtFor = useRef<ArrayLike<number> | null>(null);
  const builtForHeights = useRef<ArrayLike<number> | null>(null);
  const writer = useMemo(() => new InstanceWriter(), []);

  useFrame(() => {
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
      count += 1;
    }
    commitInstancedMesh(mesh, count);
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, CAP]}
      visible={false}
      renderOrder={3}
      frustumCulled={false}
    >
      <boxGeometry args={[1, 1, 1]} />
      <meshLambertMaterial
        color={MEMORY_COLOR}
        transparent
        opacity={MEMORY_OPACITY}
        depthWrite={false}
      />
    </instancedMesh>
  );
}
