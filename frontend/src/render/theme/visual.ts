// The game's single visual look: stylized industrial PBR daylight calibrated
// for HDR AgX tone mapping — crisp PMREM environment from procedural Rayleigh/Mie
// sky, camera-fitted texel-snapped shadows, temperate olive terrain, graphite pads,
// and Oklab perceptual finishing. Pure data consumed by the render layer.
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
  // Tactical 2D info treatment (弱化显示); the debug toggle gates it further.
  info2d: boolean;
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

// Calibrated for HDR AgX + environmentIntensity 0.95.
export const VISUAL: RenderVisual = {
  accent: '#FFE600',
  fogColor: '#485868',
  // Distance haze starts inside the playfield at overview distance —
  // the far fog merges into the horizon.
  hazeNear: 0.68,
  hazeFar: 1.75,
  info2d: false,
  lighting: {
    // Hemisphere fill stays restrained — primary ambient + specular come from PMREM sky.
    hemiSky: '#b8d6f2',
    hemiGround: '#3d4852',
    hemiIntensity: 0.28,
    sunColor: '#fff3dc',
    sunIntensity: 3.1,
    sunDir: [-0.52, 0.68, 0.48],
    rimColor: '#bcdaf2',
    rimIntensity: 0.32,
    rimDir: [0.58, 0.36, -0.52],
    shadow: true,
  },
  terrain: {
    // Temperate alpine-olive ramp calibrated for HDR AgX (avoids toxic yellow-green).
    rampLow: '#4a6741',
    rampHigh: '#789158',
    cliffColor: '#847e74',
    cliffStart: 0.52,
    cliffEnd: 0.8,
    gridStrength: 0.07,
    dirt: '#7c735e',
    slopeDarken: 0.22,
    edgeOcc: 0.12,
    edgeFadeDist: 14,
    // Wide hill ring so max zoom-out always sees land fading into haze.
    skirtCells: 34,
  },
  post: {
    aoIntensity: 1.35,
    aoRadius: 0.6,
    bloomIntensity: 0.28,
    bloomThreshold: 1.15,
    bloomRadius: 0.32,
    exposure: 1.08,
    contrast: 1.06,
    saturation: 1.08,
  },
  materials: {
    unitBody: '#dcded6',
    unitTrim: '#282d33',
    structureBody: '#dedfd8',
    structureTrim: '#2b3036',
    unitEmissive: 'faction',
    structureEmissive: '#ff9d2e',
    emissiveBoost: 2.4,
    roughness: 0.36,
    metalness: 0.06,
    slotRoughness: [0.34, 0.4, 0.38, 0.22],
    slotMetalness: [0.05, 0.78, 0.14, 0.0],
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
    top: '#6fa4d8',
    horizon: '#dce7ef',
    bottom: '#2c3540',
    platform: '#6b7d63',
    platformFadeStart: 0.5,
    platformFadeEnd: 1.05,
    haze: '#d4e1ea',
  },
  geometry: { bevel: 0.04 },
  pad: {
    color: '#32373d',
    edge: '#4b535c',
    roughness: 0.68,
    metalness: 0.22,
    envMapIntensity: 1,
    margin: -0.02,
    height: 0.12,
    emissiveBoost: 0,
  },
};
