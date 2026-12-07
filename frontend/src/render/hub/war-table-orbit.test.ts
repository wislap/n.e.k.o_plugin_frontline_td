// Pure math & state-machine inertia unit tests for the 360° War Table orbit camera.
import { describe, expect, it, vi } from 'vitest';
import {
  setWarTableOrbitPose,
  useWarTableStore,
  warTableOrbitState,
} from '../../client/war-table-store';
import { WAR_TABLE_CENTER } from './room-layout';
import {
  WT_MAX_DRAG_STEP_RAD,
  WT_MAX_PITCH,
  WT_MAX_RADIUS,
  WT_MIN_PITCH,
  WT_MIN_RADIUS,
  advanceWarTableOrbitStore,
  applyWarTableOrbitDrag,
  applyWarTableOrbitWheel,
  azimuthFacingLocalPoint,
  clampWarTablePitch,
  clampWarTableRadius,
  computeWarTableCameraPose,
  stepWarTableOrbit,
} from './war-table-orbit';

describe('war-table-orbit', () => {
  it('clamps pitch and radius strictly inside operational bounds', () => {
    expect(clampWarTablePitch(-1)).toBe(WT_MIN_PITCH);
    expect(clampWarTablePitch(9)).toBe(WT_MAX_PITCH);
    expect(clampWarTableRadius(0.1)).toBe(WT_MIN_RADIUS);
    expect(clampWarTableRadius(99)).toBe(WT_MAX_RADIUS);
  });

  it('centers 360-degree camera orbit on WAR_TABLE_CENTER with spherical radius', () => {
    const pose0 = computeWarTableCameraPose('tactical', 0, 0.75, 2.5);
    const pose180 = computeWarTableCameraPose('tactical', Math.PI, 0.75, 2.5);

    expect(pose0.target[0]).toBe(WAR_TABLE_CENTER[0]);
    expect(pose0.target[2]).toBe(WAR_TABLE_CENTER[2]);
    // Opposite azimuths sit equidistant around center
    expect(pose0.position[2] - WAR_TABLE_CENTER[2]).toBeGreaterThan(0);
    expect(pose180.position[2] - WAR_TABLE_CENTER[2]).toBeLessThan(0);
    expect(Math.abs(pose0.position[1] - pose180.position[1])).toBeLessThan(1e-6);
  });

  it('keeps camera steady hands-off in galaxy mode and turns via shortest arc to targetAzimuth', () => {
    const idle = stepWarTableOrbit(
      {
        mode: 'galaxy',
        azimuth: 0,
        pitch: 0.58,
        radius: 2.95,
        targetAzimuth: null,
        azimuthVelocity: 0,
        isDragging: false,
        hasHover: false,
      },
      1.0,
    );
    expect(idle.azimuth).toBe(0);

    const aimed = stepWarTableOrbit(
      {
        mode: 'tactical',
        azimuth: 0,
        pitch: 0.76,
        radius: 2.55,
        targetAzimuth: Math.PI / 2,
        azimuthVelocity: 0,
        isDragging: false,
        hasHover: false,
      },
      0.1,
    );
    expect(aimed.azimuth).toBeGreaterThan(0.4);
    expect(aimed.azimuth).toBeLessThanOrEqual(Math.PI / 2);

    const faceAz = azimuthFacingLocalPoint(1, 0);
    expect(Math.abs(faceAz - Math.PI / 2)).toBeLessThan(1e-6);
  });

  it('clamps extreme single-frame pointer drag deltas and frame dt hitches without reactive store writes', () => {
    setWarTableOrbitPose(0, 0.75, 2.5, null, 0);
    const onStoreChange = vi.fn();
    const unsub = useWarTableStore.subscribe(onStoreChange);
    try {
      applyWarTableOrbitDrag(1200, -1200);
      expect(Math.abs(warTableOrbitState.azimuth)).toBeLessThanOrEqual(WT_MAX_DRAG_STEP_RAD + 1e-6);
      expect(Math.abs(warTableOrbitState.pitch - 0.75)).toBeLessThanOrEqual(
        WT_MAX_DRAG_STEP_RAD + 1e-6,
      );

      applyWarTableOrbitWheel(200);
      advanceWarTableOrbitStore(0.016, false);
      expect(onStoreChange).not.toHaveBeenCalled();
    } finally {
      unsub();
    }

    const hitched = stepWarTableOrbit(
      {
        mode: 'galaxy',
        azimuth: 0,
        pitch: 0.75,
        radius: 2.5,
        targetAzimuth: null,
        azimuthVelocity: 3.5,
        isDragging: false,
        hasHover: false,
      },
      2.0,
    );
    expect(hitched.azimuth).toBeLessThanOrEqual(WT_MAX_DRAG_STEP_RAD + 1e-6);
  });
});
