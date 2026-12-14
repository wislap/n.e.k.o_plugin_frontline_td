// Dynamic indexed mesh buffers for CommandOrderLayer (render perf): keeps a
// single GPU BufferGeometry + StaticDrawUsage attributes per layer mesh (in
// WebGPURenderer r187 DynamicDrawUsage unconditionally re-uploads every frame,
// bypassing dirty-gates) and writes vertices/indices in place with exact
// updateRanges and setDrawRange, doubling capacity only when exceeded.
import * as THREE from 'three';
import { terrainY } from '../../../client/world';
import { AttributeWriter } from '../../../render/attribute-writer';
import {
  createInstanceBatch,
  ensureInstanceColor,
  ensureInstancedAttr,
} from '../../../render/instanced-mesh';
import { InstanceWriter } from '../../../render/instance-writer';
import { OVERLAY_Y } from '../../../render/overlay-elevation';
import type { CommandHoloFillMesh, CommandPipMarker, CommandRibbonPolyline } from '../rules/index';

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
  idx: AttributeWriter;
  vertCap: number;
  idxCap: number;
}

type IndexedMeshBuffer<K extends string> = IndexedMeshBufferBase & Record<K, AttributeWriter>;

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

function allocateIndexedBuffer<K extends string>(
  buf: IndexedMeshBuffer<K>,
  specs: readonly AttrSpec<K>[],
  vertCap: number,
  idxCap: number,
): void {
  const geo = new THREE.BufferGeometry();
  const writers: Record<K, AttributeWriter> = buf;
  for (const s of specs) {
    const arr = new Float32Array(vertCap * s.itemSize);
    const attr = new THREE.BufferAttribute(arr, s.itemSize);
    attr.setUsage(THREE.StaticDrawUsage);
    geo.setAttribute(s.attrName, attr);
    writers[s.key] = new AttributeWriter(attr);
  }
  const idx = new Uint32Array(idxCap);
  const idxAttr = new THREE.BufferAttribute(idx, 1);
  idxAttr.setUsage(THREE.StaticDrawUsage);
  geo.setIndex(idxAttr);
  ownedGeometries.add(geo);
  geo.setDrawRange(0, 0);
  geo.boundingSphere = new THREE.Sphere(DEFAULT_BOUNDING_CENTER.clone(), DEFAULT_BOUNDING_RADIUS);
  buf.geometry = geo;
  buf.idx = new AttributeWriter(idxAttr);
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
    buf[s.key].commit(vertTotal);
  }
  buf.idx.commit(idxTotal);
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
    commitIndexedUpload(buf, RIBBON_SPECS, 0, 0);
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
      pos.setXYZ(v0, lx, ly, lz);
      pos.setXYZ(v1, rx, ry, rz);
      uv.setXY(v0, p.arc, -1);
      uv.setXY(v1, p.arc, 1);
      col.setXYZ(v0, cr, cg, cb);
      col.setXYZ(v1, cr, cg, cb);
      style.setXYZ(v0, r.opacity, r.flowSpeed, r.dashMode);
      style.setXYZ(v1, r.opacity, r.flowSpeed, r.dashMode);

      if (k > 0) {
        const p0 = baseVert + (k - 1) * 2;
        const p1 = p0 + 1;
        idx.setX(iCursor++, p0);
        idx.setX(iCursor++, p1);
        idx.setX(iCursor++, v0);
        idx.setX(iCursor++, p1);
        idx.setX(iCursor++, v1);
        idx.setX(iCursor++, v0);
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
    commitIndexedUpload(buf, HOLO_SPECS, 0, 0);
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
      pos.setXYZ(vCursor, v.x, y, v.y);
      local.setXY(vCursor, v.localX, v.localY);
      edge.setX(vCursor, v.edge);
      col.setXYZ(vCursor, cr, cg, cb);
      op.setX(vCursor, f.opacity);
      mode.setX(vCursor, f.mode);
      vCursor += 1;
    }
    for (const ii of f.indices) {
      idx.setX(iCursor++, baseVert + ii);
    }
  }

  commitIndexedUpload(buf, HOLO_SPECS, vertTotal, idxTotal);
  return idxTotal;
}

export function createCommandPipBuffer(mesh: THREE.InstancedMesh) {
  const color = new AttributeWriter(ensureInstanceColor(mesh));
  const style = new AttributeWriter(
    ensureInstancedAttr(mesh, 'aStyle', mesh.instanceMatrix.count, undefined, { itemSize: 2 }),
  );
  const batch = createInstanceBatch(mesh, color, style);
  const writer = new InstanceWriter();
  const tint = new THREE.Color();
  let lastColor: string | undefined;
  let previous:
    | {
        pips: readonly CommandPipMarker[];
        heights: ArrayLike<number>;
        ramps: ArrayLike<number>;
        mapWidth: number;
        mapHeight: number;
      }
    | undefined;

  return function writePips(
    pips: readonly CommandPipMarker[],
    heights: ArrayLike<number>,
    ramps: ArrayLike<number>,
    mapWidth: number,
    mapHeight: number,
  ): void {
    // The overlay emits fresh immutable markers. Avoid recomputing matrices
    // and testing all 16 components of each stationary destination marker.
    const sameTerrain =
      previous?.heights === heights &&
      previous.ramps === ramps &&
      previous.mapWidth === mapWidth &&
      previous.mapHeight === mapHeight;
    let i = 0;
    for (const pip of pips) {
      const prior = previous?.pips[i];
      if (!sameTerrain || prior?.x !== pip.x || prior.y !== pip.y || prior.radius !== pip.radius) {
        const y =
          terrainY(heights, mapWidth, mapHeight, pip.x, pip.y, ramps) + OVERLAY_Y.commandNode;
        writer.setFlat(batch.matrix, i, pip.x, y, pip.y, pip.radius * 2, pip.radius * 2);
      }
      if (prior?.color !== pip.color) {
        if (pip.color !== lastColor) {
          tint.set(pip.color);
          lastColor = pip.color;
        }
        color.setXYZ(i, tint.r, tint.g, tint.b);
      }
      if (prior?.opacity !== pip.opacity || prior.diamond !== pip.diamond) {
        style.setXY(i, pip.opacity, pip.diamond);
      }
      i++;
    }
    previous = { pips, heights, ramps, mapWidth, mapHeight };
    batch.commit(i);
  };
}
