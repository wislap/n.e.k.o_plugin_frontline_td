// Road layer (M3 E3): paved cells from the global
// 'frontline_td:logistics.road' layer drawn as quads slightly above the
// terrain (z-fighting lift). Layers arrive as deltas, so the instance
// buffer is rebuilt only when the layer array identity changes.
// Visual-languages: the `field` theme swaps the flat lambert fill for a
// graphite track bed with a glowing edge trim (bloom feeds the road net).
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { VISUAL } from '../../../render/theme/index';
import { InstanceWriter } from '../../../render/instance-writer';
import { markBuilt, useGpuResource } from '../../../render/use-gpu-resource';
import { cellCornerHeights } from '../../../client/world';
import { readLayer } from '../../../core/index';
import type { SceneLayerProps } from '../../../render/scene';
import { GLSL_COVER, type CoverUniforms } from '../../../render/cover-uniforms';
import { GLSL_FOG, type FogUniforms } from '../../../render/shaders';
import { ROAD_LAYER_ID } from '../protocol';

const LIFT = 0.03;
const CAP = 65536;
const ATTACH_MATERIAL = 'material';

function createRoadGlowMaterial(
  edge: string,
  fog: FogUniforms,
  cover: CoverUniforms,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    fog: true,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uBed: { value: new THREE.Color('#24282b') },
      uEdge: { value: new THREE.Color(edge) },
      ...fog,
      ...cover,
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vFtdFogWorld;
      varying float vFtdFogDist;
      #include <fog_pars_vertex>
      void main() {
        vUv = uv;
        vFtdFogWorld = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz;
        vFtdFogDist = distance(vFtdFogWorld, cameraPosition);
        vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: `
      uniform vec3 uBed;
      uniform vec3 uEdge;
      varying vec2 vUv;
      varying vec3 vFtdFogWorld;
      varying float vFtdFogDist;
      #include <fog_pars_fragment>
      ${GLSL_COVER}
      ${GLSL_FOG}
      void main() {
        // Thin emissive trim just inside the cell border + two darker
        // tread bands along the road axis.
        vec2 b = min(vUv, 1.0 - vUv);
        float edge = 1.0 - smoothstep(0.02, 0.07, min(b.x, b.y));
        float tread = smoothstep(0.30, 0.34, abs(vUv.y - 0.5));
        vec3 col = uBed * mix(0.72, 1.0, tread);
        col = mix(col, uEdge * 1.6, edge);
        col = ftdCoverApply(col, vFtdFogWorld.xz);
        gl_FragColor = vec4(col, 1.0);
        #include <fog_fragment>
        gl_FragColor.rgb = ftdFogApply(gl_FragColor.rgb, vFtdFogWorld.xz, vFtdFogDist);
      }
    `,
  });
}

export function RoadLayer({ ctx }: SceneLayerProps) {
  const { client, map, heights, fog, cover } = ctx;
  const theme = VISUAL;
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const builtFor = useRef<ArrayLike<number> | null>(null);
  const writer = useMemo(() => new InstanceWriter(), []);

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
    if (layer === null || !markBuilt(builtFor, layer)) {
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
    mesh.count = count;
    mesh.visible = count > 0;
    mesh.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, CAP]}
      visible={false}
      frustumCulled={false}
    >
      <planeGeometry args={[1, 1]} rotateX={-Math.PI / 2} />
      <primitive object={glowMat} attach={ATTACH_MATERIAL} />
    </instancedMesh>
  );
}
