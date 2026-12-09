// Fog-of-war state texture owner + sculpted 3D cumulus cloud-sea canopy:
//   - Uploads per-observer vision layer into an RGBA DataTexture (R/G smoothed for
//     3D atmospheric penumbra, B/A crisp single-cell binary for 2D tactical grid).
//   - Renders a terrain-hugging, vertex-displaced, directionally-lit 3D cumulus
//     cloud-sea canopy extending seamlessly to the horizon in 3D spectate mode
//     (zero rectangular map-border cutoff, zero parallax double-halo), fading cleanly in 2D tactical.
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
import { getCameraElevationField, terrainY } from '../../../client/world';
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
    const exp = state >= 1 ? 1 : 0;
    const vis = state === 2 ? 1 : 0;
    scratch.expA[i] = exp;
    scratch.visA[i] = vis;
    const base = i * 4;
    data[base + 2] = exp * 255;
    data[base + 3] = vis * 255;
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

const CLOUD_PAD = 56;
const CLOUD_INNER_STEP = 0.65;
const CLOUD_GRASS_CLEARANCE = 0.42;

function buildProgressiveAxis(span: number, pad: number, innerStep: number): number[] {
  const outDist: number[] = [1, 2.5, 4.5, 7.5, 11.5, 17, 24, 33, 44, pad];
  const coords: number[] = [];
  for (let i = outDist.length - 1; i >= 0; i--) {
    const d = outDist[i] ?? pad;
    if (d <= pad) coords.push(-d);
  }
  const steps = Math.max(8, Math.round(span / innerStep));
  for (let i = 0; i <= steps; i++) {
    coords.push((i / steps) * span);
  }
  for (const d of outDist) {
    if (d <= pad) coords.push(span + d);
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

function updateCloudLiftAttribute(
  geo: THREE.BufferGeometry,
  expField: Float32Array,
  mapWidth: number,
  mapHeight: number,
): void {
  const pos = geo.getAttribute('position');
  const liftAttr = geo.getAttribute('aCloudLift');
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
    const inMapExp = 1 - smoothstepCpu(0, 4.5, dOut);
    const horizonFlatten = 1 - smoothstepCpu(14, 42, dOut);
    const rawExp = sampleExpBilinear(expField, mapWidth, mapHeight, wx, wz);
    let oobFrontierOpen = 0;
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
      oobFrontierOpen = smoothstepCpu(0.56, 0.9, sumF * 0.2);
    }
    const expMask = Math.max(smoothstepCpu(0.08, 0.84, rawExp * inMapExp), oobFrontierOpen);
    const unexpCore = (1 - expMask) * horizonFlatten;
    const liftRamp = smoothstepCpu(0.28, 0.96, unexpCore);
    liftAttr.setX(i, liftRamp * liftRamp);
  }
  liftAttr.needsUpdate = true;
}

