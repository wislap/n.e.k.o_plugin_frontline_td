// Shared 3-tier deploy-dive progression, scale-matched handoff kinematics,
// dual-buffer GPU portal state, & battle shader-compile readiness state:
// keeps StageTransitionDirector, HubAvatarRig, CameraRig, PostEffects,
// TerrainMesh, and ThemeBackground synchronized without import cycles.
export type BattlePrewarmResult =
  'compiled' | 'skipped-software' | 'skipped-webgl' | 'degraded' | 'cancelled';

export const DIVE_MIDPOINT_RATIO = 0.5;
export const EXIT_RISE_MIDPOINT = 0.45;
export const HANDOFF_DIST_SCALE = 1.48;
export const HANDOFF_PITCH_ADD_DEG = 9;
export const DIORAMA_MAX_RADIUS = 0.9;
export const DIORAMA_BASE_Y = 0.995;
export const DIORAMA_PLATEAU_STEP_M = 0.062;

// Canonical War Table tactical diorama surface classification codes shared
// across app/hub-view-model and render/hub/war-table-hologram-{geo,water}.
export const HUB_SURFACE_GROUND = 0;
export const HUB_SURFACE_DEEP_WATER = 1;
export const HUB_SURFACE_SHALLOW_WATER = 2;
export const HUB_SURFACE_FOREST = 3;
export const HUB_SURFACE_ROCK = 4;
export const HUB_SURFACE_ORE = 5;

const DIVE_MIDPOINT_HOLD_EPSILON = 0.001;
export const STAGE_COMPILE_SAFETY_CAP_MS = 2500;
const MAX_DIVE_STEP_SEC = 0.05;
// Preserve at least a third of the normal arrival arc after a very late
// handoff, subject to the wall-clock safety cap.
const MAX_ARRIVAL_RATE = 3;

export type StageCameraOwner = 'hub' | 'battle';

// Single per-frame camera ownership & exit-rise progress written once by
// StageTransitionDirector (-510) and consumed by CameraRig (-500),
// HubAvatarRig (-490), PostEffects, and BattleWorldPortal.
// Pitfall: NEVER derive live frame camera/scene selection from async React state
// (`useState`/`useEffect`) during Deploy Dive or Exit Rise — React commits lag
// `useFrame` by 1 frame at the transition midpoint, causing a 1-frame split-brain
// flash (rendering the Hub scene through the Battle camera or vice versa).
export const stageCameraOwnerState: { owner: StageCameraOwner } = { owner: 'hub' };
export const stageExitRiseState = { progress: 0 };

export const stageMaterializeState = { value: 1 };

export const stageDiveState: {
  progress: number;
  holdDirectFrame: boolean;
  matchKey: number;
  prewarm: Exclude<BattlePrewarmResult, 'cancelled'> | null;
} = {
  progress: 0,
  holdDirectFrame: false,
  matchKey: -1,
  prewarm: null,
};

export const stagePortalState = {
  captureRequested: false,
  captured: false,
  active: false,
  progress: 0,
  zoomRatio: 1,
  originX: 0.5,
  originY: 0.5,
  timeSec: 0,
};

export function resetStagePortalState(): void {
  stagePortalState.captureRequested = false;
  stagePortalState.captured = false;
  stagePortalState.active = false;
  stagePortalState.progress = 0;
  stagePortalState.zoomRatio = 1;
  stagePortalState.originX = 0.5;
  stagePortalState.originY = 0.5;
  stagePortalState.timeSec = 0;
}

export interface StageDiveMatchTarget {
  readonly mapWidth: number;
  readonly mapHeight: number;
  readonly hqX: number;
  readonly hqZ: number;
  readonly hqElevation: number;
  readonly battleTargetDist: number;
  readonly battleTargetPitchDeg: number;
}

export let stageDiveTarget: StageDiveMatchTarget | null = null;

export function setStageDiveMatchTarget(target: StageDiveMatchTarget | null): void {
  stageDiveTarget = target;
}

export interface HubDiveHandoffPose {
  readonly target: readonly [number, number, number];
  readonly hqWorldY: number;
  readonly dist: number;
  readonly pitchDeg: number;
  readonly scale: number;
}

