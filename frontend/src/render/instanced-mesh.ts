// Shared InstancedMesh GPU upload & attribute helpers: centralizes
// count/visibility toggling, bounded addUpdateRange uploads (preventing
// full-capacity uploads like 65k-instance 4 MB buffers), StaticDrawUsage
// instanced attribute management (WebGPURenderer r187), and optional
// bounding-sphere recomputation. Must never import features/*.
import * as THREE from 'three';
import { AttributeWriter, commitAttribute } from './attribute-writer';

export interface CommitInstancedMeshOptions {
  /** Upload instanceColor when allocated (default: true). */
  color?: boolean;
  /** Recompute mesh bounding sphere after matrix updates (default: false). */
  computeBoundingSphere?: boolean;
}

export interface EnsureInstancedAttrOptions {
  /** Components per instance (default: 1). */
  itemSize?: number;
  /** Initial scalar fill value for newly allocated buffers (default: 0). */
  fill?: number;
  /** Buffer usage hint (default: THREE.StaticDrawUsage for WebGPU r187). */
  usage?: THREE.Usage;
}

export { commitAttribute as commitInstancedAttr };

function setInstanceCount(mesh: THREE.InstancedMesh, count: number): number {
  const n = Math.max(0, Math.min(count, mesh.instanceMatrix.count));
  mesh.count = n;
  mesh.visible = n > 0;
  return n;
}

// Bind once when a mesh is mounted or resized. Each stream commits independently.
export function createInstanceBatch(mesh: THREE.InstancedMesh, ...attributes: AttributeWriter[]) {
  const matrix = new AttributeWriter(mesh.instanceMatrix);
  return {
    mesh,
    matrix,
    commit(count: number) {
      const n = setInstanceCount(mesh, count);
      matrix.commit(n);
      for (const attribute of attributes) attribute.commit(n);
    },
  };
}

/**
 * Updates `mesh.count` and `mesh.visible`, and uploads only the active
 * `[0, count)` slice of `instanceMatrix` (and `instanceColor` when present).
 * When `count === 0`, hides the mesh without bumping buffer versions.
 */
export function commitInstancedMesh(
  mesh: THREE.InstancedMesh,
  count: number,
  options?: CommitInstancedMeshOptions,
): void {
  const n = setInstanceCount(mesh, count);
  if (n <= 0) return;
  commitAttribute(mesh.instanceMatrix, n);
  if ((options?.color ?? true) && mesh.instanceColor !== null) {
    commitAttribute(mesh.instanceColor, n);
  }
  if (options?.computeBoundingSphere === true) {
    mesh.computeBoundingSphere();
  }
}

/**
 * Pre-allocates `mesh.instanceColor` (`StaticDrawUsage`, white fill) at mount
 * before WebGPURenderer prewarms or renders the mesh; lazily calling
 * `setColorAt()` on a later frame after compiling with `instanceColor === null`
 * mismatches `RenderObject.getCacheKey()` (`hasInstanceColor`) in r187.
 */
export function ensureInstanceColor(
  mesh: Pick<THREE.InstancedMesh, 'instanceColor' | 'instanceMatrix'>,
  capacity?: number,
): THREE.InstancedBufferAttribute {
  if (mesh.instanceColor !== null) {
    return mesh.instanceColor;
  }
  const count = Math.max(1, capacity ?? mesh.instanceMatrix.count);
  const colors = new Float32Array(count * 3);
  colors.fill(1);
  const attr = new THREE.InstancedBufferAttribute(colors, 3);
  attr.setUsage(THREE.StaticDrawUsage);
  mesh.instanceColor = attr;
  return attr;
}

/**
 * Ensures an InstancedBufferAttribute named `name` with `capacity` instances
 * is attached to `mesh.geometry`, using `StaticDrawUsage` by default so
 * WebGPURenderer r187 only uploads on explicit `needsUpdate` version bumps.
 */
export function ensureInstancedAttr(
  mesh: THREE.InstancedMesh,
  name: string,
  capacity: number,
  attrRef?: { current: THREE.InstancedBufferAttribute | null },
  options?: EnsureInstancedAttrOptions,
): THREE.InstancedBufferAttribute {
  const itemSize = options?.itemSize ?? 1;
  const fill = options?.fill ?? 0;
  const usage = options?.usage ?? THREE.StaticDrawUsage;
  const existingOnGeo = mesh.geometry.getAttribute(name);
  let attr =
    attrRef !== undefined
      ? attrRef.current
      : existingOnGeo instanceof THREE.InstancedBufferAttribute
        ? existingOnGeo
        : null;

  if (attr === null || attr.count !== capacity || attr.itemSize !== itemSize) {
    // Release ONLY the replaced instanced attribute's GPU VBO via
    // BufferAttribute.dispose() — never mesh.geometry.dispose(), which destroys
    // static position/normal/index VBOs on shared long-lived geometries.
    if (existingOnGeo instanceof THREE.InstancedBufferAttribute) {
      existingOnGeo.dispose();
    }
    if (attr !== null && attr !== existingOnGeo) {
      attr.dispose();
    }
    const data = new Float32Array(capacity * itemSize);
    if (fill !== 0) {
      data.fill(fill);
    }
    attr = new THREE.InstancedBufferAttribute(data, itemSize);
    attr.setUsage(usage);
    mesh.geometry.setAttribute(name, attr);
    if (attrRef !== undefined) {
      attrRef.current = attr;
    }
  } else if (existingOnGeo !== attr) {
    mesh.geometry.setAttribute(name, attr);
  }
  return attr;
}
