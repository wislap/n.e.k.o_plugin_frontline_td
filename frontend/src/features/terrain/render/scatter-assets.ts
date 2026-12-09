// Scatter prop assets (split from ScatterLayer): deterministic per-cell
// prop placement keyed on surface visual kind, wind-swaying grass material,
// per-theme prop palettes and the per-frame instanced-matrix writer.
import * as THREE from 'three';
import {
  abs,
  cameraPosition,
  cameraViewMatrix,
  clamp,
  cos,
  diffuseColor,
  dot,
  float,
  Fn,
  materialEmissive,
  max,
  mix,
  modelWorldMatrix,
  normalWorld,
  normalize,
  positionGeometry,
  positionLocal,
  positionWorld,
  pow,
  referenceAttribute,
  sin,
  smoothstep,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node, NodeBuilder, UniformNode } from 'three/webgpu';
import { commitInstancedMesh } from '../../../render/instanced-mesh';
import { InstanceWriter } from '../../../render/instance-writer';
import { getAovMode } from '../../../render/lookdev/aov-debug';
import {
  applyFtdFog,
  FtdStandardNodeMaterial,
  type FogUniforms,
  type FtdStandardNodeMaterialParameters,
} from '../../../render/shaders';
import { renderNowMs } from '../../../client/capture-mode';
import type { ContentDb } from '../../../content/index';
import type { RenderVisual } from '../../../render/theme/index';
import { terrainY } from '../../../client/world';
import { cellHash, U32 } from './scatter-geometries';

export interface PropInstance {
  x: number;
  z: number;
  cell: number;
  rotY: number;
  lean: number;
  scale: number;
  tint: number;
  yOffset: number;
}

export type PropKind = 'grass' | 'flower' | 'stone' | 'ore' | 'shrub';

export const SCATTER_MESH_PREFIX = 'scatter-';
const FLOWER_COLORS = ['#f4f2e8', '#ffd94d', '#e8ecf4', '#d7e8ff'] as const;
// Spawn cap is generous — the per-frame camera-distance cull decides how
// many instances actually get written, so dense fields don't truncate
// partway through the scan order.
const MAX_MEADOW_PROPS = 64000;
// Ambient nature scatter (grass, flowers, stones, shrubs) renders seamlessly across
// the cloud-shadow FoW boundary (dimmed naturally by `applyFtdFog`), while tactical
// mineral `ore` deposits stay hidden until explored.
const GRASS_EMISSIVE_INTENSITY = 0;
const GRASS_PALETTE_MIX = 1 / 3;
// Meadow grass is culled by distance from the camera focus so dense
// fields stay cheap; tactical landmarks (ore, stones, shrubs) stay visible everywhere.
const MEADOW_VIEW_DIST = 85;

