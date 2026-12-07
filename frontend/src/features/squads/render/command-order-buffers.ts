// Dynamic indexed mesh buffers for CommandOrderLayer (render perf): keeps a
// single GPU BufferGeometry + StaticDrawUsage attributes per layer mesh (in
// WebGPURenderer r187 DynamicDrawUsage unconditionally re-uploads every frame,
// bypassing dirty-gates) and writes vertices/indices in place with exact
// updateRanges and setDrawRange, doubling capacity only when exceeded.
import * as THREE from 'three';
import { terrainY } from '../../../client/world';
import { OVERLAY_Y } from '../../../render/overlay-elevation';
import type { CommandHoloFillMesh, CommandRibbonPolyline } from './command-order-route';

const DEFAULT_BOUNDING_CENTER = new THREE.Vector3(128, 0, 128);
const DEFAULT_BOUNDING_RADIUS = 1024;
const INITIAL_VERT_CAP = 256;
const INITIAL_IDX_CAP = 768;
const ownedGeometries = new WeakSet<THREE.BufferGeometry>();

function registerOwnedGeometry(geo: THREE.BufferGeometry): void {
  ownedGeometries.add(geo);
}

function swapMeshGeometry(mesh: THREE.Mesh, next: THREE.BufferGeometry): void {
  if (mesh.geometry !== next) {
    // Only dispose R3F's initial empty geometry; previously owned geometries
    // are disposed once inside ensure*Capacity when replaced.
    if (!ownedGeometries.has(mesh.geometry)) {
      mesh.geometry.dispose();
    }
    mesh.geometry = next;
  }
}

