import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  bindHoloMeshBuffer,
  bindRibbonMeshBuffer,
  createHoloMeshBuffer,
  createRibbonMeshBuffer,
  writeHoloMeshBuffer,
  writeRibbonMeshBuffer,
} from './command-order-buffers';
import type { CommandHoloFillMesh, CommandRibbonPolyline } from './command-order-types';

function makeRibbon(pointsCount: number): CommandRibbonPolyline {
  const points = Array.from({ length: pointsCount }, (_, i) => ({
    x: i * 1.5,
    y: 2,
    arc: i * 1.5,
    tx: 1,
    ty: 0,
  }));
  return {
    points,
    halfWidth: 0.1,
    color: '#5ee3ff',
    opacity: 0.9,
    flowSpeed: 1,
    dashMode: 0,
  };
}

function makeFill(vertsCount: number): CommandHoloFillMesh {
  const verts = Array.from({ length: vertsCount }, (_, i) => ({
    x: i,
    y: i + 1,
    localX: i,
    localY: 0,
    edge: i % 2,
  }));
  const indices: number[] = [];
  for (let i = 2; i < vertsCount; i++) {
    indices.push(0, i - 1, i);
  }
  return {
    verts,
    indices,
    color: '#48c8f5',
    opacity: 0.5,
    mode: 0,
  };
}

const heights = new Float32Array(16 * 16);
const ramps = new Uint8Array(16 * 16);
const color = new THREE.Color();

describe('command-order-buffers', () => {
  it('reuses RibbonMeshBuffer geometry in place without disposing when within capacity', () => {
    const buf = createRibbonMeshBuffer(16, 48);
    const mesh = new THREE.Mesh();
    const initialMeshGeo = mesh.geometry;
    const meshGeoDispose = vi.spyOn(initialMeshGeo, 'dispose');
    const bufGeo = buf.geometry;
    const bufGeoDispose = vi.spyOn(bufGeo, 'dispose');

    const count1 = writeRibbonMeshBuffer(buf, [makeRibbon(3)], heights, ramps, 16, 16, color);
    bindRibbonMeshBuffer(mesh, buf);
    expect(count1).toBe(12);
    expect(meshGeoDispose).toHaveBeenCalledTimes(1);
    expect(mesh.geometry).toBe(bufGeo);
    expect(bufGeo.drawRange.count).toBe(12);

    const posAttr = bufGeo.getAttribute('position') as THREE.BufferAttribute;
    expect(posAttr.updateRanges).toEqual([{ start: 0, count: 18 }]);
    // StaticDrawUsage avoids WebGPURenderer r187 unconditional per-frame re-uploads.
    expect(posAttr.usage).toBe(THREE.StaticDrawUsage);
    expect((bufGeo.getIndex() as THREE.BufferAttribute).usage).toBe(THREE.StaticDrawUsage);

    const count2 = writeRibbonMeshBuffer(buf, [makeRibbon(4)], heights, ramps, 16, 16, color);
    bindRibbonMeshBuffer(mesh, buf);
    expect(count2).toBe(18);
    expect(buf.geometry).toBe(bufGeo);
    expect(bufGeoDispose).not.toHaveBeenCalled();

    const emptyCount = writeRibbonMeshBuffer(buf, [], heights, ramps, 16, 16, color);
    expect(emptyCount).toBe(0);
    expect(bufGeo.drawRange.count).toBe(0);
    buf.geometry.dispose();
  });

  it('grows HoloMeshBuffer by doubling, disposes old geometry, and rebinds mesh', () => {
    const buf = createHoloMeshBuffer(4, 6);
    const mesh = new THREE.Mesh();
    bindHoloMeshBuffer(mesh, buf);
    const oldGeo = buf.geometry;
    const oldDispose = vi.spyOn(oldGeo, 'dispose');

    const idxCount = writeHoloMeshBuffer(buf, [makeFill(6)], heights, ramps, 16, 16, color);
    bindHoloMeshBuffer(mesh, buf);

    expect(idxCount).toBe(12);
    expect(oldDispose).toHaveBeenCalledTimes(1);
    expect(buf.vertCap).toBe(8);
    expect(buf.idxCap).toBe(12);
    expect(buf.geometry).not.toBe(oldGeo);
    expect(mesh.geometry).toBe(buf.geometry);
    expect(buf.geometry.drawRange.count).toBe(12);
    buf.geometry.dispose();
  });
});
