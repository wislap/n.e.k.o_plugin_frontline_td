import { beforeEach, describe, expect, it } from 'vitest';
import {
  DIVE_MIDPOINT_RATIO,
  HANDOFF_DIST_SCALE,
  HANDOFF_PITCH_ADD_DEG,
  computeDeployArrivalOffsets,
  computeHubDiveHandoffPose,
  createBattlePortalGatedInternal,
  settleBattlePrewarm,
  getDiveReadiness,
  invalidateBattlePrewarm,
  resetStageDiveState,
  resetStagePortalState,
  stageCameraOwnerState,
  stageDiveState,
  stagePortalState,
  stepDeployDiveProgress,
} from './stage-transition-state';

describe('stage-transition-state', () => {
  beforeEach(() => {
    resetStageDiveState(1);
    resetStagePortalState();
  });

  it('rejects late results for an old match and discards pending work on device loss', () => {
    settleBattlePrewarm(1, 'compiled');
    resetStageDiveState(2);
    settleBattlePrewarm(1, 'compiled');
    settleBattlePrewarm(2, 'cancelled');
    expect(stageDiveState.prewarm).toBeNull();
    invalidateBattlePrewarm();
    settleBattlePrewarm(2, 'compiled');
    expect(stageDiveState.prewarm).toBeNull();
  });

  it.each(['compiled', 'skipped-webgl', 'skipped-software', 'degraded'] as const)(
    'allows %s, waiting only for a supported portal',
    (outcome) => {
      expect(getDiveReadiness(1, false)).toBe('prewarm-pending');
      settleBattlePrewarm(1, outcome);
      expect(stageDiveState.prewarm).toBe(outcome);
      expect(getDiveReadiness(2, false)).toBe('prewarm-pending');
      expect(getDiveReadiness(1, false)).toBe('ready');
      expect(getDiveReadiness(1, true)).toBe('snapshot-pending');
      stagePortalState.captured = true;
      expect(getDiveReadiness(1, true)).toBe('ready');
    },
  );

  it('advances smoothly past midpoint when battle shaders are compiled', () => {
    settleBattlePrewarm(1, 'compiled');
    const s1 = stepDeployDiveProgress(0.45, 0.016, 1000, 'ready', 466, false);
    expect(s1.progress).toBeCloseTo(0.466, 5);
    expect(s1.reachedMidpoint).toBe(false);

    const s2 = stepDeployDiveProgress(0.49, 0.02, 1000, 'ready', 510, false);
    expect(s2.progress).toBeGreaterThanOrEqual(DIVE_MIDPOINT_RATIO);
    expect(s2.reachedMidpoint).toBe(true);
    expect(s2.completed).toBe(false);

    const s3 = stepDeployDiveProgress(0.99, 0.02, 1000, 'ready', 1010, false);
    expect(s3.progress).toBe(1);
    expect(s3.completed).toBe(true);
  });

  it('holds softly before midpoint until compiled or safety cap', () => {
    const held = stepDeployDiveProgress(0.49, 0.02, 1000, 'prewarm-pending', 600, false);
    expect(held.progress).toBeLessThan(DIVE_MIDPOINT_RATIO);
    expect(held.reachedMidpoint).toBe(false);

    const released = stepDeployDiveProgress(held.progress, 0.016, 1000, 'ready', 616, false);
    expect(released.progress).toBeGreaterThanOrEqual(DIVE_MIDPOINT_RATIO);
    expect(released.reachedMidpoint).toBe(true);

    const capReleased = stepDeployDiveProgress(
      held.progress,
      0.016,
      1000,
      'prewarm-pending',
      2600,
      false,
    );
    expect(capReleased.progress).toBeGreaterThanOrEqual(DIVE_MIDPOINT_RATIO);
    expect(capReleased.reachedMidpoint).toBe(true);
    expect(capReleased.completed).toBe(false);
  });

  it('requires a mounted world even beyond both hardware deadlines', () => {
    for (const elapsed of [2600, 4250]) {
      const held = stepDeployDiveProgress(0.49, 0.05, 1400, 'layers-pending', elapsed, false);
      expect(held.progress).toBeLessThan(DIVE_MIDPOINT_RATIO);
      expect(held.reachedMidpoint).toBe(false);
      expect(held.completed).toBe(false);
      expect(held.holdDirectFrame).toBe(false);
      const mounted = stepDeployDiveProgress(
        held.progress,
        0.05,
        1400,
        'snapshot-pending',
        elapsed,
        false,
      );
      expect(mounted.reachedMidpoint).toBe(true);
    }
  });

  it('completes via wall-clock safety cap after midpoint without skipping midpoint', () => {
    const preMidpointCapped = stepDeployDiveProgress(
      0.2,
      0.05,
      1000,
      'prewarm-pending',
      3600,
      false,
    );
    expect(preMidpointCapped.progress).toBe(DIVE_MIDPOINT_RATIO);
    expect(preMidpointCapped.reachedMidpoint).toBe(true);
    expect(preMidpointCapped.completed).toBe(false);

    const postMidpointCapped = stepDeployDiveProgress(
      preMidpointCapped.progress,
      0.016,
      1000,
      'prewarm-pending',
      3616,
      false,
    );
    expect(postMidpointCapped.progress).toBe(1);
    expect(postMidpointCapped.reachedMidpoint).toBe(true);
    expect(postMidpointCapped.completed).toBe(true);
  });

  it.each([60, 144, 165])(
    'recovers a hold without waiting for another long frame at %i Hz',
    (hz) => {
      const dt = 1 / hz;
      let progress = 0;
      let elapsed = 0;
      while (progress < 1 && elapsed < 1900) {
        elapsed += dt * 1000;
        const next = stepDeployDiveProgress(
          progress,
          dt,
          1400,
          elapsed < 965 ? 'prewarm-pending' : 'ready',
          elapsed,
          false,
        );
        if (elapsed < 965) expect(next.reachedMidpoint).toBe(false);
        expect(next.progress).toBeGreaterThanOrEqual(progress);
        expect(next.progress - progress).toBeLessThanOrEqual((2 * dt) / 1.4 + 1e-8);
        progress = next.progress;
      }
      expect(progress).toBe(1);
      expect(elapsed).toBeGreaterThanOrEqual(1399);
      expect(elapsed).toBeLessThanOrEqual(1400 + 1000 * dt + 1);
    },
  );

  it.each([60, 144, 165])('spreads a late handoff over the remaining arrival at %i Hz', (hz) => {
    const dt = 1 / hz;
    const frameMs = dt * 1000;
    // An early arrival should progress smoothly. A late one should still land on time.
    for (const start of [900, 1140]) {
      const frames = Math.ceil((1400 - start) / frameMs);
      let progress = 0.5;
      for (let i = 1; i <= frames; i++) {
        const elapsed = start + i * frameMs;
        const step = stepDeployDiveProgress(progress, dt, 1400, 'ready', elapsed, false);
        expect(step.progress).toBeCloseTo(
          Math.min(1, 0.5 + (0.5 * (elapsed - start)) / (1400 - start)),
          5,
        );
        progress = step.progress;
      }
    }
    const overrun = stepDeployDiveProgress(0.5, dt, 1400, 'ready', 1800, false);
    expect(overrun.progress).toBeGreaterThan(0.5);
    expect(overrun.progress).toBeLessThanOrEqual(0.5 + (3 * dt) / 1.4);
  });

  it('catches up post-midpoint against wall-clock time when shader compile stalls dtSec', () => {
    const partialCatchUp = stepDeployDiveProgress(0.51, 0.45, 1400, 'ready', 1120, false);
    expect(partialCatchUp.progress).toBeCloseTo(0.8, 5);
    expect(partialCatchUp.reachedMidpoint).toBe(true);
    expect(partialCatchUp.completed).toBe(false);

    const fullCatchUp = stepDeployDiveProgress(0.51, 1.2, 1400, 'ready', 1920, false);
    expect(fullCatchUp.progress).toBe(1);
    expect(fullCatchUp.reachedMidpoint).toBe(true);
    expect(fullCatchUp.completed).toBe(true);
  });

  it('uses direct wall-clock ratio when fast deployment is ready', () => {
    const step = stepDeployDiveProgress(0, 0.016, 160, 'ready', 96, true);
    expect(step.progress).toBeCloseTo(0.6, 5);
    expect(step.reachedMidpoint).toBe(true);
    expect(step.completed).toBe(false);
  });

  it('holds the direct frame until the current battle mounts, even across a long frame', () => {
    const before = stepDeployDiveProgress(0, 0.016, 160, 'layers-pending', 48, true);
    expect(before.holdDirectFrame).toBe(false);
    const held = stepDeployDiveProgress(before.progress, 3.4, 160, 'layers-pending', 3448, true);
    expect(held.holdDirectFrame).toBe(true);
    expect(held.reachedMidpoint).toBe(false);
    expect(held.completed).toBe(false);
    const ready = stepDeployDiveProgress(held.progress, 0.016, 160, 'ready', 3464, true);
    expect(ready.holdDirectFrame).toBe(false);
    expect(ready.reachedMidpoint).toBe(true);
    expect(ready.completed).toBe(true);
  });

  it('computes HQ-elevation-aware War Table handoff pose and portal reset cleanly', () => {
    const handoff = computeHubDiveHandoffPose(
      {
        mapWidth: 96,
        mapHeight: 64,
        hqX: 24,
        hqZ: 48,
        hqElevation: 2,
        battleTargetDist: 26,
        battleTargetPitchDeg: 50,
      },
      [0, 1.04, -1.1],
    );
    expect(handoff.scale).toBeCloseTo(1.8 / Math.hypot(96, 64), 6);
    expect(handoff.dist).toBeCloseTo(26 * HANDOFF_DIST_SCALE * handoff.scale, 6);
    expect(handoff.pitchDeg).toBe(50 + HANDOFF_PITCH_ADD_DEG);
    expect(handoff.hqWorldY).toBeCloseTo(0.995 + 2 * 0.062, 6);
    expect(handoff.target[1]).toBeCloseTo(0.995 + 2 * 0.062 * 0.65, 6);

    expect(computeDeployArrivalOffsets(0.3).active).toBe(false);
    expect(computeDeployArrivalOffsets(1).active).toBe(false);
    expect(computeDeployArrivalOffsets(1).distScale).toBe(1);
    expect(computeDeployArrivalOffsets(1).pitchAddDeg).toBe(0);
    expect(computeDeployArrivalOffsets(1).fovAddDeg).toBe(0);

    const start = computeDeployArrivalOffsets(DIVE_MIDPOINT_RATIO);
    const mid = computeDeployArrivalOffsets(0.75);
    const end = computeDeployArrivalOffsets(0.95);
    expect(start.active).toBe(true);
    expect(start.distScale).toBeCloseTo(HANDOFF_DIST_SCALE, 5);
    expect(start.pitchAddDeg).toBeCloseTo(HANDOFF_PITCH_ADD_DEG, 5);
    expect(start.fovAddDeg).toBe(0);
    expect(start.yawAddRad).toBe(0);
    expect(mid.distScale).toBeLessThan(start.distScale);
    expect(end.distScale).toBeLessThan(mid.distScale);
    expect(end.pitchAddDeg).toBeLessThan(mid.pitchAddDeg);

    stagePortalState.captured = true;
    stagePortalState.active = true;
    stagePortalState.progress = 0.72;
    resetStagePortalState();
    expect(stagePortalState.captured).toBe(false);
    expect(stagePortalState.active).toBe(false);
    expect(stagePortalState.progress).toBe(0);
  });

  it('gates detached Battle portal useFrame across deploy-dive capacity resize, battle, exit-rise midpoint, and remount', () => {
    const activeSubscribers = new Set<{ current: () => void }>();
    const parentInternal = {
      active: true,
      subscribe(ref: { current: () => void }) {
        activeSubscribers.add(ref);
        return () => {
          activeSubscribers.delete(ref);
        };
      },
    };
    const stepFrame = () => {
      for (const sub of activeSubscribers) {
        sub.current();
      }
    };

    const gated = createBattlePortalGatedInternal(parentInternal);
    expect(gated.active).toBe(true);

    // Match 1 mounts during pre-midpoint deploy-dive (`owner === 'hub'`) with `n > capacity` resize on frame 1.
    stageCameraOwnerState.owner = 'hub';
    let capacity = 64;
    let populatedCount = 0;
    let frameRuns = 0;
    const unsubMatch1 = gated.subscribe({
      current: () => {
        frameRuns += 1;
        if (100 > capacity) {
          capacity = 128;
          return;
        }
        populatedCount = 100;
      },
    });

    // Seed frame 1 resizes capacity; seed frame 2 populates resized buffers; frame 3+ is gated off while hidden.
    stepFrame();
    expect(frameRuns).toBe(1);
    expect(capacity).toBe(128);
    expect(populatedCount).toBe(0);

    stepFrame();
    expect(frameRuns).toBe(2);
    expect(populatedCount).toBe(100);

    stepFrame();
    stepFrame();
    expect(frameRuns).toBe(2);

    // Midpoint deploy-dive -> active Battle (`owner === 'battle'`): executes every frame.
    stageCameraOwnerState.owner = 'battle';
    stepFrame();
    stepFrame();
    expect(frameRuns).toBe(4);

    // Post-midpoint exit-rise (`owner` flips back to `'hub'`): executes ZERO stale Battle frames!
    stageCameraOwnerState.owner = 'hub';
    stepFrame();
    stepFrame();
    expect(frameRuns).toBe(4);

    // Match 1 unmounts after exit-rise completes; Match 2 mounts with fresh `matchKey` during next deploy-dive.
    unsubMatch1();
    let match2Runs = 0;
    const unsubMatch2 = gated.subscribe({
      current: () => {
        match2Runs += 1;
      },
    });
    stepFrame();
    stepFrame();
    stepFrame();
    expect(match2Runs).toBe(2);
    unsubMatch2();
  });
});