function setManagedAttr(
  geo: THREE.BufferGeometry,
  name: string,
  array: Float32Array,
  itemSize: number,
): void {
  const attr = new THREE.BufferAttribute(array, itemSize);
  attr.setUsage(THREE.StaticDrawUsage);
  geo.setAttribute(name, attr);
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

function initStaticBounds(geo: THREE.BufferGeometry): void {
  registerOwnedGeometry(geo);
  geo.setDrawRange(0, 0);
  geo.boundingSphere = new THREE.Sphere(DEFAULT_BOUNDING_CENTER.clone(), DEFAULT_BOUNDING_RADIUS);
}

export interface RibbonMeshBuffer {
  geometry: THREE.BufferGeometry;
  pos: Float32Array;
  uv: Float32Array;
  col: Float32Array;
  style: Float32Array;
  idx: Uint32Array;
  vertCap: number;
  idxCap: number;
}

function installRibbonAttributes(buf: RibbonMeshBuffer): void {
  setManagedAttr(buf.geometry, 'position', buf.pos, 3);
  setManagedAttr(buf.geometry, 'aUv', buf.uv, 2);
  setManagedAttr(buf.geometry, 'aColor', buf.col, 3);
  setManagedAttr(buf.geometry, 'aStyle', buf.style, 3);
  const idxAttr = new THREE.BufferAttribute(buf.idx, 1);
  idxAttr.setUsage(THREE.StaticDrawUsage);
  buf.geometry.setIndex(idxAttr);
  initStaticBounds(buf.geometry);
}

export function createRibbonMeshBuffer(
  vertCap = INITIAL_VERT_CAP,
  idxCap = INITIAL_IDX_CAP,
): RibbonMeshBuffer {
  const buf: RibbonMeshBuffer = {
    geometry: new THREE.BufferGeometry(),
    pos: new Float32Array(vertCap * 3),
    uv: new Float32Array(vertCap * 2),
    col: new Float32Array(vertCap * 3),
    style: new Float32Array(vertCap * 3),
    idx: new Uint32Array(idxCap),
    vertCap,
    idxCap,
  };
  installRibbonAttributes(buf);
  return buf;
}

function ensureRibbonCapacity(buf: RibbonMeshBuffer, vertNeed: number, idxNeed: number): void {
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
  buf.geometry = new THREE.BufferGeometry();
  buf.pos = new Float32Array(vertCap * 3);
  buf.uv = new Float32Array(vertCap * 2);
  buf.col = new Float32Array(vertCap * 3);
  buf.style = new Float32Array(vertCap * 3);
  buf.idx = new Uint32Array(idxCap);
  buf.vertCap = vertCap;
  buf.idxCap = idxCap;
  installRibbonAttributes(buf);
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
  ensureRibbonCapacity(buf, vertTotal, idxTotal);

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

  buf.geometry.setDrawRange(0, idxTotal);
  markAttrRange(buf.geometry.getAttribute('position'), vertTotal * 3);
  markAttrRange(buf.geometry.getAttribute('aUv'), vertTotal * 2);
  markAttrRange(buf.geometry.getAttribute('aColor'), vertTotal * 3);
  markAttrRange(buf.geometry.getAttribute('aStyle'), vertTotal * 3);
  markAttrRange(buf.geometry.getIndex(), idxTotal);
  return idxTotal;
}

export interface HoloMeshBuffer {
  geometry: THREE.BufferGeometry;
  pos: Float32Array;
  local: Float32Array;
  edge: Float32Array;
  col: Float32Array;
  op: Float32Array;
  mode: Float32Array;
  idx: Uint32Array;
  vertCap: number;
  idxCap: number;
}

function installHoloAttributes(buf: HoloMeshBuffer): void {
  setManagedAttr(buf.geometry, 'position', buf.pos, 3);
  setManagedAttr(buf.geometry, 'aLocal', buf.local, 2);
  setManagedAttr(buf.geometry, 'aEdge', buf.edge, 1);
  setManagedAttr(buf.geometry, 'aColor', buf.col, 3);
  setManagedAttr(buf.geometry, 'aOpacity', buf.op, 1);
  setManagedAttr(buf.geometry, 'aMode', buf.mode, 1);
  const idxAttr = new THREE.BufferAttribute(buf.idx, 1);
  idxAttr.setUsage(THREE.StaticDrawUsage);
  buf.geometry.setIndex(idxAttr);
  initStaticBounds(buf.geometry);
}

export function createHoloMeshBuffer(
  vertCap = INITIAL_VERT_CAP,
  idxCap = INITIAL_IDX_CAP,
): HoloMeshBuffer {
  const buf: HoloMeshBuffer = {
    geometry: new THREE.BufferGeometry(),
    pos: new Float32Array(vertCap * 3),
    local: new Float32Array(vertCap * 2),
    edge: new Float32Array(vertCap),
    col: new Float32Array(vertCap * 3),
    op: new Float32Array(vertCap),
    mode: new Float32Array(vertCap),
    idx: new Uint32Array(idxCap),
    vertCap,
    idxCap,
  };
  installHoloAttributes(buf);
  return buf;
}

function ensureHoloCapacity(buf: HoloMeshBuffer, vertNeed: number, idxNeed: number): void {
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
  buf.geometry = new THREE.BufferGeometry();
  buf.pos = new Float32Array(vertCap * 3);
  buf.local = new Float32Array(vertCap * 2);
  buf.edge = new Float32Array(vertCap);
  buf.col = new Float32Array(vertCap * 3);
  buf.op = new Float32Array(vertCap);
  buf.mode = new Float32Array(vertCap);
  buf.idx = new Uint32Array(idxCap);
  buf.vertCap = vertCap;
  buf.idxCap = idxCap;
  installHoloAttributes(buf);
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
  ensureHoloCapacity(buf, vertTotal, idxTotal);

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

  buf.geometry.setDrawRange(0, idxTotal);
  markAttrRange(buf.geometry.getAttribute('position'), vertTotal * 3);
  markAttrRange(buf.geometry.getAttribute('aLocal'), vertTotal * 2);
  markAttrRange(buf.geometry.getAttribute('aEdge'), vertTotal);
  markAttrRange(buf.geometry.getAttribute('aColor'), vertTotal * 3);
  markAttrRange(buf.geometry.getAttribute('aOpacity'), vertTotal);
  markAttrRange(buf.geometry.getAttribute('aMode'), vertTotal);
  markAttrRange(buf.geometry.getIndex(), idxTotal);
  return idxTotal;
}
