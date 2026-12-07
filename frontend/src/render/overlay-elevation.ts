// Centralized ground-overlay Y offsets above terrainY (H-RP-06).
// Structure foundation pads top out at groundY + 0.08 (structure-gpu.ts);
// every ground ring, bracket, exclusion circle, and placement indicator must
// sit above +0.08 with >= 0.015 separation between stacked layers to clear
// 24-bit depth ULP (~0.0048) during telephoto Dolly-Zoom transitions.
export const OVERLAY_Y = {
  // Paved roads and road-works markers sit directly on terrain (never on
  // structure pads) with >= 0.015 separation between them.
  roadSurface: 0.03,
  roadWorks: 0.05,
  // Ground shadow discs under flying air units sit above foundation pads
  // (+0.08) and below unit selection rings (+0.11) by >= 0.015.
  airShadow: 0.095,
  // Pause markers (cancel/activate/deactivate) on footprints.
  pauseMarker: 0.095,
  // Logistics overlay links & capture point base rings (above +0.08 pads).
  logisticsLink: 0.095,
  captureBase: 0.095,
  // Move command click confirmation ripple marker.
  moveMarker: 0.095,
  // Squad & loose-unit command prediction overlays (swath -> ribbon -> nodes/ghosts).
  commandSwath: 0.098,
  commandRibbon: 0.112,
  commandNode: 0.122,
  // Unit selection rings (above airShadow by 0.015).
  unitRing: 0.11,
  // Capture progress arc (above captureBase by 0.015).
  captureArc: 0.11,
  // Road tool hover/selection/intercepted overlays (above logisticsLink by 0.015).
  roadToolLine: 0.11,
  // Ghost placement preview rings (disc -> service -> connect/links -> weapon)
  // separated by >= 0.015 to avoid telephoto depth fighting.
  ghostServiceDisc: 0.095,
  ghostServiceRing: 0.11,
  ghostConnectRing: 0.125,
  ghostLink: 0.128,
  ghostWeaponRing: 0.14,
  // Selection brackets/circles, logistics rings, & hostile exclusion circles.
  logisticsRing: 0.11,
  selectionBracket: 0.11,
  selectionCircle: 0.11,
  exclusionRing: 0.11,
} as const;
