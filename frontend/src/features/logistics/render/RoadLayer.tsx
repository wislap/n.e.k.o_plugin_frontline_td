// Road layer (M3 E3): paved cells from the global
// 'frontline_td:logistics.road' layer drawn as seamless (1x1) lit PBR road
// segments with 4-bit N/E/S/W neighbor connectivity (`aRoadMask`): dark
// industrial steel curbs & subtle amber guide-pips appear only along
// unconnected borders while asphalt treads align continuously along axes.
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import {
  abs,
  attribute,
  cameraViewMatrix,
  clamp,
  float,
  Fn,
  fract,
  max,
  mix,
  normalWorld,
  positionWorld,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  vec4,
} from 'three/tsl';
import { VISUAL } from '../../../render/theme/index';
import { commitInstancedMesh } from '../../../render/instanced-mesh';
import { InstanceWriter } from '../../../render/instance-writer';
import {
  getIndustrialMicroDetailTexture,
  sampleTriplanarMicroDetail,
} from '../../../render/micro-detail-atlas';
import { OVERLAY_Y } from '../../../render/overlay-elevation';
import { markBuilt, useGpuResource } from '../../../render/use-gpu-resource';
import { cellCornerHeights } from '../../../client/world';
import { readLayer } from '../../../core/index';
import type { SceneLayerProps } from '../../../render/scene';
import { ftdCoverApply, type CoverUniforms } from '../../../render/cover-uniforms';
import {
  applyFtdFog,
  FtdStandardNodeMaterial,
  ftdValueNoise,
  type FogUniforms,
} from '../../../render/shaders';
import { ROAD_LAYER_ID } from '../protocol';

const LIFT = OVERLAY_Y.roadSurface;
const CAP = 65536;
const ATTACH_GEOMETRY = 'geometry';
const ATTACH_MATERIAL = 'material';

