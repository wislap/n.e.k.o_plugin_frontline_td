// Capture mode (?capture=<preset>): deterministic screenshot support for
// tooling/shots.ts. Active only when the query param names a preset; the
// module is inert otherwise and every consumer branches through these
// exports (never re-parses location.search).
//
// Determinism comes from four pins:
// - fixed match seed (main.tsx reads it instead of Date.now()),
// - renderNowMs() frozen at CAPTURE_TIME_MS, so every animation, pulse
//   and interpolation phase renders the same value,
// - the sim paused at the first snapshot (set_speed 0), and the client
//   keeps that first snapshot pinned — later frames are ignored, so the
//   rendered tick can never drift between runs,
// - a named camera preset applied before the first frame (main.tsx), so
//   the pose is exact with no transition in flight.
type CapturePreset =
  | 'open'
  | 'near'
  | 'far'
  | 'build'
  | 'tactical'
  | 'lookdev'
  | 'lookdev_close'
  | 'horizon'
  | 'fow3'
  | 'edge'
  | 'sea'
  | 'canyon'
  | 'citadel'
  | 'tactical3';

export interface CaptureSpec {
  readonly preset: CapturePreset;
  readonly seed: number;
  readonly cameraMode: 'spectate' | 'tactical';
  readonly interactionMode: 'command' | 'build' | 'logistics';
  readonly center: 'start' | 'map' | { readonly x: number; readonly y: number };
  // Spectate zoom (world distance); null = keep the resolved default.
  readonly zoom: number | null;
  readonly scenarioId?: string | undefined;
  readonly yaw?: number | undefined;
  readonly pitchOffsetDeg?: number | undefined;
  readonly fowDemo?: boolean | undefined;
}

const CAPTURE_SEED = 0x5eedca7;
const CAPTURE_TIME_MS = 60_000;
const CAPTURE_NEAR_DIST = 12;
const CAPTURE_FAR_DIST = 80;

const PRESETS: Record<CapturePreset, Omit<CaptureSpec, 'preset' | 'seed'>> = {
  open: { cameraMode: 'spectate', interactionMode: 'command', center: 'start', zoom: null },
  near: {
    cameraMode: 'spectate',
    interactionMode: 'command',
    center: 'start',
    zoom: CAPTURE_NEAR_DIST,
  },
  far: {
    cameraMode: 'spectate',
    interactionMode: 'command',
    center: 'map',
    zoom: CAPTURE_FAR_DIST,
  },
  build: { cameraMode: 'tactical', interactionMode: 'build', center: 'start', zoom: null },
  tactical: {
    cameraMode: 'tactical',
    interactionMode: 'command',
    center: 'start',
    zoom: null,
  },
  lookdev: {
    cameraMode: 'spectate',
    interactionMode: 'command',
    center: { x: 25.5, y: 50.5 },
    zoom: 30,
  },
  lookdev_close: {
    cameraMode: 'spectate',
    interactionMode: 'command',
    center: { x: 18.0, y: 53.0 },
    zoom: 16,
  },
  horizon: {
    cameraMode: 'spectate',
    interactionMode: 'command',
    center: { x: 24, y: 46 },
    zoom: 24,
    yaw: 0.34,
    pitchOffsetDeg: -45,
    fowDemo: true,
  },
  fow3: {
    cameraMode: 'spectate',
    interactionMode: 'command',
    center: { x: 30, y: 44 },
    zoom: 36,
    yaw: 0,
    pitchOffsetDeg: -10,
    fowDemo: true,
  },
  edge: {
    cameraMode: 'spectate',
    interactionMode: 'command',
    center: { x: 56, y: 15 },
    zoom: 26,
    yaw: 0.14,
    pitchOffsetDeg: -45,
    fowDemo: true,
  },
  sea: {
    cameraMode: 'spectate',
    interactionMode: 'command',
    center: { x: 24, y: 44 },
    zoom: 34,
    scenarioId: 'frontline_td:sector_archipelago_04',
    yaw: 0.48,
    pitchOffsetDeg: -45,
    fowDemo: true,
  },
  canyon: {
    cameraMode: 'spectate',
    interactionMode: 'command',
    center: { x: 30, y: 36 },
    zoom: 32,
    scenarioId: 'frontline_td:sector_canyon_02',
    yaw: 0.24,
    pitchOffsetDeg: -45,
    fowDemo: true,
  },
  citadel: {
    cameraMode: 'spectate',
    interactionMode: 'command',
    center: { x: 36, y: 36 },
    zoom: 34,
    scenarioId: 'frontline_td:sector_citadel_03',
    yaw: 0.2,
    pitchOffsetDeg: -45,
    fowDemo: true,
  },
  tactical3: {
    cameraMode: 'tactical',
    interactionMode: 'command',
    center: { x: 34, y: 44 },
    zoom: null,
    fowDemo: true,
  },
};

function isCapturePreset(raw: string): raw is CapturePreset {
  return Object.hasOwn(PRESETS, raw);
}

export function parseCapture(search: string): CaptureSpec | null {
  const raw = new URLSearchParams(search).get('capture');
  if (raw === null || !isCapturePreset(raw)) {
    return null;
  }
  return { preset: raw, seed: CAPTURE_SEED, ...PRESETS[raw] };
}

const spec = parseCapture(typeof location === 'undefined' ? '' : location.search);

export function getCapture(): CaptureSpec | null {
  return spec;
}

export function isCaptureMode(): boolean {
  return spec !== null;
}

// Visual animation clock: every pulse/wind/interp site on the render
// path reads this instead of performance.now so frames always draw the
// same time-driven phase. The real performance.now must stay untouched —
// R3F's frame clock depends on it, and freezing it stalls the loop on a
// partially-built scene.
export function renderNowMs(): number {
  return spec !== null ? CAPTURE_TIME_MS : performance.now();
}
