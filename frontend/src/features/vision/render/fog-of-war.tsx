// Fog-of-war state texture owner + terrain-hugging borderless cold-mist veil:
//   - Uploads per-observer vision layer into the shared RGBA DataTexture
//     (R 4-pass / G 2-pass binomial-smoothed for 3D transitions, B/A binary crisp for ADR 0069 2D).
//   - Renders a whisper-thin matte cold-slate mist veil conforming to 3D macro relief
//     inside [0..W] x [0..H] with 28m borderless horizon fade, fading cleanly in 2D tactical.
import { useEffect, useMemo, useRef, type ReactElement } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import {
  attribute,
  cameraPosition,
  clamp,
  dot,
  float,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  positionWorld,
  pow,
  smoothstep,
  step,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { useCameraStore } from '../../../client/camera-store';
import { getCapture, renderNowMs } from '../../../client/capture-mode';
import { getCameraElevationField, HEIGHT_STEP, sampleCameraElevation } from '../../../client/world';
import type { ResolvedMap } from '../../../content/index';
import { readLayer } from '../../../core/index';
import { cameraTransitionState } from '../../../render/camera-transition';
import { getAovMode } from '../../../render/lookdev/aov-debug';
import type { SceneLayerProps } from '../../../render/scene';
import { ftdValueNoise, type FogUniforms } from '../../../render/shaders';
import {
  evalAnalyticalHeightFog,
  evalPhysicalSkyRadiance,
  VISUAL,
} from '../../../render/theme/index';
import { markBuilt, useGpuResource } from '../../../render/use-gpu-resource';
import { VISION_STATE_LAYER_ID } from '../protocol';

interface FogScratchBuffers {
  readonly expA: Float32Array;
  readonly expB: Float32Array;
  readonly visA: Float32Array;
  readonly visB: Float32Array;
}

function binomialBlurPass(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
): void {
  const maxX = width - 1;
  const maxY = height - 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const l = src[row + Math.max(0, x - 1)] ?? 0;
      const c = src[row + x] ?? 0;
      const r = src[row + Math.min(maxX, x + 1)] ?? 0;
      dst[row + x] = (l + c * 2 + r) * 0.25;
    }
  }
  for (let y = 0; y < height; y++) {
    const rowU = Math.max(0, y - 1) * width;
    const rowC = y * width;
    const rowD = Math.min(maxY, y + 1) * width;
    for (let x = 0; x < width; x++) {
      const u = dst[rowU + x] ?? 0;
      const c = dst[rowC + x] ?? 0;
      const d = dst[rowD + x] ?? 0;
      src[rowC + x] = (u + c * 2 + d) * 0.25;
    }
  }
}

function applyCaptureFowDemoOverlay(
  layer: ArrayLike<number>,
  width: number,
  height: number,
): Uint8Array {
  const out = new Uint8Array(width * height);
  const invW = width > 0 ? 1 / width : 1;
  const invH = height > 0 ? 1 / height : 1;
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) * invH;
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const base = layer[idx] ?? 0;
      if (base === 2) {
        out[idx] = 2;
        continue;
      }
      const u = (x + 0.5) * invW;
      const dMid = Math.hypot((u - 0.38) / 0.34, (v - 0.54) / 0.29);
      const dNorthExit = Math.hypot((u - 0.7) / 0.25, (v - 0.14) / 0.175);
      const dSeaMid = Math.hypot((u - 0.525) / 0.3, (v - 0.4) / 0.225);
      if (dMid < 1.0 || dNorthExit < 1.0 || dSeaMid < 0.72) {
        out[idx] = 1;
      } else {
        out[idx] = base;
      }
    }
  }
  return out;
}

