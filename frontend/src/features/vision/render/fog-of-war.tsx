// Fog-of-war state texture owner (P2): uploads the per-observer vision
// layer into an RGBA DataTexture (R = explored [0/255], G = visible [0/255])
// and drives the shared FogUniforms (fog colour / haze / blend / height base).
// The texture is rewritten in place only when the layer array identity changes.
import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { cameraTransitionState } from '../../../render/camera-transition';
import { getCameraElevationField } from '../../../client/world';
import type { ResolvedMap } from '../../../content/index';
import { readLayer } from '../../../core/index';
import type { SceneLayerProps } from '../../../render/scene';
import type { FogUniforms } from '../../../render/shaders';
import { VISUAL } from '../../../render/theme/index';
import { markBuilt, useGpuResource } from '../../../render/use-gpu-resource';
import { VISION_STATE_LAYER_ID } from '../protocol';

// Texture uploads live in a module-scope helper: the react-compiler lint
// treats hook-derived objects (refs) as immutable, so mutations of the
// texture happen inside a plain function whose params are not tracked.
function uploadFog(texture: THREE.DataTexture, layer: ArrayLike<number>, cells: number): void {
  const data = texture.image.data as Uint8Array;
  for (let i = 0; i < cells; i++) {
    const state = layer[i] ?? 0;
    const base = i * 4;
    data[base] = state >= 1 ? 255 : 0;
    data[base + 1] = state === 2 ? 255 : 0;
    data[base + 2] = 0;
    data[base + 3] = 255;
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
  uniforms.uFtdFogMap.value = texture;
  uniforms.uFtdFogTexel.value.set(1 / map.grid.width, 1 / map.grid.height);
  uniforms.uFtdFogMapSize.value.set(map.grid.width, map.grid.height);
  const blend = cameraTransitionState.blend;
  uniforms.uFtdFogBlend.value = blend;
  spectateFogColor.set(theme.fogColor);
  uniforms.uFtdFogColor.value.copy(spectateFogColor).lerp(TACTICAL_FOG_COLOR, blend);
  uniforms.uFtdFogHaze.value.set(theme.background.haze || theme.fogColor);
  uniforms.uFtdFogMieHaze.value.set('#f2eee2');
  uniforms.uFtdFogExtraDist.value = cameraTransitionState.extraDist;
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
  const texture = useMemo(() => {
    const { width, height } = map.grid;
    const tex = new THREE.DataTexture(new Uint8Array(width * height * 4), width, height);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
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
    uploadFog(texture, layer, map.grid.width * map.grid.height);
  });

  return null;
}
