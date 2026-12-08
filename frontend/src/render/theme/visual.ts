// The game's single visual look: stylized industrial PBR daylight calibrated
// for Zero-Toe Khronos PBR Neutral tone mapping — crisp sun-free PMREM sky
// with sunlit ground bounce, camera-fitted texel-snapped shadows, clean meadow
// terrain, readable slate-concrete pads, and translucent aerial FoW.
import {
  CANONICAL_DANGER_RED,
  CANONICAL_MOVE_MARKER,
  CANONICAL_WARN_AMBER,
} from '../../client/palette';

interface VisualLighting {
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  // Sun direction is expressed as an offset in map-diagonal units from the
  // map centre (x east, y up, z south).
  sunColor: string;
  sunIntensity: number;
  sunDir: readonly [number, number, number];
  rimColor: string;
  rimIntensity: number;
  rimDir: readonly [number, number, number];
  shadow: boolean;
}

interface VisualTerrain {
  // Height ramp: ground albedo is mixed between rampLow and rampHigh by
  // normalized terrain height.
  rampLow: string;
  rampHigh: string;
  cliffColor: string;
  // normal.y smoothstep range over which the cliff color blends in.
  cliffStart: number;
  cliffEnd: number;
  gridStrength: number;
  slopeDarken: number;
  // Dirt/gravel macro patches blended over the ramp (undefined = off).
  dirt?: string | undefined;
  // Edge occlusion: fraction of darkening at the map border, fading inward
  // over edgeFadeDist cells.
  edgeOcc: number;
  edgeFadeDist: number;
  // Out-of-bounds terrain skirt: distance in cells the noise-hill skirt
  // extends past the map rect, fading into the horizon haze (0 = off).
  skirtCells: number;
}

interface VisualPost {
  aoIntensity: number;
  aoRadius: number;
  bloomIntensity: number;
  bloomThreshold: number;
  bloomRadius: number;
  exposure: number;
  // Grade: contrast multiplier around mid-grey, saturation scale.
  contrast: number;
  saturation: number;
}

interface VisualMaterials {
  // Faction-accent scheme: neutral bodies, faction color reserved for
  // accents, plus emissive light details that feed bloom.
  unitBody: string;
  // Dark undercarriage / treads on robot silhouettes.
  unitTrim: string;
  structureBody: string;
  structureTrim: string;
  // 'faction' = per-instance faction color; otherwise a fixed hex.
  unitEmissive: 'faction' | (string & {});
  structureEmissive: 'faction' | (string & {});
  // Emissive intensity multiplier so the detail clears the bloom threshold.
  emissiveBoost: number;
  roughness: number;
  metalness: number;
  // Per-material-slot [body, trim, accent, emissive] PBR roughness/metalness.
  slotRoughness: readonly [number, number, number, number];
  slotMetalness: readonly [number, number, number, number];
  // Procedural surface detail (0 = off): panel seams, hazard stripes on
  // accent trim, printed-code decal on top faces.
  detail: number;
}

interface VisualMarkers {
  accent: string;
  secondary: string;
  danger: string;
  warn: string;
  invalid: string;
  link: string;
  move: string;
  service: string;
  connect: string;
  hover: string;
  cellHover: string;
  neutral: string;
  tracer: string;
  tracerHoming: string;
  tracerBallistic: string;
  hostileGlyph: string;
}

interface VisualBackground {
  // Dome gradient: zenith → horizon → below-horizon.
  top: string;
  horizon: string;
  bottom: string;
  // Far ground platform under/around the map, fading out radially.
  platform: string;
  platformFadeStart: number;
  platformFadeEnd: number;
  // Scene fog color for distance haze toward the horizon ('' = none).
  haze: string;
}

interface VisualGeometry {
  // Uniform chamfer/bevel radius applied to structure MeshBuilder boxes, in
  // unit-box space (0 = sharp edges).
  bevel: number;
}

// Foundation pad under each structure: a graphite slab fitted inside
// the logical footprint with an emissive edge trim — what separates
// industry from nature without overlapping adjacent structures.
interface VisualPad {
  color: string;
  edge: string;
  roughness: number;
  metalness: number;
  envMapIntensity: number;
  // Margin applied on each side of the logical footprint, in cells (negative insets cleanly).
  margin: number;
  height: number;
  emissiveBoost: number;
}