function uploadFog(
  texture: THREE.DataTexture,
  rawLayer: ArrayLike<number>,
  width: number,
  height: number,
  scratch: FogScratchBuffers,
): void {
  const layer =
    getCapture()?.fowDemo === true ? applyCaptureFowDemoOverlay(rawLayer, width, height) : rawLayer;
  const cells = width * height;
  const data = texture.image.data as Uint8Array;
  for (let i = 0; i < cells; i++) {
    const state = layer[i] ?? 0;
    const expState = state >= 1 ? 1 : 0;
    const visState = state === 2 ? 1 : 0;
    scratch.expA[i] = expState;
    scratch.visA[i] = visState;
    const base = i * 4;
    data[base + 2] = expState * 255;
    data[base + 3] = visState * 255;
  }
  binomialBlurPass(scratch.expA, scratch.expB, width, height);
  binomialBlurPass(scratch.expA, scratch.expB, width, height);
  binomialBlurPass(scratch.expA, scratch.expB, width, height);
  binomialBlurPass(scratch.expA, scratch.expB, width, height);
  binomialBlurPass(scratch.visA, scratch.visB, width, height);
  binomialBlurPass(scratch.visA, scratch.visB, width, height);
  for (let i = 0; i < cells; i++) {
    const base = i * 4;
    data[base] = Math.round(Math.min(1, Math.max(0, scratch.expA[i] ?? 0)) * 255);
    data[base + 1] = Math.round(Math.min(1, Math.max(0, scratch.visA[i] ?? 0)) * 255);
  }
  texture.needsUpdate = true;
}

const TACTICAL_FOG_COLOR = new THREE.Color('#1f2830');
const spectateFogColor = new THREE.Color();
const scratchFogSunDir = new THREE.Vector3();

function syncFogUniforms(
  uniforms: FogUniforms,
  texture: THREE.DataTexture,
  map: ResolvedMap,
  heights: ArrayLike<number>,
): void {
  const theme = VISUAL;
  const camState = useCameraStore.getState();
  uniforms.uFtdFogMap.value = texture;
  uniforms.uFtdFogTexel.value.set(1 / map.grid.width, 1 / map.grid.height);
  uniforms.uFtdFogMapSize.value.set(map.grid.width, map.grid.height);
  const blend = cameraTransitionState.blend;
  uniforms.uFtdFogBlend.value = blend;
  spectateFogColor.set(theme.fogColor);
  uniforms.uFtdFogColor.value.copy(spectateFogColor).lerp(TACTICAL_FOG_COLOR, blend);
  uniforms.uFtdFogHaze.value.set(theme.background.haze || theme.fogColor);
  uniforms.uFtdFogMieHaze.value.set('#f5f2e8');
  uniforms.uFtdFogExtraDist.value = cameraTransitionState.extraDist;
  uniforms.uFtdFogFocusDist.value = camState.mode === 'spectate' ? camState.zoom : 26;
  const [sx, sy, sz] = theme.lighting.sunDir;
  scratchFogSunDir.set(sx, sy, sz).normalize();
  uniforms.uFtdSunDir.value.copy(scratchFogSunDir);
  uniforms.uFtdFogHeightBase.value = getCameraElevationField(
    heights,
    map.grid.width,
    map.grid.height,
  ).baseY;
  const fade = 1 - blend;
  const fade2 = fade * fade;
  uniforms.uFtdFogHazeAmt.value = fade2 * fade2;
  uniforms.uFtdTime.value = renderNowMs() / 1000;
}

function clearFogUniforms(uniforms: FogUniforms): void {
  uniforms.uFtdFogMap.value = null;
}

const MIST_PAD = 28;
const MIST_STEP = 0.85;
const MIST_BASE_CLEARANCE = 0.14;

function buildProgressivePaddedAxis(span: number): number[] {
  const outDist: readonly number[] = [0.7, 2, 4.5, 8, 13, 20, MIST_PAD];
  const coords: number[] = [];
  for (let i = outDist.length - 1; i >= 0; i--) {
    const d = outDist[i] ?? MIST_PAD;
    if (d <= MIST_PAD) coords.push(-d);
  }
  const steps = Math.max(8, Math.round(span / MIST_STEP));
  for (let i = 0; i <= steps; i++) {
    coords.push((i / steps) * span);
  }
  for (const d of outDist) {
    if (d <= MIST_PAD) coords.push(span + d);
  }
  return coords;
}

