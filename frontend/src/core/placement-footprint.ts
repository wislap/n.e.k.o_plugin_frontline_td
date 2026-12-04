// Pure terrain/footprint placement validation primitives (ARCH-08).
// Shared by content/meta-catalog, meta/compiler, and construction/rules so
// bounds, passability, ramp, flatness, deposit, and rect-overlap checks stay unified.

export interface FootprintRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface FootprintTerrainView {
  readonly width: number;
  readonly height: number;
  passable(x: number, y: number): boolean;
  heightAt(x: number, y: number): number;
  isRamp(x: number, y: number): boolean;
  depositAt?(x: number, y: number): number;
}

interface FootprintTerrainReport {
  readonly ok: boolean;
  readonly outOfBounds: boolean;
  readonly impassable: boolean;
  readonly ramp: boolean;
  readonly uneven: boolean;
  readonly missingDeposit: boolean;
}

type FootprintTerrainCode = 'ok' | 'out_of_bounds' | 'terrain' | 'uneven' | 'needs_deposit';

interface SurfacePassabilityLike {
  readonly costs: readonly number[];
  readonly visual?: string;
}

export function isSurfaceBuildableForClass(
  surface: SurfacePassabilityLike | undefined,
  movementClassIndex: number,
): boolean {
  if (surface === undefined) {
    return false;
  }
  const cost = surface.costs[movementClassIndex] ?? -1;
  if (cost < 0) {
    return false;
  }
  return (
    surface.visual !== 'shallow_water' &&
    surface.visual !== 'deep_water' &&
    surface.visual !== 'rock'
  );
}

export function rectsOverlap(a: FootprintRect, b: FootprintRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function overlapsAnyRect(rect: FootprintRect, occupied: readonly FootprintRect[]): boolean {
  for (const prev of occupied) {
    if (rectsOverlap(rect, prev)) {
      return true;
    }
  }
  return false;
}

export function evaluateFootprintTerrain(
  rect: FootprintRect,
  view: FootprintTerrainView,
  requiresDeposit = -1,
): FootprintTerrainReport {
  if (
    rect.w <= 0 ||
    rect.h <= 0 ||
    rect.x < 0 ||
    rect.y < 0 ||
    rect.x + rect.w > view.width ||
    rect.y + rect.h > view.height
  ) {
    return {
      ok: false,
      outOfBounds: true,
      impassable: false,
      ramp: false,
      uneven: false,
      missingDeposit: false,
    };
  }

  let baseHeight: number | null = null;
  let impassable = false;
  let ramp = false;
  let uneven = false;
  let hasDeposit = requiresDeposit < 0;

  for (let dy = 0; dy < rect.h; dy += 1) {
    for (let dx = 0; dx < rect.w; dx += 1) {
      const cx = rect.x + dx;
      const cy = rect.y + dy;
      if (!view.passable(cx, cy)) {
        impassable = true;
      }
      if (view.isRamp(cx, cy)) {
        ramp = true;
      }
      const ch = view.heightAt(cx, cy);
      if (baseHeight === null) {
        baseHeight = ch;
      } else if (ch !== baseHeight) {
        uneven = true;
      }
      if (
        !hasDeposit &&
        view.depositAt !== undefined &&
        view.depositAt(cx, cy) === requiresDeposit
      ) {
        hasDeposit = true;
      }
    }
  }

  const missingDeposit = !hasDeposit;
  return {
    ok: !impassable && !ramp && !uneven && !missingDeposit,
    outOfBounds: false,
    impassable,
    ramp,
    uneven,
    missingDeposit,
  };
}

export function checkFootprintTerrain(
  rect: FootprintRect,
  view: FootprintTerrainView,
  requiresDeposit = -1,
): FootprintTerrainCode {
  const report = evaluateFootprintTerrain(rect, view, requiresDeposit);
  if (report.outOfBounds) return 'out_of_bounds';
  if (report.impassable || report.ramp) return 'terrain';
  if (report.uneven) return 'uneven';
  if (report.missingDeposit) return 'needs_deposit';
  return 'ok';
}
