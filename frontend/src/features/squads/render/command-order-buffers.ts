// Dynamic indexed mesh buffers for CommandOrderLayer (render perf): keeps a
// single GPU BufferGeometry + StaticDrawUsage attributes per layer mesh (in
// WebGPURenderer r187 DynamicDrawUsage unconditionally re-uploads every frame,
// bypassing dirty-gates) and writes vertices/indices in place with exact
// updateRanges and setDrawRange, doubling capacity only when exceeded.
import * as THREE from 'three';
import { terrainY } from '../../../client/world';
import { OVERLAY_Y } from '../../../render/overlay-elevation';
import type { CommandHoloFillMesh, CommandRibbonPolyline } from './command-order-types';

const DEFAULT_BOUNDING_CENTER = new THREE.Vector3(128, 0, 128);
const DEFAULT_BOUNDING_RADIUS = 1024;
const INITIAL_VERT_CAP = 256;
const INITIAL_IDX_CAP = 768;
const ownedGeometries = new WeakSet<THREE.BufferGeometry>();

interface AttrSpec<K extends string> {
  readonly key: K;
  readonly attrName: string;
  readonly itemSize: number;
}

interface IndexedMeshBufferBase {
  geometry: THREE.BufferGeometry;
  idx: Uint32Array;
  vertCap: number;
  idxCap: number;
}

type FloatAttrs<K extends string> = Record<K, Float32Array>;
type IndexedMeshBuffer<K extends string> = IndexedMeshBufferBase & FloatAttrs<K>;

function swapMeshGeometry(mesh: THREE.Mesh, next: THREE.BufferGeometry): void {
  if (mesh.geometry !== next) {
    // Only dispose R3F's initial empty geometry; previously owned geometries
    // are disposed once inside ensureCapacity when replaced.
    if (!ownedGeometries.has(mesh.geometry)) {
      mesh.geometry.dispose();
    }
    mesh.geometry = next;
  }
}

function markAttrRange(
  attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null,
  count: number,
): void {
  if (attr instanceof THREE.BufferAttribute) {
    attr.clearUpdateRanges();
    attr.addUpdateRange(0, count);
    attr.needsUpdate = true;
  }
}

function allocateIndexedBuffer<K extends string>(
  buf: IndexedMeshBuffer<K>,
  specs: readonly AttrSpec<K>[],
  vertCap: number,
  idxCap: number,
): void {
  const geo = new THREE.BufferGeometry();
  const rec = buf as Record<K, Float32Array>;
  for (const s of specs) {
    const arr = new Float32Array(vertCap * s.itemSize);
    rec[s.key] = arr;
    const attr = new THREE.BufferAttribute(arr, s.itemSize);
    attr.setUsage(THREE.StaticDrawUsage);
    geo.setAttribute(s.attrName, attr);
  }
  const idx = new Uint32Array(idxCap);
  const idxAttr = new THREE.BufferAttribute(idx, 1);
  idxAttr.setUsage(THREE.StaticDrawUsage);
  geo.setIndex(idxAttr);
  ownedGeometries.add(geo);
  geo.setDrawRange(0, 0);
  geo.boundingSphere = new THREE.Sphere(DEFAULT_BOUNDING_CENTER.clone(), DEFAULT_BOUNDING_RADIUS);
  buf.geometry = geo;
  buf.idx = idx;
  buf.vertCap = vertCap;
  buf.idxCap = idxCap;
}

function createIndexedBuffer<K extends string>(
  specs: readonly AttrSpec<K>[],
  vertCap: number,
  idxCap: number,
): IndexedMeshBuffer<K> {
  const buf = {} as IndexedMeshBuffer<K>;
  allocateIndexedBuffer(buf, specs, vertCap, idxCap);
  return buf;
}

function ensureIndexedCapacity<K extends string>(
  buf: IndexedMeshBuffer<K>,
  specs: readonly AttrSpec<K>[],
  vertNeed: number,
  idxNeed: number,
): void {
  if (vertNeed <= buf.vertCap && idxNeed <= buf.idxCap) {
    return;
  }
  let vertCap = buf.vertCap;
  while (vertCap < vertNeed) {
    vertCap *= 2;
  }
  let idxCap = buf.idxCap;
  while (idxCap < idxNeed) {
    idxCap *= 2;
  }
  buf.geometry.dispose();
  allocateIndexedBuffer(buf, specs, vertCap, idxCap);
}

