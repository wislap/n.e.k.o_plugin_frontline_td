import { describe, expect, it, vi } from 'vitest';
import { createRenderWatchdog, type RenderWatchdogContext } from './render-watchdog';

function makeContext(
  overrides?: Partial<RenderWatchdogContext>,
  readGlError: () => number = vi.fn(() => 0),
): RenderWatchdogContext {
  return {
    hidden: false,
    contextLost: false,
    frameloop: 'always',
    active: true,
    pendingFrames: 0,
    priority: 1,
    subscribers: 25,
    cameraMode: 'spectate',
    blend: 0,
    composerPasses: 4,
    glContextLost: false,
    readGlError,
    ...overrides,
  };
}

describe('render-watchdog', () => {
  it('stays quiet during normal frames and never calls readGlError on the hot path', () => {
    const readGlError = vi.fn(() => 0);
    const watchdog = createRenderWatchdog({ nowMs: 100, stallThresholdMs: 2500 });
    const ctx = makeContext({}, readGlError);

    for (let i = 1; i <= 5; i++) {
      const t = 100 + i * 16;
      watchdog.onFrameStart(t);
      expect(watchdog.onFrameEnd(t + 4, ctx)).toBeNull();
      expect(watchdog.checkStall(t + 8, ctx)).toBeNull();
    }

    expect(readGlError).not.toHaveBeenCalled();
    expect(watchdog.snapshot()).toMatchObject({
      startedFrames: 5,
      completedFrames: 5,
      abortedFrames: 0,
      stalled: false,
      lastError: null,
      lastEvent: null,
    });
  });

  it('detects aborted frames when a frame throws before onFrameEnd and captures lastError + glError', () => {
    const readGlError = vi.fn(() => 1282);
    const watchdog = createRenderWatchdog({
      nowMs: 1000,
      stallThresholdMs: 2500,
      reportCooldownMs: 5000,
    });
    const ctx = makeContext({}, readGlError);

    watchdog.onFrameStart(1016);
    watchdog.onWindowError({ message: 'TypeError: boom', stack: 'trace', atMs: 1018 });
    watchdog.onFrameStart(1032); // previous frame never completed

    const evt = watchdog.checkStall(1100, ctx);
    expect(evt).not.toBeNull();
    expect(evt?.kind).toBe('aborted-frame');
    expect(evt?.abortedFrames).toBe(1);
    expect(evt?.glError).toBe(1282);
    expect(evt?.lastError?.message).toBe('TypeError: boom');
    expect(readGlError).toHaveBeenCalledTimes(1);

    // Cooldown suppresses duplicate logs on subsequent ticks.
    watchdog.onFrameStart(1048);
    expect(watchdog.checkStall(2000, ctx)).toBeNull();
    expect(readGlError).toHaveBeenCalledTimes(1);
  });

  it('detects stalled loops after stallThresholdMs and emits recovered once on resume', () => {
    const readGlError = vi.fn(() => 0);
    const watchdog = createRenderWatchdog({
      nowMs: 0,
      stallThresholdMs: 2500,
      reportCooldownMs: 5000,
    });
    const ctx = makeContext({}, readGlError);

    watchdog.onFrameStart(100);
    watchdog.onFrameEnd(105, ctx);

    expect(watchdog.checkStall(2599, ctx)).toBeNull();
    const stalledEvt = watchdog.checkStall(2605, ctx);
    expect(stalledEvt?.kind).toBe('stalled-loop');
    expect(stalledEvt?.stalledForMs).toBe(2500);
    expect(watchdog.snapshot().stalled).toBe(true);

    // Cooldown prevents re-reporting immediately.
    expect(watchdog.checkStall(4000, ctx)).toBeNull();

    // Resuming frames emits 'recovered' once.
    watchdog.onFrameStart(4500);
    const recoveredEvt = watchdog.onFrameEnd(4506, ctx);
    expect(recoveredEvt?.kind).toBe('recovered');
    expect(watchdog.snapshot().stalled).toBe(false);

    watchdog.onFrameStart(4516);
    expect(watchdog.onFrameEnd(4520, ctx)).toBeNull();
  });

  it('resets baseline while hidden/contextLost/non-always and does not false-trigger on return', () => {
    const watchdog = createRenderWatchdog({ nowMs: 0, stallThresholdMs: 2500 });
    const visibleCtx = makeContext();
    const hiddenCtx = makeContext({ hidden: true });

    watchdog.onFrameStart(100);
    watchdog.onFrameEnd(105, visibleCtx);

    // Hidden for 10 seconds should reset baseline and never report stall.
    expect(watchdog.checkStall(10105, hiddenCtx)).toBeNull();

    // Returning visible starts a fresh threshold window from 10105.
    expect(watchdog.checkStall(11000, visibleCtx)).toBeNull();
    expect(watchdog.checkStall(12605, visibleCtx)?.kind).toBe('stalled-loop');
  });
});