function clumpValueNoise(x: number, y: number, salt: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = cellHash(ix, iy, salt) * U32;
  const b = cellHash(ix + 1, iy, salt) * U32;
  const c = cellHash(ix, iy + 1, salt) * U32;
  const d = cellHash(ix + 1, iy + 1, salt) * U32;
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

export interface MeadowTint {
  rampLow: THREE.Color;
  rampHigh: THREE.Color;
  hMin: number;
  hMax: number;
}

function isInstancedMeshNode(obj: unknown): obj is THREE.InstancedMesh {
  return obj instanceof THREE.InstancedMesh;
}

/**
 * Pre-allocates `instanceColor` before WebGPURenderer compiles the mesh's
 * RenderObject pipeline; lazily calling `setColorAt()` on a later frame after
 * compiling with `instanceColor === null` reuses a color-less pipeline in r187.
 */
function ensureScatterInstanceColor(
  mesh: Pick<THREE.InstancedMesh, 'instanceColor' | 'instanceMatrix'>,
  capacity?: number,
): void {
  if (mesh.instanceColor !== null) {
    return;
  }
  const count = Math.max(1, capacity ?? mesh.instanceMatrix.count);
  const colors = new Float32Array(count * 3);
  colors.fill(1);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
}

export function ensureScatterInstanceColors(group: THREE.Group | null): void {
  if (group === null) {
    return;
  }
  group.traverse((child) => {
    if (isInstancedMeshNode(child) && child.name.startsWith(SCATTER_MESH_PREFIX)) {
      ensureScatterInstanceColor(child);
    }
  });
}

export interface ApplyScatterOptions {
  ramps?: ArrayLike<number>;
  kinds?: readonly PropKind[];
}

export function applyScatter(
  group: THREE.Group,
  props: Readonly<Record<PropKind, PropInstance[]>>,
  occupied: Uint8Array,
  vision: ArrayLike<number> | undefined,
  heights: ArrayLike<number>,
  mapWidth: number,
  mapHeight: number,
  writer: InstanceWriter,
  scratchColor: THREE.Color,
  grassScale: number,
  meadowTint: MeadowTint | null,
  camX: number,
  camZ: number,
  options?: ApplyScatterOptions,
): void {
  const ramps = options?.ramps;
  const kinds = options?.kinds ?? (Object.keys(props) as PropKind[]);
  const hSpan = meadowTint === null ? 1 : Math.max(meadowTint.hMax - meadowTint.hMin, 1e-3);
  for (const kind of kinds) {
    const mesh = group.getObjectByName(`${SCATTER_MESH_PREFIX}${kind}`);
    if (mesh === undefined || !isInstancedMeshNode(mesh)) {
      continue;
    }
    ensureScatterInstanceColor(mesh);
    let count = 0;
    for (const p of props[kind]) {
      if (occupied[p.cell] !== 0) {
        continue;
      }
      if (kind === 'grass' && p.rotY > grassScale * Math.PI * 2) {
        continue;
      }
      const scale = p.scale;
      if (kind === 'grass' || kind === 'flower') {
        const ddx = p.x - camX;
        const ddz = p.z - camZ;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 > MEADOW_VIEW_DIST * MEADOW_VIEW_DIST) {
          continue;
        }
      }
      const state = vision?.[p.cell] ?? 2;
      if (kind === 'ore' && state === 0) {
        continue;
      }
      writer.setEuler(
        mesh,
        count,
        p.x,
        terrainY(heights, mapWidth, mapHeight, p.x, p.z, ramps) + p.yOffset,
        p.z,
        p.lean,
        p.rotY,
        0,
        scale,
        scale,
        scale,
      );
      const t = p.tint;
      if (kind === 'flower') {
        const ci = Math.floor((p.rotY / (Math.PI * 2)) * FLOWER_COLORS.length);
        scratchColor.set(FLOWER_COLORS[ci % FLOWER_COLORS.length] ?? '#ffffff');
        scratchColor.multiplyScalar(t);
      } else if (kind === 'grass' && meadowTint !== null) {
        // Match the rendered terrain PBR grass linear albedo (pbrGrass * mix(1, meadowTint*1.85, 0.38))
        // so grass blades blend smoothly into the meadow without over-bright or black spikes.
        const hNorm = Math.min(1, Math.max(0, ((heights[p.cell] ?? 0) - meadowTint.hMin) / hSpan));
        scratchColor.copy(meadowTint.rampLow).lerp(meadowTint.rampHigh, hNorm);
        scratchColor.setRGB(
          0.265 * (0.62 + scratchColor.r * 1.85 * 0.38) * t,
          0.325 * (0.62 + scratchColor.g * 1.85 * 0.38) * t,
          0.175 * (0.62 + scratchColor.b * 1.85 * 0.38) * t,
        );
      } else {
        scratchColor.setRGB(t, t, t);
      }
      mesh.setColorAt(count, scratchColor);
      count += 1;
    }
    commitInstancedMesh(mesh, count);
  }
}

