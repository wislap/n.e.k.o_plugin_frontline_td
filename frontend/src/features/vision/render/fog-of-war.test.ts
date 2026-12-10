import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FOG_PAD_CELLS, uploadFog, type FogScratchBuffers } from './fog-of-war';

describe('zero-padded FogOfWar DataTexture upload (Dirichlet 0 outskirts boundary)', () => {
  it('keeps outer border ring strictly 0 and decays explored corner islands isotropically without 1D ray extrusion', () => {
    const width = 32;
    const height = 32;
    const pad = FOG_PAD_CELLS;
    const texW = width + pad * 2;
    const texH = height + pad * 2;
    const paddedCells = texW * texH;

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

    const tex = new THREE.DataTexture(new Uint8Array(paddedCells * 4), texW, texH);
    const scratch: FogScratchBuffers = {
      expA: new Float32Array(paddedCells),
      expB: new Float32Array(paddedCells),
      visA: new Float32Array(paddedCells),
      visB: new Float32Array(paddedCells),
    };

    uploadFog(tex, raw, width, height, scratch, pad);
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
});
