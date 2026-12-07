// Supercover continuous sub-cell grid line walk between two world points:
// the straight segment may be steered directly only when every cell-to-cell
// step along it is legal for the movement class (stepCost >= 0; stepCost
// already enforces no corner cutting on diagonals).
import { clearanceAnchorCell, lineWalkableOnGrid } from '../../terrain/rules/index';
import type { TerrainApi } from '../../terrain/sim/index';

export function canStep(
  terrain: TerrainApi,
  cls: number,
  ccx: number,
  ccy: number,
  tx: number,
  ty: number,
): boolean {
  if (tx < 0 || ty < 0 || tx >= terrain.width || ty >= terrain.height) {
    return false;
  }
  const tcx = clearanceAnchorCell(tx);
  const tcy = clearanceAnchorCell(ty);
  return (tcx === ccx && tcy === ccy) || terrain.stepCost(ccx, ccy, tcx, tcy, cls) >= 0;
}

export function lineWalkable(
  terrain: TerrainApi,
  cls: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): boolean {
  return lineWalkableOnGrid(terrain, cls, x0, y0, x1, y1);
}
