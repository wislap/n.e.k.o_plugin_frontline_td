// Fog-of-war state texture owner + terrain-hugging borderless cold-mist veil:
//   - Uploads per-observer vision layer into the shared RGBA DataTexture
//     (R 4-pass / G 2-pass binomial-smoothed for 3D transitions, B/A binary crisp for ADR 0069 2D).
//   - Renders a whisper-thin matte cold-slate mist veil conforming to 3D macro relief
//     inside [0..W] x [0..H] with 28m borderless horizon fade, fading cleanly in 2D tactical.
import { useEffect, useMemo, useRef, type ReactElement } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import {
  attribute,
  cameraPosition,
  clamp,
  dot,
  float,
  Fn,
  If,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  positionWorld,
  pow,
  smoothstep,
  texture,
  vec2,
  vec3,
} from 'three/tsl';
import { useCameraStore } from '../../../client/camera-store';
import { getCapture, isCaptureMode, renderNowMs } from '../../../client/capture-mode';
import { getCameraElevationField, HEIGHT_STEP, sampleCameraElevation } from '../../../client/world';
import type { ResolvedMap } from '../../../content/index';
import { readLayer } from '../../../core/index';
import { cameraTransitionState } from '../../../render/camera-transition';
import { getAovMode } from '../../../render/lookdev/aov-debug';
import { clampByte, periodicValueNoise2D } from '../../../render/noise';
import type { SceneLayerProps } from '../../../render/scene';
import { sampleFogMap, type FogUniforms } from '../../../render/shaders';
import {
  evalAnalyticalHeightFog,
  evalPhysicalSkyRadiance,
  isSoftwareRenderer,
  VISUAL,
} from '../../../render/theme/index';
import { markBuilt, useGpuResource } from '../../../render/use-gpu-resource';
import { VISION_STATE_LAYER_ID } from '../protocol';

// Zero-bordered outskirts pad around [0..W) x [0..H): in-bounds cells stay
// Dirichlet-pinned to exact sim truth while the 20-cell pad solves a 2D
// screened harmonic extension (whose level sets across any border chord are
// circular arcs) with a strict 0 outer boundary, completing clipped border
// vision circles without flat border cutoffs or 1D ClampToEdge ray spikes.
// (Without this zero-bordered pad, sampling `ClampToEdge` FoW across the 340m
// outskirts extrudes any lit border segment orthogonally into an infinite bright
// ocean/terrain strip with zero radial decay.)
export const FOG_PAD_CELLS = 20;
const HARMONIC_EXP_PASSES = 34;
const HARMONIC_VIS_PASSES = 24;
const HARMONIC_DECAY = 0.984;