// Deterministic prop placement driven by each cell's SurfaceVisual kind:
// deep water is bare; shallow water gets stepping stones; ore fields get
// faceted mineral clusters; rock gets boulders; forests get low shrubs + dark tufts;
// meadows get grass, sparse stones, and clustered flowers.
export function computeProps(
  density: number,
  grid: { width: number; height: number; surfaces: ArrayLike<number> },
  db: ContentDb,
): Record<PropKind, PropInstance[]> {
  const empty: Record<PropKind, PropInstance[]> = {
    grass: [],
    flower: [],
    stone: [],
    ore: [],
    shrub: [],
  };
  const surfaces = grid.surfaces;
  const list = db.surfaces.list;
  const hasVisual = (nx: number, ny: number, target: string): number =>
    nx >= 0 &&
    nx < grid.width &&
    ny >= 0 &&
    ny < grid.height &&
    list[surfaces[ny * grid.width + nx] ?? 0]?.visual === target
      ? 1
      : 0;
  const pushGrassTufts = (
    x: number,
    y: number,
    cell: number,
    tufts: number,
    pad: number,
    baseScale: number,
    scaleSpan: number,
    tintMul: number,
  ): void => {
    const span = 1 - pad * 2;
    for (let ti = 0; ti < tufts && empty.grass.length < MAX_MEADOW_PROPS; ti++) {
      const jx = cellHash(x, y, 21 + ti) * U32;
      const jz = cellHash(x, y, 41 + ti) * U32;
      const jr = cellHash(x, y, 61 + ti) * U32;
      empty.grass.push({
        x: x + pad + jx * span,
        z: y + pad + jz * span,
        cell,
        rotY: jr * Math.PI * 2,
        lean: (cellHash(x, y, 81 + ti) * U32 - 0.5) * 0.22,
        scale: baseScale + jx * scaleSpan,
        tint: (0.85 + jr * 0.3) * tintMul,
        yOffset: 0.02,
      });
    }
  };
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const cell = y * grid.width + x;
      const surface = list[surfaces[cell] ?? 0];
      if (surface === undefined) {
        continue;
      }
      const visual = surface.visual ?? 'meadow';
      if (visual === 'deep_water') {
        continue;
      }
      const h1 = cellHash(x, y, 1) * U32;
      const h2 = cellHash(x, y, 2) * U32;
      const h3 = cellHash(x, y, 3) * U32;
      const h4 = cellHash(x, y, 4) * U32;
      const px = x + 0.5 + (h2 - 0.5) * 0.6;
      const pz = y + 0.5 + (h3 - 0.5) * 0.6;
      const rotY = h4 * Math.PI * 2;
      const tint = 0.92 + cellHash(x, y, 6) * U32 * 0.16;

      if (visual === 'shallow_water') {
        if (h1 < 0.42) {
          empty.stone.push({
            x: px,
            z: pz,
            cell,
            rotY,
            lean: 0,
            scale: 0.85 + h4 * 0.45,
            tint: 0.6 + (h2 - 0.5) * 0.14,
            yOffset: 0.03,
          });
        }
        continue;
      }

      if (visual === 'ore') {
        const cardinal =
          hasVisual(x - 1, y, 'ore') +
          hasVisual(x + 1, y, 'ore') +
          hasVisual(x, y - 1, 'ore') +
          hasVisual(x, y + 1, 'ore');
        const diag =
          hasVisual(x - 1, y - 1, 'ore') +
          hasVisual(x + 1, y - 1, 'ore') +
          hasVisual(x - 1, y + 1, 'ore') +
          hasVisual(x + 1, y + 1, 'ore');
        const veinDepth = (cardinal * 0.65 + diag * 0.35) / 4;
        const pullX = (hasVisual(x + 1, y, 'ore') - hasVisual(x - 1, y, 'ore')) * 0.14;
        const pullZ = (hasVisual(x, y + 1, 'ore') - hasVisual(x, y - 1, 'ore')) * 0.14;
        const ox = Math.min(0.82, Math.max(0.18, 0.5 + pullX + (h2 - 0.5) * 0.38));
        const oz = Math.min(0.82, Math.max(0.18, 0.5 + pullZ + (h3 - 0.5) * 0.38));
        const primaryScale = 0.58 + veinDepth * 0.62 + h4 * 0.16;
        empty.ore.push({
          x: x + ox,
          z: y + oz,
          cell,
          rotY,
          lean: (h2 - 0.5) * 0.16,
          scale: primaryScale,
          tint: 0.95 + h3 * 0.1,
          yOffset: 0,
        });
        const chips = veinDepth > 0.85 && h1 > 0.4 ? 2 : 1;
        for (let ci = 0; ci < chips; ci++) {
          const jz = cellHash(x, y, 141 + ci) * U32;
          const jr = cellHash(x, y, 162 + ci) * U32;
          const lh = cellHash(x, y, 182 + ci) * U32;
          const angle = jr * Math.PI * 2;
          const dist = 0.21 + jz * 0.08;
          const sx = Math.min(0.85, Math.max(0.15, ox + Math.cos(angle) * dist));
          const sz = Math.min(0.85, Math.max(0.15, oz + Math.sin(angle) * dist));
          empty.ore.push({
            x: x + sx,
            z: y + sz,
            cell,
            rotY: jr * Math.PI * 2,
            lean: (lh - 0.5) * 0.22,
            scale: primaryScale * (0.46 + jz * 0.14),
            tint: 0.93 + jr * 0.1,
            yOffset: -0.005,
          });
        }
        if (h1 < 0.58) {
          const rx = Math.min(0.82, Math.max(0.18, 1 - ox + (h3 - 0.5) * 0.2));
          const rz = Math.min(0.82, Math.max(0.18, 1 - oz + (h2 - 0.5) * 0.2));
          empty.stone.push({
            x: x + rx,
            z: y + rz,
            cell,
            rotY: cellHash(x, y, 193) * U32 * Math.PI * 2,
            lean: 0,
            scale: 0.52 + h4 * 0.28,
            tint: 0.44 + h3 * 0.12,
            yOffset: 0.015,
          });
        }
        continue;
      }

      if (visual === 'rock') {
        const boulders = 2 + (h2 > 0.45 ? 1 : 0);
        for (let ri = 0; ri < boulders; ri++) {
          const jx = cellHash(x, y, 201 + ri) * U32;
          const jz = cellHash(x, y, 221 + ri) * U32;
          const jr = cellHash(x, y, 241 + ri) * U32;
          const lh = cellHash(x, y, 261 + ri) * U32;
          empty.stone.push({
            x: x + 0.18 + jx * 0.64,
            z: y + 0.18 + jz * 0.64,
            cell,
            rotY: jr * Math.PI * 2,
            lean: (lh - 0.5) * 0.25,
            scale: 1.85 + jx * 0.95,
            tint: 0.78 + jr * 0.2,
            yOffset: 0.06,
          });
        }
        continue;
      }

      if (visual === 'forest') {
        const fNeighbors =
          hasVisual(x - 1, y, 'forest') +
          hasVisual(x + 1, y, 'forest') +
          hasVisual(x, y - 1, 'forest') +
          hasVisual(x, y + 1, 'forest');
        const groveNoise = clumpValueNoise(x * 0.24 + 5.7, y * 0.24 + 13.1, 347);
        let warpScore = fNeighbors * 0.2 + groveNoise * 0.65;
        if (grid.height >= 4 && grid.width >= 4) {
          const sx = Math.round(
            x + (clumpValueNoise(x * 0.11 + 71.2, y * 0.11 + 19.8, 761) - 0.5) * 4.2,
          );
          const sy = Math.round(
            y + (clumpValueNoise(x * 0.11 + 33.5, y * 0.11 + 61.4, 773) - 0.5) * 4.2,
          );
          let warpSum = 0;
          for (let oy = -1; oy <= 1; oy++) {
            for (let ox = -1; ox <= 1; ox++) {
              warpSum += hasVisual(sx + ox, sy + oy, 'forest');
            }
          }
          warpScore = warpSum / 9 + groveNoise * 0.45;
        }
        const keepEdge = grid.height < 4 ? fNeighbors >= 1 || groveNoise > 0.4 : warpScore > 0.68;
        if (keepEdge && h1 < 0.74) {
          const interiorScale =
            fNeighbors >= 4 ? 0.92 + groveNoise * 0.35 : 0.68 + groveNoise * 0.28;
          const shrubs = 1 + (h2 > 0.52 ? 1 : 0);
          for (let si = 0; si < shrubs; si++) {
            const jx = cellHash(x, y, 281 + si) * U32;
            const jz = cellHash(x, y, 301 + si) * U32;
            const jr = cellHash(x, y, 321 + si) * U32;
            empty.shrub.push({
              x: x + 0.15 + jx * 0.7,
              z: y + 0.15 + jz * 0.7,
              cell,
              rotY: jr * Math.PI * 2,
              lean: 0,
              scale: (0.76 + jx * 0.42) * interiorScale,
              tint: 0.86 + jr * 0.24,
              yOffset: 0.02,
            });
          }
        }
        if (empty.grass.length < MAX_MEADOW_PROPS) {
          const clump = clumpValueNoise(x * 0.14, y * 0.14, 401);
          const tufts = clump < 0.24 ? 1 : 2 + Math.floor(h3 * 3);
          pushGrassTufts(x, y, cell, tufts, 0.14, 0.7 + clump * 0.25, 0.45, 0.78);
        }
        continue;
      }

      const walkable = surface.costs.some((c) => c >= 0);
      if (!walkable || h1 >= density) {
        continue;
      }
      // Feather stray grove shrubs onto meadow cells bordering warped forest lobes.
      if (grid.height >= 4 && grid.width >= 4) {
        const nearF =
          hasVisual(x - 2, y, 'forest') +
          hasVisual(x + 2, y, 'forest') +
          hasVisual(x, y - 2, 'forest') +
          hasVisual(x, y + 2, 'forest') +
          hasVisual(x - 1, y - 1, 'forest') +
          hasVisual(x + 1, y - 1, 'forest') +
          hasVisual(x - 1, y + 1, 'forest') +
          hasVisual(x + 1, y + 1, 'forest');
        if (nearF > 0) {
          const spillNoise = clumpValueNoise(x * 0.21 + 19.4, y * 0.21 + 43.1, 359);
          if (nearF * 0.12 + spillNoise * 0.75 > 0.78 && h2 < 0.42) {
            empty.shrub.push({
              x: px,
              z: pz,
              cell,
              rotY,
              lean: 0,
              scale: 0.62 + h4 * 0.28,
              tint: 0.88 + h3 * 0.2,
              yOffset: 0.02,
            });
          }
        }
      }
      const bucket = cellHash(x, y, 5) * U32;
      const scale = 0.7 + h4 * 0.6;
      if (empty.grass.length < MAX_MEADOW_PROPS) {
        if (bucket < 0.8) {
          // 2D low-frequency clumping noise creates natural tufts and open clearings.
          const clump =
            clumpValueNoise(x * 0.14, y * 0.14, 401) * 0.68 +
            clumpValueNoise(x * 0.31 + 17.3, y * 0.31 + 9.7, 409) * 0.32;
          if (clump >= 0.28) {
            const clumpFactor = (clump - 0.28) / 0.72;
            const tufts = 1 + Math.floor((1 + clumpFactor * 3) * (0.65 + h2 * 0.7));
            const baseScale = 0.72 + clumpFactor * 0.48;
            pushGrassTufts(x, y, cell, tufts, 0.12, baseScale * 0.78, baseScale * 0.42, 1);
          }
        } else if (bucket < 0.92) {
          empty.stone.push({ x: px, z: pz, cell, rotY, lean: 0, scale, tint, yOffset: 0.1 });
        } else {
          const fx = x + 0.3 + h2 * 0.4;
          const fz = y + 0.3 + h3 * 0.4;
          const specks = 2 + Math.floor(h4 * 3);
          for (let fi = 0; fi < specks; fi++) {
            if (empty.flower.length >= MAX_MEADOW_PROPS) {
              break;
            }
            const fjx = cellHash(x, y, 91 + fi) * U32;
            const fjz = cellHash(x, y, 111 + fi) * U32;
            empty.flower.push({
              x: fx + (fjx - 0.5) * 0.5,
              z: fz + (fjz - 0.5) * 0.5,
              cell,
              rotY: fjx * Math.PI * 2,
              lean: 0,
              scale: 0.5 + fjz * 0.45,
              tint: 0.9 + fjx * 0.2,
              yOffset: 0.02,
            });
          }
        }
      }
    }
  }
  return empty;
}

