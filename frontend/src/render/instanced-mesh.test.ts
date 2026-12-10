import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  commitInstancedAttr,
  commitInstancedMesh,
  ensureInstanceColor,
  ensureInstancedAttr,
} from './instanced-mesh';
import { OVERLAY_Y } from './overlay-elevation';

describe('instanced-mesh primitives', () => {
  it('hides mesh on count 0 without bumping buffer versions and uploads bounded slices on count > 0', () => {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshBasicMaterial();
    const mesh = new THREE.InstancedMesh(geo, mat, 16);
    mesh.setColorAt(0, new THREE.Color('#ffffff'));
    mesh.visible = true;
    const matVer0 = mesh.instanceMatrix.version;
    const colVer0 = mesh.instanceColor?.version ?? 0;

    commitInstancedMesh(mesh, 0);
    expect(mesh.count).toBe(0);
    expect(mesh.visible).toBe(false);
    expect(mesh.instanceMatrix.version).toBe(matVer0);
    expect(mesh.instanceColor?.version).toBe(colVer0);

    commitInstancedMesh(mesh, 5);
    expect(mesh.count).toBe(5);
    expect(mesh.visible).toBe(true);
    expect(mesh.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 80 }]);
    expect(mesh.instanceMatrix.version).toBe(matVer0 + 1);
    expect(mesh.instanceColor?.updateRanges).toEqual([{ start: 0, count: 15 }]);
    expect(mesh.instanceColor?.version).toBe(colVer0 + 1);

    const colVer1 = mesh.instanceColor?.version ?? 0;
    const spySphere = vi.spyOn(mesh, 'computeBoundingSphere');
    commitInstancedMesh(mesh, 20, { color: false, computeBoundingSphere: true });
    expect(mesh.count).toBe(16);
    expect(mesh.instanceMatrix.updateRanges).toEqual([{ start: 0, count: 256 }]);
    expect(mesh.instanceColor?.version).toBe(colVer1);
    expect(spySphere).toHaveBeenCalledTimes(1);

    geo.dispose();
    mat.dispose();
  });

  it('commits instanced attributes with bounded stride ranges and skips 0', () => {
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(20), 2);
    const v0 = attr.version;

    commitInstancedAttr(attr, 0);
    expect(attr.version).toBe(v0);

    commitInstancedAttr(attr, 4);
    expect(attr.updateRanges).toEqual([{ start: 0, count: 8 }]);
    expect(attr.version).toBe(v0 + 1);
  });

  it('ensures StaticDrawUsage instanced attributes and disposes only the resized attribute without disposing shared geometry', () => {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshBasicMaterial();
    const mesh = new THREE.InstancedMesh(geo, mat, 8);
    const ref = { current: null as THREE.InstancedBufferAttribute | null };

    const attr1 = ensureInstancedAttr(mesh, 'aDim', 8, ref, { fill: 1 });
    expect(attr1.usage).toBe(THREE.StaticDrawUsage);
    expect(attr1.count).toBe(8);
    expect(attr1.getX(7)).toBe(1);
    expect(mesh.geometry.getAttribute('aDim')).toBe(attr1);

    // Same capacity reuses the existing attribute without reallocating.
    const attr1Again = ensureInstancedAttr(mesh, 'aDim', 8, ref, { fill: 1 });
    expect(attr1Again).toBe(attr1);

    // Growing capacity disposes ONLY the old instanced attribute's VBO and preserves shared geometry VBOs.
    const geoDisposeSpy = vi.spyOn(geo, 'dispose');
    const attr1DisposeSpy = vi.spyOn(attr1, 'dispose');
    const attr2 = ensureInstancedAttr(mesh, 'aDim', 16, ref, { fill: 1 });
    expect(attr1DisposeSpy).toHaveBeenCalledTimes(1);
    expect(geoDisposeSpy).not.toHaveBeenCalled();
    expect(attr2).not.toBe(attr1);
    expect(attr2.count).toBe(16);
    expect(attr2.usage).toBe(THREE.StaticDrawUsage);
    expect(mesh.geometry.getAttribute('aDim')).toBe(attr2);

    geo.dispose();
    mat.dispose();
  });

  it('pre-allocates white StaticDrawUsage instanceColor idempotently for prewarm parity', () => {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshBasicMaterial();
    const mesh = new THREE.InstancedMesh(geo, mat, 6);
    expect(mesh.instanceColor).toBeNull();

    const col = ensureInstanceColor(mesh);
    expect(mesh.instanceColor).toBe(col);
    expect(col.count).toBe(6);
    expect(col.itemSize).toBe(3);
    expect(col.usage).toBe(THREE.StaticDrawUsage);
    expect([col.getX(5), col.getY(5), col.getZ(5)]).toEqual([1, 1, 1]);
    expect(ensureInstanceColor(mesh)).toBe(col);

    geo.dispose();
    mat.dispose();
  });
});

describe('OVERLAY_Y separation invariants', () => {
  const PAD_TOP = 0.08;
  const MIN_SEP = 0.015 - 1e-9;

  it('keeps capture, airShadow/unitRing, roadToolLine/logisticsLink, and road surfaces separated', () => {
    expect(OVERLAY_Y.roadWorks - OVERLAY_Y.roadSurface).toBeGreaterThanOrEqual(MIN_SEP);
    expect(OVERLAY_Y.captureBase - PAD_TOP).toBeGreaterThanOrEqual(MIN_SEP);
    expect(OVERLAY_Y.captureArc - OVERLAY_Y.captureBase).toBeGreaterThanOrEqual(MIN_SEP);
    expect(OVERLAY_Y.airShadow - PAD_TOP).toBeGreaterThanOrEqual(MIN_SEP);
    expect(OVERLAY_Y.unitRing - OVERLAY_Y.airShadow).toBeGreaterThanOrEqual(MIN_SEP);
    expect(OVERLAY_Y.roadToolLine - OVERLAY_Y.logisticsLink).toBeGreaterThanOrEqual(MIN_SEP);
  });
});