function buildCloudBaseGeometry(
  mapWidth: number,
  mapHeight: number,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
): THREE.BufferGeometry {
  const xs = buildProgressiveAxis(mapWidth, CLOUD_PAD, CLOUD_INNER_STEP);
  const zs = buildProgressiveAxis(mapHeight, CLOUD_PAD, CLOUD_INNER_STEP);
  const nx = xs.length;
  const nz = zs.length;
  const positions = new Float32Array(nx * nz * 3);
  const indices: number[] = [];
  const cx = mapWidth * 0.5;
  const cz = mapHeight * 0.5;

  const sampleAt = (wx: number, wz: number): number => {
    const sx = Math.min(mapWidth - 0.01, Math.max(0.01, wx));
    const sz = Math.min(mapHeight - 0.01, Math.max(0.01, wz));
    return terrainY(heights, mapWidth, mapHeight, sx, sz, ramps);
  };

  for (let iz = 0; iz < nz; iz++) {
    const wz = zs[iz] ?? 0;
    for (let ix = 0; ix < nx; ix++) {
      const wx = xs[ix] ?? 0;
      const dOutX = wx < 0 ? -wx : wx > mapWidth ? wx - mapWidth : 0;
      const dOutZ = wz < 0 ? -wz : wz > mapHeight ? wz - mapHeight : 0;
      const dOut = Math.hypot(dOutX, dOutZ);
      const outHillClearance = dOut > 0 ? Math.min(0.45, dOut * 0.03) : 0;
      const h00 = sampleAt(wx, wz);
      const hL = sampleAt(wx - 0.9, wz);
      const hR = sampleAt(wx + 0.9, wz);
      const hU = sampleAt(wx, wz - 0.9);
      const hD = sampleAt(wx, wz + 0.9);
      const hAvg = (h00 * 2 + hL + hR + hU + hD) / 6;
      const hMax = Math.max(h00, hL, hR, hU, hD);
      const vIdx = (iz * nx + ix) * 3;
      positions[vIdx] = wx - cx;
      positions[vIdx + 1] = hMax * 0.72 + hAvg * 0.28 + outHillClearance + CLOUD_GRASS_CLEARANCE;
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
  geo.setAttribute('aCloudLift', new THREE.BufferAttribute(new Float32Array(nx * nz), 1));
  return geo;
}

function createSpatialFogCloudMaterial(uniforms: FogUniforms) {
  const uTime = uniform(renderNowMs() / 1000);
  const driftA = uTime.mul(vec2(0.16, 0.1));
  const driftB = uTime.mul(vec2(-0.1, 0.14));

  const rot2 = (v: Node<'vec2'>, c: number, s: number) =>
    vec2(v.x.mul(c).sub(v.y.mul(s)), v.x.mul(s).add(v.y.mul(c)));

  const evalCloudField = (xz: Node<'vec2'>) => {
    const warpX = ftdValueNoise(xz.mul(0.036).add(driftA)).sub(0.5).mul(6.8);
    const warpZ = ftdValueNoise(xz.mul(0.036).add(vec2(19.4, 7.1)).add(driftB))
      .sub(0.5)
      .mul(6.8);
    const p = xz.add(vec2(warpX, warpZ));
    // Sculpted C1-continuous multi-scale cumulus ridges with rotated octaves (zero lattice alignment).
    const macro = ftdValueNoise(rot2(p, 0.94, 0.34).mul(0.022).add(driftA.mul(0.2)));
    const n0 = ftdValueNoise(rot2(p, 0.8, -0.6).mul(0.044).add(driftA.mul(0.35)));
    const n1 = ftdValueNoise(rot2(p, 0.56, 0.83).mul(0.095).add(driftA.mul(0.65)));
    const n2 = ftdValueNoise(rot2(p, 0.88, 0.47).mul(0.21).add(driftB));
    const n3 = ftdValueNoise(rot2(p, 0.42, -0.91).mul(0.42).add(driftA.mul(1.1)));
    const detail = n0.mul(0.46).add(n1.mul(0.3)).add(n2.mul(0.16)).add(n3.mul(0.08));
    const combined = macro.mul(0.34).add(detail.mul(0.66));
    const ridge = smoothstep(0.24, 0.8, combined);
    return pow(ridge, 1.28);
  };

  // Vertex shader: smooth quadratic-launch CPU lift + GPU billowing cumulus domes.
  const vWorldXZ = positionGeometry.xz.add(uniforms.uFtdFogMapSize.mul(0.5));
  const vUnexpLift = attribute('aCloudLift', 'float');
  const vBillow = evalCloudField(vWorldXZ);
  const vBaseWorld = vec3(vWorldXZ.x, positionGeometry.y, vWorldXZ.y);
  const vToCam = cameraPosition.sub(vBaseWorld);
  const vSinElev = clamp(vToCam.y.div(max(length(vToCam), float(1.0))), float(0.0), float(1.0));
  // Keep full 3D cumulus volume at RTS angles (>34°), smoothly flattening into a
  // low-lying valley cloud blanket at 13°-20° panorama angles so no steep white
  // snow-walls or depthWrite:false fold creases intrude into the foreground.
  const vGrazingScale = mix(
    float(0.18),
    float(1.0),
    smoothstep(float(0.24), float(0.56), vSinElev),
  );
  const vLift = vUnexpLift.mul(float(0.12).add(vBillow.mul(1.45))).mul(vGrazingScale);
  const displacedPos = vec3(positionGeometry.x, positionGeometry.y.add(vLift), positionGeometry.z);

  // Fragment shader: 3D finite-difference cloud normals + warm-silver sunlit crests vs deep cool indigo-slate troughs.
  const worldXZ = positionWorld.xz;
  const outVec = max(vec2(0).sub(worldXZ), max(worldXZ.sub(uniforms.uFtdFogMapSize), vec2(0)));
  const outDist = length(outVec);
  const inMapExp = float(1).sub(smoothstep(float(0.0), float(4.5), outDist));

  const warpFx = ftdValueNoise(worldXZ.mul(0.055).add(driftA)).sub(0.5).mul(2.2);
  const warpFz = ftdValueNoise(worldXZ.mul(0.055).add(vec2(19.4, 7.1)).add(driftB))
    .sub(0.5)
    .mul(2.2);
  const exactUv = worldXZ.div(uniforms.uFtdFogMapSize);
  const exactFog = uniforms.uFtdFogMap.node.sample(exactUv).level(float(0));
  const warpedUv = worldXZ.add(vec2(warpFx, warpFz).mul(0.45)).div(uniforms.uFtdFogMapSize);
  const warpedFog = uniforms.uFtdFogMap.node.sample(warpedUv).level(float(0));

  // Tangential frontier openness: explored coastlines, canyons, and river exits open outward
  // seamlessly without ClampToEdge streaks or cloud walls blocking the geological outskirts.
  const halfTexel = uniforms.uFtdFogTexel.mul(0.5);
  const uvMax = vec2(1.0).sub(halfTexel);
  const clampedUv = clamp(exactUv, halfTexel, uvMax);
  const isOutX = step(outVec.y, outVec.x);
  const tanAxis = vec2(float(1.0).sub(isOutX), isOutX);
  const tanStep = tanAxis.mul(uniforms.uFtdFogTexel).mul(4.2);
  const fM2 = uniforms.uFtdFogMap.node
    .sample(clamp(clampedUv.sub(tanStep.mul(2.0)), halfTexel, uvMax))
    .level(float(0)).r;
  const fM1 = uniforms.uFtdFogMap.node
    .sample(clamp(clampedUv.sub(tanStep), halfTexel, uvMax))
    .level(float(0)).r;
  const f0 = uniforms.uFtdFogMap.node.sample(clampedUv).level(float(0)).r;
  const fP1 = uniforms.uFtdFogMap.node
    .sample(clamp(clampedUv.add(tanStep), halfTexel, uvMax))
    .level(float(0)).r;
  const fP2 = uniforms.uFtdFogMap.node
    .sample(clamp(clampedUv.add(tanStep.mul(2.0)), halfTexel, uvMax))
    .level(float(0)).r;
  const frontierWide = smoothstep(0.56, 0.9, fM2.add(fM1).add(f0).add(fP1).add(fP2).mul(0.2)).mul(
    smoothstep(float(0.0), float(1.2), outDist),
  );

  const h0 = evalCloudField(worldXZ).toVar('fowH0');
  const arenaMask = float(1).sub(
    smoothstep(float(14.0), float(44.0), outDist.add(h0.sub(0.5).mul(14.0))),
  );
  const eps = float(0.68);
  const hx = evalCloudField(worldXZ.add(vec2(eps, 0.0))).toVar('fowHx');
  const hz = evalCloudField(worldXZ.add(vec2(0.0, eps))).toVar('fowHz');
  const slopeGain = float(5.2);
  const cloudNormal = normalize(
    vec3(h0.sub(hx).mul(slopeGain), float(1.0), h0.sub(hz).mul(slopeGain)),
  );

  const sunDot = clamp(dot(cloudNormal, uniforms.uFtdSunDir), 0.0, 1.0);
  const sunRim = smoothstep(0.18, 0.86, sunDot);
  const domeHeight = smoothstep(0.14, 0.82, h0);
  const sunScatter = clamp(sunRim.mul(0.52).add(domeHeight.mul(0.48)), 0.0, 1.0);

  const shadowTrough = vec3(0.2, 0.28, 0.42);
  const midCloud = vec3(0.43, 0.51, 0.64);
  const sunlitCrest = vec3(0.69, 0.73, 0.77);
  const cloudLit = mix(
    mix(shadowTrough, midCloud, smoothstep(0.12, 0.54, sunScatter)),
    sunlitCrest,
    smoothstep(0.5, 0.92, sunScatter),
  );

  // Softly feathered wisp-eroded frontier aligned with ground vision (zero dark gap ring) + airy valleys between dense cumulus banks.
  const wispMod = max(h0.sub(0.32), float(0.0)).mul(0.18);
  const rawExp = max(mix(exactFog.x, warpedFog.x, 0.52).mul(inMapExp), frontierWide).sub(wispMod);
  const expSmooth = smoothstep(float(0.16), float(0.86), rawExp);
  const unexpWeight = float(1).sub(expSmooth).mul(arenaMask);

  const viewVec = positionWorld.sub(cameraPosition);
  const viewDist = length(viewVec);
  const viewDir = normalize(viewVec);
  // Feather outer cloud skirts at low-pitch panorama angles while keeping interior FoW opaque.
  const lowPitchOutFade = float(1).sub(
    smoothstep(float(4.0), float(32.0), outDist)
      .mul(smoothstep(float(0.42), float(0.14), max(viewDir.y.negate(), float(0.0))))
      .mul(0.62),
  );

  const puffDensity = smoothstep(float(0.08), float(0.76), h0);
  const coreAlpha = smoothstep(float(0.08), float(0.44), unexpWeight).mul(
    mix(float(0.54), float(0.93), puffDensity),
  );
  const edgeAlpha = smoothstep(float(0.0), float(0.38), unexpWeight).mul(
    mix(float(0.06), float(0.54), puffDensity),
  );
  const cloudAlpha = max(coreAlpha, edgeAlpha).mul(lowPitchOutFade);

  const spectateWeight = smoothstep(float(0.72), float(0.04), uniforms.uFtdFogBlend);
  const totalAlpha = clamp(cloudAlpha.mul(spectateWeight), 0.0, 1.0);

  // Match outer cloud dissolution color to physical sky radiance via analytical height fog.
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
  const finalCol = mix(
    cloudLit,
    skyHaze,
    clamp(max(aerialFrac, smoothstep(float(22.0), float(52.0), outDist).mul(0.42)), 0.0, 1.0),
  );

  // Preserve & attenuate sceneColor.a (expMask) by (1 - totalAlpha) so post
  // Depth-Laplacian crease & contact shadows never leak from hidden terrain/grass onto clouds.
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

function syncCloudTime(uTime: { value: number }, nowSec: number): void {
  uTime.value = nowSec;
}

export function FogOfWar({ ctx }: SceneLayerProps): ReactElement | null {
  const { client, map, heights, fog: uniforms } = ctx;
  const cloudGeo = useMemo(
    () => buildCloudBaseGeometry(map.grid.width, map.grid.height, heights, map.grid.ramps),
    [map.grid.width, map.grid.height, heights, map.grid.ramps],
  );
  useGpuResource(cloudGeo);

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

  const cloudBundle = useMemo(() => createSpatialFogCloudMaterial(uniforms), [uniforms]);
  useGpuResource(cloudBundle.material);

  useEffect(() => {
    return () => {
      clearFogUniforms(uniforms);
    };
  }, [uniforms]);
  const builtForLayer = useRef<ArrayLike<number> | null>(null);
  const builtForTexture = useRef<THREE.DataTexture | null>(null);

  useFrame(() => {
    syncFogUniforms(uniforms, texture, map, heights);
    syncCloudTime(cloudBundle.uTime, renderNowMs() / 1000);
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
    updateCloudLiftAttribute(cloudGeo, scratch.expA, map.grid.width, map.grid.height);
  });

  if (getAovMode() !== 'beauty') {
    return null;
  }

  return (
    <mesh
      position={[map.grid.width * 0.5, 0, map.grid.height * 0.5]}
      renderOrder={12}
      frustumCulled={false}
      geometry={cloudGeo}
      material={cloudBundle.material}
    />
  );
}
