// Fog-of-war state texture owner + spatial 3D cloud & tactical survey frontier:
//   - Uploads per-observer vision layer into an RGBA DataTexture (R/G smoothed for
//     3D atmospheric penumbra, B/A crisp single-cell binary for 2D tactical grid).
//   - Renders an elevated spatial 3D sunlit cloud & survey-contour sheet over
//     unexplored map regions in 3D spectate mode, fading cleanly in 2D tactical.
import { useEffect, useMemo, useRef, type ReactElement } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import {
  clamp,
  float,
  length,
  max,
  mix,
  positionWorld,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { useCameraStore } from '../../../client/camera-store';
import { renderNowMs } from '../../../client/capture-mode';
import { getCameraElevationField } from '../../../client/world';
import type { ResolvedMap } from '../../../content/index';
import { readLayer } from '../../../core/index';
import { cameraTransitionState } from '../../../render/camera-transition';
import { getAovMode } from '../../../render/lookdev/aov-debug';
import type { SceneLayerProps } from '../../../render/scene';
import { ftdValueNoise, type FogUniforms } from '../../../render/shaders';
import { VISUAL } from '../../../render/theme/index';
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
  // Separable [1, 2, 1] / 4 pass stored temporarily in dst, then written back
  // horizontally vs vertically across two calls using a single temp pass? Do H->dst then V->src in-place!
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

// Texture uploads live in a module-scope helper: the react-compiler lint
// treats hook-derived objects (refs) as immutable, so mutations of the
// texture happen inside a plain function whose params are not tracked.
function uploadFog(
  texture: THREE.DataTexture,
  layer: ArrayLike<number>,
  width: number,
  height: number,
  scratch: FogScratchBuffers,
): void {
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

// Uniform sync lives in a module-scope helper for the same reason as
// uploadFog: shared uniform objects are mutated per frame.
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
  uniforms.uFtdFogHazeAmt.value = fade * fade * fade;
}

function clearFogUniforms(uniforms: FogUniforms): void {
  uniforms.uFtdFogMap.value = null;
}

const CLOUD_HEIGHT = 2.4;
const CLOUD_PAD = 18;

function createSpatialFogCloudMaterial(uniforms: FogUniforms) {
  const uTime = uniform(renderNowMs() / 1000);
  const worldXZ = positionWorld.xz;

  // Taper clouds smoothly near the map boundary so distant horizon outskirts stay open.
  const outVec = max(vec2(0).sub(worldXZ), max(worldXZ.sub(uniforms.uFtdFogMapSize), vec2(0)));
  const outDist = length(outVec);
  const arenaMask = float(1).sub(smoothstep(float(0.0), float(12.0), outDist));

  // Domain-warped 3-octave animated FBM cloud deck sculpted into billowing cumulus banks
  // with clear atmospheric gaps so terrain topography and rivers read underneath.
  const driftA = uTime.mul(vec2(0.22, 0.13));
  const driftB = uTime.mul(vec2(-0.14, 0.19));
  const warpX = ftdValueNoise(worldXZ.mul(0.048).add(driftA)).sub(0.5).mul(5.2);
  const warpZ = ftdValueNoise(worldXZ.mul(0.048).add(vec2(19.4, 7.1)).add(driftB))
    .sub(0.5)
    .mul(5.2);
  const pCloud = worldXZ.add(vec2(warpX, warpZ));

  // Warp the fog-map lookup gently at cloud edge so clouds billow organically across the frontier.
  const cloudUv = worldXZ.add(vec2(warpX, warpZ).mul(0.65)).div(uniforms.uFtdFogMapSize);
  const rawFog = uniforms.uFtdFogMap.node.sample(cloudUv).level(float(0));
  const exactUv = worldXZ.div(uniforms.uFtdFogMapSize);
  const exactFog = uniforms.uFtdFogMap.node.sample(exactUv).level(float(0));

  const sampleCloudFbm = (p: Node<'vec2'>) =>
    ftdValueNoise(p.mul(0.052).add(driftA.mul(0.8)))
      .mul(0.54)
      .add(ftdValueNoise(p.mul(0.12).add(driftB)).mul(0.3))
      .add(ftdValueNoise(p.mul(0.28).add(driftA.mul(1.3))).mul(0.16));

  const density = sampleCloudFbm(pCloud).toVar('fowCloudDens');
  const densitySun = sampleCloudFbm(pCloud.add(uniforms.uFtdSunDir.xz.mul(1.8))).toVar(
    'fowCloudSun',
  );

  // Soft penumbra across unexplored edge (zero dark halo) + frontier topological survey contour.
  const expSmooth = smoothstep(float(0.12), float(0.82), rawFog.x);
  const visSmooth = smoothstep(float(0.2), float(0.75), exactFog.y);
  const unexpWeight = float(1).sub(expSmooth).mul(arenaMask);
  const frontierBand = smoothstep(float(0.12), float(0.42), exactFog.x)
    .mul(float(1).sub(smoothstep(float(0.42), float(0.76), exactFog.x)))
    .mul(arenaMask);
  const seenMistWeight = smoothstep(float(0.2), float(0.7), exactFog.x)
    .mul(float(1).sub(visSmooth))
    .mul(arenaMask);

  // Sunlit cool-silver cloud tops vs deep cerulean-slate undersides (never glaring white).
  const sunRelief = clamp(density.sub(densitySun).mul(3.1).add(0.55), 0.0, 1.0);
  const cloudUnderside = vec3(0.24, 0.34, 0.46);
  const cloudCrest = vec3(0.66, 0.72, 0.8);
  const cloudCol = mix(cloudUnderside, cloudCrest, sunRelief);

  // Sculpted cumulus puffs with airy valleys (`0.06..0.42`) rather than a solid white sheet.
  const puffShape = smoothstep(float(0.34), float(0.78), density);
  const cloudAlpha = unexpWeight.mul(mix(float(0.06), float(0.42), puffShape));
  const mistAlpha = seenMistWeight.mul(puffShape).mul(0.05);
  const spectateWeight = smoothstep(float(0.78), float(0.05), uniforms.uFtdFogBlend);

  const totalAlpha = clamp(
    cloudAlpha.add(mistAlpha).add(frontierBand.mul(0.04)).mul(spectateWeight),
    0.0,
    0.46,
  );
  const topoCol = mix(cloudCol, vec3(0.5, 0.68, 0.84), frontierBand.mul(0.36));
  const finalCol = mix(
    topoCol,
    vec3(0.58, 0.7, 0.82),
    sin(worldXZ.x.add(worldXZ.y).mul(0.12)).mul(0.04).add(0.04),
  );

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    toneMapped: true,
  });
  mat.colorNode = finalCol;
  mat.opacityNode = totalAlpha;
  return { material: mat, uTime };
}