export interface PropPalette {
  stone: string;
  grass: string;
  ore: string;
  shrub: string;
}

// Prop palette from the theme: tufts take the terrain ramp; stones use a
// warm weathered mineral tone matching cliff stone instead of green or blue.
export function propPalette(theme: RenderVisual): PropPalette {
  return {
    stone: '#726d65',
    grass: `#${new THREE.Color(theme.terrain.rampLow).lerp(new THREE.Color(theme.terrain.rampHigh), GRASS_PALETTE_MIX).getHexString()}`,
    ore: '#f0a830',
    shrub: '#3b4e2d',
  };
}

export interface ScatterTransitionUniforms {
  presence: UniformNode<'float', number>;
}

export function createScatterTransitionUniforms(): ScatterTransitionUniforms {
  return {
    presence: uniform(1),
  };
}

export interface GrassMaterialResult {
  material: FtdStandardNodeMaterial;
  uTime: UniformNode<'float', number>;
}

interface ScatterMaterialParams extends FtdStandardNodeMaterialParameters {
  preInstancePositionNode?: (() => Node<'vec3'>) | null;
  foliageTranslucencyNode?: Node<'vec3'> | null;
}

/**
 * Applies per-prop shrink + ground sink in geometry-local space BEFORE
 * `NodeMaterial.setupPosition` multiplies `instanceMatrix`, so every prop
 * collapses toward its own base pivot rather than world origin.
 */
