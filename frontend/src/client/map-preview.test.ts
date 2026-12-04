// Tests for pure tactical map preview generation (surface colors, hex parsing,
// elevation hillshading, ramp highlights, and filtered point role classification).
import { describe, expect, it } from 'vitest';
import { contentId } from '../core/index';
import {
  loadContent,
  type ContentDb,
  type ResolvedMap,
  type ResolvedSurface,
} from '../content/index';
import {
  buildMapPreview,
  type MapPreviewData,
  type MapPreviewPoint,
  type MapPreviewPointRole,
} from './map-preview';

function pixelAt(preview: MapPreviewData, x: number, y: number): [number, number, number, number] {
  const i = (y * preview.width + x) * 4;
  return [
    preview.pixels[i] ?? 0,
    preview.pixels[i + 1] ?? 0,
    preview.pixels[i + 2] ?? 0,
    preview.pixels[i + 3] ?? 0,
  ];
}

function makeHexColorDb(baseDb: ContentDb, color: string): ContentDb {
  const baseSurface = baseDb.surfaces.byIndex(0);
  const patched: ResolvedSurface = {
    ...(baseSurface ?? {
      id: contentId('frontline_td:ground'),
      index: 0,
      costs: [1000],
      speedBp: 10000,
      color: '#000000',
    }),
    color,
  };
  return {
    ...baseDb,
    surfaces: {
      byId: () => patched,
      byIndex: () => patched,
      list: [patched],
    },
  };
}

describe('buildMapPreview', () => {
  it('renders base pack proto_01 with valid RGBA buffer and excludes enemy_rally', () => {
    const db = loadContent();
    const map = db.maps.byId('frontline_td:proto_01');
    expect(map).toBeDefined();
    if (map === undefined) {
      return;
    }

    const preview = buildMapPreview(map, db);
    expect(preview.width).toBe(map.width);
    expect(preview.height).toBe(map.height);
    expect(preview.pixels).toBeInstanceOf(Uint8ClampedArray);
    expect(preview.pixels.length).toBe(map.width * map.height * 4);

    // Every pixel must have full opaque alpha.
    for (let i = 3; i < preview.pixels.length; i += 4) {
      expect(preview.pixels[i]).toBe(255);
    }

    const byName = new Map<string, MapPreviewPoint>(preview.points.map((p) => [p.name, p]));
    expect(byName.get('player_start')?.role).toBe('player' satisfies MapPreviewPointRole);
    expect(byName.get('enemy_north')?.role).toBe('enemy' satisfies MapPreviewPointRole);
    expect(byName.get('enemy_east')?.role).toBe('enemy' satisfies MapPreviewPointRole);
    expect(byName.get('enemy_rally')).toBeUndefined();
    expect(byName.get('outpost_south')?.role).toBe('outpost' satisfies MapPreviewPointRole);
  });

  it('applies elevation shading, ramp highlights, and gates border anchors behind activeAnchors', () => {
    const db = loadContent();
    const groundIdx = db.surfaces.byId('frontline_td:ground')?.index ?? 0;
    const width = 4;
    const height = 4;
    const heights = new Uint8Array(width * height);
    const surfaces = new Uint16Array(width * height).fill(groundIdx);
    const ramps = new Uint8Array(width * height);

    // Cell (1, 2): plateau at height 2; cell (1, 1): lowland height 0; cell (2, 1): ramp.
    heights[2 * width + 1] = 2;
    heights[2 * width + 2] = 2;
    ramps[1 * width + 2] = 1;

    const syntheticMap: ResolvedMap = {
      id: contentId('frontline_td:synthetic_preview'),
      index: 99,
      width,
      height,
      points: {
        player_start: { x: 0, y: 0 },
        enemy_gate: { x: 3, y: 3 },
        enemy_rally: { x: 2, y: 0 },
        outpost_mid: { x: 1, y: 1 },
        border_south_supply: { x: 2, y: 2 },
        border_north_depot: { x: 0, y: 3 },
      },
      grid: { width, height, heights, surfaces, ramps },
    };

    const previewLocked = buildMapPreview(syntheticMap, db);
    const flatPixel = pixelAt(previewLocked, 0, 0);
    const plateauPixel = pixelAt(previewLocked, 1, 2);
    const rampPixel = pixelAt(previewLocked, 2, 1);

    // Elevated plateau cell should be brighter than flat ground.
    const flatLum = flatPixel[0] + flatPixel[1] + flatPixel[2];
    const plateauLum = plateauPixel[0] + plateauPixel[1] + plateauPixel[2];
    expect(plateauLum).toBeGreaterThan(flatLum);

    // Ramp cell should be noticeably highlighted compared to flat ground.
    expect(rampPixel).not.toEqual(flatPixel);
    expect(rampPixel[0]).toBeGreaterThan(flatPixel[0]);

    // Without activeAnchors, border_* anchors and enemy_rally must not be plotted.
    expect(Object.fromEntries(previewLocked.points.map((p) => [p.name, p.role]))).toEqual({
      enemy_gate: 'enemy',
      outpost_mid: 'outpost',
      player_start: 'player',
    });

    // Only anchors listed in activeAnchors are plotted.
    const previewUnlocked = buildMapPreview(syntheticMap, db, {
      activeAnchors: new Set(['border_south_supply']),
    });
    expect(Object.fromEntries(previewUnlocked.points.map((p) => [p.name, p.role]))).toEqual({
      border_south_supply: 'anchor',
      enemy_gate: 'enemy',
      outpost_mid: 'outpost',
      player_start: 'player',
    });
  });

  it('parses trimmed #RGB, #RRGGBB, #RGBA, and #RRGGBBAA hex colors and falls back safely', () => {
    const db = loadContent();
    const flatMap: ResolvedMap = {
      id: contentId('frontline_td:hex_preview'),
      index: 100,
      width: 1,
      height: 1,
      points: {},
      grid: {
        width: 1,
        height: 1,
        heights: new Uint8Array(1),
        surfaces: new Uint16Array(1),
        ramps: new Uint8Array(1),
      },
    };

    expect(pixelAt(buildMapPreview(flatMap, makeHexColorDb(db, '  #1a2  ')), 0, 0)).toEqual([
      0x11, 0xaa, 0x22, 255,
    ]);
    expect(pixelAt(buildMapPreview(flatMap, makeHexColorDb(db, ' #1a2c ')), 0, 0)).toEqual([
      0x11, 0xaa, 0x22, 255,
    ]);
    expect(pixelAt(buildMapPreview(flatMap, makeHexColorDb(db, ' #123456 ')), 0, 0)).toEqual([
      0x12, 0x34, 0x56, 255,
    ]);
    expect(pixelAt(buildMapPreview(flatMap, makeHexColorDb(db, '#12345680')), 0, 0)).toEqual([
      0x12, 0x34, 0x56, 255,
    ]);
    expect(pixelAt(buildMapPreview(flatMap, makeHexColorDb(db, 'not-hex')), 0, 0)).toEqual([
      90, 143, 60, 255,
    ]);

    const missingDb: ContentDb = {
      ...db,
      surfaces: {
        byId: () => undefined,
        byIndex: () => undefined,
        list: [],
      },
    };
    expect(pixelAt(buildMapPreview(flatMap, missingDb), 0, 0)).toEqual([90, 143, 60, 255]);
  });
});
