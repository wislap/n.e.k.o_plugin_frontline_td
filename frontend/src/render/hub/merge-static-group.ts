// Static mesh batching utility shared by procedural bridge shell & furniture
// assemblies to collapse repeated geometry sharing material/shadow/renderOrder.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export function mergeStaticGroupMeshes(
  root: THREE.Object3D,
  disposables: { dispose(): void }[],
  exclude?: ReadonlySet<THREE.Object3D>,
): void {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const relMatrix = new THREE.Matrix4();
  interface MergeBucket {
    readonly material: THREE.Material;
    readonly castShadow: boolean;
    readonly receiveShadow: boolean;
    readonly renderOrder: number;
    readonly meshes: THREE.Mesh[];
  }
  const buckets = new Map<string, MergeBucket>();
  const candidates: THREE.Mesh[] = [];
  root.traverse((obj) => {
    if (!('isMesh' in obj) || (obj as { isMesh?: unknown }).isMesh !== true) return;
    const mesh = obj as THREE.Mesh;
    if (exclude?.has(mesh) || Array.isArray(mesh.material)) return;
    candidates.push(mesh);
  });
  for (const mesh of candidates) {
    const mat = mesh.material as THREE.Material;
    const key = `${mat.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}|${mesh.renderOrder}`;
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        material: mat,
        castShadow: mesh.castShadow,
        receiveShadow: mesh.receiveShadow,
        renderOrder: mesh.renderOrder,
        meshes: [],
      };
      buckets.set(key, bucket);
    }
    bucket.meshes.push(mesh);
  }
  for (const bucket of buckets.values()) {
    if (bucket.meshes.length < 2) continue;
    let hasIndexed = false;
    let hasNonIndexed = false;
    let commonAttrs: string[] | null = null;
    for (const m of bucket.meshes) {
      if (m.geometry.index !== null) hasIndexed = true;
      else hasNonIndexed = true;
      const keys = Object.keys(m.geometry.attributes);
      commonAttrs = commonAttrs === null ? keys : commonAttrs.filter((k) => keys.includes(k));
    }
    const mustDeindex = hasIndexed && hasNonIndexed;
    const keepAttrs = new Set(commonAttrs ?? ['position']);
    const baked: THREE.BufferGeometry[] = [];
    for (const m of bucket.meshes) {
      const src = m.geometry;
      const g = mustDeindex && src.index !== null ? src.toNonIndexed() : src.clone();
      for (const attrName of Object.keys(g.attributes)) {
        if (!keepAttrs.has(attrName)) g.deleteAttribute(attrName);
      }
      relMatrix.multiplyMatrices(invRoot, m.matrixWorld);
      g.applyMatrix4(relMatrix);
      baked.push(g);
    }
    const merged = mergeGeometries(baked, false) as THREE.BufferGeometry | null;
    for (const g of baked) g.dispose();
    if (merged === null) continue;
    merged.computeBoundingSphere();
    for (const m of bucket.meshes) m.removeFromParent();
    const mergedMesh = new THREE.Mesh(merged, bucket.material);
    mergedMesh.castShadow = bucket.castShadow;
    mergedMesh.receiveShadow = bucket.receiveShadow;
    mergedMesh.renderOrder = bucket.renderOrder;
    disposables.push(merged);
    root.add(mergedMesh);
  }
}