function createRoadMaterial(
  _edge: string,
  fog: FogUniforms,
  cover: CoverUniforms,
): FtdStandardNodeMaterial {
  const uAsphalt = uniform(new THREE.Color('#4b535e'));
  const uTread = uniform(new THREE.Color('#3d444d'));
  const uCurb = uniform(new THREE.Color('#697380'));
  const uCenterMark = uniform(new THREE.Color('#8e846a'));
  const uPip = uniform(new THREE.Color('#b87630'));
  const microTexNode = texture(getIndustrialMicroDetailTexture());

  const vUv = uv().toVarying('vRoadUv');
  const vMask = attribute('aRoadMask', 'float').toVarying('vRoadMask');

  // Decode 4-bit connectivity (bit 0 = N, bit 1 = E, bit 2 = S, bit 3 = W).
  const connN = step(0.5, fract(vMask.add(0.1).div(2)));
  const connE = step(0.5, fract(vMask.add(0.1).div(4)));
  const connS = step(0.5, fract(vMask.add(0.1).div(8)));
  const connW = step(0.5, fract(vMask.add(0.1).div(16)));

  const dN = float(1).sub(vUv.y);
  const dS = vUv.y;
  const dW = vUv.x;
  const dE = float(1).sub(vUv.x);

  const curbN = float(1)
    .sub(smoothstep(0.06, 0.095, dN))
    .mul(float(1).sub(connN));
  const curbS = float(1)
    .sub(smoothstep(0.06, 0.095, dS))
    .mul(float(1).sub(connS));
  const curbW = float(1)
    .sub(smoothstep(0.06, 0.095, dW))
    .mul(float(1).sub(connW));
  const curbE = float(1)
    .sub(smoothstep(0.06, 0.095, dE))
    .mul(float(1).sub(connE));
  const curbMask = max(max(curbN, curbS), max(curbW, curbE));

  // Subtle amber guide-pips strictly along unconnected curbs (2 pips per edge).
  const pipAlongX = float(1).sub(smoothstep(0.075, 0.13, abs(fract(vUv.x.mul(2)).sub(0.5))));
  const pipAlongY = float(1).sub(smoothstep(0.075, 0.13, abs(fract(vUv.y.mul(2)).sub(0.5))));
  const pipN = float(1)
    .sub(connN)
    .mul(smoothstep(0.014, 0.024, dN))
    .mul(float(1).sub(smoothstep(0.042, 0.056, dN)))
    .mul(pipAlongX);
  const pipS = float(1)
    .sub(connS)
    .mul(smoothstep(0.014, 0.024, dS))
    .mul(float(1).sub(smoothstep(0.042, 0.056, dS)))
    .mul(pipAlongX);
  const pipW = float(1)
    .sub(connW)
    .mul(smoothstep(0.014, 0.024, dW))
    .mul(float(1).sub(smoothstep(0.042, 0.056, dW)))
    .mul(pipAlongY);
  const pipE = float(1)
    .sub(connE)
    .mul(smoothstep(0.014, 0.024, dE))
    .mul(float(1).sub(smoothstep(0.042, 0.056, dE)))
    .mul(pipAlongY);
  const pipMask = max(max(pipN, pipS), max(pipW, pipE));

  // Continuous axial tread tracks aligned with N-S and E-W connections.
  const nsExtent = max(
    connN.mul(smoothstep(0.24, 0.36, vUv.y)),
    connS.mul(smoothstep(0.24, 0.36, float(1).sub(vUv.y))),
  );
  const ewExtent = max(
    connE.mul(smoothstep(0.24, 0.36, vUv.x)),
    connW.mul(smoothstep(0.24, 0.36, float(1).sub(vUv.x))),
  );
  const distFromCenterX = abs(vUv.x.sub(0.5));
  const distFromCenterY = abs(vUv.y.sub(0.5));
  const nsTreadBand = smoothstep(0.11, 0.145, distFromCenterX).mul(
    float(1).sub(smoothstep(0.275, 0.31, distFromCenterX)),
  );
  const ewTreadBand = smoothstep(0.11, 0.145, distFromCenterY).mul(
    float(1).sub(smoothstep(0.275, 0.31, distFromCenterY)),
  );
  const treadMask = clamp(
    max(nsTreadBand.mul(nsExtent), ewTreadBand.mul(ewExtent)).mul(float(1).sub(curbMask)),
    0,
    1,
  );

  // Subtle dashed centerline guide along connected axes.
  const nsDash = step(0.32, fract(vUv.y.mul(2)));
  const ewDash = step(0.32, fract(vUv.x.mul(2)));
  const nsCenter = float(1)
    .sub(smoothstep(0.014, 0.026, distFromCenterX))
    .mul(nsExtent)
    .mul(nsDash);
  const ewCenter = float(1)
    .sub(smoothstep(0.014, 0.026, distFromCenterY))
    .mul(ewExtent)
    .mul(ewDash);
  const centerMask = clamp(max(nsCenter, ewCenter).mul(float(1).sub(curbMask)), 0, 1);

  const outerShoulder = max(
    float(1)
      .sub(smoothstep(0.0, 0.036, dN))
      .mul(float(1).sub(connN)),
    max(
      float(1)
        .sub(smoothstep(0.0, 0.036, dS))
        .mul(float(1).sub(connS)),
      max(
        float(1)
          .sub(smoothstep(0.0, 0.036, dW))
          .mul(float(1).sub(connW)),
        float(1)
          .sub(smoothstep(0.0, 0.036, dE))
          .mul(float(1).sub(connE)),
      ),
    ),
  );
  const micro = sampleTriplanarMicroDetail(microTexNode, positionWorld, normalWorld, 3.2);

  const colorNode = Fn(() => {
    const grit = float(0.88)
      .add(ftdValueNoise(positionWorld.xz.mul(6.5)).mul(0.16))
      .add(micro.roughnessDelta.mul(0.18));
    const bed = mix(uAsphalt, uTread, treadMask).mul(grit);
    const marked = mix(bed, uCenterMark, centerMask.mul(0.42));
    const curbed = mix(marked, uCurb, curbMask);
    const shouldered = curbed.mul(float(1).sub(outerShoulder.mul(0.22)));
    return mix(shouldered, uPip, pipMask.mul(0.65));
  })();

  const roughnessNode = clamp(
    mix(mix(float(0.68), float(0.76), treadMask), float(0.46), curbMask).add(
      micro.roughnessDelta.mul(0.18),
    ),
    0.24,
    0.94,
  );
  const metalnessNode = mix(float(0.08), float(0.48), curbMask);
  const normalNode = Fn(() => {
    const perturbed = normalWorld.add(micro.normalOffset.mul(0.14)).normalize();
    return perturbed.transformNormalByViewMatrix(cameraViewMatrix);
  })();
  const aoNode = float(1).sub(outerShoulder.mul(0.18));
  const emissiveNode = uPip.mul(pipMask).mul(0.16);

  const mat = new FtdStandardNodeMaterial({
    roughness: 0.68,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    colorNode,
    roughnessNode,
    metalnessNode,
    normalNode,
    aoNode,
    emissiveNode,
    preFogOutput: (lit) => vec4(ftdCoverApply(lit.rgb, positionWorld.xz, cover), lit.a),
    cacheKeyTag: 'road-connected-pbr-v3',
  });
  applyFtdFog(mat, fog);
  return mat;
}

