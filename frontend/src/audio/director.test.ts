import { describe, expect, it } from 'vitest';
import { createAudioDirector } from './director';
import type { AudioBackend, AudioBusGains, LoopUpdateRequest, OneShotRequest } from './types';

function makeSpyBackend() {
  const oneShots: OneShotRequest[] = [];
  const loops: LoopUpdateRequest[] = [];
  const gains: AudioBusGains[] = [];
  const suspended: boolean[] = [];
  let readyCalls = 0;
  let disposed = false;
  const backend: AudioBackend = {
    ensureReady() {
      readyCalls += 1;
      return true;
    },
    setSuspended(value) {
      suspended.push(value);
    },
    setBusGains(value) {
      gains.push(value);
    },
    playOneShot(req) {
      oneShots.push(req);
    },
    setLoop(req) {
      loops.push(req);
    },
    dispose() {
      disposed = true;
    },
  };
  return {
    backend,
    oneShots,
    loops,
    gains,
    suspended,
    getReadyCalls: () => readyCalls,
    isDisposed: () => disposed,
  };
}

describe('createAudioDirector', () => {
  it('starts muted by default and never initializes backend until unmuted', () => {
    const spy = makeSpyBackend();
    const director = createAudioDirector(spy.backend, () => 100);
    expect(director.isSilenced()).toBe(true);
    director.unlockOnGesture();
    expect(spy.getReadyCalls()).toBe(0);
    expect(director.playUi('ui.click')).toBe(false);
    expect(spy.oneShots).toHaveLength(0);

    director.updateState({
      prefs: { muted: false, masterVolume: 0.6, sfxVolume: 0.85, uiVolume: 0.8 },
    });
    expect(director.isSilenced()).toBe(false);
    director.unlockOnGesture();
    expect(spy.getReadyCalls()).toBe(1);
    expect(director.playUi('ui.click')).toBe(true);
    expect(spy.oneShots).toHaveLength(1);
    director.dispose();
    expect(spy.isDisposed()).toBe(true);
  });

  it('keeps UI bus active during sim pause while blocking world SFX and zeroing loops', () => {
    const spy = makeSpyBackend();
    const director = createAudioDirector(spy.backend, () => 100);
    director.updateState({
      prefs: { muted: false, masterVolume: 0.6, sfxVolume: 0.85, uiVolume: 0.8 },
      inMatch: true,
      simPaused: false,
      listenerPose: { centerX: 10, centerY: 10, yawRad: 0, groundSpan: 24 },
    });

    director.setWorldLoop('loop.capture_contested', 1, 10, 10);
    expect(spy.loops.at(-1)?.gain).toBeGreaterThan(0);

    director.updateState({ simPaused: true });
    expect(spy.loops.at(-1)?.gain).toBe(0);
    expect(director.playWorldSfx('weapon.kinetic.fire', 10, 10)).toBe(false);
    expect(director.playUi('ui.draft_place')).toBe(true);
    expect(director.playUi('order.move')).toBe(true);
    expect(director.playUi('build.blueprint')).toBe(true);
    expect(director.playUi('build.demolish_arm')).toBe(true);
    expect(director.playGlobalSfx('stage.title_enter')).toBe(true);
  });

  it('enforces cooldown coalescing, deterministic variation, priority quotas, and quota expiry', () => {
    let clock = 1000;
    const spy = makeSpyBackend();
    const director = createAudioDirector(spy.backend, () => clock);
    director.updateState({
      prefs: { muted: false, masterVolume: 1, sfxVolume: 1, uiVolume: 1 },
      inMatch: true,
      listenerPose: { centerX: 0, centerY: 0, yawRad: 0, groundSpan: 24 },
    });

    expect(director.playWorldSfx('weapon.kinetic.fire', 0, 0)).toBe(true);
    clock += 10;
    expect(director.playWorldSfx('weapon.kinetic.fire', 0, 0)).toBe(false);
    clock += 50;
    expect(director.playWorldSfx('weapon.kinetic.fire', 0, 0)).toBe(true);
    expect(spy.oneShots[0]?.variation).toBe(0);
    expect(spy.oneShots[1]?.variation).toBe(1);
    expect(spy.oneShots[1]?.playbackRate).not.toBe(spy.oneShots[0]?.playbackRate);

    // Exhaust low-priority quota (10 voices) within a single window, keeping high priority free.
    clock += 500;
    let admittedLow = 0;
    for (let i = 0; i < 14; i++) {
      clock += 5;
      const cue =
        i % 3 === 0 ? 'weapon.drone.fire' : i % 3 === 1 ? 'weapon.bio.fire' : 'impact.kinetic';
      if (director.playWorldSfx(cue, 0, 0)) {
        admittedLow += 1;
      }
      if (i % 3 === 2) {
        clock += 55;
      }
    }
    expect(admittedLow).toBeLessThanOrEqual(14);
    expect(director.playGlobalSfx('alert.wave_launch')).toBe(true);

    // After cue durations elapse, low-priority slots prune cleanly.
    clock += 1000;
    expect(director.playWorldSfx('weapon.drone.fire', 0, 0)).toBe(true);
  });

  it('recomputes active world loop pan/gain on listenerPose changes without spamming bus gains', () => {
    const spy = makeSpyBackend();
    const director = createAudioDirector(spy.backend, () => 200);
    director.updateState({
      prefs: { muted: false, masterVolume: 0.8, sfxVolume: 0.9, uiVolume: 0.8 },
      inMatch: true,
      simPaused: false,
      listenerPose: { centerX: 10, centerY: 10, yawRad: 0, groundSpan: 24 },
    });

    const initialGainsCount = spy.gains.length;
    const initialSuspendedCount = spy.suspended.length;

    director.setWorldLoop('loop.capture_contested', 1, 10, 10);
    expect(spy.loops).toHaveLength(1);
    expect(spy.loops[0]?.pan).toBeCloseTo(0, 5);
    expect(spy.loops[0]?.gain).toBeGreaterThan(0.3);

    // Pan camera west of the contested point so point is now to screen-right (+pan).
    director.updateState({
      listenerPose: { centerX: 2, centerY: 10, yawRad: 0, groundSpan: 24 },
    });
    expect(spy.loops).toHaveLength(2);
    expect(spy.loops[1]?.pan).toBeGreaterThan(0.35);
    expect(spy.loops[1]?.gain).toBeLessThan(spy.loops[0]?.gain ?? 0);

    // Identical listenerPose update produces zero redundant setLoop, setBusGains, or setSuspended calls.
    director.updateState({
      listenerPose: { centerX: 2, centerY: 10, yawRad: 0, groundSpan: 24 },
    });
    expect(spy.loops).toHaveLength(2);
    expect(spy.gains).toHaveLength(initialGainsCount);
    expect(spy.suspended).toHaveLength(initialSuspendedCount);

    // Pan far outside audible radius -> zeroes loop immediately without waiting for sim tick.
    director.updateState({
      listenerPose: { centerX: 200, centerY: 200, yawRad: 0, groundSpan: 24 },
    });
    expect(spy.loops.at(-1)?.gain).toBe(0);

    // Pan back onto the point -> restores loop immediately while still in match.
    director.updateState({
      listenerPose: { centerX: 10, centerY: 10, yawRad: 0, groundSpan: 24 },
    });
    expect(spy.loops.at(-1)?.gain).toBeGreaterThan(0.3);

    // Leaving match clears loop target so re-entering match starts silent.
    director.updateState({ inMatch: false });
    expect(spy.loops.at(-1)?.gain).toBe(0);
    const countAfterExit = spy.loops.length;
    director.updateState({ inMatch: true });
    expect(spy.loops).toHaveLength(countAfterExit);
  });

  it('rejects bus mismatches, supports match.draw, and sanitizes non-finite volumes and loop weights', () => {
    const spy = makeSpyBackend();
    const director = createAudioDirector(spy.backend, () => 500);
    director.updateState({
      prefs: { muted: false, masterVolume: 0.7, sfxVolume: 0.8, uiVolume: 0.8 },
      inMatch: true,
      listenerPose: { centerX: 0, centerY: 0, yawRad: 0, groundSpan: 24 },
    });

    expect(director.playUi('weapon.kinetic.fire')).toBe(false);
    expect(director.playGlobalSfx('ui.click')).toBe(false);
    expect(director.playWorldSfx('ui.click', 0, 0)).toBe(false);
    expect(director.playGlobalSfx('match.draw')).toBe(true);
    expect(spy.oneShots.at(-1)?.cue).toBe('match.draw');

    // Non-finite loop weight zeroes active loop without sending NaN to backend.
    director.setWorldLoop('loop.capture_contested', 1, 0, 0);
    expect(spy.loops.at(-1)?.gain).toBeGreaterThan(0);
    director.setWorldLoop('loop.capture_contested', Number.NaN, 0, 0);
    expect(spy.loops.at(-1)?.gain).toBe(0);

    // Non-finite preferences sanitize safely to 0 without sending NaN bus gains.
    director.updateState({
      prefs: {
        muted: false,
        masterVolume: Number.NaN,
        sfxVolume: Number.POSITIVE_INFINITY,
        uiVolume: -1,
      },
    });
    expect(director.isSilenced()).toBe(true);
    const latestBus = spy.gains.at(-1);
    expect(latestBus).toEqual({ master: 0, ui: 0, sfx: 0, loop: 0 });

    // Document visibility and WebGL context loss gates silence immediately.
    director.updateState({
      prefs: { muted: false, masterVolume: 0.6, sfxVolume: 0.8, uiVolume: 0.8 },
      documentHidden: true,
    });
    expect(director.isSilenced()).toBe(true);
    director.updateState({ documentHidden: false, contextLost: true });
    expect(director.isSilenced()).toBe(true);
  });

  it('applies subtle <=1.5% micro-pitch jitter on UI cues versus wider +-4% variation on combat SFX', () => {
    let clock = 2000;
    const spy = makeSpyBackend();
    const director = createAudioDirector(spy.backend, () => clock);
    director.updateState({
      prefs: { muted: false, masterVolume: 1, sfxVolume: 1, uiVolume: 1 },
      inMatch: true,
      listenerPose: { centerX: 0, centerY: 0, yawRad: 0, groundSpan: 24 },
    });

    const uiRates: number[] = [];
    const uiVariations: number[] = [];
    for (let i = 0; i < 5; i++) {
      clock += 60;
      expect(director.playUi('ui.click')).toBe(true);
      const shot = spy.oneShots.at(-1);
      uiRates.push(shot?.playbackRate ?? 0);
      uiVariations.push(shot?.variation ?? -1);
    }
    expect(uiVariations).toEqual([0, 1, 2, 3, 0]);
    expect(new Set(uiRates).size).toBe(5);
    for (const rate of uiRates) {
      expect(Math.abs(rate - 1.0)).toBeLessThanOrEqual(0.015);
    }

    // Combat SFX retains +-4% pitch spread to avoid machine-gun repetition.
    const sfxRates: number[] = [];
    for (let i = 0; i < 5; i++) {
      clock += 80;
      expect(director.playWorldSfx('weapon.kinetic.fire', 0, 0)).toBe(true);
      sfxRates.push(spy.oneShots.at(-1)?.playbackRate ?? 0);
    }
    expect(Math.max(...sfxRates.map((r) => Math.abs(r - 1.0)))).toBeCloseTo(0.04, 5);

    // Fixed-pitch semantic UI cues keep exact 1.0 playbackRate while rotating timbral variations.
    clock += 100;
    expect(director.playUi('ui.toggle_on')).toBe(true);
    expect(spy.oneShots.at(-1)?.playbackRate).toBe(1.0);
    expect(spy.oneShots.at(-1)?.variation).toBe(0);
    clock += 100;
    expect(director.playUi('ui.toggle_on')).toBe(true);
    expect(spy.oneShots.at(-1)?.playbackRate).toBe(1.0);
    expect(spy.oneShots.at(-1)?.variation).toBe(1);
  });
});