function syncCloudTime(uTime: { value: number }, nowSec: number): void {
  uTime.value = nowSec;
}

export function FogOfWar({ ctx }: SceneLayerProps): ReactElement | null {
  const { client, map, heights, fog: uniforms } = ctx;
  const cloudY = useMemo(() => {
    let maxH = 0;
    for (let i = 0; i < heights.length; i++) {
      const h = heights[i] ?? 0;
      if (h > maxH) maxH = h;
    }
    return Math.max(CLOUD_HEIGHT, maxH + 0.55);
  }, [heights]);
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
    // Key on both identities: a recreated texture (map change) must be
    // filled even when the layer array itself did not change.
    const freshLayer = markBuilt(builtForLayer, layer);
    const freshTexture = markBuilt(builtForTexture, texture);
    if (!freshLayer && !freshTexture) {
      return;
    }
    uploadFog(texture, layer, map.grid.width, map.grid.height, scratch);
  });

  if (getAovMode() !== 'beauty') {
    return null;
  }

  const planeW = map.grid.width + CLOUD_PAD * 2;
  const planeH = map.grid.height + CLOUD_PAD * 2;
  return (
    <mesh
      position={[map.grid.width * 0.5, cloudY, map.grid.height * 0.5]}
      rotation={[-Math.PI / 2, 0, 0]}
      renderOrder={12}
      frustumCulled={false}
      material={cloudBundle.material}
    >
      <planeGeometry args={[planeW, planeH]} />
    </mesh>
  );
}