export interface RenderVisual {
  accent: string;
  fogColor: string;
  // Horizon haze: scene-fog near/far in map-diagonal units.
  hazeNear: number;
  hazeFar: number;
  lighting: VisualLighting;
  terrain: VisualTerrain;
  post: VisualPost;
  background: VisualBackground;
  materials: VisualMaterials;
  markers: VisualMarkers;
  scatter: { density: number };
  geometry: VisualGeometry;
  pad: VisualPad;
}

// Calibrated for Battle Zero-Toe PBR Neutral + environmentIntensity 0.48.
export const VISUAL: RenderVisual = {
  accent: '#FFE600',
  fogColor: '#384b62',
  // Distance haze starts inside the playfield at overview distance —
  // the far fog merges into the horizon.
  hazeNear: 0.68,
  hazeFar: 1.75,
  lighting: {
    // Sun-free azure sky + meadow ground bounce vs cross-back-left sunlight (~3.8:1 key/fill ratio).
    hemiSky: '#bce0fa',
    hemiGround: '#647c54',
    hemiIntensity: 0.24,
    sunColor: '#fff3dc',
    sunIntensity: 3.5,
    sunDir: [-0.56, 0.66, -0.42],
    rimColor: '#c4e0fa',
    rimIntensity: 0.14,
    rimDir: [0.56, 0.36, 0.58],
    shadow: true,
  },
  terrain: {
    // Clean, sunny spring-meadow ramp calibrated for linear daylight PBR Neutral.
    rampLow: '#588a41',
    rampHigh: '#8eb864',
    cliffColor: '#9e9482',
    cliffStart: 0.52,
    cliffEnd: 0.8,
    gridStrength: 0.07,
    dirt: '#8e846b',
    slopeDarken: 0.2,
    edgeOcc: 0.1,
    edgeFadeDist: 14,
    // Progressive rolling hill landscape reaching the true 380m horizon.
    skirtCells: 340,
  },
  post: {
    aoIntensity: 0.95,
    aoRadius: 0.55,
    bloomIntensity: 0.24,
    bloomThreshold: 1.08,
    bloomRadius: 0.3,
    exposure: 1.04,
    contrast: 1.06,
    saturation: 1.1,
  },
  materials: {
    unitBody: '#e2e3dc',
    unitTrim: '#3c4450',
    structureBody: '#e4e3dc',
    structureTrim: '#3e4752',
    unitEmissive: 'faction',
    structureEmissive: '#ff9d2e',
    emissiveBoost: 2.4,
    roughness: 0.36,
    metalness: 0.06,
    slotRoughness: [0.32, 0.44, 0.36, 0.2],
    slotMetalness: [0.04, 0.38, 0.12, 0.0],
    detail: 1,
  },
  markers: {
    accent: '#FFE600',
    secondary: '#1f2123',
    danger: CANONICAL_DANGER_RED,
    warn: CANONICAL_WARN_AMBER,
    invalid: CANONICAL_DANGER_RED,
    link: '#ff9a2a',
    move: CANONICAL_MOVE_MARKER,
    service: '#7fd4ff',
    connect: '#7be8b8',
    hover: '#d8e8ff',
    cellHover: '#94b8d8',
    neutral: '#8890a0',
    tracer: '#ffd24f',
    tracerHoming: '#66e3ff',
    tracerBallistic: '#ff9d42',
    hostileGlyph: '#ff8a80',
  },
  scatter: { density: 0.55 },
  background: {
    top: '#2a76d8',
    horizon: '#edf4fb',
    bottom: '#dce9f6',
    platform: '#edf4fb',
    platformFadeStart: 0.5,
    platformFadeEnd: 1.05,
    haze: '#e6f0fa',
  },
  geometry: { bevel: 0.04 },
  pad: {
    color: '#38404b',
    edge: '#566272',
    roughness: 0.64,
    metalness: 0.22,
    envMapIntensity: 1,
    margin: -0.02,
    height: 0.12,
    emissiveBoost: 0,
  },
};