export interface FogScratchBuffers {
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

function relaxOutskirtsHarmonicPad(
  field: Float32Array,
  scratch: Float32Array,
  texW: number,
  texH: number,
  pad: number,
  passes: number,
): void {
  if (pad <= 1 || passes <= 0) {
    return;
  }
  const inX0 = pad;
  const inX1 = texW - pad;
  const inY0 = pad;
  const inY1 = texH - pad;
  const inv6 = 1 / 6;
  scratch.set(field);

  const stepPadRow = (
    src: Float32Array,
    dst: Float32Array,
    py: number,
    xStart: number,
    xEnd: number,
  ): void => {
    const row = py * texW;
    const rowU = (py - 1) * texW;
    const rowD = (py + 1) * texW;
    for (let px = xStart; px < xEnd; px++) {
      const axial =
        (src[row + px - 1] ?? 0) +
        (src[row + px + 1] ?? 0) +
        (src[rowU + px] ?? 0) +
        (src[rowD + px] ?? 0);
      const diag =
        (src[rowU + px - 1] ?? 0) +
        (src[rowU + px + 1] ?? 0) +
        (src[rowD + px - 1] ?? 0) +
        (src[rowD + px + 1] ?? 0);
      dst[row + px] = (axial + diag * 0.5) * inv6 * HARMONIC_DECAY;
    }
  };

  let src = field;
  let dst = scratch;
  for (let p = 0; p < passes; p++) {
    for (let py = 1; py < inY0; py++) {
      stepPadRow(src, dst, py, 1, texW - 1);
    }
    for (let py = inY0; py < inY1; py++) {
      stepPadRow(src, dst, py, 1, inX0);
      stepPadRow(src, dst, py, inX1, texW - 1);
    }
    for (let py = inY1; py < texH - 1; py++) {
      stepPadRow(src, dst, py, 1, texW - 1);
    }
    const tmp = src;
    src = dst;
    dst = tmp;
  }
  if (src !== field) {
    field.set(src);
  }
}

export function uploadFog(
  texture: THREE.DataTexture,
  rawLayer: ArrayLike<number>,
  width: number,
  height: number,
  scratch: FogScratchBuffers,
  pad: number = FOG_PAD_CELLS,
): void {
  const layer =
    getCapture()?.fowDemo === true ? applyCaptureFowDemoOverlay(rawLayer, width, height) : rawLayer;
  const texW = width + pad * 2;
  const texH = height + pad * 2;
  const data = texture.image.data as Uint8Array;
  scratch.expA.fill(0);
  scratch.visA.fill(0);
  data.fill(0);
  for (let y = 0; y < height; y++) {
    const srcRow = y * width;
    const dstRow = (y + pad) * texW + pad;
    for (let x = 0; x < width; x++) {
      const state = layer[srcRow + x] ?? 0;
      const expState = state >= 1 ? 1 : 0;
      const visState = state === 2 ? 1 : 0;
      const dstIdx = dstRow + x;
      scratch.expA[dstIdx] = expState;
      scratch.visA[dstIdx] = visState;
      const base = dstIdx * 4;
      data[base + 2] = expState * 255;
      data[base + 3] = visState * 255;
    }
  }
  relaxOutskirtsHarmonicPad(scratch.expA, scratch.expB, texW, texH, pad, HARMONIC_EXP_PASSES);
  relaxOutskirtsHarmonicPad(scratch.visA, scratch.visB, texW, texH, pad, HARMONIC_VIS_PASSES);
  binomialBlurPass(scratch.expA, scratch.expB, texW, texH);
  binomialBlurPass(scratch.expA, scratch.expB, texW, texH);
  binomialBlurPass(scratch.expA, scratch.expB, texW, texH);
  binomialBlurPass(scratch.expA, scratch.expB, texW, texH);
  binomialBlurPass(scratch.visA, scratch.visB, texW, texH);
  binomialBlurPass(scratch.visA, scratch.visB, texW, texH);
  // Only the outskirts pad can supply the zero border. In software mode
  // there are no outskirts and the texture edges are playable cells.
  const border = Math.min(2, pad);
  for (let py = border; py < texH - border; py++) {
    const row = py * texW;
    for (let px = border; px < texW - border; px++) {
      const i = row + px;
      const base = i * 4;
      data[base] = Math.round(Math.min(1, Math.max(0, scratch.expA[i] ?? 0)) * 255);
      data[base + 1] = Math.round(Math.min(1, Math.max(0, scratch.visA[i] ?? 0)) * 255);
    }
  }
  texture.needsUpdate = true;
}

const scratchFogSunDir = new THREE.Vector3();

function syncFogUniforms(
  uniforms: FogUniforms,
  texture: THREE.DataTexture,
  map: ResolvedMap,
  heights: ArrayLike<number>,
  pad: number = FOG_PAD_CELLS,
): void {
  const theme = VISUAL;
  const camState = useCameraStore.getState();
  const texW = map.grid.width + pad * 2;
  const texH = map.grid.height + pad * 2;
  uniforms.uFtdFogMap.value = texture;
  uniforms.uFtdFogTexel.value.set(1 / texW, 1 / texH);
  uniforms.uFtdFogMapSize.value.set(map.grid.width, map.grid.height);
  uniforms.uFtdFogPad.value = pad;
  const blend = cameraTransitionState.blend;
  uniforms.uFtdFogBlend.value = blend;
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
  uniforms.uFtdFogPad.value = 0;
  uniforms.uFtdFogTexel.value.set(1, 1);
}

const MIST_PAD = 28;
const MIST_STEP = 0.85;
const MIST_BASE_CLEARANCE = 0.14;
const MIST_ATLAS_SIZE = 128;
const MIST_WORLD_PERIOD = 44.0;

let cachedColdMistAtlas: THREE.DataTexture | null = null;

function evalPeriodicMistHeight(u: number, v: number): number {
  const wx = (periodicValueNoise2D(u, v, 3, 401) - 0.5) * 0.11;
  const wz = (periodicValueNoise2D(u, v, 3, 419) - 0.5) * 0.11;
  const pu = u + wx;
  const pv = v + wz;
  const n0 = periodicValueNoise2D(pu, pv, 3, 433);
  const n1 = periodicValueNoise2D(pu, pv, 6, 457);
  const n2 = periodicValueNoise2D(pu, pv, 14, 479);
  const raw = n0 * 0.48 + n1 * 0.34 + n2 * 0.18;
  return Math.pow(smoothstepCpu(0.18, 0.82, raw), 1.15);
}

/**
 * Tileable 128x128 RGBA8 cold-mist turbulence & analytical slope atlas:
 *   R = billow height `h0` [0..1]
 *   G = finite-difference slope `(h(u) - h(u + du)) * 4.5` mapped from [-3, +3] -> [0..1]
 *   B = finite-difference slope `(h(v) - h(v + dv)) * 4.5` mapped from [-3, +3] -> [0..1]
 *   A = periodic organic frontier micro-wave [0..1]
 * Replaces 16 per-pixel real-time `ftdValueNoise` fragment evaluations with 2 scrolling taps.
 */
function getColdMistAtlasTexture(): THREE.DataTexture {
  if (cachedColdMistAtlas !== null) {
    return cachedColdMistAtlas;
  }
  const N = MIST_ATLAS_SIZE;
  const data = new Uint8Array(N * N * 4);
  const du = 0.55 / MIST_WORLD_PERIOD;
  for (let iy = 0; iy < N; iy++) {
    const v = iy / N;
    for (let ix = 0; ix < N; ix++) {
      const u = ix / N;
      const h0 = evalPeriodicMistHeight(u, v);
      const hx = evalPeriodicMistHeight(u + du, v);
      const hz = evalPeriodicMistHeight(u, v + du);
      const slopeX = ((h0 - hx) * 4.5) / 3.0;
      const slopeZ = ((h0 - hz) * 4.5) / 3.0;
      const micro = periodicValueNoise2D(u, v, 9, 503);
      const out = (iy * N + ix) * 4;
      data[out] = clampByte(h0 * 255);
      data[out + 1] = clampByte((slopeX * 0.5 + 0.5) * 255);
      data[out + 2] = clampByte((slopeZ * 0.5 + 0.5) * 255);
      data[out + 3] = clampByte(micro * 255);
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  cachedColdMistAtlas = tex;
  return tex;
}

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

interface MistGridMeta {
  readonly nx: number;
  readonly nz: number;
  readonly unexpScratch: Float32Array;
}

export function updateMistLiftAttribute(
  geo: THREE.BufferGeometry,
  paddedExpField: Float32Array,
  mapWidth: number,
  mapHeight: number,
  pad: number = FOG_PAD_CELLS,
): void {
  const pos = geo.getAttribute('position');
  const liftAttr = geo.getAttribute('aMistLift');
  if (!(pos instanceof THREE.BufferAttribute) || !(liftAttr instanceof THREE.BufferAttribute)) {
    return;
  }
  const meta = geo.userData['mistGrid'] as MistGridMeta | undefined;
  const unexpScratch = meta?.unexpScratch;
  const texW = mapWidth + pad * 2;
  const texH = mapHeight + pad * 2;
  const cx = mapWidth * 0.5;
  const cz = mapHeight * 0.5;
  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i) + cx;
    const wz = pos.getZ(i) + cz;
    const dOutX = wx < 0 ? -wx : wx > mapWidth ? wx - mapWidth : 0;
    const dOutZ = wz < 0 ? -wz : wz > mapHeight ? wz - mapHeight : 0;
    const dOut = Math.hypot(dOutX, dOutZ);
    const horizonFade = 1 - smoothstepCpu(12, MIST_PAD, dOut);
    const rawExp = sampleExpBilinear(paddedExpField, texW, texH, wx + pad, wz + pad);
    const expMask = smoothstepCpu(0.14, 0.64, rawExp);
    const liftRamp = smoothstepCpu(0.15, 0.9, (1 - expMask) * horizonFade);
    liftAttr.setX(i, liftRamp * liftRamp);
    if (unexpScratch !== undefined) {
      // Conservative upper bound accounting for +-0.0225 fragment `microWave` ripple
      // and bilinear slack across a <= 0.85m quad so partially veiled quads never cull early.
      const minExpMask = smoothstepCpu(0.14, 0.64, Math.max(0, rawExp - 0.06));
      unexpScratch[i] = (1 - minExpMask) * horizonFade;
    }
  }
  liftAttr.needsUpdate = true;

  const indexAttr = geo.getIndex();
  if (meta !== undefined && unexpScratch !== undefined && indexAttr !== null) {
    const { nx, nz } = meta;
    const idxArr = indexAttr.array as Uint16Array | Uint32Array;
    let writePtr = 0;
    for (let iz = 0; iz < nz - 1; iz++) {
      const row0 = iz * nx;
      const row1 = (iz + 1) * nx;
      for (let ix = 0; ix < nx - 1; ix++) {
        const a = row0 + ix;
        const b = row1 + ix;
        const c = row1 + ix + 1;
        const d = row0 + ix + 1;
        if (
          (unexpScratch[a] ?? 0) <= 0.002 &&
          (unexpScratch[b] ?? 0) <= 0.002 &&
          (unexpScratch[c] ?? 0) <= 0.002 &&
          (unexpScratch[d] ?? 0) <= 0.002
        ) {
          continue;
        }
        if (((ix + iz) & 1) === 0) {
          idxArr[writePtr] = a;
          idxArr[writePtr + 1] = b;
          idxArr[writePtr + 2] = c;
          idxArr[writePtr + 3] = a;
          idxArr[writePtr + 4] = c;
          idxArr[writePtr + 5] = d;
        } else {
          idxArr[writePtr] = a;
          idxArr[writePtr + 1] = b;
          idxArr[writePtr + 2] = d;
          idxArr[writePtr + 3] = b;
          idxArr[writePtr + 4] = c;
          idxArr[writePtr + 5] = d;
        }
        writePtr += 6;
      }
    }
    indexAttr.needsUpdate = true;
    geo.setDrawRange(0, writePtr);
  }
}

/** Terrain-hugging volumetric mist mesh covering [0..W]x[0..H] with 28m progressive outskirts pad. */
export function buildColdMistGeometry(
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
  const meta: MistGridMeta = { nx, nz, unexpScratch: new Float32Array(nx * nz) };
  geo.userData['mistGrid'] = meta;
  return geo;
}

export function createColdMistMaterial(uniforms: FogUniforms): MeshBasicNodeMaterial {
  const mistTexNode = texture(getColdMistAtlasTexture());
  mistTexNode.updateMatrix = false;
  const lod0 = float(0);
  const uTime = uniforms.uFtdTime;
  const invPeriodA = 1 / MIST_WORLD_PERIOD;
  const invPeriodB = 1 / 29.0;
  const driftUvA = uTime.mul(vec2(0.0028, 0.0019));
  const driftUvB = uTime.mul(vec2(-0.0031, 0.0042));

  const rot2 = (v: Node<'vec2'>, c: number, s: number) =>
    vec2(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)));

  const sampleMistHeight = (xz: Node<'vec2'>): Node<'float'> => {
    const tA = mistTexNode.sample(xz.mul(invPeriodA).add(driftUvA)).level(lod0).r;
    const tB = mistTexNode.sample(rot2(xz, 0.8, 0.6).mul(invPeriodB).add(driftUvB)).level(lod0).r;
    return tA.mul(0.58).add(tB.mul(0.42));
  };

  // Vertex displacement lifts the whisper-thin mist above unexplored macro terrain.
  const vWorldXZ = positionGeometry.xz.add(uniforms.uFtdFogMapSize.mul(0.5));
  const vLiftAttr = attribute('aMistLift', 'float');
  const vTurbulence = sampleMistHeight(vWorldXZ);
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

  // Early fragment mask: check FoW explored state FIRST and immediately `discard` fully
  // explored / horizon-faded pixels before evaluating mist normals, Fresnel, sky radiance,
  // or ROP alpha blending.
  const worldXZ = positionWorld.xz;
  const exactFog = sampleFogMap(worldXZ, uniforms).toVar('mistExactFog');
  const outVec = max(vec2(0).sub(worldXZ), max(worldXZ.sub(uniforms.uFtdFogMapSize), vec2(0)));
  const outDist = length(outVec).toVar('mistOutDist');
  const microTap = mistTexNode.sample(worldXZ.mul(invPeriodA)).level(lod0).a;
  const microWave = microTap.sub(0.5).mul(0.045);
  const rawExp = clamp(exactFog.r.add(microWave), 0.0, 1.0);
  const arenaFade = float(1.0).sub(smoothstep(float(12.0), float(MIST_PAD), outDist));
  const unexpMist = float(1.0)
    .sub(smoothstep(float(0.14), float(0.64), rawExp))
    .mul(arenaFade)
    .toVar('mistUnexp');
  const spectateWeight = smoothstep(float(0.68), float(0.04), uniforms.uFtdFogBlend).toVar(
    'mistSpectateW',
  );

  // Shared 2-tap scrolling mist height + analytical slope evaluation (runs strictly after maskNode).
  const mistTapPack = Fn((): Node<'vec3'> => {
    const tapA = mistTexNode.sample(worldXZ.mul(invPeriodA).add(driftUvA)).level(lod0);
    const tapB = mistTexNode
      .sample(rot2(worldXZ, 0.8, 0.6).mul(invPeriodB).add(driftUvB))
      .level(lod0);
    const h0 = tapA.r.mul(0.58).add(tapB.r.mul(0.42));
    const slopeA = tapA.gb.mul(2.0).sub(1.0).mul(3.0);
    const slopeBLocal = tapB.gb
      .mul(2.0)
      .sub(1.0)
      .mul(3.0 * (MIST_WORLD_PERIOD / 29.0));
    const slopeB = rot2(slopeBLocal, 0.8, -0.6);
    const slope = slopeA.mul(0.58).add(slopeB.mul(0.42));
    return vec3(h0, slope.x, slope.y);
  })().toVar('mistTapPack');

  const finalCol = Fn((): Node<'vec3'> => {
    const h0 = mistTapPack.x;
    const mistNormal = normalize(vec3(mistTapPack.y, float(1.0), mistTapPack.z));

    const viewVec = positionWorld.sub(cameraPosition);
    const viewDist = length(viewVec);
    const viewDir = normalize(viewVec);
    const fresnel = pow(float(1.0).sub(clamp(dot(mistNormal, viewDir.negate()), 0.0, 1.0)), 3.0);
    const ridgeLight = clamp(
      dot(mistNormal, uniforms.uFtdSunDir).mul(0.22).add(h0.mul(0.62)).add(fresnel.mul(0.24)),
      0.0,
      1.0,
    );

    const mistTrough = vec3(0.028, 0.045, 0.072);
    const mistMid = vec3(0.056, 0.086, 0.126);
    const mistCrest = vec3(0.088, 0.13, 0.18);
    const mistBody = mix(
      mix(mistTrough, mistMid, smoothstep(0.14, 0.56, ridgeLight)),
      mistCrest,
      smoothstep(0.5, 0.92, ridgeLight),
    ).toVar('mistBodyCol');

    const aerialFrac = evalAnalyticalHeightFog(
      cameraPosition.y,
      positionWorld.y,
      uniforms.uFtdFogHeightBase,
      max(float(0.0), viewDist.sub(uniforms.uFtdFogExtraDist)),
      uniforms.uFtdFogFocusDist,
      outDist,
    );
    If(aerialFrac.greaterThan(0.001), () => {
      const horizDir = normalize(vec3(viewDir.x, max(viewDir.y, float(0.012)), viewDir.z));
      const skyHaze = evalPhysicalSkyRadiance(horizDir, uniforms.uFtdSunDir, float(0.0));
      mistBody.assign(mix(mistBody, skyHaze, clamp(aerialFrac, 0.0, 0.42)));
    });
    return mistBody;
  })();

  const densityAlpha = mix(float(0.22), float(0.48), smoothstep(0.12, 0.78, mistTapPack.x));
  const totalAlpha = clamp(unexpMist.mul(densityAlpha).mul(spectateWeight), 0.0, 0.48);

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
  mat.maskNode = unexpMist.mul(spectateWeight).greaterThan(0.004);
  mat.colorNode = finalCol;
  mat.opacityNode = totalAlpha;
  return mat;
}

