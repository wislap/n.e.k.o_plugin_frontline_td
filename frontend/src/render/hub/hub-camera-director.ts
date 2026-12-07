// Pure Hub camera director math extracted from HubAvatarRig.tsx:
// computes Title sway, title-to-hub glide, 3rd-person roam, station focus,
// War Table 360-degree orbit, Deploy Dive, and Exit Rise camera poses.
import type * as THREE from 'three';
import type { HubStageState } from '../../client/hub-stage-store';
import { useWarTableStore, warTableOrbitState } from '../../client/war-table-store';
import {
  DIVE_MIDPOINT_RATIO,
  computeHubDiveHandoffPose,
  stageDiveState,
  stageDiveTarget,
} from '../stage-transition-state';
import {
  computeThirdPersonCameraPose,
  shortestAngleDelta,
  type CharacterControllerState,
} from './character-controller';
import { HUB_STATIONS, WAR_TABLE_CENTER } from './room-layout';
import { computeWarTableCameraPose } from './war-table-orbit';

export const HUB_CAM_FOV_DEG = 46;
// Why Not tighter far plane: the exterior low-orbit planet vista sits at z ≈ -150..320m
// beyond the panoramic bow glass while avatar close-ups approach ~0.8m from the near plane.
const HUB_CAM_NEAR = 0.12;
const HUB_CAM_FAR = 420;
const EXIT_RISE_START_RATIO = 0.45;
const [WT_X, WT_Y, WT_Z] = WAR_TABLE_CENTER;
const DIVE_END_POS: readonly [number, number, number] = [WT_X, WT_Y + 0.34, WT_Z + 0.28];
const DIVE_END_TARGET: readonly [number, number, number] = [WT_X, WT_Y - 0.02, WT_Z];

interface CamSnapshot {
  readonly pos: [number, number, number];
  readonly target: [number, number, number];
}

export interface HubCamRigState {
  readonly pos: THREE.Vector3;
  readonly target: THREE.Vector3;
  readonly scratchPos: THREE.Vector3;
  readonly scratchTarget: THREE.Vector3;
  initialized: boolean;
  startPose: CamSnapshot;
  lastTransitionKind: string;
}

export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOutCubic = (t: number): number => 1 - (1 - clamp01(t)) ** 3;
const easeInOutCubic = (t: number): number => {
  const u = clamp01(t);
  return u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
};

