// Centralized snapshot/map → scene coordinate mapping (M2 C1).
// Scene X = map x, scene Z = map y, scene Y = height level * HEIGHT_STEP.
// North (map y = 0) is screen-up, which is scene -Z.
export const HEIGHT_STEP = 0.5;

// Single source of truth for air-domain unit hover altitude above terrainY in
// 3D spectate view; compresses toward the ground plane as tacticalBlend approaches 1.
export const AIR_HOVER_Y = 2.6;

export function airHoverOffset(tacticalBlend: number): number {
  return AIR_HOVER_Y * (1 - tacticalBlend * 0.85);
}

export interface ScenePoint {
  x: number;
  y: number;
  z: number;
}

export function cellToScene(cx: number, cy: number, heightLevel: number): ScenePoint {
  return { x: cx, y: heightLevel * HEIGHT_STEP, z: cy };
}

export function heightLevelAt(
  heights: ArrayLike<number>,
  width: number,
  height: number,
  x: number,
  y: number,
): number | null {
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return null;
  }
  return heights[y * width + x] ?? null;
}

// Ramp cells slope towards the first higher neighbour in this fixed order
// (east, south, west, north) — deterministic, shared by terrain mesh,
// terrainY, and 3D ground picking.
export const RAMP_DIRS = [
  { dx: 1, dy: 0 },
  { dx: 0, dy: 1 },
  { dx: -1, dy: 0 },
  { dx: 0, dy: -1 },
] as const;

export function cellCornerHeights(
  cx: number,
  cy: number,
  width: number,
  height: number,
  heights: ArrayLike<number>,
  ramps?: ArrayLike<number>,
  heightStep: number = HEIGHT_STEP,
): { nw: number; sw: number; se: number; ne: number; isRamp: boolean } {
  const idx = cy * width + cx;
  const hLevel = heights[idx] ?? 0;
  const h = hLevel * heightStep;
  const isRamp = ramps !== undefined && (ramps[idx] ?? 0) === 1;
  if (!isRamp) {
    return { nw: h, sw: h, se: h, ne: h, isRamp: false };
  }
  let dir: { dx: number; dy: number } = RAMP_DIRS[0];
  for (const d of RAMP_DIRS) {
    const nx = cx + d.dx;
    const ny = cy + d.dy;
    const nh =
      nx < 0 || ny < 0 || nx >= width || ny >= height ? -1 : (heights[ny * width + nx] ?? 0);
    if (nh === hLevel + 1) {
      dir = d;
      break;
    }
  }
  const hi = h + heightStep;
  if (dir.dx === 1) {
    return { nw: h, sw: h, se: hi, ne: hi, isRamp: true };
  }
  if (dir.dx === -1) {
    return { nw: hi, sw: hi, se: h, ne: h, isRamp: true };
  }
  if (dir.dy === 1) {
    return { nw: h, sw: hi, se: hi, ne: h, isRamp: true };
  }
  return { nw: hi, sw: h, se: h, ne: hi, isRamp: true };
}

// Scene Y of the terrain surface at fractional cell coordinates. Samples
// bilinear slope height on ramp cells when `ramps` is supplied, matching
// terrain/render/geometry.ts.
export function terrainY(
  heights: ArrayLike<number>,
  width: number,
  height: number,
  x: number,
  y: number,
  ramps?: ArrayLike<number>,
  heightStep: number = HEIGHT_STEP,
): number {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  if (cx < 0 || cy < 0 || cx >= width || cy >= height) {
    return 0;
  }
  if (ramps === undefined || (ramps[cy * width + cx] ?? 0) !== 1) {
    return (heights[cy * width + cx] ?? 0) * heightStep;
  }
  const ch = cellCornerHeights(cx, cy, width, height, heights, ramps, heightStep);
  const fx = x - cx;
  const fy = y - cy;
  const top = ch.nw + (ch.ne - ch.nw) * fx;
  const bot = ch.sw + (ch.se - ch.sw) * fx;
  return top + (bot - top) * fy;
}