export function FogOfWar({ ctx }: SceneLayerProps): ReactElement | null {
  const { client, map, heights, fog: uniforms } = ctx;
  const gl = useThree((s) => s.gl);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);
  const fogPad = software ? 0 : FOG_PAD_CELLS;

  const mistGeo = useMemo(
    () => (software ? null : buildColdMistGeometry(map.grid.width, map.grid.height, heights)),
    [software, map.grid.width, map.grid.height, heights],
  );
  useGpuResource(mistGeo);

  const { texture, scratch } = useMemo(() => {
    const texW = map.grid.width + fogPad * 2;
    const texH = map.grid.height + fogPad * 2;
    const cells = texW * texH;
    const tex = new THREE.DataTexture(new Uint8Array(cells * 4), texW, texH);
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
  }, [fogPad, map]);
  useGpuResource(texture);

  const mistMaterial = useMemo(
    () => (software ? null : createColdMistMaterial(uniforms)),
    [software, uniforms],
  );
  useGpuResource(mistMaterial);

  useEffect(() => {
    return () => {
      clearFogUniforms(uniforms);
    };
  }, [uniforms]);
  const mistMeshRef = useRef<THREE.Mesh>(null);
  const builtForLayer = useRef<ArrayLike<number> | null>(null);
  const builtForTexture = useRef<THREE.DataTexture | null>(null);

  useFrame(() => {
    syncFogUniforms(uniforms, texture, map, heights, fogPad);
    if (mistMeshRef.current !== null) {
      mistMeshRef.current.visible = uniforms.uFtdFogBlend.value < 0.68;
    }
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
    uploadFog(texture, layer, map.grid.width, map.grid.height, scratch, fogPad);
    if (mistGeo !== null) {
      updateMistLiftAttribute(mistGeo, scratch.expA, map.grid.width, map.grid.height, fogPad);
    }
  });

  if (software || mistGeo === null || mistMaterial === null || getAovMode() !== 'beauty') {
    return null;
  }

  return (
    <mesh
      ref={mistMeshRef}
      position={[map.grid.width * 0.5, 0, map.grid.height * 0.5]}
      renderOrder={12}
      frustumCulled={false}
      geometry={mistGeo}
      material={mistMaterial}
    />
  );
}