class ScatterStandardNodeMaterial extends FtdStandardNodeMaterial {
  static override get type(): string {
    return 'ScatterStandardNodeMaterial';
  }

  preInstancePositionNode: (() => Node<'vec3'>) | null;
  foliageTranslucencyNode: Node<'vec3'> | null;

  constructor(parameters?: ScatterMaterialParams) {
    const {
      preInstancePositionNode = null,
      foliageTranslucencyNode = null,
      ...rest
    } = parameters ?? {};
    super(rest);
    this.preInstancePositionNode = preInstancePositionNode;
    this.foliageTranslucencyNode = foliageTranslucencyNode;
  }

  override customProgramCacheKey(): string {
    return `${super.customProgramCacheKey()}|preInst:${this.preInstancePositionNode !== null ? 1 : 0}|sss:${this.foliageTranslucencyNode !== null ? 1 : 0}`;
  }

  override setupLightingModel(builder?: NodeBuilder) {
    const model = super.setupLightingModel(builder);
    const sssNode = this.foliageTranslucencyNode;
    if (sssNode === null || getAovMode() !== 'beauty') {
      return model;
    }
    const origFinish = model.finish.bind(model);
    model.finish = (data) => {
      const { context } = data as unknown as {
        context: {
          reflectedLight: { directDiffuse: { addAssign(v: Node<'vec3'>): void } };
        };
      };
      context.reflectedLight.directDiffuse.addAssign(sssNode);
      origFinish(data);
    };
    return model;
  }

