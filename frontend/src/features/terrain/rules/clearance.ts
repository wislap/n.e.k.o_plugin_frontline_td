// Single-tier (1x1 cell) footprint-anchor coordinate math.
// Pure deterministic helpers shared by terrain, pathing, movement, and squads.

export function clearanceAnchorCell(worldCoord: number, extent?: number): number {
  const clamped = Math.max(0, Math.floor(worldCoord));
  if (extent === undefined) {
    return clamped;
  }
  return Math.min(Math.max(0, extent - 1), clamped);
}

export function clearanceAnchorCenter(anchorCell: number): number {
  return anchorCell + 0.5;
}
