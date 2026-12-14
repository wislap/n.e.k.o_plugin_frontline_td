import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  bindHoloMeshBuffer,
  bindRibbonMeshBuffer,
  createCommandPipBuffer,
  createHoloMeshBuffer,
  createRibbonMeshBuffer,
  writeHoloMeshBuffer,
  writeRibbonMeshBuffer,
} from './command-order-buffers';
import type { CommandHoloFillMesh, CommandRibbonPolyline } from '../rules/index';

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

function versions(geometry: THREE.BufferGeometry) {
  return Object.fromEntries(
    Object.entries(geometry.attributes).map(([name, attr]) => [
      name,
      (attr as THREE.BufferAttribute).version,
    ]),
  );
}

describe('command-order-buffers', () => {
  it('preserves alternating pip colors regardless of their order in the previous frame', () => {
    const mesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(),
      new THREE.MeshBasicMaterial(),
      3,
    );
    const write = createCommandPipBuffer(mesh);
    const pip = { x: 2, y: 4, radius: 0.12, opacity: 0.8, diamond: 0 };
    for (const colors of [
      ['#48c8f5', '#48c8f5', '#ffbe4f'],
      ['#ffbe4f', '#48c8f5', '#ffbe4f'],
    ]) {
      write(
        colors.map((color) => ({ ...pip, color })),
        heights,
        ramps,
        16,
        16,
      );
      for (const [i, color] of colors.entries()) {
        const value = new THREE.Color();
        mesh.getColorAt(i, value);
        expect(value.getHex()).toBe(new THREE.Color(color).getHex());
      }
    }
    mesh.geometry.dispose();
    mesh.material.dispose();
  });

  it('updates pip pose, tint and style separately, including hide, restore and resize', () => {
    const mesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(),
      new THREE.MeshBasicMaterial(),
      2,
    );
    const write = createCommandPipBuffer(mesh);
    const style = mesh.geometry.getAttribute('aStyle') as THREE.InstancedBufferAttribute;
    const pip = { x: 2.2, y: 3.1, radius: 0.138, color: '#48c8f5', opacity: 0.86, diamond: 1 };
    const draw = (changes: Partial<typeof pip>) => {
      write([{ ...pip, ...changes }], heights, ramps, 16, 16);
      return [mesh.instanceMatrix.version, mesh.instanceColor?.version, style.version];
    };
    expect(draw({})).toEqual([1, 1, 1]);
    expect(draw({})).toEqual([1, 1, 1]);
    expect(draw({ x: 3.2 })).toEqual([2, 1, 1]);
    expect(draw({ x: 3.2, color: '#ffffff' })).toEqual([2, 2, 1]);
    expect(draw({ x: 3.2, color: '#ffffff', diamond: 0 })).toEqual([2, 2, 2]);
    const raised = heights.slice().fill(2);
    const moved = { ...pip, x: 3.2, color: '#ffffff', diamond: 0 };
    write([moved], raised, ramps, 16, 16);
    const matrix = new THREE.Matrix4();
    mesh.getMatrixAt(0, matrix);
    expect(matrix.elements[13]).toBeGreaterThan(0.5);
    expect(mesh.instanceMatrix.version).toBe(3);
    expect(style.getY(0)).toBe(0);
    write([], heights, ramps, 16, 16);
    expect(mesh.visible).toBe(false);
    expect(draw({ x: 3.2, color: '#ffffff', diamond: 0 })).toEqual([4, 3, 3]);
    expect(mesh.visible).toBe(true);
    const larger = new THREE.InstancedMesh(mesh.geometry, mesh.material, 4);
    createCommandPipBuffer(larger)([pip, pip, pip], heights, ramps, 16, 16);
    expect(larger.count).toBe(3);
    expect(larger.geometry.getAttribute('aStyle').count).toBe(4);
    expect(larger.instanceColor?.updateRanges).toEqual([{ start: 0, count: 9 }]);
    mesh.geometry.dispose();
    mesh.material.dispose();
  });

  it('keeps the ribbon topology and color clean while poses and styles change', () => {
    const buf = createRibbonMeshBuffer();
    const draw = (changes: Partial<CommandRibbonPolyline>) => {
      writeRibbonMeshBuffer(buf, [{ ...makeRibbon(3), ...changes }], heights, ramps, 16, 16, color);
      return versions(buf.geometry);
    };
    const base = draw({});
    expect(draw({})).toEqual(base);
    expect(draw({ halfWidth: 0.2 })).toEqual({ ...base, position: 2 });
    expect(draw({ halfWidth: 0.2, opacity: 0.5 })).toEqual({ ...base, position: 2, aStyle: 2 });
    expect(buf.geometry.index?.version).toBe(1);
    buf.geometry.dispose();
  });

  it('detects same-length index changes independently of fill attributes', () => {
    const buf = createHoloMeshBuffer();
    const draw = (fill: CommandHoloFillMesh) => {
      writeHoloMeshBuffer(buf, [fill], heights, ramps, 16, 16, color);
      return versions(buf.geometry);
    };
    const fill = makeFill(4);
    const base = draw(fill);
    expect(draw(makeFill(4))).toEqual(base);
    expect(draw({ ...fill, indices: [0, 1, 3, 1, 2, 3] })).toEqual(base);
    expect(buf.geometry.index?.version).toBe(2);
    expect(draw({ ...fill, color: '#ffffff' })).toEqual({ ...base, aColor: 2 });
    expect(buf.geometry.index?.version).toBe(3);
    buf.geometry.dispose();
  });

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