export interface CameraElevationField {
  readonly width: number;
  readonly height: number;
  readonly baseY: number;
  readonly smoothY: Float32Array;
}

const DEFAULT_ELEVATION_BLUR_RADIUS = 6;
const elevationFieldCache = new WeakMap<object, CameraElevationField>();

function blurPassHorizontal(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  if (radius <= 0) {
    dst.set(src);
    return;
  }
  const span = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let k = -radius; k <= radius; k++) {
      const cx = Math.min(width - 1, Math.max(0, k));
      sum += src[row + cx] ?? 0;
    }
    dst[row] = sum / span;
    for (let x = 1; x < width; x++) {
      const addX = Math.min(width - 1, x + radius);
      const subX = Math.max(0, x - 1 - radius);
      sum += (src[row + addX] ?? 0) - (src[row + subX] ?? 0);
      dst[row + x] = sum / span;
    }
  }
}

function blurPassVertical(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number,
): void {
  if (radius <= 0) {
    dst.set(src);
    return;
  }
  const span = radius * 2 + 1;
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) {
      const cy = Math.min(height - 1, Math.max(0, k));
      sum += src[cy * width + x] ?? 0;
    }
    dst[x] = sum / span;
    for (let y = 1; y < height; y++) {
      const addY = Math.min(height - 1, y + radius);
      const subY = Math.max(0, y - 1 - radius);
      sum += (src[addY * width + x] ?? 0) - (src[subY * width + x] ?? 0);
      dst[y * width + x] = sum / span;
    }
  }
}

export function buildCameraElevationField(
  heights: ArrayLike<number>,
  width: number,
  height: number,
  blurRadius: number = DEFAULT_ELEVATION_BLUR_RADIUS,
): CameraElevationField {
  if (width <= 0 || height <= 0) {
    return { width: 0, height: 0, baseY: 0, smoothY: new Float32Array(0) };
  }
  const count = width * height;
  const bufA = new Float32Array(count);
  const bufB = new Float32Array(count);
  let totalY = 0;
  for (let i = 0; i < count; i++) {
    const y = (heights[i] ?? 0) * HEIGHT_STEP;
    bufA[i] = y;
    totalY += y;
  }
  const baseY = totalY / count;
  const r = Math.max(0, Math.floor(blurRadius));
  // Two separable box-blur passes produce a smooth 2D tent filter across (4r+1)^2 cells.
  blurPassHorizontal(bufA, bufB, width, height, r);
  blurPassVertical(bufB, bufA, width, height, r);
  blurPassHorizontal(bufA, bufB, width, height, r);
  blurPassVertical(bufB, bufA, width, height, r);
  return { width, height, baseY, smoothY: bufA };
}

export function getCameraElevationField(
  heights: ArrayLike<number>,
  width: number,
  height: number,
): CameraElevationField {
  const cached = elevationFieldCache.get(heights);
  if (cached !== undefined && cached.width === width && cached.height === height) {
    return cached;
  }
  const built = buildCameraElevationField(heights, width, height);
  elevationFieldCache.set(heights, built);
  return built;
}

export function sampleCameraElevation(field: CameraElevationField, x: number, y: number): number {
  if (field.width <= 0 || field.height <= 0 || field.smoothY.length === 0) {
    return 0;
  }
  const gx = Math.min(field.width - 1, Math.max(0, x - 0.5));
  const gy = Math.min(field.height - 1, Math.max(0, y - 0.5));
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = Math.min(field.width - 1, x0 + 1);
  const y1 = Math.min(field.height - 1, y0 + 1);
  const fx = gx - x0;
  const fy = gy - y0;
  const w = field.width;
  const h00 = field.smoothY[y0 * w + x0] ?? field.baseY;
  const h10 = field.smoothY[y0 * w + x1] ?? field.baseY;
  const h01 = field.smoothY[y1 * w + x0] ?? field.baseY;
  const h11 = field.smoothY[y1 * w + x1] ?? field.baseY;
  const top = h00 + (h10 - h00) * fx;
  const bot = h01 + (h11 - h01) * fx;
  return top + (bot - top) * fy;
}