export function computeHubDiveHandoffPose(
  target: StageDiveMatchTarget,
  warTableCenter: readonly [number, number, number],
): HubDiveHandoffPose {
  const diag = Math.max(1, Math.hypot(target.mapWidth, target.mapHeight));
  const scale = (DIORAMA_MAX_RADIUS * 2) / diag;
  const hqWorldY = DIORAMA_BASE_Y + target.hqElevation * DIORAMA_PLATEAU_STEP_M;
  const targetY = DIORAMA_BASE_Y + target.hqElevation * DIORAMA_PLATEAU_STEP_M * 0.65;
  return {
    target: [
      warTableCenter[0] + (target.hqX - target.mapWidth * 0.5) * scale,
      targetY,
      warTableCenter[2] + (target.hqZ - target.mapHeight * 0.5) * scale,
    ],
    hqWorldY,
    dist: target.battleTargetDist * HANDOFF_DIST_SCALE * scale,
    pitchDeg: Math.min(78, target.battleTargetPitchDeg + HANDOFF_PITCH_ADD_DEG),
    scale,
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function resetStageDiveState(matchKey: number): void {
  stageDiveState.progress = 0;
  stageDiveState.holdDirectFrame = false;
  stageDiveState.matchKey = matchKey;
  stageDiveState.prewarm = null;
}

export function settleBattlePrewarm(matchKey: number, result: BattlePrewarmResult): void {
  if (matchKey >= 0 && matchKey === stageDiveState.matchKey && result !== 'cancelled') {
    stageDiveState.prewarm = result;
  }
}

export function invalidateBattlePrewarm(): void {
  stageDiveState.holdDirectFrame = false;
  stageDiveState.matchKey = -1;
  stageDiveState.prewarm = null;
}

export type DiveReadiness = 'layers-pending' | 'prewarm-pending' | 'snapshot-pending' | 'ready';

export function getDiveReadiness(matchKey: number, needsSnapshot: boolean): DiveReadiness {
  if (stageDiveState.matchKey !== matchKey || stageDiveState.prewarm === null)
    return 'prewarm-pending';
  return needsSnapshot && !stagePortalState.captured ? 'snapshot-pending' : 'ready';
}

export interface DeployDiveStepResult {
  readonly progress: number;
  readonly holdDirectFrame: boolean;
  readonly reachedMidpoint: boolean;
  readonly completed: boolean;
}

export interface DeployArrivalOffsets {
  readonly active: boolean;
  readonly distScale: number;
  readonly pitchAddDeg: number;
  readonly yawAddRad: number;
  readonly fovAddDeg: number;
  readonly orthoScale: number;
}

const INACTIVE_ARRIVAL_OFFSETS: DeployArrivalOffsets = {
  active: false,
  distScale: 1,
  pitchAddDeg: 0,
  yawAddRad: 0,
  fovAddDeg: 0,
  orthoScale: 1,
};

// Continuous exponential zoom-in from midpoint (exact match to Hub plunge scale,
// North azimuth, pitchDeg + HANDOFF_PITCH_ADD_DEG, and 45 deg FOV) down to the settled battle pose.
export function computeDeployArrivalOffsets(progress: number): DeployArrivalOffsets {
  if (progress < DIVE_MIDPOINT_RATIO || progress >= 1) {
    return INACTIVE_ARRIVAL_OFFSETS;
  }
  const u = clamp01((progress - DIVE_MIDPOINT_RATIO) / (1 - DIVE_MIDPOINT_RATIO));
  const rem = (1 - u) ** 3;
  return {
    active: true,
    distScale: HANDOFF_DIST_SCALE ** rem,
    pitchAddDeg: HANDOFF_PITCH_ADD_DEG * rem,
    yawAddRad: 0,
    fovAddDeg: 0,
    orthoScale: 1.4 ** rem,
  };
}

export function stepDeployDiveProgress(
  currentProgress: number,
  dtSec: number,
  durationMs: number,
  readiness: DiveReadiness,
  elapsedWallMs: number,
  fastMode: boolean,
): DeployDiveStepResult {
  const readyToCross = readiness === 'ready';
  if (fastMode) {
    const wall = clamp01(elapsedWallMs / Math.max(1, durationMs));
    const holdDirectFrame =
      currentProgress < DIVE_MIDPOINT_RATIO && wall >= DIVE_MIDPOINT_RATIO && !readyToCross;
    const p = holdDirectFrame ? DIVE_MIDPOINT_RATIO - DIVE_MIDPOINT_HOLD_EPSILON : wall;
    return {
      holdDirectFrame,
      progress: p,
      reachedMidpoint: p >= DIVE_MIDPOINT_RATIO,
      completed: p >= 1,
    };
  }

  const clampedDt = Math.min(MAX_DIVE_STEP_SEC, Math.max(0, dtSec));
  const durationSec = Math.max(0.001, durationMs / 1000);
  const step = clampedDt / durationSec;
  let next = currentProgress + step;

  // Distribute any prewarm hold over the time left in the arrival. Catch
  // up at a uniform pace instead of jumping to the wall clock after a stall.
  if (currentProgress >= DIVE_MIDPOINT_RATIO && dtSec > 0) {
    const wallProgress = clamp01(elapsedWallMs / Math.max(1, durationMs));
    const elapsedStep = dtSec / durationSec;
    const share = elapsedStep / (1 - wallProgress + elapsedStep);
    const advance = Math.min((1 - currentProgress) * share, MAX_ARRIVAL_RATE * elapsedStep);
    next = Math.max(next, Math.min(wallProgress, currentProgress + advance));
  }

  // A missing world cannot be made drawable by a shader deadline. Once
  // ownership has switched, cleanup of the detached scene must not rewind it.
  if (currentProgress < DIVE_MIDPOINT_RATIO && readiness === 'layers-pending') {
    return {
      holdDirectFrame: false,
      progress: Math.min(next, DIVE_MIDPOINT_RATIO - DIVE_MIDPOINT_HOLD_EPSILON),
      reachedMidpoint: false,
      completed: false,
    };
  }

  // Hold softly just before midpoint so the War Table diorama bridges
  // any remaining background async shader pre-compilation work cleanly.
  if (
    currentProgress < DIVE_MIDPOINT_RATIO &&
    !readyToCross &&
    elapsedWallMs < STAGE_COMPILE_SAFETY_CAP_MS &&
    next >= DIVE_MIDPOINT_RATIO
  ) {
    next = DIVE_MIDPOINT_RATIO - DIVE_MIDPOINT_HOLD_EPSILON;
  }

  // Wall-clock completion cap: if GPU shader compile stalled past the safety
  // window + dive duration, guarantee midpoint fires first before completing so
  // multi-second stalls never stretch post-midpoint across clamped 50ms steps.
  if (elapsedWallMs >= STAGE_COMPILE_SAFETY_CAP_MS + Math.max(1, durationMs)) {
    next = currentProgress < DIVE_MIDPOINT_RATIO ? Math.max(next, DIVE_MIDPOINT_RATIO) : 1;
  }

  next = clamp01(next);
  return {
    holdDirectFrame: false,
    progress: next,
    reachedMidpoint: next >= DIVE_MIDPOINT_RATIO,
    completed: next >= 1,
  };
}

export interface PortalSubscribableInternal {
  subscribe(ref: { current: () => void }, ...rest: never[]): () => void;
}

const NOOP_PORTAL_FRAME_CALLBACK = (): void => undefined;
const MAX_HIDDEN_BATTLE_SEED_FRAMES = 2;

/**
 * Gates `useFrame` subscribers inside the detached `battleScene` R3F portal on
 * synchronous `stageCameraOwnerState.owner === 'battle'` after at most two initial
 * tick-0 seed passes per mounted subscriber (frame 1 detects any `n > capacity`
 * growth and calls `setCapacity`, frame 2 populates the resized `<instancedMesh>`
 * buffers before `prewarmBattleGroupAsync`), while pinning `hiddenSeeds` once
 * Battle has owned the stage so post-`exit-rise`-midpoint executes 0 Battle frames.
 */
export function createBattlePortalGatedInternal<TInternal extends PortalSubscribableInternal>(
  parentInternal: TInternal,
): TInternal {
  const rawSubscribe = parentInternal.subscribe.bind(parentInternal) as unknown as (
    ref: { readonly current: () => void },
    ...rest: readonly unknown[]
  ) => () => void;
  const gatedSubscribe = (
    ref: { readonly current: () => void },
    ...rest: readonly unknown[]
  ): (() => void) => {
    let hiddenSeeds = 0;
    const gatedRef = {
      get current() {
        if (stageCameraOwnerState.owner === 'battle') {
          hiddenSeeds = MAX_HIDDEN_BATTLE_SEED_FRAMES;
          return ref.current;
        }
        if (hiddenSeeds < MAX_HIDDEN_BATTLE_SEED_FRAMES) {
          hiddenSeeds += 1;
          return ref.current;
        }
        return NOOP_PORTAL_FRAME_CALLBACK;
      },
    };
    return rawSubscribe(gatedRef, ...rest);
  };
  return Object.create(parentInternal, {
    subscribe: { value: gatedSubscribe, enumerable: true },
  }) as TInternal;
}
