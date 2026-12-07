import { describe, expect, it } from 'vitest';
import { contentId } from '../../../core/index';
import type { ResolvedSurface } from '../../../content/load';
import {
  GATE_CLEAR_INSET,
  clearanceAnchorCell,
  clearanceAnchorCenter,
  computeApertureProfile,
  createPassabilityGridView,
  lineWalkableOnGrid,
  probeLateralClearance,
  separationCellKey,
  snapPassableCell,
  type PassabilityGridData,
} from './index';

const SURFACES: ResolvedSurface[] = [
  { id: contentId('a:grass'), index: 0, costs: [10, 10], speedBp: 10000, color: '#000' },
  { id: contentId('a:rock'), index: 1, costs: [-1, 10], speedBp: 10000, color: '#333' },
];

function makeData(
  width: number,
  height: number,
  surfaceRows?: number[],
  blockedCells?: number[],
): PassabilityGridData {
  const n = width * height;
  return {
    width,
    height,
    heights: new Uint8Array(n),
    surfaces: Uint16Array.from(surfaceRows ?? new Array<number>(n).fill(0)),
    ramps: new Uint8Array(n),
    surfaceList: SURFACES,
    movementClasses: [
      { ignoresBlockers: false, ignoresHeight: false, ignoresSurfaceSlow: false, layer: 'ground' },
      { ignoresBlockers: true, ignoresHeight: true, ignoresSurfaceSlow: true, layer: 'air' },
    ],
    blocked: Uint8Array.from(blockedCells ?? new Array<number>(n).fill(0)),
  };
}

describe('clearance rules (single-tier 1x1)', () => {
  it('maps world <-> anchor <-> center and clamps bounds', () => {
    expect(clearanceAnchorCell(4.0)).toBe(4);
    expect(clearanceAnchorCell(4.5)).toBe(4);
    expect(clearanceAnchorCell(4.99)).toBe(4);
    expect(clearanceAnchorCell(5.5)).toBe(5);
    expect(clearanceAnchorCenter(4)).toBe(4.5);
    expect(clearanceAnchorCenter(5)).toBe(5.5);
    expect(clearanceAnchorCell(clearanceAnchorCenter(4))).toBe(4);

    expect(clearanceAnchorCell(-0.1)).toBe(0);
    expect(clearanceAnchorCell(15.9, 16)).toBe(15);
    expect(clearanceAnchorCell(20, 16)).toBe(15);
  });

  it('provides PassabilityGridView, line walk, lateral probe, aperture, and goal snap primitives', () => {
    // 5x5 with rock wall at x=2 except gap at y=2
    const surfaces = new Array<number>(25).fill(0);
    for (let y = 0; y < 5; y++) {
      if (y !== 2) {
        surfaces[y * 5 + 2] = 1;
      }
    }
    const view = createPassabilityGridView(makeData(5, 5, surfaces));
    expect(view.passable(2, 2, 0)).toBe(true);
    expect(view.passable(2, 1, 0)).toBe(false);
    expect(view.passable(2, 1, 1)).toBe(true); // air ignores rock/blockers
    expect(view.separationLayer(0)).toBe(0);
    expect(view.separationLayer(1)).toBe(1);
    expect(separationCellKey(0, 12)).not.toBe(separationCellKey(1, 12));

    expect(lineWalkableOnGrid(view, 0, 0.5, 2.5, 4.5, 2.5)).toBe(true);
    expect(lineWalkableOnGrid(view, 0, 0.5, 1.5, 4.5, 1.5)).toBe(false);

    // Inside the 1-cell gap at (2.5, 2.5), north d=0.5 lands on y=2.0 (cell 2, passable)
    // before hitting wall y=1 at d=1.0, while south d=0.5 lands immediately on wall y=3.
    expect(probeLateralClearance(view, 0, 2.5, 2.5, 0, -1)).toBe(0.5);
    expect(probeLateralClearance(view, 0, 2.5, 2.5, 0, 1)).toBe(0);
    // In open column x=0, lateral probe south from y=0.5 clears 3.5+ cells.
    expect(probeLateralClearance(view, 0, 0.5, 0.5, 0, 1)).toBeGreaterThanOrEqual(3.5);

    // Goal snap onto rock cell (2, 1) snaps to nearest passable neighbor toward (0.5, 1.5) -> (1, 1).
    const snapped = snapPassableCell(view, 0, 2.5, 1.5, 0.5, 1.5, 4);
    expect(snapped).toEqual({ gx: 1, gy: 1 });

    // Aperture profile uses already-inset halfW without double-deducting GATE_CLEAR_INSET.
    const arcs = [0, 1.5, 3.0];
    const halfWidths = [1.0 - GATE_CLEAR_INSET, 1.0 - GATE_CLEAR_INSET, 1.0 - GATE_CLEAR_INSET];
    const out = new Float64Array(3);
    computeApertureProfile(arcs, halfWidths, 3, 1.0, out, 0);
    expect(out[0]).toBeCloseTo(1.0 - GATE_CLEAR_INSET, 6);
  });
});