function lerp3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
  out: THREE.Vector3,
): void {
  out.set(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
}

export function syncHubCameraProjection(
  persp: THREE.PerspectiveCamera,
  aspect: number,
  fovDeg: number = HUB_CAM_FOV_DEG,
): void {
  let dirty = false;
  if (Math.abs(persp.fov - fovDeg) > 1e-4) {
    persp.fov = fovDeg;
    dirty = true;
  }
  if (Math.abs(persp.aspect - aspect) > 1e-4) {
    persp.aspect = aspect;
    dirty = true;
  }
  if (Math.abs(persp.near - HUB_CAM_NEAR) > 1e-4 || Math.abs(persp.far - HUB_CAM_FAR) > 1e-3) {
    persp.near = HUB_CAM_NEAR;
    persp.far = HUB_CAM_FAR;
    dirty = true;
  }
  if (dirty) {
    persp.updateProjectionMatrix();
  }
}

export function updateHubCameraVectors(
  stage: HubStageState,
  ctrl: CharacterControllerState,
  dt: number,
  perfNowMs: number,
  timeSec: number,
  camRig: HubCamRigState,
): boolean {
  const { screen, transition, activeStation } = stage;
  const { pos: camPos, target: camTarget, startPose, scratchPos, scratchTarget } = camRig;
  if (transition.kind === 'deploy-dive') {
    const rawP = stageDiveState.progress;
    if (rawP >= DIVE_MIDPOINT_RATIO) {
      return false;
    }
    const u1 = clamp01(rawP / DIVE_MIDPOINT_RATIO);
    const alignU = u1 * u1 * (3 - 2 * u1);
    const zoomU = u1 * u1 * (1.5 - 0.5 * u1);

    const ox = startPose.pos[0] - startPose.target[0];
    const oy = startPose.pos[1] - startPose.target[1];
    const oz = startPose.pos[2] - startPose.target[2];
    const startDist = Math.max(0.25, Math.hypot(ox, oy, oz));
    const startAz = Math.atan2(ox, oz);
    const startPitch = Math.atan2(oy, Math.max(1e-4, Math.hypot(ox, oz)));

    const handoff =
      stageDiveTarget !== null
        ? computeHubDiveHandoffPose(stageDiveTarget, WAR_TABLE_CENTER)
        : null;
    const endTarget = handoff?.target ?? DIVE_END_TARGET;
    const endDist = Math.max(0.18, handoff?.dist ?? 0.82);
    const endPitchRad = ((handoff?.pitchDeg ?? 60) * Math.PI) / 180;

    const az = startAz + shortestAngleDelta(startAz, 0) * alignU;
    const pitch = startPitch + (endPitchRad - startPitch) * alignU;
    const dist = startDist * (endDist / startDist) ** zoomU;

    lerp3(startPose.target, endTarget, alignU, camTarget);
    const cosPitch = Math.cos(pitch);
    camPos.set(
      camTarget.x + Math.sin(az) * cosPitch * dist,
      camTarget.y + Math.sin(pitch) * dist,
      camTarget.z + Math.cos(az) * cosPitch * dist,
    );
    return true;
  }
  if (transition.kind === 'exit-rise') {
    const rawP = clamp01((perfNowMs - transition.startedAtMs) / Math.max(1, transition.durationMs));
    if (rawP < EXIT_RISE_START_RATIO) return false;
    const riseU = easeInOutCubic(
      clamp01((rawP - EXIT_RISE_START_RATIO) / (1 - EXIT_RISE_START_RATIO)),
    );
    const glideT = 0.55 + 0.45 * riseU;
    const hubPose = computeThirdPersonCameraPose(ctrl);
    lerp3(DIVE_END_POS, hubPose.position, glideT, camPos);
    lerp3(DIVE_END_TARGET, hubPose.target, glideT, camTarget);
    return true;
  }
  if (screen === 'title') {
    camPos.set(
      -1.55 + Math.sin(timeSec * 0.2) * 0.42,
      2.32 + Math.sin(timeSec * 0.28) * 0.07,
      6.15 + Math.cos(timeSec * 0.17) * 0.22,
    );
    camTarget.set(0.35, 1.15, -2.6);
    camRig.initialized = true;
    return true;
  }
  if (transition.kind === 'title-to-hub') {
    const rawP = clamp01((perfNowMs - transition.startedAtMs) / Math.max(1, transition.durationMs));
    const u = easeOutCubic(rawP);
    const hubPose = computeThirdPersonCameraPose(ctrl);
    lerp3(startPose.pos, hubPose.position, u, camPos);
    lerp3(startPose.target, hubPose.target, u, camTarget);
    if (rawP >= 1) {
      stage.finishTitleToHub();
    }
    return true;
  }
  const wt = useWarTableStore.getState();
  const desired =
    activeStation === 'war-table'
      ? computeWarTableCameraPose(
          wt.mode,
          warTableOrbitState.azimuth,
          warTableOrbitState.pitch,
          warTableOrbitState.radius,
        )
      : activeStation !== null
        ? {
            position: HUB_STATIONS[activeStation].focusCameraPos,
            target: HUB_STATIONS[activeStation].focusCameraTarget,
          }
        : computeThirdPersonCameraPose(ctrl);
  const alpha = camRig.initialized ? 1 - Math.exp(-dt / (activeStation !== null ? 0.14 : 0.06)) : 1;
  camRig.initialized = true;
  scratchPos.set(desired.position[0], desired.position[1], desired.position[2]);
  scratchTarget.set(desired.target[0], desired.target[1], desired.target[2]);
  camPos.lerp(scratchPos, alpha);
  camTarget.lerp(scratchTarget, alpha);
  return true;
}
