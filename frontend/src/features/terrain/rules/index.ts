export { clearanceAnchorCell, clearanceAnchorCenter } from './clearance';
export {
  CORRIDOR_WIDTH_GROWTH,
  GATE_CLEAR_INSET,
  MAX_CORRIDOR_HALF_W,
  computeApertureProfile,
  lineWalkableOnGrid,
  probeLateralClearance,
  snapPassableCell,
} from './corridor';
export { heightStepPassable } from './edge';
export {
  createPassabilityGridView,
  gridHeightAt,
  gridInBounds,
  gridIsRamp,
  gridPassable,
  gridSeparationLayer,
  gridStaticPassable,
  gridStepCost,
  separationCellKey,
  type MovementClassCapabilities,
  type PassabilityGridData,
  type PassabilityGridView,
} from './passability';
export { spiralOffsets } from './spiral';
