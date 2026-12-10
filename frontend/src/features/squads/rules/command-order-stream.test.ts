import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { toFactionId, toTick } from '../../../core/index';
import { buildKnownBlockerGrid, type CorridorSample } from '../../pathing/rules/index';
import { VISION_STATE_LAYER_ID } from '../../vision/protocol';
import {
  ENGAGE_COLOR,
  FOG_COLOR,
  MOVE_COLOR,
  PREVIEW_COLOR,
  type CommandRibbonPolyline,
} from './command-order-types';
import {
  bakeCorridorPlan,
  emitBakedCorridorRails,
  emitBakedFileLanes,
} from './command-order-stream';

const db = loadContent();
const map = db.maps.list[0];
if (map === undefined) {
  throw new Error('required map content missing');
}
const halfFogVision = new Uint8Array(map.width * map.height);
for (let y = 0; y < map.height; y++) {
  for (let x = 0; x < Math.min(15, map.width); x++) {
    halfFogVision[y * map.width + x] = 1;
  }
}
const halfFogGrid = buildKnownBlockerGrid(
  db,
  map,
  {
    tick: toTick(1),
    observer: toFactionId(1),
    channels: {},
    events: [],
    layers: { [`${VISION_STATE_LAYER_ID}#1`]: halfFogVision },
    changedLayers: [`${VISION_STATE_LAYER_ID}#1`],
  },
  1,
);

// Straight corridor along +x (lateral axis = +y) with a 0.8-wide choke at x in [9, 11].
function chokeCorridor(withFogEnd = false): CorridorSample[] {
  const out: CorridorSample[] = [];
  for (let x = 0; x <= 20; x++) {
    const choke = x >= 9 && x <= 11;
    out.push({
      x,
      y: 0,
      arc: x,
      tx: 1,
      ty: 0,
      leftW: choke ? 0.8 : 3,
      rightW: choke ? 0.8 : 3,
      aperture: 1,
      inFog: withFogEnd && x >= 15,
      speedFactor: 1,
    });
  }
  return out;
}

// 3 files (y = -2, 0, 2) x 2 ranks (x = -1, 1), with slight lateral jitter inside a file.
const UNITS = [
  { x: -1, y: -2 },
  { x: -1, y: 0.1 },
  { x: -1, y: 2 },
  { x: 1, y: -1.9 },
  { x: 1, y: 0 },
  { x: 1, y: 2.1 },
];

function yNear(r: CommandRibbonPolyline, x: number): number {
  let best = r.points[0];
  for (const p of r.points) {
    if (best === undefined || Math.abs(p.x - x) < Math.abs(best.x - x)) best = p;
  }
  return best?.y ?? Number.NaN;
}