function smoothstepCpu(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function sampleExpBilinear(
  expField: Float32Array,
  width: number,
  height: number,
  wx: number,
  wz: number,
): number {
  const fx = Math.min(width - 1, Math.max(0, wx - 0.5));
  const fz = Math.min(height - 1, Math.max(0, wz - 0.5));
  const x0 = Math.floor(fx);
  const z0 = Math.floor(fz);
  const x1 = Math.min(width - 1, x0 + 1);
  const z1 = Math.min(height - 1, z0 + 1);
  const tx = fx - x0;
  const tz = fz - z0;
  const a = expField[z0 * width + x0] ?? 0;
  const b = expField[z0 * width + x1] ?? 0;
  const c = expField[z1 * width + x0] ?? 0;
  const d = expField[z1 * width + x1] ?? 0;
  return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
}

function updateMistLiftAttribute(
  geo: THREE.BufferGeometry,
  expField: Float32Array,
  mapWidth: number,
  mapHeight: number,
): void {
  const pos = geo.getAttribute('position');
  const liftAttr = geo.getAttribute('aMistLift');
  if (!(pos instanceof THREE.BufferAttribute) || !(liftAttr instanceof THREE.BufferAttribute)) {
    return;
  }
  const cx = mapWidth * 0.5;
  const cz = mapHeight * 0.5;
  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i) + cx;
    const wz = pos.getZ(i) + cz;
    const dOutX = wx < 0 ? -wx : wx > mapWidth ? wx - mapWidth : 0;
    const dOutZ = wz < 0 ? -wz : wz > mapHeight ? wz - mapHeight : 0;
    const dOut = Math.hypot(dOutX, dOutZ);
    const horizonFade = 1 - smoothstepCpu(12, MIST_PAD, dOut);
    const rawExp = sampleExpBilinear(expField, mapWidth, mapHeight, wx, wz);
    let oobOpen = 0;
    if (dOut > 0) {
      const horiz = dOutX >= dOutZ;
      let sumF = 0;
      for (let k = -2; k <= 2; k++) {
        const offset = k * 4.2;
        sumF += sampleExpBilinear(
          expField,
          mapWidth,
          mapHeight,
          horiz ? wx : wx + offset,
          horiz ? wz + offset : wz,
        );
      }
      oobOpen = smoothstepCpu(0.4, 0.82, sumF * 0.2);
    }
    const inMapExp = 1 - smoothstepCpu(0, 4.0, dOut);
    const expMask = Math.max(smoothstepCpu(0.14, 0.64, rawExp * inMapExp), oobOpen);
    const liftRamp = smoothstepCpu(0.15, 0.9, (1 - expMask) * horizonFade);
    liftAttr.setX(i, liftRamp * liftRamp);
  }
  liftAttr.needsUpdate = true;
}

