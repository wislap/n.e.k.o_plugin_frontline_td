// Road layer (M3 E3): paved cells from the global
// 'frontline_td:logistics.road' layer drawn as quads slightly above the
// terrain (z-fighting lift). Layers arrive as deltas, so the instance
// buffer is rebuilt only when the layer array identity changes.
// Visual-languages: the `field` theme swaps the flat lambert fill for a
// graphite track bed with a glowing edge trim (bloom feeds the road net).
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { abs, float, Fn, min, mix, positionWorld, smoothstep, uniform, uv, vec2 } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { VISUAL } from '../../../render/theme/index';
import { commitInstancedMesh } from '../../../render/instanced-mesh';
import { InstanceWriter } from '../../../render/instance-writer';
import { OVERLAY_Y } from '../../../render/overlay-elevation';
import { markBuilt, useGpuResource } from '../../../render/use-gpu-resource';
import { cellCornerHeights } from '../../../client/world';
import { readLayer } from '../../../core/index';
import type { SceneLayerProps } from '../../../render/scene';
import { ftdCoverApply, type CoverUniforms } from '../../../render/cover-uniforms';
import { applyFtdFog, type FogUniforms } from '../../../render/shaders';
import { ROAD_LAYER_ID } from '../protocol';

const LIFT = OVERLAY_Y.roadSurface;
const CAP = 65536;
const ATTACH_GEOMETRY = 'geometry';
const ATTACH_MATERIAL = 'material';

function createRoadGlowMaterial(
  edge: string,
  fog: FogUniforms,
  cover: CoverUniforms,
): MeshBasicNodeMaterial {
  const uBed = uniform(new THREE.Color('#24282b'));
  const uEdge = uniform(new THREE.Color(edge));
  const mat = new MeshBasicNodeMaterial({ fog: true });
  mat.colorNode = Fn(() => {
    // Thin emissive trim just inside the cell border + two darker
    // tread bands along the road axis.
    const vUv = uv();
    const b = min(vUv, vec2(1, 1).sub(vUv));
    const edgeMask = float(1).sub(smoothstep(0.02, 0.07, min(b.x, b.y)));
    const tread = smoothstep(0.3, 0.34, abs(vUv.y.sub(0.5)));
    const bedCol = uBed.mul(mix(0.72, 1, tread));
    const roadCol = mix(bedCol, uEdge.mul(1.6), edgeMask);
    return ftdCoverApply(roadCol, positionWorld.xz, cover);
  })();
  applyFtdFog(mat, fog);
  return mat;
}

export function RoadLayer({ ctx }: SceneLayerProps) {
  const { client, map, heights, fog, cover } = ctx;
  const theme = VISUAL;
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const builtFor = useRef<ArrayLike<number> | null>(null);
  const builtForHeights = useRef<ArrayLike<number> | null>(null);
  const writer = useMemo(() => new InstanceWriter(), []);

  const planeGeo = useMemo(() => {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    return geo;
  }, []);
  useGpuResource(planeGeo);
  const glowMat = useMemo(
    () => createRoadGlowMaterial(theme.markers.link, fog, cover),
    [theme, fog, cover],
  );
  useGpuResource(glowMat);

  useFrame(() => {
    const mesh = meshRef.current;
    if (mesh === null) {
      return;
    }
    const layer = readLayer(client.snapshots().latest, ROAD_LAYER_ID);
    if (layer === null) {
      builtFor.current = null;
      commitInstancedMesh(mesh, 0);
      return;
    }
    const freshLayer = markBuilt(builtFor, layer);
    const freshHeights = markBuilt(builtForHeights, heights);
    if (!freshLayer && !freshHeights) {
      return;
    }
    const { width, height, ramps } = map.grid;
    let count = 0;
    for (let y = 0; y < height && count < CAP; y++) {
      for (let x = 0; x < width && count < CAP; x++) {
        if ((layer[y * width + x] ?? 0) < 1) {
          continue;
        }
        const ch = cellCornerHeights(x, y, width, height, heights, ramps);
        if (ch.isRamp) {
          const midY = (ch.nw + ch.ne + ch.sw + ch.se) / 4 + LIFT;
          const dyX = ch.ne - ch.nw;
          const dyZ = ch.sw - ch.nw;
          const rz = dyX !== 0 ? Math.atan(dyX) : 0;
          const rx = dyZ !== 0 ? -Math.atan(dyZ) : 0;
          const sx = dyX !== 0 ? 0.96 * Math.hypot(1, dyX) : 0.96;
          const sz = dyZ !== 0 ? 0.96 * Math.hypot(1, dyZ) : 0.96;
          writer.setEuler(mesh, count, x + 0.5, midY, y + 0.5, rx, 0, rz, sx, 1, sz);
        } else {
          writer.set(mesh, count, x + 0.5, ch.nw + LIFT, y + 0.5, 0.96, 1, 0.96);
        }
        count += 1;
      }
    }
    commitInstancedMesh(mesh, count);
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, CAP]}
      visible={false}
      frustumCulled={false}
    >
      <primitive object={planeGeo} attach={ATTACH_GEOMETRY} />
      <primitive object={glowMat} attach={ATTACH_MATERIAL} />
    </instancedMesh>
  );
}