function commitIndexedUpload<K extends string>(
  buf: IndexedMeshBuffer<K>,
  specs: readonly AttrSpec<K>[],
  vertTotal: number,
  idxTotal: number,
): void {
  buf.geometry.setDrawRange(0, idxTotal);
  for (const s of specs) {
    markAttrRange(buf.geometry.getAttribute(s.attrName), vertTotal * s.itemSize);
  }
  markAttrRange(buf.geometry.getIndex(), idxTotal);
}

const RIBBON_SPECS = [
  { key: 'pos', attrName: 'position', itemSize: 3 },
  { key: 'uv', attrName: 'aUv', itemSize: 2 },
  { key: 'col', attrName: 'aColor', itemSize: 3 },
  { key: 'style', attrName: 'aStyle', itemSize: 3 },
] as const satisfies readonly AttrSpec<'pos' | 'uv' | 'col' | 'style'>[];

export type RibbonMeshBuffer = IndexedMeshBuffer<'pos' | 'uv' | 'col' | 'style'>;

export function createRibbonMeshBuffer(
  vertCap = INITIAL_VERT_CAP,
  idxCap = INITIAL_IDX_CAP,
): RibbonMeshBuffer {
  return createIndexedBuffer(RIBBON_SPECS, vertCap, idxCap);
}

export function bindRibbonMeshBuffer(mesh: THREE.Mesh, buf: RibbonMeshBuffer): void {
  swapMeshGeometry(mesh, buf.geometry);
}

export function writeRibbonMeshBuffer(
  buf: RibbonMeshBuffer,
  ribbons: readonly CommandRibbonPolyline[],
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  mapWidth: number,
  mapHeight: number,
  tempColor: THREE.Color,
): number {
  let vertTotal = 0;
  let idxTotal = 0;
  for (const r of ribbons) {
    if (r.points.length >= 2) {
      vertTotal += r.points.length * 2;
      idxTotal += (r.points.length - 1) * 6;
    }
  }
  if (vertTotal === 0 || idxTotal === 0) {
    buf.geometry.setDrawRange(0, 0);
    return 0;
  }
  ensureIndexedCapacity(buf, RIBBON_SPECS, vertTotal, idxTotal);

  const { pos, uv, col, style, idx } = buf;
  let vCursor = 0;
  let iCursor = 0;
  for (const r of ribbons) {
    if (r.points.length < 2) {
      continue;
    }
    tempColor.set(r.color);
    const cr = tempColor.r;
    const cg = tempColor.g;
    const cb = tempColor.b;
    const baseVert = vCursor;

    for (let k = 0; k < r.points.length; k++) {
      const p = r.points[k];
      if (p === undefined) {
        continue;
      }
      const nx = -p.ty;
      const ny = p.tx;
      const lx = p.x - nx * r.halfWidth;
      const lz = p.y - ny * r.halfWidth;
      const rx = p.x + nx * r.halfWidth;
      const rz = p.y + ny * r.halfWidth;
      const ly = terrainY(heights, mapWidth, mapHeight, lx, lz, ramps) + OVERLAY_Y.commandRibbon;
      const ry = terrainY(heights, mapWidth, mapHeight, rx, rz, ramps) + OVERLAY_Y.commandRibbon;

      const v0 = vCursor;
      const v1 = vCursor + 1;
      pos[v0 * 3] = lx;
      pos[v0 * 3 + 1] = ly;
      pos[v0 * 3 + 2] = lz;
      pos[v1 * 3] = rx;
      pos[v1 * 3 + 1] = ry;
      pos[v1 * 3 + 2] = rz;

      uv[v0 * 2] = p.arc;
      uv[v0 * 2 + 1] = -1;
      uv[v1 * 2] = p.arc;
      uv[v1 * 2 + 1] = 1;

      col[v0 * 3] = cr;
      col[v0 * 3 + 1] = cg;
      col[v0 * 3 + 2] = cb;
      col[v1 * 3] = cr;
      col[v1 * 3 + 1] = cg;
      col[v1 * 3 + 2] = cb;

      style[v0 * 3] = r.opacity;
      style[v0 * 3 + 1] = r.flowSpeed;
      style[v0 * 3 + 2] = r.dashMode;
      style[v1 * 3] = r.opacity;
      style[v1 * 3 + 1] = r.flowSpeed;
      style[v1 * 3 + 2] = r.dashMode;

      if (k > 0) {
        const p0 = baseVert + (k - 1) * 2;
        const p1 = p0 + 1;
        idx[iCursor++] = p0;
        idx[iCursor++] = p1;
        idx[iCursor++] = v0;
        idx[iCursor++] = p1;
        idx[iCursor++] = v1;
        idx[iCursor++] = v0;
      }
      vCursor += 2;
    }
  }

  commitIndexedUpload(buf, RIBBON_SPECS, vertTotal, idxTotal);
  return idxTotal;
}

