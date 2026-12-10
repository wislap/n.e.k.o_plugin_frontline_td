// Remembered-structure overlay (M5 batch D): dim translucent hologram boxes
// at the last-seen positions from the 'frontline_td:vision.memory' channel.
// Height/footprint come directly from the content db — the same geometry
// rules the live StructuresLayer uses.
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
  abs,
  clamp,
  dot,
  float,
  fwidth,
  max,
  min,
  mix,
  normalViewGeometry,
  normalize,
  positionGeometry,
  positionView,
  sin,
  smoothstep,
  vec3,
} from 'three/tsl';
import { renderNowMs } from '../../../client/capture-mode';
import type { SceneLayerProps } from '../../../render/scene';
import { createHoloMaterial } from '../../../render/holo-material';
import { getAovMode } from '../../../render/lookdev/aov-debug';
import { applyFtdFog } from '../../../render/shaders';
import { terrainY } from '../../../client/world';
import { commitInstancedMesh } from '../../../render/instanced-mesh';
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
const MEMORY_COLOR = '#64ccfa';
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

  const holoMat = useMemo(() => {
    const mat = createHoloMaterial(MEMORY_COLOR, MEMORY_COLOR);

    // Translucent ice-cyan wireframe hologram with crisp box edges, Fresnel rim, and scanline.
    const vLocal = positionGeometry.toVarying('vMemLocal');
    const dAxis = vec3(0.5).sub(abs(vLocal));
    const edgeDist = min(max(dAxis.x, dAxis.y), min(max(dAxis.x, dAxis.z), max(dAxis.y, dAxis.z)));
    const edgeFw = max(fwidth(edgeDist), float(1e-4));
    const edgeLine = float(1.0).sub(
      smoothstep(max(float(0.018), edgeFw.mul(0.6)), max(float(0.044), edgeFw.mul(1.85)), edgeDist),
    );
    const ndotv = clamp(
      abs(dot(normalize(normalViewGeometry), normalize(positionView.negate()))),
      0.0,
      1.0,
    );
    const fresnel = float(1.0).sub(ndotv);
    const fresSq = fresnel.mul(fresnel);
    const scanBand = float(0.86).add(
      sin(vLocal.y.mul(24.0).sub(mat.uniforms.uTime.mul(2.8))).mul(0.14),
    );

    const coreCol = vec3(0.18, 0.56, 0.78).mul(scanBand);
    const wireCol = vec3(0.52, 0.9, 1.0);
    mat.colorNode = mix(coreCol, wireCol, clamp(edgeLine.add(fresSq.mul(0.42)), 0.0, 1.0));
    mat.opacityNode = clamp(float(0.14).add(fresSq.mul(0.32)).add(edgeLine.mul(0.66)), 0.0, 0.88);

    applyFtdFog(mat, fog, undefined, { fadeAlphaWithExplored: true });
    return mat;
  }, [fog]);
  useGpuResource(holoMat);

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
      count += 1;
    }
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
      frustumCulled={false}
    >
      <boxGeometry args={[1, 1, 1]} />
      <primitive object={holoMat} attach={ATTACH_MATERIAL} />
    </instancedMesh>
  );
}
