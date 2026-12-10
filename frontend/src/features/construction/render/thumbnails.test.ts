import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { loadContent } from '../../../content/index';
import { VISUAL } from '../../../render/theme/index';
import { acquireSharedSilhouetteGeometries } from './structure-geometries';
import { bakeThumbnailSlotColors, renderStructureThumbnails } from './thumbnails';

interface CapturedFrame {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

describe('bakeThumbnailSlotColors', () => {
  it('clones geometry and derives vertex colors for all 4 material slots', () => {
    const src = new THREE.BufferGeometry();
    src.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), 3),
    );
    src.setAttribute('aSlot', new THREE.BufferAttribute(new Float32Array([0, 1, 2, 3]), 1));
    src.setAttribute(
      'color',
      new THREE.BufferAttribute(
        new Float32Array([0.8, 0.8, 0.8, 0.6, 0.6, 0.6, 1.0, 1.0, 1.0, 1.1, 1.1, 1.1]),
        3,
      ),
    );

    const baked = bakeThumbnailSlotColors(src);
    expect(baked).not.toBe(src);
    const col = baked.getAttribute('color');
    const body = new THREE.Color(VISUAL.materials.structureBody);
    const trim = new THREE.Color(VISUAL.materials.structureTrim);
    const accent = new THREE.Color('#46b8ff');
    const amber = new THREE.Color('#ffb347');

    expect(col.getX(0)).toBeCloseTo(body.r * 0.8, 5);
    expect(col.getY(0)).toBeCloseTo(body.g * 0.8, 5);
    expect(col.getZ(0)).toBeCloseTo(body.b * 0.8, 5);

    expect(col.getX(1)).toBeCloseTo(trim.r * 0.6, 5);
    expect(col.getY(1)).toBeCloseTo(trim.g * 0.6, 5);
    expect(col.getZ(1)).toBeCloseTo(trim.b * 0.6, 5);

    expect(col.getX(2)).toBeCloseTo(accent.r, 5);
    expect(col.getY(2)).toBeCloseTo(accent.g, 5);
    expect(col.getZ(2)).toBeCloseTo(accent.b, 5);

    expect(col.getX(3)).toBeCloseTo(amber.r, 5);
    expect(col.getY(3)).toBeCloseTo(amber.g, 5);
    expect(col.getZ(3)).toBeCloseTo(amber.b, 5);

    // Original source color buffer stays unmodified.
    expect(src.getAttribute('color').getX(2)).toBeCloseTo(1.0, 5);

    src.dispose();
    baked.dispose();
  });
});

