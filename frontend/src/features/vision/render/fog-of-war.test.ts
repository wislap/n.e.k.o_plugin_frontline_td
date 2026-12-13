import * as THREE from 'three';
import { WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createFogUniforms } from '../../../render/shaders';
import { buildColdMistGeometry, createColdMistMaterial } from './cold-mist';
import { createFogSurface, FOG_PAD_CELLS } from './fog-of-war';

describe('FogOfWar texture and mist updates', () => {
  it('writes both channel pairs up to every playable edge without an outskirts pad', () => {
    const width = 12;
    const height = 8;
    const cells = width * height;
    const { texture: tex, sync } = createFogSurface(width, height, 0);
    const data = tex.image.data as Uint8Array;
    for (const state of [2, 1, 0]) {
      sync(new Uint8Array(cells).fill(state), null);
      const explored = state > 0 ? 255 : 0;
      const visible = state === 2 ? 255 : 0;
      for (let i = 0; i < data.length; i += 4) {
        expect([...data.subarray(i, i + 4)]).toEqual([explored, visible, explored, visible]);
      }
    }
    tex.dispose();
  });

  it('keeps outer border ring strictly 0 and decays explored corner islands isotropically without 1D ray extrusion', () => {
    const width = 32;
    const height = 32;
    const pad = FOG_PAD_CELLS;
    const texW = width + pad * 2;
    const texH = height + pad * 2;

    const raw = new Uint8Array(width * height);
    // Simulate a SW island vision circle at (6, 25) radius 9: cuts West (x=0) and South (y=31)
    // edges while leaving the SW corner (0, 31) unexplored (dist = hypot(6, 6) = 8.48 -> test radius 8).
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (Math.hypot(x - 6, y - 25) <= 8.0) {
          raw[y * width + x] = 2;
        }
      }
    }
    expect(raw[25 * width + 0]).toBe(2);
    expect(raw[31 * width + 6]).toBe(2);
    expect(raw[31 * width + 0]).toBe(0);

    const { texture: tex, sync } = createFogSurface(width, height, pad);
    sync(raw, null);
    const data = tex.image.data as Uint8Array;
    const readR = (px: number, py: number): number => data[(py * texW + px) * 4] ?? -1;
    const readB = (px: number, py: number): number => data[(py * texW + px) * 4 + 2] ?? -1;

    // 1. Outermost ring of the padded texture is identically 0 everywhere (Dirichlet 0 boundary),
    //    so ClampToEdge at any far outskirts coordinate (-100m, +200m) reads 0 rather than extruding rays.
    for (let px = 0; px < texW; px++) {
      expect(readR(px, 0)).toBe(0);
      expect(readR(px, texH - 1)).toBe(0);
      expect(readB(px, 0)).toBe(0);
      expect(readB(px, texH - 1)).toBe(0);
    }
    for (let py = 0; py < texH; py++) {
      expect(readR(0, py)).toBe(0);
      expect(readR(texW - 1, py)).toBe(0);
      expect(readB(0, py)).toBe(0);
      expect(readB(texW - 1, py)).toBe(0);
    }

    // 2. Screened harmonic extension completes a smooth circular cap across the explored West chord
    //    (protruding further at chord midpoint y=25 than near chord endpoint y=19, without flat border
    //    truncation), and decays completely to 0 before the outer pad boundary.
    expect(readR(pad + 0, pad + 25)).toBeGreaterThan(200);
    expect(readR(pad - 3, pad + 25)).toBeGreaterThan(95);
    expect(readR(pad - 3, pad + 25)).toBeGreaterThan(readR(pad - 3, pad + 19));
    expect(readR(1, pad + 25)).toBe(0);

    // 3. Binary 2D tactical channel (B) remains strictly confined to [0..width) x [0..height).
    expect(readB(pad + 0, pad + 25)).toBe(255);
    expect(readB(pad - 1, pad + 25)).toBe(0);

    tex.dispose();
  });

  it('keeps identical snapshots clean and updates only the changed mask', () => {
    const width = 12;
    const height = 8;
    const layer = new Uint8Array(width * height);
    const geo = buildColdMistGeometry(width, height, layer);
    const { texture, sync } = createFogSurface(width, height, FOG_PAD_CELLS);
    const lift = geo.getAttribute('aMistLift') as THREE.BufferAttribute;
    const versions = () => [texture.version, lift.version, geo.index?.version];

    sync(layer, geo);
    expect(versions()).toEqual([1, 1, 1]);
    sync(layer, geo);
    sync(layer.slice(), geo);
    expect(versions()).toEqual([1, 1, 1]);

    // Previously unseen -> remembered -> visible -> remembered -> unseen.
    // The last step also exercises a change to an observer with less exploration.
    for (const [state, meshUpdates] of [
      [1, 2],
      [2, 2],
      [1, 2],
      [0, 3],
    ] as const) {
      const next = layer.slice();
      next[0] = state;
      const before = texture.version;
      sync(next, geo);
      expect(versions()).toEqual([before + 1, meshUpdates, meshUpdates]);
      const fresh = createFogSurface(width, height, FOG_PAD_CELLS);
      fresh.sync(next, null);
      expect(texture.image.data).toEqual(fresh.texture.image.data);
      fresh.texture.dispose();
    }
    texture.dispose();
    geo.dispose();
  });

  it('catches up hidden mist once and initializes replacement geometry without a texture upload', () => {
    const width = 16;
    const height = 12;
    const empty = new Uint8Array(width * height);
    const geo = buildColdMistGeometry(width, height, empty);
    const { texture, sync } = createFogSurface(width, height, FOG_PAD_CELLS);
    sync(empty, geo);
    const hiddenVersion = geo.index?.version;
    sync(empty.slice().fill(2, 0, 80), null);
    const explored = empty.slice().fill(1);
    sync(explored, null);
    expect(geo.index?.version).toBe(hiddenVersion);
    expect(texture.version).toBe(3);

    sync(explored, geo);
    sync(explored.slice(), geo);
    expect(geo.index?.version).toBe(2);
    const replacement = buildColdMistGeometry(width, height, empty);
    sync(explored, replacement);
    expect(replacement.index?.version).toBe(1);
    expect(texture.version).toBe(3);

    const fresh = createFogSurface(width, height, FOG_PAD_CELLS);
    const reference = buildColdMistGeometry(width, height, empty);
    fresh.sync(explored, reference);
    expect(texture.image.data).toEqual(fresh.texture.image.data);
    for (const mesh of [geo, replacement]) {
      expect(mesh.drawRange).toEqual(reference.drawRange);
      expect(mesh.index?.array.subarray(0, mesh.drawRange.count)).toEqual(
        reference.index?.array.subarray(0, reference.drawRange.count),
      );
      expect(mesh.getAttribute('aMistLift').array).toEqual(
        reference.getAttribute('aMistLift').array,
      );
      mesh.dispose();
    }
    reference.dispose();
    fresh.texture.dispose();
    texture.dispose();
  });

  it('compiles cold-mist material with early discard mask, zero runtime hash noise, and explored quad culling', () => {
    const width = 64;
    const height = 64;
    const pad = FOG_PAD_CELLS;
    const { texture: tex, sync } = createFogSurface(width, height, pad);
    const geo = buildColdMistGeometry(width, height, new Uint8Array(width * height));
    const totalIndices = geo.getIndex()?.count ?? 0;
    expect(totalIndices).toBeGreaterThan(0);

    // Unexplored map: active drawRange covers interior + horizon skirt (culling only outer zero-fade ring).
    sync(new Uint8Array(width * height), geo);
    const unexploredDrawCount = geo.drawRange.count;
    expect(unexploredDrawCount).toBeGreaterThan(0);

    // Fully explored map: interior quads cull out completely, leaving only the outer outskirts veil ring.
    const allExplored = new Uint8Array(width * height).fill(2);
    sync(allExplored, geo);
    expect(geo.drawRange.count).toBeLessThan(unexploredDrawCount * 0.45);

    const fogUniforms = createFogUniforms();
    const mat = createColdMistMaterial(fogUniforms);
    const renderer = new WebGPURenderer({
      canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
    });
    Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
    Reflect.set(renderer, 'hasFeature', () => false);
    const mesh = new THREE.Mesh(geo, mat);
    const scene = new THREE.Scene();
    scene.add(mesh);
    const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as {
      camera: THREE.Camera;
      scene: THREE.Scene;
      build(): void;
      readonly vertexShader: string;
      readonly fragmentShader: string;
    };
    builder.camera = new THREE.PerspectiveCamera();
    builder.scene = scene;
    builder.build();

    expect(builder.vertexShader).not.toContain('ftdHash');
    expect(builder.fragmentShader).not.toContain('ftdHash');
    const discardIdx = builder.fragmentShader.indexOf('discard');
    const skyCallIdx = builder.fragmentShader.lastIndexOf('evalPhysicalSkyRadiance(');
    expect(discardIdx).toBeGreaterThan(0);
    expect(skyCallIdx).toBeGreaterThan(discardIdx);

    mat.dispose();
    geo.dispose();
    tex.dispose();
  });
});