describe('baked corridor plan (file lanes + constant-width outer rails)', () => {
  const plan = bakeCorridorPlan(chokeCorridor(), 3, UNITS);
  if (plan === null) {
    throw new Error('expected non-null baked plan');
  }
  const ribbons: CommandRibbonPolyline[] = [];
  emitBakedFileLanes(ribbons, plan, plan.bakedFrontPad, plan.totalArc - 2.5, '#ffffff', 1, 2.5);
  const byY = [...ribbons].sort((a, b) => yNear(a, 4) - yNear(b, 4));

  it('merges units sharing a lateral lane into one file line (3 files, not 6 unit lines)', () => {
    expect(ribbons).toHaveLength(3);
    expect(ribbons.every((r) => r.dashMode === 4)).toBe(true);
  });

  it('keeps several evenly spaced files for a loose blob instead of chaining into one', () => {
    const blob = Array.from({ length: 24 }, (_, i) => ({
      x: (i % 4) - 1.5 + ((i * 7) % 5) * 0.08,
      y: Math.floor(i / 4) * 0.85 - 2.1 + ((i * 3) % 4) * 0.11,
    }));
    const blobPlan = bakeCorridorPlan(chokeCorridor(), 3, blob);
    expect(blobPlan).not.toBeNull();
    const out: CommandRibbonPolyline[] = [];
    if (blobPlan !== null) {
      emitBakedFileLanes(
        out,
        blobPlan,
        blobPlan.bakedFrontPad,
        blobPlan.totalArc - 2.5,
        '#ffffff',
        1,
        2.5,
      );
    }
    expect(out.length).toBeGreaterThanOrEqual(4);
    expect(out.length).toBeLessThanOrEqual(7);
  });

  it('starts every file at the baked front pad and stops at the clipped end', () => {
    for (const r of ribbons) {
      const first = r.points[0];
      const last = r.points.at(-1);
      expect(first?.x).toBeCloseTo(1.7, 6);
      expect(last?.x).toBeCloseTo(20 - 2.5, 6);
    }
  });

  it('compresses outer files inside the choke and keeps them wide in the open', () => {
    const [left, , right] = byY;
    for (const r of [left, right]) {
      if (r === undefined) throw new Error('missing file');
      expect(Math.abs(yNear(r, 4))).toBeGreaterThan(1.2);
      expect(Math.abs(yNear(r, 10))).toBeLessThanOrEqual(0.8 + 1e-6);
    }
  });

  it('never lets files cross: lateral order is preserved along the whole route', () => {
    for (const x of [3, 6, 10, 14, 17]) {
      const ys = byY.map((r) => yNear(r, x));
      expect(ys[0]).toBeLessThan(ys[1] ?? Number.NaN);
      expect(ys[1]).toBeLessThan(ys[2] ?? Number.NaN);
    }
  });

  it('uses the shared spine arc so rank dots line up across files', () => {
    for (const r of ribbons) {
      const atTen = r.points.find((p) => Math.abs(p.x - 10) < 1e-6);
      expect(atTen?.arc).toBeCloseTo(10, 6);
    }
  });

  it('keeps unclipped tail vertices byte-identical as consumedArc advances', () => {
    const advanced: CommandRibbonPolyline[] = [];
    emitBakedFileLanes(
      advanced,
      plan,
      5.25 + plan.bakedFrontPad,
      plan.totalArc - 2.5,
      '#ffffff',
      1,
      2.5,
    );
    expect(advanced).toHaveLength(ribbons.length);
    const advByY = [...advanced].sort((a, b) => yNear(a, 14) - yNear(b, 14));
    for (let i = 0; i < byY.length; i++) {
      const baseTail = (byY[i]?.points ?? []).filter((p) => p.arc > 7.5);
      const advTail = (advByY[i]?.points ?? []).filter((p) => p.arc > 7.5);
      expect(advTail).toEqual(baseTail);
    }
  });

  it('emits constant-world-width outer rails with amber chokes and shared fog seams', () => {
    const fogPlan = bakeCorridorPlan(chokeCorridor(true), 3, UNITS);
    expect(fogPlan).not.toBeNull();
    if (fogPlan === null) return;

    const rails: CommandRibbonPolyline[] = [];
    emitBakedCorridorRails(
      rails,
      halfFogGrid,
      fogPlan,
      0,
      fogPlan.totalArc - 2,
      MOVE_COLOR,
      0.92,
      false,
    );
    expect(rails.length).toBeGreaterThanOrEqual(4);

    // Every rail uses constant world halfWidth and static flowSpeed = 0 (no shimmer ripple).
    const baseWidth = rails[0]?.halfWidth;
    expect(baseWidth).toBeGreaterThan(0);
    expect(rails.every((r) => r.halfWidth === baseWidth && r.flowSpeed === 0)).toBe(true);

    // Open cyan, choke amber ENGAGE_COLOR, and fog grey FOG_COLOR dashed tail all present.
    expect(rails.some((r) => r.color === MOVE_COLOR && r.dashMode === 0)).toBe(true);
    expect(rails.some((r) => r.color === ENGAGE_COLOR && r.dashMode === 0)).toBe(true);
    expect(
      rails.some(
        (r) => r.color === FOG_COLOR && r.dashMode === 1 && r.points.some((p) => p.arc >= 15),
      ),
    ).toBe(true);

    // Side rails connect end-to-start with zero gap at every state transition.
    const leftSide = rails
      .filter((r) => (r.points[0]?.y ?? 0) > 0)
      .sort((a, b) => (a.points[0]?.arc ?? 0) - (b.points[0]?.arc ?? 0));
    expect(leftSide.length).toBeGreaterThanOrEqual(3);
    for (let i = 0; i + 1 < leftSide.length; i++) {
      const endPt = leftSide[i]?.points.at(-1);
      const nextStart = leftSide[i + 1]?.points[0];
      expect(endPt?.x).toBeCloseTo(nextStart?.x ?? Number.NaN, 5);
      expect(endPt?.y).toBeCloseTo(nextStart?.y ?? Number.NaN, 5);
    }

    const previewRails: CommandRibbonPolyline[] = [];
    emitBakedCorridorRails(
      previewRails,
      halfFogGrid,
      fogPlan,
      0,
      fogPlan.totalArc - 2,
      PREVIEW_COLOR,
      0.92,
      true,
    );
    expect(previewRails.every((r) => r.dashMode === 1 && r.flowSpeed === 0)).toBe(true);
    expect(previewRails.some((r) => r.color === PREVIEW_COLOR)).toBe(true);
    expect(previewRails.some((r) => r.color === FOG_COLOR)).toBe(true);
  });

  it('inherits file count and lateral spacing across a 90-degree waypoint turn', () => {
    const basePlan = bakeCorridorPlan(chokeCorridor(), 3, UNITS);
    expect(basePlan).not.toBeNull();
    if (basePlan === null) return;
    expect(basePlan.files).toHaveLength(3);

    // Leg 1 turns 90 degrees (+y) with same wide x-deep/y-narrow starting cluster.
    const turnSamples: CorridorSample[] = Array.from({ length: 12 }, (_, y) => ({
      x: 20,
      y,
      arc: y,
      tx: 0,
      ty: 1,
      leftW: 3,
      rightW: 3,
      aperture: 1,
      inFog: false,
      speedFactor: 1,
    }));
    const uninherited = bakeCorridorPlan(turnSamples, 3, UNITS);
    const inherited = bakeCorridorPlan(turnSamples, 3, UNITS, basePlan);
    expect(uninherited?.files.length).toBeLessThan(3);
    expect(inherited?.files).toHaveLength(3);
    expect(inherited?.bakedFrontPad).toBe(0);
    expect(inherited?.clusterHalfW).toBeCloseTo(basePlan.clusterHalfW, 6);
  });
});
