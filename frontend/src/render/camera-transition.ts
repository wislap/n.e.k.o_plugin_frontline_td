// Live per-frame camera mode transition state written by CameraRig
// (FRAME_PRIORITY.BATTLE_CAMERA) and read by lighting, post, fog, and scene
// layers (priority 0) in the same frame — stored per renderer in a WeakMap so
// <Canvas> remounts never inherit stale transition state.
import { SPECTATE_PITCH_DEG } from '../client/camera-math';

export interface CameraTransitionState {
  // 0 = pure 3D spectate, 1 = settled 2D tactical, (0, 1) = transitioning.
  blend: number;
  // Extra camera pullback distance beyond the base 3D spectate distance
  // during Dolly-Zoom telephoto narrowing (0 in pure 3D or settled ortho).
  extraDist: number;
  // Current visual pitch in degrees (smoothly eased between 3D pitch and 90°).
  visualPitchDeg: number;
  // Tactical info 2D factor shared by terrain, scatter, background, structures, and units.
  info2d: number;
}

const DEFAULT_RENDERER_KEY: object = {};
const transitionByRenderer = new WeakMap<object, CameraTransitionState>();
let activeRendererKey: object = DEFAULT_RENDERER_KEY;

function createInitialState(): CameraTransitionState {
  return {
    blend: 0,
    extraDist: 0,
    visualPitchDeg: SPECTATE_PITCH_DEG,
    info2d: 0,
  };
}

function resolveTransitionState(rendererKey?: object | null): CameraTransitionState {
  const key = rendererKey ?? activeRendererKey;
  let state = transitionByRenderer.get(key);
  if (state === undefined) {
    state = createInitialState();
    transitionByRenderer.set(key, state);
  }
  return state;
}

export function activateCameraTransitionRenderer(rendererKey: object | null): void {
  activeRendererKey = rendererKey ?? DEFAULT_RENDERER_KEY;
}

export const cameraTransitionState: CameraTransitionState = {
  get blend() {
    return resolveTransitionState().blend;
  },
  set blend(value: number) {
    resolveTransitionState().blend = value;
  },
  get extraDist() {
    return resolveTransitionState().extraDist;
  },
  set extraDist(value: number) {
    resolveTransitionState().extraDist = value;
  },
  get visualPitchDeg() {
    return resolveTransitionState().visualPitchDeg;
  },
  set visualPitchDeg(value: number) {
    resolveTransitionState().visualPitchDeg = value;
  },
  get info2d() {
    return resolveTransitionState().info2d;
  },
  set info2d(value: number) {
    resolveTransitionState().info2d = value;
  },
};

export function writeCameraTransitionState(
  blend: number,
  extraDist: number,
  visualPitchDeg: number,
  info2d = 0,
  rendererKey?: object | null,
): void {
  const state = resolveTransitionState(rendererKey);
  state.blend = blend;
  state.extraDist = extraDist;
  state.visualPitchDeg = visualPitchDeg;
  state.info2d = info2d;
}
