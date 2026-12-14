// Fog-of-war state texture owner + terrain-hugging borderless cold-mist veil:
//   - Uploads per-observer vision layer into the shared RGBA DataTexture
//     (R 4-pass / G 2-pass binomial-smoothed for 3D transitions, B/A binary crisp for ADR 0069 2D).
//   - Renders a whisper-thin matte cold-slate mist veil conforming to 3D macro relief
//     inside [0..W] x [0..H] with 28m borderless horizon fade, fading cleanly in 2D tactical.
import { useEffect, useMemo, useRef, type ReactElement } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useCameraStore } from '../../../client/camera-store';
import { getCapture, isCaptureMode, renderNowMs } from '../../../client/capture-mode';
import { getCameraElevationField } from '../../../client/world';
import type { ResolvedMap } from '../../../content/index';
import { readLayer } from '../../../core/index';
import { cameraTransitionState } from '../../../render/camera-transition';
import { getAovMode } from '../../../render/lookdev/aov-debug';
import type { SceneLayerProps } from '../../../render/scene';
import type { FogUniforms } from '../../../render/shaders';
import { isSoftwareRenderer, VISUAL } from '../../../render/theme/index';
import { useGpuResource } from '../../../render/use-gpu-resource';
import {
  buildColdMistGeometry,
  createColdMistMaterial,
  updateMistLiftAttribute,
} from './cold-mist';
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

export function renderedVisionLayer(
  layer: ArrayLike<number>,
  width: number,
  height: number,
): ArrayLike<number> {
  if (!getCapture()?.fowDemo) return layer;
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

// One lifetime per map and pad. The two masks share a temporary buffer but
// retain separate filtered fields so a visibility change preserves mist lift.
export function createFogSurface(width: number, height: number, pad: number) {
  const texW = width + pad * 2;
  const texH = height + pad * 2;
  const cells = texW * texH;
  const data = new Uint8Array(cells * 4);
  const texture = new THREE.DataTexture(data, texW, texH);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  const explored = new Float32Array(cells);
  const visible = new Float32Array(cells);
  const scratch = new Float32Array(cells);
  let source: ArrayLike<number> | null = null;
  let previous: ArrayLike<number> | null = null;
  let syncedMist: THREE.BufferGeometry | null = null;

  function writeMask(layer: ArrayLike<number>, threshold: 1 | 2): void {
    // State 1 includes remembered cells, state 2 only currently visible ones.
    const field = threshold === 1 ? explored : visible;
    const channel = threshold - 1;
    field.fill(0);
    for (let y = 0; y < height; y++) {
      const srcRow = y * width;
      const dstRow = (y + pad) * texW + pad;
      for (let x = 0; x < width; x++) {
        const value = (layer[srcRow + x] ?? 0) >= threshold ? 1 : 0;
        const i = dstRow + x;
        field[i] = value;
        data[i * 4 + channel + 2] = value * 255;
      }
    }

    const passes = threshold === 1 ? HARMONIC_EXP_PASSES : HARMONIC_VIS_PASSES;
    relaxOutskirtsHarmonicPad(field, scratch, texW, texH, pad, passes);
    const blurPasses = threshold === 1 ? 4 : 2;
    for (let i = 0; i < blurPasses; i++) binomialBlurPass(field, scratch, texW, texH);

    // Leave the zero-initialized border alone. With no pad all cells are playable.
    const border = Math.min(2, pad);
    for (let y = border; y < texH - border; y++) {
      const row = y * texW;
      for (let x = border; x < texW - border; x++) {
        const i = row + x;
        data[i * 4 + channel] = Math.round(Math.min(1, Math.max(0, field[i] ?? 0)) * 255);
      }
    }
  }

  function updateTexture(layer: ArrayLike<number>): void {
    let explorationChanged = previous === null;
    let visibilityChanged = previous === null;
    if (previous !== null) {
      for (let i = 0; i < layer.length; i++) {
        const before = previous[i];
        const after = layer[i];
        if (before === after) continue;
        if ((before === 0) !== (after === 0)) explorationChanged = true;
        if ((before === 2) !== (after === 2)) visibilityChanged = true;
        if (explorationChanged && visibilityChanged) break;
      }
    }
    previous = layer;
    if (explorationChanged) {
      writeMask(layer, 1);
      syncedMist = null;
    }
    if (visibilityChanged) writeMask(layer, 2);
    if (explorationChanged || visibilityChanged) texture.needsUpdate = true;
  }

  function sync(rawLayer: ArrayLike<number>, mist: THREE.BufferGeometry | null): void {
    // Snapshot deltas retain immutable layer references between vision ticks.
    if (source !== rawLayer) {
      source = rawLayer;
      updateTexture(renderedVisionLayer(rawLayer, width, height));
    }
    // The texture stays current in tactical mode. Defer mesh work until
    // visible, including the first frame of a replacement terrain geometry.
    if (mist !== null && mist !== syncedMist) {
      updateMistLiftAttribute(mist, explored, width, height, pad);
      syncedMist = mist;
    }
  }

  return { texture, sync };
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

  const surface = useMemo(
    () => createFogSurface(map.grid.width, map.grid.height, fogPad),
    [map, fogPad],
  );
  useGpuResource(surface.texture);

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

  useFrame(() => {
    syncFogUniforms(uniforms, surface.texture, map, heights, fogPad);
    const mist = mistMeshRef.current;
    if (mist !== null) mist.visible = uniforms.uFtdFogBlend.value < 0.68;
    const latest = client.snapshots().latest;
    if (latest === null) return;
    const layer = readLayer(latest, `${VISION_STATE_LAYER_ID}#${latest.observer}`);
    if (layer !== null) surface.sync(layer, mist?.visible ? mistGeo : null);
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