  override setupPosition(builder: NodeBuilder): Node {
    if (this.preInstancePositionNode !== null) {
      positionLocal.assign(this.preInstancePositionNode());
    }
    return super.setupPosition(builder);
  }
}

function makeShrinkSinkPrePosition(
  presence: UniformNode<'float', number>,
  sink: UniformNode<'float', number>,
): () => Node<'vec3'> {
  return () => {
    const p = positionGeometry.mul(presence).toVar();
    p.y.subAssign(float(1).sub(presence).mul(sink));
    return p;
  };
}

// Meadow grass material: vertex-colored tapered blades with wind-sway phase
// derived from each instance's world root position so blades sway uniformly
// without per-vertex corkscrewing; returns `uTime` directly.
export function createGrassMaterial(
  _tint: string,
  fog: FogUniforms,
  transition: ScatterTransitionUniforms = createScatterTransitionUniforms(),
): GrassMaterialResult {
  const uTime = uniform(renderNowMs() / 1000);
  const uSink = uniform(0.03);
  const swayPositionNode = Fn((builder: NodeBuilder) => {
    const rootXZ = isInstancedMeshNode(builder.object)
      ? modelWorldMatrix.mul(
          (referenceAttribute('instanceMatrix', 'mat4') as unknown as Node<'mat4'>).mul(
            vec4(0, 0, 0, 1),
          ),
        ).xz
      : modelWorldMatrix.mul(vec4(0, 0, 0, 1)).xz;
    const swayPh = rootXZ.x.mul(2.31).add(rootXZ.y.mul(1.73));
    const swayW = smoothstep(0.05, 0.25, positionGeometry.y)
      .mul(transition.presence)
      .mul(transition.presence);
    const swayX = sin(uTime.mul(1.9).add(swayPh)).mul(0.07).mul(swayW);
    const swayZ = cos(uTime.mul(1.35).add(swayPh.mul(1.7)))
      .mul(0.05)
      .mul(swayW);
    return positionLocal.add(vec3(swayX, 0, swayZ));
  })();

  // Upward-blended foliage normal (eliminates dark backface origami spikes on double-sided blades)
  // paired with warm sun backlight subsurface translucency.
  const grassNormalNode = Fn(() => {
    const upwardWorld = normalize(
      vec3(normalWorld.x.mul(0.24), max(abs(normalWorld.y), 0.78), normalWorld.z.mul(0.24)),
    );
    return upwardWorld.transformNormalByViewMatrix(cameraViewMatrix);
  })();

  const grassTranslucencyNode = Fn(() => {
    const viewDir = normalize(positionWorld.sub(cameraPosition));
    const backAlign = pow(clamp(dot(viewDir, fog.uFtdSunDir), 0.0, 1.0), 2.4);
    const sunLift = clamp(
      dot(vec3(0, 1, 0), fog.uFtdSunDir)
        .mul(0.5)
        .add(0.5),
      0.0,
      1.0,
    );
    const tipMask = smoothstep(0.03, 0.24, positionGeometry.y);
    return diffuseColor.rgb
      .mul(vec3(1.18, 1.24, 0.72))
      .mul(backAlign.mul(0.42).add(pow(sunLift, 1.5).mul(0.24)))
      .mul(tipMask);
  })();

  const mat = new ScatterStandardNodeMaterial({
    // White base: the per-instance color carries the terrain-matched
    // tint and the vertex color carries the root→tip gradient.
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.86,
    side: THREE.DoubleSide,
    emissiveIntensity: GRASS_EMISSIVE_INTENSITY,
    preInstancePositionNode: makeShrinkSinkPrePosition(transition.presence, uSink),
    positionNode: swayPositionNode,
    normalNode: grassNormalNode,
    foliageTranslucencyNode: grassTranslucencyNode,
    cacheKeyTag: 'scatter-grass-sss-v2',
  });
  applyFtdFog(mat, fog);
  return { material: mat, uTime };
}