/** Terrain-hugging volumetric mist mesh covering [0..W]x[0..H] with 28m progressive outskirts pad. */
function buildColdMistGeometry(
  mapWidth: number,
  mapHeight: number,
  heights: ArrayLike<number>,
): THREE.BufferGeometry {
  const xs = buildProgressivePaddedAxis(mapWidth);
  const zs = buildProgressivePaddedAxis(mapHeight);
  const nx = xs.length;
  const nz = zs.length;
  const positions = new Float32Array(nx * nz * 3);
  const indices: number[] = [];
  const cx = mapWidth * 0.5;
  const cz = mapHeight * 0.5;
  const elevField =
    mapWidth > 0 && mapHeight > 0 ? getCameraElevationField(heights, mapWidth, mapHeight) : null;

  for (let iz = 0; iz < nz; iz++) {
    const wz = zs[iz] ?? 0;
    for (let ix = 0; ix < nx; ix++) {
      const wx = xs[ix] ?? 0;
      const vIdx = (iz * nx + ix) * 3;
      let baseY = MIST_BASE_CLEARANCE;
      if (elevField !== null) {
        const dOutX = wx < 0 ? -wx : wx > mapWidth ? wx - mapWidth : 0;
        const dOutZ = wz < 0 ? -wz : wz > mapHeight ? wz - mapHeight : 0;
        const dOut = Math.hypot(dOutX, dOutZ);
        const oobFade = 1 - smoothstepCpu(0, 12, dOut);
        const smoothH = sampleCameraElevation(elevField, wx, wz);
        const cellX = Math.min(mapWidth - 1, Math.max(0, Math.floor(wx)));
        const cellZ = Math.min(mapHeight - 1, Math.max(0, Math.floor(wz)));
        let localMaxH = 0;
        for (let dz = -1; dz <= 1; dz++) {
          const rz = Math.min(mapHeight - 1, Math.max(0, cellZ + dz));
          const row = rz * mapWidth;
          for (let dx = -1; dx <= 1; dx++) {
            const rx = Math.min(mapWidth - 1, Math.max(0, cellX + dx));
            const h = (heights[row + rx] ?? 0) * HEIGHT_STEP;
            if (h > localMaxH) localMaxH = h;
          }
        }
        baseY = Math.max(0, Math.max(smoothH, localMaxH)) * oobFade + MIST_BASE_CLEARANCE;
      }
      positions[vIdx] = wx - cx;
      positions[vIdx + 1] = baseY;
      positions[vIdx + 2] = wz - cz;
    }
  }

  for (let iz = 0; iz < nz - 1; iz++) {
    for (let ix = 0; ix < nx - 1; ix++) {
      const a = iz * nx + ix;
      const b = (iz + 1) * nx + ix;
      const c = (iz + 1) * nx + (ix + 1);
      const d = iz * nx + (ix + 1);
      if (((ix + iz) & 1) === 0) {
        indices.push(a, b, c, a, c, d);
      } else {
        indices.push(a, b, d, b, c, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.setAttribute('aMistLift', new THREE.BufferAttribute(new Float32Array(nx * nz), 1));
  return geo;
}

function createColdMistMaterial(uniforms: FogUniforms) {
  const uTime = uniform(renderNowMs() / 1000);
  const driftA = uTime.mul(vec2(0.12, 0.08));
  const driftB = uTime.mul(vec2(-0.09, 0.13));

  const rot2 = (v: Node<'vec2'>, c: number, s: number) =>
    vec2(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)));

  const evalMistField = (xz: Node<'vec2'>) => {
    const warpX = ftdValueNoise(xz.mul(0.055).add(driftA)).sub(0.5).mul(4.6);
    const warpZ = ftdValueNoise(xz.mul(0.055).add(vec2(17.3, 9.1)).add(driftB))
      .sub(0.5)
      .mul(4.6);
    const p = xz.add(vec2(warpX, warpZ));
    const n0 = ftdValueNoise(rot2(p, 0.82, -0.57).mul(0.068).add(driftA.mul(0.5)));
    const n1 = ftdValueNoise(rot2(p, 0.54, 0.84).mul(0.14).add(driftB.mul(0.8)));
    const n2 = ftdValueNoise(rot2(p, 0.91, 0.41).mul(0.32).add(driftA.mul(1.2)));
    const raw = n0.mul(0.48).add(n1.mul(0.34)).add(n2.mul(0.18));
    return pow(smoothstep(0.18, 0.82, raw), 1.15);
  };

  // Vertex displacement lifts the whisper-thin mist above unexplored macro terrain.
  const vWorldXZ = positionGeometry.xz.add(uniforms.uFtdFogMapSize.mul(0.5));
  const vLiftAttr = attribute('aMistLift', 'float');
  const vTurbulence = evalMistField(vWorldXZ);
  const vBaseWorld = vec3(vWorldXZ.x, positionGeometry.y, vWorldXZ.y);
  const vToCam = cameraPosition.sub(vBaseWorld);
  const vSinElev = clamp(vToCam.y.div(max(length(vToCam), float(1.0))), float(0.0), float(1.0));
  const vGrazingScale = mix(
    float(0.28),
    float(1.0),
    smoothstep(float(0.22), float(0.54), vSinElev),
  );
  const vLift = vLiftAttr.mul(float(0.14).add(vTurbulence.mul(0.5))).mul(vGrazingScale);
  const displacedPos = vec3(positionGeometry.x, positionGeometry.y.add(vLift), positionGeometry.z);

  const worldXZ = positionWorld.xz;
  // Touch fwidth silently nowhere extra — keep uniforms clean and minimal.
  const halfTexel = uniforms.uFtdFogTexel.mul(0.5);
  const uvMax = vec2(1.0).sub(halfTexel);
  const sampleUv = clamp(worldXZ.div(uniforms.uFtdFogMapSize), halfTexel, uvMax);
  const exactFog = uniforms.uFtdFogMap.node.sample(sampleUv).level(float(0));

  const outVec = max(vec2(0).sub(worldXZ), max(worldXZ.sub(uniforms.uFtdFogMapSize), vec2(0)));
  const outDist = length(outVec);

  const h0 = evalMistField(worldXZ).toVar('mistH0');
  const eps = float(0.55);
  const hx = evalMistField(worldXZ.add(vec2(eps, 0.0))).toVar('mistHx');
  const hz = evalMistField(worldXZ.add(vec2(0.0, eps))).toVar('mistHz');
  const mistNormal = normalize(vec3(h0.sub(hx).mul(4.5), float(1.0), h0.sub(hz).mul(4.5)));

  const viewVec = positionWorld.sub(cameraPosition);
  const viewDist = length(viewVec);
  const viewDir = normalize(viewVec);
  const fresnel = pow(float(1.0).sub(clamp(dot(mistNormal, viewDir.negate()), 0.0, 1.0)), 3.0);
  const ridgeLight = clamp(
    dot(mistNormal, uniforms.uFtdSunDir).mul(0.22).add(h0.mul(0.62)).add(fresnel.mul(0.24)),
    0.0,
    1.0,
  );

  const spectateWeight = smoothstep(float(0.68), float(0.04), uniforms.uFtdFogBlend);
  const horizDir = normalize(vec3(viewDir.x, max(viewDir.y, float(0.012)), viewDir.z));
  const skyHaze = evalPhysicalSkyRadiance(horizDir, uniforms.uFtdSunDir, float(0.0));
  const aerialFrac = evalAnalyticalHeightFog(
    cameraPosition.y,
    positionWorld.y,
    uniforms.uFtdFogHeightBase,
    max(float(0.0), viewDist.sub(uniforms.uFtdFogExtraDist)),
    uniforms.uFtdFogFocusDist,
    outDist,
  );

  const mistTrough = vec3(0.028, 0.045, 0.072);
  const mistMid = vec3(0.056, 0.086, 0.126);
  const mistCrest = vec3(0.088, 0.13, 0.18);
  const mistBody = mix(
    mix(mistTrough, mistMid, smoothstep(0.14, 0.56, ridgeLight)),
    mistCrest,
    smoothstep(0.5, 0.92, ridgeLight),
  );

  const isOutX = step(outVec.y, outVec.x);
  const tanAxis = vec2(float(1.0).sub(isOutX), isOutX);
  const tanStep = tanAxis.mul(uniforms.uFtdFogTexel).mul(4.2);
  const tapR = (uv: Node<'vec2'>) =>
    uniforms.uFtdFogMap.node.sample(clamp(uv, halfTexel, uvMax)).level(float(0)).r;
  const fM2 = tapR(sampleUv.sub(tanStep.mul(2.0)));
  const fM1 = tapR(sampleUv.sub(tanStep));
  const f0 = tapR(sampleUv);
  const fP1 = tapR(sampleUv.add(tanStep));
  const fP2 = tapR(sampleUv.add(tanStep.mul(2.0)));
  const oobOpen = smoothstep(0.4, 0.82, fM2.add(fM1).add(f0).add(fP1).add(fP2).mul(0.2)).mul(
    smoothstep(float(0.0), float(1.2), outDist),
  );
  const inMapExp = float(1.0).sub(smoothstep(float(0.0), float(4.0), outDist));
  const microWave = ftdValueNoise(worldXZ.mul(0.2).add(vec2(3.1, 7.7)))
    .sub(0.5)
    .mul(0.045);
  const rawExp = clamp(max(exactFog.r.mul(inMapExp), oobOpen).add(microWave), 0.0, 1.0);
  const arenaFade = float(1.0).sub(smoothstep(float(12.0), float(MIST_PAD), outDist));
  const unexpMist = float(1.0)
    .sub(smoothstep(float(0.14), float(0.64), rawExp))
    .mul(arenaFade);
  const densityAlpha = mix(float(0.22), float(0.48), smoothstep(0.12, 0.78, h0));
  const totalAlpha = clamp(unexpMist.mul(densityAlpha).mul(spectateWeight), 0.0, 0.48);
  const finalCol = mix(mistBody, skyHaze, clamp(aerialFrac, 0.0, 0.42));

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    toneMapped: true,
    blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendEquation: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    blendEquationAlpha: THREE.AddEquation,
  });
  mat.positionNode = displacedPos;
  mat.colorNode = finalCol;
  mat.opacityNode = totalAlpha;
  return { material: mat, uTime };
}

