// Beam & projectile collection (M3 D, ADR 0075): covers instant,
// homing, and ballistic + AoE splash rings + air elevation flags.
import { describe, expect, it } from 'vitest';
import { VISUAL } from '../../../render/theme/index';
import { CombatShot, DELIVERY_BALLISTIC, DELIVERY_HOMING, DELIVERY_INSTANT } from '../protocol';
import {
  BEAM_LIFE_MS,
  IMPACT_RING_MS,
  advanceSimClockMs,
  collectBeams,
  impactRingState,
  totalLifeMs,
} from './beams';

const shot = {
  type: CombatShot.type,
  payload: { from: 1, to: 2, x0: 1, y0: 2, x1: 3, y1: 4 },
};

describe('collectBeams', () => {
  it('turns each delivered instant shot event into a beam with default duration', () => {
    const beams = collectBeams([shot, shot], 1000);
    expect(beams).toHaveLength(2);
    expect(beams[0]).toMatchObject({
      x0: 1,
      y0: 2,
      x1: 3,
      y1: 4,
      born: 1000,
      delivery: DELIVERY_INSTANT,
      durationMs: BEAM_LIFE_MS,
      aoeRadius: 0,
      srcAir: false,
      dstAir: false,
    });
  });

  it('extracts homing and ballistic delivery durations, AoE radius, and air flags', () => {
    const homing = {
      type: CombatShot.type,
      payload: {
        from: 1,
        to: 2,
        x0: 0,
        y0: 0,
        x1: 10,
        y1: 0,
        delivery: DELIVERY_HOMING,
        flightTicks: 8,
        dstAir: true,
      },
    };
    const ballistic = {
      type: CombatShot.type,
      payload: {
        from: 3,
        to: 4,
        x0: 2,
        y0: 2,
        x1: 14,
        y1: 6,
        delivery: DELIVERY_BALLISTIC,
        flightTicks: 20,
        aoeRadius: 2.4,
        srcAir: true,
      },
    };
    const beams = collectBeams([homing, ballistic], 500);
    expect(beams[0]).toMatchObject({
      delivery: DELIVERY_HOMING,
      durationMs: 400,
      aoeRadius: 0,
      srcAir: false,
      dstAir: true,
    });
    expect(beams[1]).toMatchObject({
      delivery: DELIVERY_BALLISTIC,
      durationMs: 1000,
      aoeRadius: 2.4,
      srcAir: true,
      dstAir: false,
    });
  });

  it('ignores non-shot events', () => {
    const other = { type: 'frontline_td:combat.died', payload: { handle: 1, faction: 1 } };
    expect(collectBeams([other], 0)).toHaveLength(0);
  });

  it('computes impact ring state consistently for any delivery kind with aoeRadius > 0 and uses theme tracer tokens', () => {
    expect(VISUAL.markers.tracerHoming).toMatch(/^#[0-9a-fA-F]{6}$/);
    expect(VISUAL.markers.tracerBallistic).toMatch(/^#[0-9a-fA-F]{6}$/);

    const deliveries = [DELIVERY_INSTANT, DELIVERY_HOMING, DELIVERY_BALLISTIC];
    for (const delivery of deliveries) {
      const aoeBeam = {
        x0: 0,
        y0: 0,
        x1: 10,
        y1: 0,
        born: 0,
        delivery,
        durationMs: 300,
        aoeRadius: 2.0,
        srcAir: false,
        dstAir: delivery === DELIVERY_HOMING,
      };
      expect(totalLifeMs(aoeBeam)).toBe(300 + IMPACT_RING_MS);
      expect(impactRingState(aoeBeam, 299)).toBeNull();
      const startRing = impactRingState(aoeBeam, 300);
      expect(startRing?.radius).toBeCloseTo(0.7, 6);
      expect(startRing?.fade).toBeCloseTo(1, 6);
      const midRing = impactRingState(aoeBeam, 300 + IMPACT_RING_MS / 2);
      expect(midRing?.radius).toBeCloseTo(2.0 * 0.675, 6);
      expect(midRing?.fade).toBeCloseTo(0.5, 6);

      const noAoe = { ...aoeBeam, aoeRadius: 0 };
      expect(totalLifeMs(noAoe)).toBe(300);
      expect(impactRingState(noAoe, 300)).toBeNull();
    }
  });

  it('freezes sim clock on Active Pause, scales with 2x/3x speed, and preserves homing target handle', () => {
    expect(advanceSimClockMs(1000, 16, { paused: true, speedIndex: 1 })).toBe(1000);
    expect(advanceSimClockMs(1000, 16, { paused: false, speedIndex: 0 })).toBe(1000);
    expect(advanceSimClockMs(1000, 16, { paused: false, speedIndex: 1 })).toBe(1016);
    expect(advanceSimClockMs(1000, 16, { paused: false, speedIndex: 2 })).toBe(1032);
    expect(advanceSimClockMs(1000, 16, { paused: false, speedIndex: 3 })).toBe(1048);
    // Clamps single-frame spikes (e.g., tab switch) at 250ms before speed scaling.
    expect(advanceSimClockMs(1000, 5000, { paused: false, speedIndex: 2 })).toBe(1500);

    const homing = {
      type: CombatShot.type,
      payload: {
        from: 1,
        to: 99,
        x0: 0,
        y0: 0,
        x1: 10,
        y1: 0,
        delivery: DELIVERY_HOMING,
        flightTicks: 8,
        dstAir: true,
      },
    };
    const beams = collectBeams([homing], 500);
    expect(beams[0]?.to).toBe(99);
  });
});