interface PropMatSpec {
  color?: string;
  vertexColors?: boolean;
  roughness: number;
  metalness?: number;
  emissive?: string;
  emissiveIntensity?: number;
  sink: number;
  decorative?: boolean;
  crystalShader?: boolean;
  foliageWrap?: boolean;
}

// Solid prop materials (stone/flower/ore/shrub) as owned objects; callers
// dispose the map's values. Only decorative props (flower) shrink/sink into the
// ground during tactical transitions; landmarks (stone/ore/shrub) stay full-scale.
export function createPropMaterials(
  palette: PropPalette,
  fog: FogUniforms,
  transition: ScatterTransitionUniforms = createScatterTransitionUniforms(),
): Record<'stone' | 'flower' | 'ore' | 'shrub', FtdStandardNodeMaterial> {
  const mk = (spec: PropMatSpec): FtdStandardNodeMaterial => {
    const isCrystal = spec.crystalShader === true;
    const isFoliage = spec.foliageWrap === true;
    const ftdCrystal = isCrystal
      ? smoothstep(
          0.03,
          0.09,
          diffuseColor.r
            .sub(diffuseColor.b)
            .div(max(diffuseColor.r.add(diffuseColor.g).add(diffuseColor.b), 1e-3)),
        )
      : null;

    const shrubNormal = isFoliage
      ? Fn(() =>
          normalize(
            vec3(normalWorld.x.mul(0.5), max(normalWorld.y, 0.45), normalWorld.z.mul(0.5)),
          ).transformNormalByViewMatrix(cameraViewMatrix),
        )()
      : null;

    const shrubSss = isFoliage
      ? Fn(() => {
          const viewDir = normalize(positionWorld.sub(cameraPosition));
          const backAlign = pow(clamp(dot(viewDir, fog.uFtdSunDir), 0.0, 1.0), 2.5);
          return diffuseColor.rgb.mul(vec3(1.12, 1.15, 0.72)).mul(backAlign.mul(0.28).add(0.06));
        })()
      : null;

    const uSink = uniform(spec.sink);
    const mat = new ScatterStandardNodeMaterial({
      roughness: spec.roughness,
      metalness: spec.metalness ?? 0,
      vertexColors: spec.vertexColors === true,
      preInstancePositionNode:
        spec.decorative === true ? makeShrinkSinkPrePosition(transition.presence, uSink) : null,
      roughnessNode: ftdCrystal !== null ? mix(0.88, 0.14, ftdCrystal) : null,
      metalnessNode: ftdCrystal !== null ? mix(0.02, 0.14, ftdCrystal) : null,
      normalNode: shrubNormal,
      foliageTranslucencyNode: shrubSss,
      emissiveNode:
        ftdCrystal !== null
          ? materialEmissive.mul(ftdCrystal).mul(smoothstep(0.2, 0.65, diffuseColor.r))
          : spec.emissive !== undefined
            ? materialEmissive
            : null,
      cacheKeyTag: isCrystal
        ? 'scatter-ore-crystal'
        : isFoliage
          ? 'scatter-shrub-sss'
          : 'scatter-basic',
    });
    if (spec.color !== undefined) {
      mat.color.set(spec.color);
    }
    if (spec.emissive !== undefined) {
      mat.emissive.set(spec.emissive);
      mat.emissiveIntensity = spec.emissiveIntensity ?? 0;
    }
    applyFtdFog(mat, fog);
    return mat;
  };
  return {
    stone: mk({ color: palette.stone, roughness: 1, sink: 0.12 }),
    flower: mk({ roughness: 0.8, sink: 0.04, decorative: true }),
    ore: mk({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.14,
      emissive: '#945c18',
      emissiveIntensity: 0.2,
      sink: 0.14,
      crystalShader: true,
    }),
    shrub: mk({ color: palette.shrub, roughness: 0.88, sink: 0.14, foliageWrap: true }),
  };
}
