// Shared 3-tier deploy-dive progression & battle shader-compile readiness state:
// keeps StageTransitionDirector (PersistentStage), HubAvatarRig, TerrainMesh,
// and BattleSceneContent synchronized without introducing import cycles.

export const DIVE_MIDPOINT_RATIO = 0.5;
const DIVE_MIDPOINT_HOLD_EPSILON = 0.001;
const DIVE_COMPILE_SAFETY_CAP_MS = 2500;
const FAST_TRANSITION_THRESHOLD_MS = 250;
const MAX_DIVE_STEP_SEC = 0.05;

export const stageMaterializeState = { value: 1 };

export const stageDiveState = {
  progress: 0,
  matchKey: -1,
  compiledMatchKey: -1,
};

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function resetStageDiveState(matchKey: number): void {
  stageDiveState.progress = 0;
  stageDiveState.matchKey = matchKey;
}

export function markStageBattleCompiled(matchKey: number): void {
  if (matchKey >= 0) {
    stageDiveState.compiledMatchKey = matchKey;
  }
}

export interface DeployDiveStepResult {
  readonly progress: number;
  readonly reachedMidpoint: boolean;
  readonly completed: boolean;
}

export function stepDeployDiveProgress(
  currentProgress: number,
  dtSec: number,
  durationMs: number,
  battleCompiled: boolean,
  elapsedWallMs: number,
  fastMode: boolean,
): DeployDiveStepResult {
  if (fastMode || durationMs <= FAST_TRANSITION_THRESHOLD_MS) {
    const p = clamp01(elapsedWallMs / Math.max(1, durationMs));
    return {
      progress: p,
      reachedMidpoint: p >= DIVE_MIDPOINT_RATIO,
      completed: p >= 1,
    };
  }

  const clampedDt = Math.min(MAX_DIVE_STEP_SEC, Math.max(0, dtSec));
  const step = clampedDt / Math.max(0.001, durationMs / 1000);
  let next = currentProgress + step;

  // Hold softly just before midpoint so the glowing optical veil bridges
  // any remaining background KHR_parallel_shader_compile work cleanly.
  if (
    currentProgress < DIVE_MIDPOINT_RATIO &&
    !battleCompiled &&
    elapsedWallMs < DIVE_COMPILE_SAFETY_CAP_MS &&
    next >= DIVE_MIDPOINT_RATIO
  ) {
    next = DIVE_MIDPOINT_RATIO - DIVE_MIDPOINT_HOLD_EPSILON;
  }

  next = clamp01(next);
  return {
    progress: next,
    reachedMidpoint: next >= DIVE_MIDPOINT_RATIO,
    completed: next >= 1,
  };
}