const HOLO_SPECS = [
  { key: 'pos', attrName: 'position', itemSize: 3 },
  { key: 'local', attrName: 'aLocal', itemSize: 2 },
  { key: 'edge', attrName: 'aEdge', itemSize: 1 },
  { key: 'col', attrName: 'aColor', itemSize: 3 },
  { key: 'op', attrName: 'aOpacity', itemSize: 1 },
  { key: 'mode', attrName: 'aMode', itemSize: 1 },
] as const satisfies readonly AttrSpec<'pos' | 'local' | 'edge' | 'col' | 'op' | 'mode'>[];

export type HoloMeshBuffer = IndexedMeshBuffer<'pos' | 'local' | 'edge' | 'col' | 'op' | 'mode'>;

export function createHoloMeshBuffer(
  vertCap = INITIAL_VERT_CAP,
  idxCap = INITIAL_IDX_CAP,
): HoloMeshBuffer {
  return createIndexedBuffer(HOLO_SPECS, vertCap, idxCap);
}

export function bindHoloMeshBuffer(mesh: THREE.Mesh, buf: HoloMeshBuffer): void {
  swapMeshGeometry(mesh, buf.geometry);
}

export function writeHoloMeshBuffer(
  buf: HoloMeshBuffer,
  fills: readonly CommandHoloFillMesh[],
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  mapWidth: number,
  mapHeight: number,
  tempColor: THREE.Color,
): number {
  let vertTotal = 0;
  let idxTotal = 0;
  for (const f of fills) {
    vertTotal += f.verts.length;
    idxTotal += f.indices.length;
  }
  if (vertTotal === 0 || idxTotal === 0) {
    buf.geometry.setDrawRange(0, 0);
    return 0;
  }
  ensureIndexedCapacity(buf, HOLO_SPECS, vertTotal, idxTotal);

  const { pos, local, edge, col, op, mode, idx } = buf;
  let vCursor = 0;
  let iCursor = 0;
  for (const f of fills) {
    tempColor.set(f.color);
    const cr = tempColor.r;
    const cg = tempColor.g;
    const cb = tempColor.b;
    const baseVert = vCursor;
    for (const v of f.verts) {
      const y = terrainY(heights, mapWidth, mapHeight, v.x, v.y, ramps) + OVERLAY_Y.commandSwath;
      pos[vCursor * 3] = v.x;
      pos[vCursor * 3 + 1] = y;
      pos[vCursor * 3 + 2] = v.y;
      local[vCursor * 2] = v.localX;
      local[vCursor * 2 + 1] = v.localY;
      edge[vCursor] = v.edge;
      col[vCursor * 3] = cr;
      col[vCursor * 3 + 1] = cg;
      col[vCursor * 3 + 2] = cb;
      op[vCursor] = f.opacity;
      mode[vCursor] = f.mode;
      vCursor += 1;
    }
    for (const ii of f.indices) {
      idx[iCursor++] = baseVert + ii;
    }
  }

  commitIndexedUpload(buf, HOLO_SPECS, vertTotal, idxTotal);
  return idxTotal;
}