function syncMistTime(uTime: { value: number }, nowSec: number): void {
  uTime.value = nowSec;
}

export function FogOfWar({ ctx }: SceneLayerProps): ReactElement | null {
  const { client, map, heights, fog: uniforms } = ctx;

  const mistGeo = useMemo(
    () => buildColdMistGeometry(map.grid.width, map.grid.height, heights),
    [map.grid.width, map.grid.height, heights],
  );
  useGpuResource(mistGeo);

  const { texture, scratch } = useMemo(() => {
    const { width, height } = map.grid;
    const cells = width * height;
    const tex = new THREE.DataTexture(new Uint8Array(cells * 4), width, height);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    const buffers: FogScratchBuffers = {
      expA: new Float32Array(cells),
      expB: new Float32Array(cells),
      visA: new Float32Array(cells),
      visB: new Float32Array(cells),
    };
    return { texture: tex, scratch: buffers };
  }, [map]);
  useGpuResource(texture);

  const mistBundle = useMemo(() => createColdMistMaterial(uniforms), [uniforms]);
  useGpuResource(mistBundle.material);

  useEffect(() => {
    return () => {
      clearFogUniforms(uniforms);
    };
  }, [uniforms]);
  const builtForLayer = useRef<ArrayLike<number> | null>(null);
  const builtForTexture = useRef<THREE.DataTexture | null>(null);

  useFrame(() => {
    syncFogUniforms(uniforms, texture, map, heights);
    syncMistTime(mistBundle.uTime, renderNowMs() / 1000);
    const latest = client.snapshots().latest;
    if (latest === null) {
      return;
    }
    const layer = readLayer(latest, `${VISION_STATE_LAYER_ID}#${latest.observer}`) ?? undefined;
    if (layer === undefined) {
      return;
    }
    const freshLayer = markBuilt(builtForLayer, layer);
    const freshTexture = markBuilt(builtForTexture, texture);
    if (!freshLayer && !freshTexture) {
      return;
    }
    uploadFog(texture, layer, map.grid.width, map.grid.height, scratch);
    updateMistLiftAttribute(mistGeo, scratch.expA, map.grid.width, map.grid.height);
  });

  if (getAovMode() !== 'beauty') {
    return null;
  }

  return (
    <mesh
      position={[map.grid.width * 0.5, 0, map.grid.height * 0.5]}
      renderOrder={12}
      frustumCulled={false}
      geometry={mistGeo}
      material={mistBundle.material}
    />
  );
}
