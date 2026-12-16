import { describe, expect, it } from 'vitest';
import { computeWorldSpatial } from './spatial';
import type { AudioListenerPose } from './types';

describe('computeWorldSpatial', () => {
  const basePose: AudioListenerPose = {
    centerX: 20,
    centerY: 20,
    yawRad: 0,
    groundSpan: 24,
  };

  it('centers stereo pan and yields full gain at listener origin', () => {
    const sample = computeWorldSpatial(20, 20, basePose);
    expect(sample).not.toBeNull();
    expect(sample?.pan).toBeCloseTo(0, 5);
    expect(sample?.gain).toBeCloseTo(1, 5);
  });

  it('rotates stereo pan smoothly with camera yaw', () => {
    const east = computeWorldSpatial(28, 20, basePose);
    expect(east?.pan).toBeGreaterThan(0.4);

    // Rotate camera 90° clockwise: screen-right now points south (+Y).
    const rotatedPose: AudioListenerPose = { ...basePose, yawRad: Math.PI / 2 };
    const eastAfterTurn = computeWorldSpatial(28, 20, rotatedPose);
    const southAfterTurn = computeWorldSpatial(20, 28, rotatedPose);
    expect(Math.abs(eastAfterTurn?.pan ?? 1)).toBeLessThan(1e-6);
    expect(southAfterTurn?.pan).toBeGreaterThan(0.4);
  });

  it('culls cues beyond the camera audible radius and minimum gain threshold', () => {
    // groundSpan=24 -> audibleRadius = 24 * 1.35 = 32.4
    expect(computeWorldSpatial(20 + 35, 20, basePose)).toBeNull();
    expect(computeWorldSpatial(20 + 32.35, 20, basePose)).toBeNull();
  });

  it('clamps zero or negative groundSpan safely without division by zero', () => {
    const zeroSpan = computeWorldSpatial(22, 20, { ...basePose, groundSpan: 0 });
    const negSpan = computeWorldSpatial(22, 20, { ...basePose, groundSpan: -15 });
    expect(zeroSpan).not.toBeNull();
    expect(negSpan).not.toBeNull();
    expect(Number.isFinite(zeroSpan?.gain)).toBe(true);
    expect(Number.isFinite(zeroSpan?.pan)).toBe(true);
    expect(zeroSpan?.gain).toBeCloseTo(negSpan?.gain ?? 0, 6);
  });

  it('returns null whenever world coordinates or listener pose fields are non-finite', () => {
    expect(computeWorldSpatial(Number.NaN, 20, basePose)).toBeNull();
    expect(computeWorldSpatial(20, Number.POSITIVE_INFINITY, basePose)).toBeNull();
    expect(computeWorldSpatial(20, 20, { ...basePose, centerX: Number.NaN })).toBeNull();
    expect(
      computeWorldSpatial(20, 20, { ...basePose, centerY: Number.NEGATIVE_INFINITY }),
    ).toBeNull();
    expect(computeWorldSpatial(20, 20, { ...basePose, yawRad: Number.NaN })).toBeNull();
    expect(computeWorldSpatial(20, 20, { ...basePose, groundSpan: Number.NaN })).toBeNull();
    expect(
      computeWorldSpatial(20, 20, { ...basePose, groundSpan: Number.POSITIVE_INFINITY }),
    ).toBeNull();
  });

  it('compresses stereo spread and lowers gain when zoomed out to macro tactical view', () => {
    const close = computeWorldSpatial(28, 20, { ...basePose, groundSpan: 20 });
    const macro = computeWorldSpatial(28, 20, { ...basePose, groundSpan: 90 });
    expect(close).not.toBeNull();
    expect(macro).not.toBeNull();
    expect(macro?.pan ?? 1).toBeLessThan(close?.pan ?? 0);
    expect(macro?.gain ?? 1).toBeLessThan(close?.gain ?? 0);
  });
});
