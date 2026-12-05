// Beam & projectile collection (M3 D, ADR 0075): covers instant,
// homing, and ballistic + AoE splash rings + air elevation flags.
import { describe, expect, it } from 'vitest';
import { CombatShot, DELIVERY_BALLISTIC, DELIVERY_HOMING, DELIVERY_INSTANT } from '../protocol';
import { BEAM_LIFE_MS, collectBeams } from './beams';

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
});
