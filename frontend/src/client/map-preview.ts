// Pure tactical map thumbnail builder (Contract / Hub UI): converts a
// ResolvedMap grid + ContentDb surface palette into an RGBA buffer with subtle
// elevation hillshading and ramp highlights without importing features/*.
import type { ContentDb, ResolvedMap } from '../content/index';

export type MapPreviewPointRole = 'player' | 'enemy' | 'outpost' | 'anchor';

export interface MapPreviewPoint {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly role: MapPreviewPointRole;
}

export interface MapPreviewData {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8ClampedArray;
  readonly points: readonly MapPreviewPoint[];
}

type Rgb = readonly [number, number, number];

const FALLBACK_RGB: Rgb = [90, 143, 60];
const RAMP_HIGHLIGHT_RGB: Rgb = [214, 190, 130];
const RAMP_BLEND = 0.45;
const ELEVATION_STEP_GAIN = 0.08;
const ELEVATION_CAP = 8;
const CLIFF_RIM_BIAS = 14;
const CLIFF_SHADOW_BIAS = -14;

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function parseHexColor(hex: string): Rgb {
  const trimmed = hex.trim();
  const clean = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (/^[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(clean)) {
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  }
  if (/^[0-9a-fA-F]{3}[0-9a-fA-F]?$/.test(clean)) {
    const r = clean[0] ?? '0';
    const g = clean[1] ?? '0';
    const b = clean[2] ?? '0';
    return [Number.parseInt(r + r, 16), Number.parseInt(g + g, 16), Number.parseInt(b + b, 16)];
  }
  return FALLBACK_RGB;
}

function classifyPlottedPoint(
  name: string,
  activeAnchors?: ReadonlySet<string>,
): MapPreviewPointRole | null {
  if (name === 'enemy_rally') {
    return null;
  }
  if (name.startsWith('player')) {
    return 'player';
  }
  if (name.startsWith('enemy')) {
    return 'enemy';
  }
  if (name.startsWith('outpost')) {
    return 'outpost';
  }
  if (name.startsWith('border')) {
    return activeAnchors?.has(name) === true ? 'anchor' : null;
  }
  return activeAnchors?.has(name) === true ? 'anchor' : null;
}

export function buildMapPreview(
  map: ResolvedMap,
  db: ContentDb,
  options?: { readonly activeAnchors?: ReadonlySet<string> },
): MapPreviewData {
  const { width, height, surfaces, heights, ramps } = map.grid;
  const pixels = new Uint8ClampedArray(width * height * 4);
  const surfacePalette = new Map<number, Rgb>();

  const resolveSurfaceRgb = (surfaceIndex: number): Rgb => {
    const cached = surfacePalette.get(surfaceIndex);
    if (cached !== undefined) {
      return cached;
    }
    const surface = db.surfaces.byIndex(surfaceIndex);
    const rgb = surface !== undefined ? parseHexColor(surface.color) : FALLBACK_RGB;
    surfacePalette.set(surfaceIndex, rgb);
    return rgb;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const [baseR, baseG, baseB] = resolveSurfaceRgb(surfaces[idx] ?? 0);
      const h = heights[idx] ?? 0;
      const northH = y > 0 ? (heights[(y - 1) * width + x] ?? h) : h;
      const southH = y + 1 < height ? (heights[(y + 1) * width + x] ?? h) : h;

      const gain = 1 + Math.min(h, ELEVATION_CAP) * ELEVATION_STEP_GAIN;
      let bias = 0;
      if (h > northH) {
        bias += CLIFF_RIM_BIAS;
      }
      if (h > southH || h < northH) {
        bias += CLIFF_SHADOW_BIAS;
      }

      let r = baseR * gain + bias;
      let g = baseG * gain + bias;
      let b = baseB * gain + bias;

      if ((ramps[idx] ?? 0) !== 0) {
        r = r * (1 - RAMP_BLEND) + RAMP_HIGHLIGHT_RGB[0] * RAMP_BLEND;
        g = g * (1 - RAMP_BLEND) + RAMP_HIGHLIGHT_RGB[1] * RAMP_BLEND;
        b = b * (1 - RAMP_BLEND) + RAMP_HIGHLIGHT_RGB[2] * RAMP_BLEND;
      }

      const out = idx * 4;
      pixels[out] = clampChannel(r);
      pixels[out + 1] = clampChannel(g);
      pixels[out + 2] = clampChannel(b);
      pixels[out + 3] = 255;
    }
  }

  const points: MapPreviewPoint[] = [];
  for (const [name, pt] of Object.entries(map.points)) {
    const role = classifyPlottedPoint(name, options?.activeAnchors);
    if (role !== null) {
      points.push({ name, x: pt.x, y: pt.y, role });
    }
  }
  points.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  return { width, height, pixels, points };
}
