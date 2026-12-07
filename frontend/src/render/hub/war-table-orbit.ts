// Pure 360-degree state-machine camera & inertia math for the interactive
// War Table focus experience (Galaxy Orrery <-> Sculpted Tactical Diorama).
import { shortestAngleDelta } from './character-controller';
import { WAR_TABLE_CENTER } from './room-layout';
import {
  setWarTableOrbitPose,
  useWarTableStore,
  warTableOrbitState,
  type WarTableMode,
} from '../../client/war-table-store';

export const WT_MIN_PITCH = 0.32;
export const WT_MAX_PITCH = 1.38;
export const WT_MIN_RADIUS = 1.68;
export const WT_MAX_RADIUS = 3.85;
export const WT_MAX_DRAG_STEP_RAD = 0.28;
const WT_MAX_WHEEL_STEP = 0.5;
const WT_MAX_FRAME_DT = 0.05;

function clampDelta(v: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, v));
}

export interface WarTableOrbitPose {
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
}

export interface WarTableOrbitStepInput {
  readonly mode: WarTableMode;
  readonly azimuth: number;
  readonly pitch: number;
  readonly radius: number;
  readonly targetAzimuth: number | null;
  readonly azimuthVelocity: number;
  readonly isDragging: boolean;
  readonly hasHover: boolean;
}

export interface WarTableOrbitStepResult {
  readonly azimuth: number;
  readonly pitch: number;
  readonly radius: number;
  readonly targetAzimuth: number | null;
  readonly azimuthVelocity: number;
}

export function clampWarTablePitch(pitch: number): number {
  return Math.max(WT_MIN_PITCH, Math.min(WT_MAX_PITCH, pitch));
}

export function clampWarTableRadius(radius: number): number {
  return Math.max(WT_MIN_RADIUS, Math.min(WT_MAX_RADIUS, radius));
}

export function stepWarTableOrbit(
  input: WarTableOrbitStepInput,
  dt: number,
): WarTableOrbitStepResult {
  const safeDt = Math.min(1, Math.max(0, dt));
  let azimuth = input.azimuth;
  let velocity = input.azimuthVelocity;
  let targetAzimuth = input.targetAzimuth;

  if (!input.isDragging) {
    if (targetAzimuth !== null) {
      const delta = shortestAngleDelta(azimuth, targetAzimuth);
      const blend = 1 - Math.exp(-safeDt * 7.5);
      azimuth += delta * blend;
      velocity = 0;
      if (Math.abs(delta) < 0.008) {
        azimuth = targetAzimuth;
        targetAzimuth = null;
      }
    } else if (Math.abs(velocity) > 0.002) {
      azimuth += clampDelta(velocity * safeDt, WT_MAX_DRAG_STEP_RAD);
      velocity *= Math.exp(-safeDt * 6.5);
      if (Math.abs(velocity) <= 0.002) velocity = 0;
    }
  }

  return {
    azimuth,
    pitch: clampWarTablePitch(input.pitch),
    radius: clampWarTableRadius(input.radius),
    targetAzimuth,
    azimuthVelocity: velocity,
  };
}

export function computeWarTableCameraPose(
  mode: WarTableMode,
  azimuth: number,
  pitch: number,
  radius: number,
): WarTableOrbitPose {
  const clampedPitch = clampWarTablePitch(pitch);
  const clampedRadius = clampWarTableRadius(radius);
  const targetY = mode === 'galaxy' ? WAR_TABLE_CENTER[1] + 0.16 : WAR_TABLE_CENTER[1] + 0.08;
  const horiz = Math.cos(clampedPitch) * clampedRadius;
  const height = Math.sin(clampedPitch) * clampedRadius;

  return {
    position: [
      WAR_TABLE_CENTER[0] + Math.sin(azimuth) * horiz,
      targetY + height,
      WAR_TABLE_CENTER[2] + Math.cos(azimuth) * horiz,
    ],
    target: [WAR_TABLE_CENTER[0], targetY, WAR_TABLE_CENTER[2]],
  };
}

export function azimuthFacingLocalPoint(localX: number, localZ: number): number {
  return Math.atan2(localX, localZ);
}

export function advanceWarTableOrbitStore(dt: number, isDragging: boolean): void {
  const safeDt = Math.min(WT_MAX_FRAME_DT, Math.max(0, dt));
  const wt = useWarTableStore.getState();
  const stepped = stepWarTableOrbit(
    {
      mode: wt.mode,
      azimuth: warTableOrbitState.azimuth,
      pitch: warTableOrbitState.pitch,
      radius: warTableOrbitState.radius,
      targetAzimuth: warTableOrbitState.targetAzimuth,
      azimuthVelocity: warTableOrbitState.azimuthVelocity,
      isDragging,
      hasHover: wt.hoveredPlanetId !== null || wt.hoveredPoiId !== null,
    },
    safeDt,
  );
  if (
    stepped.azimuth !== warTableOrbitState.azimuth ||
    stepped.targetAzimuth !== warTableOrbitState.targetAzimuth ||
    stepped.azimuthVelocity !== warTableOrbitState.azimuthVelocity
  ) {
    setWarTableOrbitPose(
      stepped.azimuth,
      stepped.pitch,
      stepped.radius,
      stepped.targetAzimuth,
      stepped.azimuthVelocity,
    );
  }
}

export function applyWarTableOrbitDrag(dx: number, dy: number): void {
  const dAz = clampDelta(-dx * 0.0062, WT_MAX_DRAG_STEP_RAD);
  const dPi = clampDelta(dy * 0.0046, WT_MAX_DRAG_STEP_RAD);
  const az = warTableOrbitState.azimuth + dAz;
  const pi = clampWarTablePitch(warTableOrbitState.pitch + dPi);
  setWarTableOrbitPose(
    az,
    pi,
    warTableOrbitState.radius,
    null,
    Math.max(-3.5, Math.min(3.5, -dx * 0.12)),
  );
}

export function applyWarTableOrbitWheel(deltaY: number): void {
  const dR = clampDelta(deltaY * 0.0018, WT_MAX_WHEEL_STEP);
  setWarTableOrbitPose(
    warTableOrbitState.azimuth,
    warTableOrbitState.pitch,
    clampWarTableRadius(warTableOrbitState.radius + dR),
    warTableOrbitState.targetAzimuth,
    warTableOrbitState.azimuthVelocity,
  );
}
