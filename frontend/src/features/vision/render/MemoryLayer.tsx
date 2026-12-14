// Seeded landmarks use tactical badges until first sight. Explored
// buildings retain dim holograms at their last remembered positions.
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { renderNowMs } from '../../../client/capture-mode';
import type { SceneLayerProps } from '../../../render/scene';
import { createMemoryHoloMaterial } from '../../../render/holo-material';
import { getAovMode } from '../../../render/lookdev/aov-debug';
import { terrainY } from '../../../client/world';
import { getActiveSceneCamera } from '../../../render/composer-ref';
import { commitInstancedMesh } from '../../../render/instanced-mesh';
import { InstanceWriter } from '../../../render/instance-writer';
import { markBuilt, useGpuResource } from '../../../render/use-gpu-resource';
import {
  STATE_BLUEPRINT,
  STATE_RUIN,
  STATE_SITE,
  STATE_WAITING,
} from '../../construction/protocol';
import { renderedVisionLayer } from './fog-of-war';
import { createLandmarkMarkers, unseenLandmarkGlyph } from './landmark-markers';
import { VISION_STATE_LAYER_ID, VisionMemoryChannel } from '../protocol';
import { readChannel, readLayer } from '../../../core/index';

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
  const markers = useMemo(() => createLandmarkMarkers(), []);
  useGpuResource(markers);
  const builtForVision = useRef<ArrayLike<number> | null>(null);

  useFrame(({ gl, camera, size }) => {
    syncHoloTime(holoMat.uniforms.uTime, renderNowMs() / 1000);
    const mesh = meshRef.current;
    if (mesh === null) {
      return;
    }
    const latest = client.snapshots().latest;
    const memory = readChannel(latest, VisionMemoryChannel) ?? undefined;
    if (memory === undefined) {
      builtFor.current = null;
      markers.clear();
      commitInstancedMesh(mesh, 0);
      return;
    }
    const freshMemory = markBuilt(builtFor, memory.handles);
    const freshHeights = markBuilt(builtForHeights, heights);
    const rawVision = readLayer(latest, `${VISION_STATE_LAYER_ID}#${latest?.observer}`);
    const freshVision = markBuilt(builtForVision, rawVision);
    if (freshMemory || freshHeights || freshVision) {
      const vision =
        rawVision === null ? null : renderedVisionLayer(rawVision, mapWidth, mapHeight);
      markers.clear();
      let count = 0;
      for (let i = 0; i < memory.handles.length && count < CAP; i++) {
        const kind = db.structures.byIndex(memory.kind[i] ?? -1);
        if (kind === undefined) {
          continue;
        }
        const w = kind.footprint.w;
        const h = kind.footprint.h;
        const x = memory.x[i] ?? 0;
        const y = memory.y[i] ?? 0;
        const cx = x + w / 2;
        const cy = y + h / 2;
        const ground = terrainY(heights, mapWidth, mapHeight, cx, cy, ramps);
        const glyph = unseenLandmarkGlyph(kind, vision, mapWidth, x, y);
        if (glyph !== null) {
          markers.add(glyph, cx, ground + 0.2, cy);
          continue;
        }
        const state = memory.state[i] ?? 0;
        const full = kind.visual.height;
        const height =
          state === STATE_RUIN
            ? 0.35
            : state === STATE_BLUEPRINT || state === STATE_WAITING || state === STATE_SITE
              ? full * 0.5
              : full;
        writer.set(mesh, count, cx, ground + height / 2, cy, w * 0.9, height, h * 0.9);
        count += 1;
      }
      commitInstancedMesh(mesh, count);
    }
    markers.layout(getActiveSceneCamera(gl) ?? camera, size.width, size.height);
  });

  if (getAovMode() !== 'beauty') {
    return null;
  }

  return (
    <>
      <primitive object={markers.group} />
      <instancedMesh
        ref={meshRef}
        args={[undefined, undefined, CAP]}
        visible={false}
        renderOrder={3}
        frustumCulled={false}
      >
        <boxGeometry />
        <primitive object={holoMat} attach={ATTACH_MATERIAL} />
      </instancedMesh>
    </>
  );
}