function rebuildRoadInstances(
  mesh: THREE.InstancedMesh,
  planeGeo: THREE.BufferGeometry,
  layer: ArrayLike<number>,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  width: number,
  height: number,
  writer: InstanceWriter,
): void {
  const hasRoad = (cx: number, cy: number): boolean =>
    cx >= 0 && cy >= 0 && cx < width && cy < height && (layer[cy * width + cx] ?? 0) >= 1;
  const maskAttr = planeGeo.getAttribute('aRoadMask');
  const maskArr =
    maskAttr instanceof THREE.InstancedBufferAttribute ? (maskAttr.array as Float32Array) : null;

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
        const sx = dyX !== 0 ? Math.hypot(1, dyX) + 0.025 : 1;
        const sz = dyZ !== 0 ? Math.hypot(1, dyZ) + 0.025 : 1;
        writer.setEuler(mesh, count, x + 0.5, midY, y + 0.5, rx, 0, rz, sx, 1, sz);
      } else {
        writer.set(mesh, count, x + 0.5, ch.nw + LIFT, y + 0.5, 1, 1, 1);
      }
      if (maskArr !== null) {
        maskArr[count] =
          (hasRoad(x, y - 1) ? 1 : 0) |
          (hasRoad(x + 1, y) ? 2 : 0) |
          (hasRoad(x, y + 1) ? 4 : 0) |
          (hasRoad(x - 1, y) ? 8 : 0);
      }
      count += 1;
    }
  }
  commitInstancedMesh(mesh, count);
  if (count > 0 && maskAttr instanceof THREE.InstancedBufferAttribute) {
    maskAttr.clearUpdateRanges();
    maskAttr.addUpdateRange(0, count);
    maskAttr.needsUpdate = true;
  }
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
    const maskAttr = new THREE.InstancedBufferAttribute(new Float32Array(CAP), 1);
    maskAttr.setUsage(THREE.StaticDrawUsage);
    geo.setAttribute('aRoadMask', maskAttr);
    return geo;
  }, []);
  useGpuResource(planeGeo);
  const roadMat = useMemo(
    () => createRoadMaterial(theme.markers.link, fog, cover),
    [theme, fog, cover],
  );
  useGpuResource(roadMat);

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
    rebuildRoadInstances(mesh, planeGeo, layer, heights, ramps, width, height, writer);
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, CAP]}
      visible={false}
      frustumCulled={false}
      receiveShadow
    >
      <primitive object={planeGeo} attach={ATTACH_GEOMETRY} />
      <primitive object={roadMat} attach={ATTACH_MATERIAL} />
    </instancedMesh>
  );
}