describe('renderStructureThumbnails (pure 2D canvas SSAA rasterizer, zero WebGLRenderer)', () => {
  const db = loadContent();
  const buildableCount = db.structures.list.filter((s) => s.build !== undefined).length;
  const frames: CapturedFrame[] = [];
  const requestedContexts: string[] = [];
  let contextUnavailable = false;
  let throwInToDataUrl = false;
  let lastCanvasSize = { width: -1, height: -1 };

  beforeEach(() => {
    frames.length = 0;
    requestedContexts.length = 0;
    contextUnavailable = false;
    throwInToDataUrl = false;
    lastCanvasSize = { width: -1, height: -1 };
    vi.stubGlobal('document', {
      createElement: () => {
        const canvas = {
          get width() {
            return lastCanvasSize.width;
          },
          set width(v: number) {
            lastCanvasSize.width = v;
          },
          get height() {
            return lastCanvasSize.height;
          },
          set height(v: number) {
            lastCanvasSize.height = v;
          },
          getContext: (kind: string) => {
            requestedContexts.push(kind);
            if (kind !== '2d' || contextUnavailable) {
              return null;
            }
            return {
              createImageData: (w: number, h: number) => ({
                width: w,
                height: h,
                data: new Uint8ClampedArray(w * h * 4),
              }),
              putImageData: (img: { width: number; height: number; data: Uint8ClampedArray }) => {
                frames.push({
                  width: img.width,
                  height: img.height,
                  data: new Uint8ClampedArray(img.data),
                });
              },
            };
          },
          toDataURL: () => {
            if (throwInToDataUrl) {
              throw new Error('canvas encoding failed');
            }
            return `data:image/png;base64,frame-${frames.length}`;
          },
        };
        return canvas;
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rasterizes crisp 72x72 Z-buffered AgX-tonemapped silhouettes with SSAA edges and resets canvas dimensions', () => {
    const thumbs = renderStructureThumbnails(db);

    expect(requestedContexts).toEqual(['2d']);
    expect(thumbs.size).toBe(buildableCount);
    expect(frames).toHaveLength(buildableCount);
    // Canvas dimensions are reset to 0x0 in finally to release backing memory.
    expect(lastCanvasSize).toEqual({ width: 0, height: 0 });

    const hashes = new Set<string>();
    for (const frame of frames) {
      expect(frame.width).toBe(72);
      expect(frame.height).toBe(72);

      let opaquePixels = 0;
      let partialAaPixels = 0;
      let minLuma = 255;
      let maxLuma = 0;
      let hash = 2166136261;

      for (let i = 0; i < frame.data.length; i += 4) {
        const r = frame.data[i] ?? 0;
        const g = frame.data[i + 1] ?? 0;
        const b = frame.data[i + 2] ?? 0;
        const a = frame.data[i + 3] ?? 0;
        hash = Math.imul(hash ^ r ^ (g << 1) ^ (b << 2) ^ (a << 3), 16777619) >>> 0;
        if (a === 255) {
          opaquePixels += 1;
          const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
          if (luma < minLuma) minLuma = luma;
          if (luma > maxLuma) maxLuma = luma;
        } else if (a > 0) {
          partialAaPixels += 1;
        }
      }

      // Every structure thumbnail fills a well-framed studio silhouette with 2x SSAA edge coverage
      // and clear studio lighting contrast (never blank, solid black, or clipped white).
      expect(opaquePixels).toBeGreaterThan(250);
      expect(opaquePixels).toBeLessThan(72 * 72 - 400);
      expect(partialAaPixels).toBeGreaterThan(20);
      expect(maxLuma - minLuma).toBeGreaterThan(35);
      hashes.add(String(hash));
    }

    // Distinct structure silhouettes produce distinct rasterized thumbnails.
    expect(hashes.size).toBeGreaterThan(4);
  });

  it('returns an empty map cleanly when 2D canvas context is unavailable or encoding throws', () => {
    contextUnavailable = true;
    expect(renderStructureThumbnails(db).size).toBe(0);
    expect(lastCanvasSize).toEqual({ width: 0, height: 0 });

    contextUnavailable = false;
    throwInToDataUrl = true;
    expect(renderStructureThumbnails(db).size).toBe(0);
    expect(lastCanvasSize).toEqual({ width: 0, height: 0 });
  });

  it('frames extreme aspect-ratio (1x6, height 0.05) and tiny (0.05x0.05) footprints and normalizes negative bevel without near-plane clipping or border overflow', () => {
    const buildables = db.structures.list.filter((s) => s.build !== undefined);
    const firstStruct = buildables[0];
    const secondStruct = buildables[1];
    expect(firstStruct).toBeDefined();
    expect(secondStruct).toBeDefined();
    if (firstStruct === undefined || secondStruct === undefined) return;

    const customDb = {
      ...db,
      structures: {
        ...db.structures,
        list: [
          {
            ...firstStruct,
            footprint: { w: 1, h: 6 },
            visual: { ...firstStruct.visual, height: 0.05 },
          },
          {
            ...secondStruct,
            footprint: { w: 0.05, h: 0.05 },
            visual: { ...secondStruct.visual, height: 0.05 },
          },
        ],
      },
    };

    const thumbs = renderStructureThumbnails(customDb, -0.05);
    expect(thumbs.size).toBe(2);
    expect(frames).toHaveLength(2);

    const [stripFrame, microFrame] = frames;
    expect(stripFrame).toBeDefined();
    expect(microFrame).toBeDefined();
    if (stripFrame === undefined || microFrame === undefined) return;

    const measureCoverage = (frame: CapturedFrame) => {
      let coveredPixels = 0;
      let borderTouchPixels = 0;
      let minX = frame.width;
      let maxX = -1;
      for (let y = 0; y < frame.height; y++) {
        for (let x = 0; x < frame.width; x++) {
          const a = frame.data[(y * frame.width + x) * 4 + 3] ?? 0;
          if (a > 0) {
            coveredPixels += 1;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (x === 0 || x === frame.width - 1 || y === 0 || y === frame.height - 1) {
              borderTouchPixels += 1;
            }
          }
        }
      }
      return { coveredPixels, borderTouchPixels, spanX: maxX >= minX ? maxX - minX + 1 : 0 };
    };

    const stripStats = measureCoverage(stripFrame);
    expect(stripStats.coveredPixels).toBeGreaterThan(80);
    expect(stripStats.spanX).toBeGreaterThanOrEqual(25);
    expect(stripStats.borderTouchPixels).toBe(0);

    const microStats = measureCoverage(microFrame);
    expect(microStats.coveredPixels).toBeGreaterThan(250);
    expect(microStats.borderTouchPixels).toBe(0);

    // Negative bevel normalizes to 0 and shares the ref-counted 0-bevel geometry lease.
    const leaseNeg = acquireSharedSilhouetteGeometries(-0.05);
    const leaseZero = acquireSharedSilhouetteGeometries(0);
    expect(leaseNeg.geometries.hq_citadel).toBe(leaseZero.geometries.hq_citadel);
    leaseNeg.dispose();
    leaseZero.dispose();
  });
});
