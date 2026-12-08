// Fog-of-war state texture owner (P2): uploads the per-observer vision layer
// into an RGBA DataTexture (R = binomial-smoothed explored, G = binomial-smoothed
// visible for organic 3D cloud-shadow penumbra; B/A = crisp binary explored/visible
// for single-cell 2D tactical grid) and drives shared FogUniforms.
import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useCameraStore } from '../../../client/camera-store';
import { cameraTransitionState } from '../../../render/camera-transition';
import { getCameraElevationField } from '../../../client/world';
import type { ResolvedMap } from '../../../content/index';
import { readLayer } from '../../../core/index';
import type { SceneLayerProps } from '../../../render/scene';
import type { FogUniforms } from '../../../render/shaders';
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

export function FogOfWar({ ctx }: SceneLayerProps): null {
  const { client, map, heights, fog: uniforms } = ctx;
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
  useEffect(() => {
    return () => {
      clearFogUniforms(uniforms);
    };
  }, [uniforms]);
  const builtForLayer = useRef<ArrayLike<number> | null>(null);
  const builtForTexture = useRef<THREE.DataTexture | null>(null);

  useFrame(() => {
    syncFogUniforms(uniforms, texture, map, heights);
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

  return null;
}
