// Scatter prop assets (split from ScatterLayer): deterministic per-cell
// prop placement keyed on surface visual kind, wind-swaying grass material,
// per-theme prop palettes and the per-frame instanced-matrix writer.
import * as THREE from 'three';
import {
  cameraPosition,
  clamp,
  cos,
  diffuseColor,
  dot,
  float,
  Fn,
  instancedMesh,
  materialEmissive,
  max,
  mix,
  normalWorldGeometry,
  normalize,
  positionGeometry,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  uniform,
  vec3,
  vec4,
} from 'three/tsl';
import type { Node, NodeBuilder, UniformNode } from 'three/webgpu';
import { InstanceWriter } from '../../../render/instance-writer';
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
// Unexplored cells hide props entirely; explored cells keep full CPU color
// so `ftdFogApply` dims them uniformly with the terrain without double-darkening.
const GRASS_EMISSIVE_INTENSITY = 0.24;
const GRASS_PALETTE_MIX = 1 / 3;
// Meadow grass is culled by distance from the camera focus so dense
// fields stay cheap; tactical landmarks (ore, stones, shrubs) stay visible everywhere.
const MEADOW_VIEW_DIST = 85;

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
  for (const child of group.children) {
    if (isInstancedMeshNode(child) && child.name.startsWith(SCATTER_MESH_PREFIX)) {
      ensureScatterInstanceColor(child);
    }
  }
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
): void {
  const hSpan = meadowTint === null ? 1 : Math.max(meadowTint.hMax - meadowTint.hMin, 1e-3);
  for (const kind of Object.keys(props) as PropKind[]) {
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
      if (state === 0) {
        continue;
      }
      writer.setEuler(
        mesh,
        count,
        p.x,
        terrainY(heights, mapWidth, mapHeight, p.x, p.z) + p.yOffset,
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
        // Match the terrain ramp at the prop's height so blades grow out
        // of the same ground colour, then keep the vertex root→tip shade.
        const hNorm = Math.min(1, Math.max(0, ((heights[p.cell] ?? 0) - meadowTint.hMin) / hSpan));
        scratchColor.copy(meadowTint.rampLow).lerp(meadowTint.rampHigh, hNorm);
        scratchColor.multiplyScalar(t);
      } else {
        scratchColor.setRGB(t, t, t);
      }
      mesh.setColorAt(count, scratchColor);
      count += 1;
    }
    mesh.count = count;
    mesh.visible = count > 0;
    if (count > 0) {
      mesh.instanceMatrix.clearUpdateRanges();
      mesh.instanceMatrix.addUpdateRange(0, count * 16);
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor !== null) {
        mesh.instanceColor.clearUpdateRanges();
        mesh.instanceColor.addUpdateRange(0, count * 3);
        mesh.instanceColor.needsUpdate = true;
      }
    }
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
        const isOre = (nx: number, ny: number): number =>
          nx >= 0 &&
          nx < grid.width &&
          ny >= 0 &&
          ny < grid.height &&
          list[surfaces[ny * grid.width + nx] ?? 0]?.visual === 'ore'
            ? 1
            : 0;
        const cardinal = isOre(x - 1, y) + isOre(x + 1, y) + isOre(x, y - 1) + isOre(x, y + 1);
        const diag =
          isOre(x - 1, y - 1) + isOre(x + 1, y - 1) + isOre(x - 1, y + 1) + isOre(x + 1, y + 1);
        const veinDepth = (cardinal * 0.65 + diag * 0.35) / 4;
        const pullX = (isOre(x + 1, y) - isOre(x - 1, y)) * 0.14;
        const pullZ = (isOre(x, y + 1) - isOre(x, y - 1)) * 0.14;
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
        if (h1 < 0.72) {
          const shrubs = 1 + (h2 > 0.55 ? 1 : 0);
          for (let si = 0; si < shrubs; si++) {
            const jx = cellHash(x, y, 281 + si) * U32;
            const jz = cellHash(x, y, 301 + si) * U32;
            const jr = cellHash(x, y, 321 + si) * U32;
            empty.shrub.push({
              x: x + 0.2 + jx * 0.6,
              z: y + 0.2 + jz * 0.6,
              cell,
              rotY: jr * Math.PI * 2,
              lean: 0,
              scale: 0.8 + jx * 0.45,
              tint: 0.86 + jr * 0.24,
              yOffset: 0.02,
            });
          }
        }
        if (empty.grass.length < MAX_MEADOW_PROPS) {
          const tufts = 2 + Math.floor(h3 * 3);
          for (let ti = 0; ti < tufts && empty.grass.length < MAX_MEADOW_PROPS; ti++) {
            const jx = cellHash(x, y, 21 + ti) * U32;
            const jz = cellHash(x, y, 41 + ti) * U32;
            const jr = cellHash(x, y, 61 + ti) * U32;
            empty.grass.push({
              x: x + 0.14 + jx * 0.72,
              z: y + 0.14 + jz * 0.72,
              cell,
              rotY: jr * Math.PI * 2,
              lean: (cellHash(x, y, 81 + ti) * U32 - 0.5) * 0.22,
              scale: 0.75 + jx * 0.5,
              tint: (0.85 + jr * 0.3) * 0.78,
              yOffset: 0.02,
            });
          }
        }
        continue;
      }

      const walkable = surface.costs.some((c) => c >= 0);
      if (!walkable || h1 >= density) {
        continue;
      }
      const bucket = cellHash(x, y, 5) * U32;
      const scale = 0.7 + h4 * 0.6;
      if (empty.grass.length < MAX_MEADOW_PROPS) {
        if (bucket < 0.8) {
          const tufts = 3 + Math.floor(h2 * 3);
          for (let ti = 0; ti < tufts; ti++) {
            if (empty.grass.length >= MAX_MEADOW_PROPS) {
              break;
            }
            const jx = cellHash(x, y, 21 + ti) * U32;
            const jz = cellHash(x, y, 41 + ti) * U32;
            const jr = cellHash(x, y, 61 + ti) * U32;
            empty.grass.push({
              x: x + 0.12 + jx * 0.76,
              z: y + 0.12 + jz * 0.76,
              cell,
              rotY: jr * Math.PI * 2,
              lean: (cellHash(x, y, 81 + ti) * U32 - 0.5) * 0.22,
              scale: 0.75 + jx * 0.55,
              tint: 0.85 + jr * 0.3,
              yOffset: 0.02,
            });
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
    stone: '#7d776e',
    grass: `#${new THREE.Color(theme.terrain.rampLow).lerp(new THREE.Color(theme.terrain.rampHigh), GRASS_PALETTE_MIX).getHexString()}`,
    ore: '#f0a830',
    shrub: '#36642d',
  };
}

export interface ScatterTransitionUniforms {
  presence: UniformNode<'float', number>;
  info2d: UniformNode<'float', number>;
}

export function createScatterTransitionUniforms(): ScatterTransitionUniforms {
  return {
    presence: uniform(1),
    info2d: uniform(0),
  };
}

export interface GrassMaterialResult {
  material: FtdStandardNodeMaterial;
  uTime: UniformNode<'float', number>;
}

interface ScatterMaterialParams extends FtdStandardNodeMaterialParameters {
  preInstancePositionNode?: (() => Node<'vec3'>) | null;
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

  constructor(parameters?: ScatterMaterialParams) {
    const { preInstancePositionNode = null, ...rest } = parameters ?? {};
    super(rest);
    this.preInstancePositionNode = preInstancePositionNode;
  }

  override customProgramCacheKey(): string {
    return `${super.customProgramCacheKey()}|preInst:${this.preInstancePositionNode !== null ? 1 : 0}`;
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

/**
 * Mirrors `preInstancePositionNode` for WebGPU shadow passes (`ShadowNode` reads
 * `castShadowPositionNode` after `instancedMesh()` and bypasses `setupPosition()`).
 */
function makeShrinkSinkShadowPosition(
  presence: UniformNode<'float', number>,
  sink: UniformNode<'float', number>,
): Node<'vec3'> {
  return Fn((_: [], builder: NodeBuilder): Node<'vec3'> => {
    const p = positionGeometry.mul(presence).toVar();
    p.y.subAssign(float(1).sub(presence).mul(sink));
    positionLocal.assign(p);
    const obj = builder.object;
    if (isInstancedMeshNode(obj)) {
      instancedMesh(obj);
    }
    return positionLocal;
  })();
}

function applyScatterInfo2d(col: Node<'vec3'>, info2d: UniformNode<'float', number>): Node<'vec3'> {
  const grey = dot(col, vec3(0.299, 0.587, 0.114));
  return mix(col, vec3(grey).mul(vec3(0.2, 0.26, 0.22)), info2d);
}

// Meadow grass material: vertex-colored tapered blades with a wind-sway
// vertex displacement keyed on world position; returns the shared `uTime`
// uniform directly so per-frame updates never race lazy compile.
export function createGrassMaterial(
  tint: string,
  fog: FogUniforms,
  transition: ScatterTransitionUniforms = createScatterTransitionUniforms(),
): GrassMaterialResult {
  const uTime = uniform(renderNowMs() / 1000);
  const uSink = uniform(0.03);
  const swayPh = positionLocal.x.mul(2.31).add(positionLocal.z.mul(1.73));
  const swayW = smoothstep(0.05, 0.25, positionGeometry.y)
    .mul(transition.presence)
    .mul(transition.presence);
  const swayX = sin(uTime.mul(1.9).add(swayPh)).mul(0.07).mul(swayW);
  const swayZ = cos(uTime.mul(1.35).add(swayPh.mul(1.7)))
    .mul(0.05)
    .mul(swayW);

  const mat = new ScatterStandardNodeMaterial({
    // White base: the per-instance color carries the terrain-matched
    // tint and the vertex color carries the root→tip gradient.
    color: '#ffffff',
    vertexColors: true,
    roughness: 1,
    side: THREE.DoubleSide,
    // Slight self-illumination keeps the backlit side of thin blades
    // from reading as black spikes against the bright terrain.
    emissive: tint,
    emissiveIntensity: GRASS_EMISSIVE_INTENSITY,
    preInstancePositionNode: makeShrinkSinkPrePosition(transition.presence, uSink),
    positionNode: positionLocal.add(vec3(swayX, 0, swayZ)),
    emissiveNode: materialEmissive.mul(transition.presence),
    preFogOutput: (lit) => vec4(applyScatterInfo2d(lit.rgb, transition.info2d), lit.a),
    cacheKeyTag: 'scatter-grass',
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
  crystalShader?: boolean;
  castShadow?: boolean;
}

// Solid prop materials (stone/flower/ore/shrub) as owned objects; callers
// dispose the map's values.
export function createPropMaterials(
  palette: PropPalette,
  fog: FogUniforms,
  transition: ScatterTransitionUniforms = createScatterTransitionUniforms(),
): Record<'stone' | 'flower' | 'ore' | 'shrub', FtdStandardNodeMaterial> {
  const mk = (spec: PropMatSpec): FtdStandardNodeMaterial => {
    const isCrystal = spec.crystalShader === true;
    const ftdCrystal = isCrystal
      ? smoothstep(
          0.03,
          0.09,
          diffuseColor.r
            .sub(diffuseColor.b)
            .div(max(diffuseColor.r.add(diffuseColor.g).add(diffuseColor.b), 1e-3)),
        )
      : null;

    const preFogOutput = (lit: Node<'vec4'>): Node<'vec4'> => {
      if (ftdCrystal === null) {
        return vec4(applyScatterInfo2d(lit.rgb, transition.info2d), lit.a);
      }
      const oreN = normalize(normalWorldGeometry);
      const oreV = normalize(cameraPosition.sub(positionWorld));
      const oreL = normalize(vec3(-0.55, 0.6, -0.42));
      const oreH = normalize(oreL.add(oreV));
      const facetLit = clamp(dot(oreN, oreL).mul(0.5).add(0.5), 0, 1);
      const invInfo = float(1).sub(transition.info2d);
      const facetMul = mix(1, float(0.78).add(facetLit.mul(0.44)), ftdCrystal.mul(invInfo));
      const oreSpec = pow(max(dot(oreN, oreH), 1e-5), 26);
      const oreFres = pow(max(float(1).sub(clamp(dot(oreN, oreV), 0, 1)), 1e-5), 2.5);
      const boost = oreSpec
        .mul(vec3(1, 0.97, 0.88))
        .mul(0.56)
        .add(oreFres.mul(vec3(1, 0.86, 0.52)).mul(0.32))
        .mul(ftdCrystal)
        .mul(transition.presence)
        .mul(invInfo);
      const shaded = lit.rgb.mul(facetMul).add(boost);
      return vec4(applyScatterInfo2d(shaded, transition.info2d), lit.a);
    };

    const uSink = uniform(spec.sink);
    const mat = new ScatterStandardNodeMaterial({
      roughness: spec.roughness,
      metalness: spec.metalness ?? 0,
      vertexColors: spec.vertexColors === true,
      preInstancePositionNode: makeShrinkSinkPrePosition(transition.presence, uSink),
      castShadowPositionNode:
        spec.castShadow === true ? makeShrinkSinkShadowPosition(transition.presence, uSink) : null,
      roughnessNode: ftdCrystal !== null ? mix(0.9, 0.15, ftdCrystal) : null,
      metalnessNode: ftdCrystal !== null ? mix(0.02, 0.14, ftdCrystal) : null,
      emissiveNode:
        ftdCrystal !== null
          ? materialEmissive
              .mul(transition.presence)
              .mul(ftdCrystal)
              .mul(smoothstep(0.2, 0.65, diffuseColor.r))
          : spec.emissive !== undefined
            ? materialEmissive.mul(transition.presence)
            : null,
      preFogOutput,
      cacheKeyTag: isCrystal ? 'scatter-ore-crystal' : 'scatter-basic',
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
    flower: mk({ roughness: 0.8, sink: 0.04 }),
    ore: mk({
      color: '#ffffff',
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.14,
      emissive: '#945c18',
      emissiveIntensity: 0.2,
      sink: 0.14,
      crystalShader: true,
      castShadow: true,
    }),
    shrub: mk({ color: palette.shrub, roughness: 0.92, sink: 0.14 }),
  };
}
