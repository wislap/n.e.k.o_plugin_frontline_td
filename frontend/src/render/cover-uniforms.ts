// Shared service-coverage uniforms (M2A): LogisticsOverlay owns a
// single-byte RedFormat DataTexture and mutates these uniforms;
// TerrainMesh and RoadLayer sample them in Linear working space before
// scene.fog and ftdFogApply.
import * as THREE from 'three';
import {
  abs,
  float,
  Fn,
  fwidth,
  If,
  max,
  mix,
  select,
  smoothstep,
  step,
  uniform,
  vec3,
} from 'three/tsl';
import type { Node, UniformNode } from 'three/webgpu';
import { createDataTextureSlot, type DataTextureSlot } from './shaders';
import { VISUAL } from './theme/visual';

const EMPTY_COVER_TEX = (() => {
  const tex = new THREE.DataTexture(
    new Uint8Array([0]),
    1,
    1,
    THREE.RedFormat,
    THREE.UnsignedByteType,
  );
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
})();

export interface CoverUniforms {
  uFtdCoverMap: DataTextureSlot;
  uFtdCoverSize: UniformNode<'vec2'>;
  uFtdCoverColor: UniformNode<'color'>;
  uFtdCoverFill: UniformNode<'float'>;
  uFtdCoverEdge: UniformNode<'float'>;
  uFtdCoverOn: UniformNode<'float'>;
}

export function createCoverUniforms(): CoverUniforms {
  return {
    uFtdCoverMap: createDataTextureSlot(EMPTY_COVER_TEX),
    uFtdCoverSize: uniform(new THREE.Vector2(1, 1)),
    uFtdCoverColor: uniform(new THREE.Color(VISUAL.markers.link)),
    uFtdCoverFill: uniform(0.05),
    uFtdCoverEdge: uniform(0.6),
    uFtdCoverOn: uniform(0),
  };
}

function buildCoverApplyFn(cover: CoverUniforms) {
  return Fn(([color, worldXZ]: [Node<'vec3'>, Node<'vec2'>]): Node<'vec3'> => {
    const out = vec3(color).toVar();
    // Guard on uniform `uFtdCoverOn` only so `texture` + `fwidth` stay in
    // uniform control flow (WGSL requirement), and clamp out-of-bounds XZ.
    If(cover.uFtdCoverOn.greaterThan(0.5), () => {
      const sampleUv = worldXZ.div(cover.uFtdCoverSize);
      const c = cover.uFtdCoverMap.node.sample(sampleUv).r;
      const w = max(fwidth(c).mul(1.5), 0.03);
      const inBounds = step(0, worldXZ.x)
        .mul(step(worldXZ.x, cover.uFtdCoverSize.x))
        .mul(step(0, worldXZ.y))
        .mul(step(worldXZ.y, cover.uFtdCoverSize.y));
      const line = float(1).sub(smoothstep(0.01, float(0.035).add(w), abs(c.sub(0.5))));
      const fill = step(0.5, c).mul(cover.uFtdCoverFill);
      const alpha = max(fill, line.mul(cover.uFtdCoverEdge)).mul(inBounds);
      const mixAmt = select(alpha.lessThan(0.01), float(0), alpha);
      out.assign(mix(out, cover.uFtdCoverColor, mixAmt));
    });
    return out;
  });
}

type CoverApplyFn = ReturnType<typeof buildCoverApplyFn>;
const coverApplyCache = new WeakMap<CoverUniforms, CoverApplyFn>();

/**
 * Service-coverage fill + iso-contour overlay for ground and road materials.
 * Call in uniform control flow (before `scene.fog` / `ftdFogApply`).
 */
export function ftdCoverApply(
  color: Node<'vec3'>,
  worldXZ: Node<'vec2'>,
  cover: CoverUniforms,
): Node<'vec3'> {
  let fn = coverApplyCache.get(cover);
  if (fn === undefined) {
    fn = buildCoverApplyFn(cover);
    coverApplyCache.set(cover, fn);
  }
  return fn(color, worldXZ);
}
