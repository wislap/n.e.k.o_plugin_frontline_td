import { beforeEach, describe, expect, it } from 'vitest';
import {
  DIVE_MIDPOINT_RATIO,
  markStageBattleCompiled,
  resetStageDiveState,
  stageDiveState,
  stepDeployDiveProgress,
} from './stage-transition-state';

describe('stage-transition-state', () => {
  beforeEach(() => {
    resetStageDiveState(1);
    stageDiveState.compiledMatchKey = -1;
  });

  it('advances smoothly past midpoint when battle shaders are compiled', () => {
    markStageBattleCompiled(1);
    const s1 = stepDeployDiveProgress(0.45, 0.016, 1000, true, 466, false);
    expect(s1.progress).toBeCloseTo(0.466, 5);
    expect(s1.reachedMidpoint).toBe(false);

    const s2 = stepDeployDiveProgress(0.49, 0.02, 1000, true, 510, false);
    expect(s2.progress).toBeGreaterThanOrEqual(DIVE_MIDPOINT_RATIO);
    expect(s2.reachedMidpoint).toBe(true);
    expect(s2.completed).toBe(false);

    const s3 = stepDeployDiveProgress(0.99, 0.02, 1000, true, 1010, false);
    expect(s3.progress).toBe(1);
    expect(s3.completed).toBe(true);
  });

  it('holds softly before midpoint until compiled or safety cap', () => {
    const held = stepDeployDiveProgress(0.49, 0.02, 1000, false, 600, false);
    expect(held.progress).toBeLessThan(DIVE_MIDPOINT_RATIO);
    expect(held.reachedMidpoint).toBe(false);

    const released = stepDeployDiveProgress(held.progress, 0.016, 1000, true, 616, false);
    expect(released.progress).toBeGreaterThanOrEqual(DIVE_MIDPOINT_RATIO);
    expect(released.reachedMidpoint).toBe(true);

    const capReleased = stepDeployDiveProgress(held.progress, 0.016, 1000, false, 2600, false);
    expect(capReleased.progress).toBeGreaterThanOrEqual(DIVE_MIDPOINT_RATIO);
    expect(capReleased.reachedMidpoint).toBe(true);
  });

  it('uses direct wall-clock ratio in fast mode without holding', () => {
    const step = stepDeployDiveProgress(0, 0.016, 160, false, 96, true);
    expect(step.progress).toBeCloseTo(0.6, 5);
    expect(step.reachedMidpoint).toBe(true);
    expect(step.completed).toBe(false);
  });
});
