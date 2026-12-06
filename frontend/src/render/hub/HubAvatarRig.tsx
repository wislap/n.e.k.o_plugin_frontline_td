// 3D Hub Avatar Rig & Camera Director: renders either the loaded VRM model
// (with VRMA idle/walk cross-fading and SpringBone updates) or a stylized
// procedural commander figure fallback (software WebGL / missing asset), and
// drives the shared perspective camera across Title, Hub roam, Station focus,
// Deploy Dive, and Exit Rise transitions.

import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { isCaptureMode, renderNowMs } from '../../client/capture-mode';
import { SPECTATE_FOV_DEG } from '../../client/camera-math';
import { useHubStageStore, type HubStageState } from '../../client/hub-stage-store';
import { useOverlayStore } from '../../client/overlay-store';
import { usePreloadStore } from '../../client/preload-store';
import { useWarTableStore } from '../../client/war-table-store';
import { loadCustomVrm } from '../../host/vrm-storage';
import { isTextEntryTarget } from '../../input/pan';
import { getSceneCameras, syncActiveSceneCamera } from '../composer-ref';
import {
  DIVE_MIDPOINT_RATIO,
  computeHubDiveHandoffPose,
  stageDiveState,
  stageDiveTarget,
  stagePortalState,
} from '../stage-transition-state';
import { isSoftwareRenderer } from '../theme/software-gl';
import { useGpuResource } from '../use-gpu-resource';
import {
  AVATAR_MAX_SPEED,
  MAX_HUB_ORBIT_STEP_RAD,
  computeThirdPersonCameraPose,
  createInitialCharacterState,
  findNearbyStation,
  orbitThirdPersonCamera,
  shortestAngleDelta,
  stepCharacterController,
  teleportCharacterToStation,
  zoomThirdPersonCamera,
  type CharacterControllerState,
} from './character-controller';
import { createContactShadowDisc } from './orbital-bridge-textures';
import { HUB_STATIONS, WAR_TABLE_CENTER } from './room-layout';
import {
  advanceWarTableOrbitStore,
  applyWarTableOrbitDrag,
  applyWarTableOrbitWheel,
  computeWarTableCameraPose,
} from './war-table-orbit';
import {
  BUILTIN_VRM_URLS,
  animateProceduralCommanderRig,
  createProceduralCommanderRig,
  disposeVrmAssets,
  loadVrmBundle,
  updateVrmClamped,
  type LoadedVrmBundle,
} from './vrm-loader';

const HUB_CAM_FOV_DEG = 46;
const HUB_CAM_NEAR = 0.12;
const HUB_CAM_FAR = 420;
const CLIP_CROSSFADE_SEC = 0.18;
const MOVE_ANIM_SPEED_THRESHOLD = 0.25;
const POINTER_ORBIT_SENSITIVITY = 0.0055;
const WHEEL_ZOOM_SENSITIVITY = 0.0025;
const EXIT_RISE_START_RATIO = 0.45;
const AVATAR_HIDE_CLEARANCE = 0.78;
const [WT_X, WT_Y, WT_Z] = WAR_TABLE_CENTER;
const DIVE_END_POS: readonly [number, number, number] = [WT_X, WT_Y + 0.34, WT_Z + 0.28];
const DIVE_END_TARGET: readonly [number, number, number] = [WT_X, WT_Y - 0.02, WT_Z];

interface CamSnapshot {
  readonly pos: [number, number, number];
  readonly target: [number, number, number];
}

interface HubCamRigState {
  readonly pos: THREE.Vector3;
  readonly target: THREE.Vector3;
  readonly scratchPos: THREE.Vector3;
  readonly scratchTarget: THREE.Vector3;
  initialized: boolean;
  startPose: CamSnapshot;
  lastTransitionKind: string;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const clampStep = (v: number, limit: number): number =>
  v < -limit ? -limit : v > limit ? limit : v;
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

function syncHubCameraProjection(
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

function updateAvatarTransform(group: THREE.Group, ctrl: CharacterControllerState): void {
  group.position.set(ctrl.x, 0, ctrl.z);
  group.rotation.set(0, ctrl.yaw, 0);
}

function setAvatarRootVisible(group: THREE.Group, visible: boolean): void {
  if (group.visible !== visible) group.visible = visible;
}

function crossFadeVrmClips(
  bundle: LoadedVrmBundle,
  moving: boolean,
  activeClipRef: { current: 'idle' | 'walk' },
): void {
  const desired: 'idle' | 'walk' = moving ? 'walk' : 'idle';
  if (activeClipRef.current === desired) return;
  const fromAction = activeClipRef.current === 'walk' ? bundle.walkAction : bundle.idleAction;
  const toAction = desired === 'walk' ? bundle.walkAction : bundle.idleAction;
  if (toAction === null) return;
  activeClipRef.current = desired;
  toAction.reset();
  toAction.setEffectiveTimeScale(1);
  toAction.setEffectiveWeight(1);
  toAction.play();
  if (fromAction !== null && fromAction !== toAction) {
    fromAction.crossFadeTo(toAction, CLIP_CROSSFADE_SEC, true);
  }
}

function readMoveInput(held: ReadonlySet<string>): { right: number; forward: number } {
  let right = 0;
  let forward = 0;
  if (held.has('KeyD') || held.has('ArrowRight')) right += 1;
  if (held.has('KeyA') || held.has('ArrowLeft')) right -= 1;
  if (held.has('KeyW') || held.has('ArrowUp')) forward += 1;
  if (held.has('KeyS') || held.has('ArrowDown')) forward -= 1;
  return { right, forward };
}

function updateHubCameraVectors(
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
      ? computeWarTableCameraPose(wt.mode, wt.orbitAzimuth, wt.orbitPitch, wt.orbitRadius)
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

export function HubAvatarRig() {
  const gl = useThree((s) => s.gl);
  const set = useThree((s) => s.set);
  const size = useThree((s) => s.size);
  const avatarPref = useHubStageStore((s) => s.avatarPref);
  const avatarVersion = useHubStageStore((s) => s.avatarVersion);

  const avatarRoot = useMemo(() => new THREE.Group(), []);
  const avatarModelSlot = useMemo(() => new THREE.Group(), []);
  const contactShadow = useMemo(() => createContactShadowDisc(), []);
  const avatarFaceFill = useMemo(() => {
    const light = new THREE.PointLight('#ffebd6', 0.78, 3.8, 1.5);
    light.position.set(0.42, 1.56, 0.78);
    return light;
  }, []);
  const proceduralRig = useMemo(() => createProceduralCommanderRig(), []);
  useGpuResource(proceduralRig.resources);
  useGpuResource(contactShadow);

  useEffect(() => {
    avatarRoot.add(avatarModelSlot, contactShadow.mesh, avatarFaceFill);
    return () => {
      avatarRoot.remove(avatarModelSlot, contactShadow.mesh, avatarFaceFill);
    };
  }, [avatarFaceFill, avatarModelSlot, avatarRoot, contactShadow]);

  const vrmBundleRef = useRef<LoadedVrmBundle | null>(null);
  const ctrlRef = useRef<CharacterControllerState>(createInitialCharacterState());
  const keysHeldRef = useRef<Set<string>>(new Set());
  const dragPointerIdRef = useRef<number | null>(null);
  const dragLastPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragDistSqRef = useRef(0);
  const activeClipRef = useRef<'idle' | 'walk'>('idle');
  const walkPhaseRef = useRef(0);
  const portalProjScratchRef = useRef(new THREE.Vector3());
  const camRigRef = useRef<HubCamRigState>({
    pos: new THREE.Vector3(-1.55, 2.32, 6.15),
    target: new THREE.Vector3(0.35, 1.15, -2.6),
    scratchPos: new THREE.Vector3(),
    scratchTarget: new THREE.Vector3(),
    initialized: false,
    startPose: { pos: [-1.55, 2.32, 6.15], target: [0.35, 1.15, -2.6] },
    lastTransitionKind: 'idle',
  });

  const softwareRenderer = useMemo(
    () => !isCaptureMode() && isSoftwareRenderer(gl.getContext()),
    [gl],
  );

  useEffect(() => {
    const store = useHubStageStore.getState();
    const preload = usePreloadStore.getState();
    const sid = preload.sessionId;
    const attachFallback = (): void => {
      avatarModelSlot.clear();
      avatarModelSlot.add(proceduralRig.group);
      updateAvatarTransform(avatarRoot, ctrlRef.current);
    };
    vrmBundleRef.current = null;
    attachFallback();
    if (softwareRenderer) {
      store.setAvatarStatus('fallback');
      preload.completeTask('vrm_avatar', true, sid);
      return;
    }

    const abort = new AbortController();
    const isAborted = (): boolean => abort.signal.aborted;
    let mountedBundle: LoadedVrmBundle | null = null;
    store.setAvatarStatus('loading');
    preload.setTaskProgress('vrm_avatar', 0.2, sid);

    const run = async (): Promise<void> => {
      try {
        let source: string | ArrayBuffer = BUILTIN_VRM_URLS[avatarPref.builtinId];
        if (avatarPref.source === 'custom') {
          const custom = await loadCustomVrm();
          if (isAborted()) return;
          if (custom !== null) {
            source = custom.bytes;
          }
        }
        usePreloadStore.getState().setTaskProgress('vrm_avatar', 0.65, sid);
        const loaded = await loadVrmBundle(source, abort.signal);
        if (isAborted()) {
          disposeVrmAssets(loaded.vrm, loaded.mixer);
          return;
        }
        activeClipRef.current = 'idle';
        mountedBundle = loaded;
        vrmBundleRef.current = loaded;
        avatarModelSlot.clear();
        avatarModelSlot.add(loaded.vrm.scene);
        updateAvatarTransform(avatarRoot, ctrlRef.current);
        useHubStageStore.getState().setAvatarStatus('loaded');
        usePreloadStore.getState().completeTask('vrm_avatar', false, sid);
      } catch (err) {
        if (isAborted() || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        console.warn(
          '[HubAvatarRig] Failed to load VRM avatar, falling back to procedural rig:',
          err,
        );
        vrmBundleRef.current = null;
        attachFallback();
        useHubStageStore.getState().setAvatarStatus('fallback');
        usePreloadStore.getState().completeTask('vrm_avatar', true, sid);
      }
    };

    void run();
    return () => {
      abort.abort();
      vrmBundleRef.current = null;
      avatarModelSlot.clear();
      if (mountedBundle !== null) {
        disposeVrmAssets(mountedBundle.vrm, mountedBundle.mixer);
        mountedBundle = null;
      }
    };
  }, [avatarModelSlot, avatarPref, avatarRoot, avatarVersion, proceduralRig, softwareRenderer]);

  useEffect(() => {
    const dom = gl.domElement;
    const isHubInteractive = (): boolean => {
      const s = useHubStageStore.getState();
      return (
        s.screen === 'hub' &&
        s.transition.kind === 'idle' &&
        !useOverlayStore.getState().hasInputBlocker()
      );
    };
    const isOrbitAllowed = (): boolean => {
      const s = useHubStageStore.getState().activeStation;
      return isHubInteractive() && (s === null || s === 'war-table');
    };
    const isRoamAllowed = (): boolean =>
      isHubInteractive() && useHubStageStore.getState().activeStation === null;
    const releaseDragCapture = (): void => {
      const activeId = dragPointerIdRef.current;
      dragPointerIdRef.current = null;
      dragDistSqRef.current = 0;
      if (activeId !== null) {
        try {
          if (dom.hasPointerCapture(activeId)) dom.releasePointerCapture(activeId);
        } catch {
          // Ignore synthetic or already-released captures.
        }
      }
    };
    const clearInput = (): void => {
      keysHeldRef.current.clear();
      releaseDragCapture();
    };
    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.code === 'ContextMenu' || ev.key === 'Meta') {
        clearInput();
        return;
      }
      if (
        isRoamAllowed() &&
        !isTextEntryTarget(ev.target) &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        !ev.altKey
      ) {
        keysHeldRef.current.add(ev.code);
      }
    };
    const onPointerDown = (ev: PointerEvent): void => {
      if (isOrbitAllowed() && (ev.button === 0 || ev.button === 2)) {
        if (ev.button === 2) ev.preventDefault();
        dragPointerIdRef.current = ev.pointerId;
        dragLastPosRef.current = { x: ev.clientX, y: ev.clientY };
        dragDistSqRef.current = 0;
      }
    };
    const onPointerMove = (ev: PointerEvent): void => {
      if (dragPointerIdRef.current !== ev.pointerId) return;
      if (!isOrbitAllowed() || ev.buttons === 0) {
        releaseDragCapture();
        return;
      }
      const dx = ev.clientX - dragLastPosRef.current.x;
      const dy = ev.clientY - dragLastPosRef.current.y;
      dragLastPosRef.current = { x: ev.clientX, y: ev.clientY };
      dragDistSqRef.current += dx * dx + dy * dy;
      if (useHubStageStore.getState().activeStation === 'war-table') {
        if (dragDistSqRef.current < 16) return;
        applyWarTableOrbitDrag(dx, dy);
        return;
      }
      ctrlRef.current = orbitThirdPersonCamera(
        ctrlRef.current,
        clampStep(dx * POINTER_ORBIT_SENSITIVITY, MAX_HUB_ORBIT_STEP_RAD),
        clampStep(dy * POINTER_ORBIT_SENSITIVITY, MAX_HUB_ORBIT_STEP_RAD),
      );
    };
    const onPointerUp = (ev: PointerEvent): void => {
      if (dragPointerIdRef.current === ev.pointerId) releaseDragCapture();
    };
    const onLostPointerCapture = (ev: PointerEvent): void => {
      if (dragPointerIdRef.current === ev.pointerId) {
        dragPointerIdRef.current = null;
        dragDistSqRef.current = 0;
      }
    };
    const onWheel = (ev: WheelEvent): void => {
      if (!isOrbitAllowed()) return;
      if (useHubStageStore.getState().activeStation === 'war-table') {
        applyWarTableOrbitWheel(ev.deltaY);
        return;
      }
      ctrlRef.current = zoomThirdPersonCamera(ctrlRef.current, ev.deltaY * WHEEL_ZOOM_SENSITIVITY);
    };

    const ac = new AbortController();
    const { signal } = ac;
    window.addEventListener('keydown', onKeyDown, { signal });
    window.addEventListener(
      'keyup',
      (ev) => {
        keysHeldRef.current.delete(ev.code);
      },
      { signal },
    );
    window.addEventListener('blur', clearInput, { signal });
    window.addEventListener(
      'contextmenu',
      (ev) => {
        if (!ev.defaultPrevented) clearInput();
      },
      { signal },
    );
    if (typeof document !== 'undefined') {
      document.addEventListener(
        'visibilitychange',
        () => {
          if (document.hidden) clearInput();
        },
        { signal },
      );
    }
    dom.addEventListener(
      'contextmenu',
      (ev) => {
        ev.preventDefault();
      },
      { signal },
    );
    dom.addEventListener('pointerdown', onPointerDown, { signal });
    dom.addEventListener('lostpointercapture', onLostPointerCapture, { signal });
    window.addEventListener('pointermove', onPointerMove, { signal });
    window.addEventListener('pointerup', onPointerUp, { signal });
    window.addEventListener('pointercancel', onPointerUp, { signal });
    dom.addEventListener('wheel', onWheel, { passive: true, signal });
    return () => {
      ac.abort();
    };
  }, [gl]);

  // Run at priority -490 (just after CameraRig's -500) so Hub/Title/Transition
  // camera control stays authoritative while BattleSceneGroup pre-warms invisibly.
  useFrame((state, delta) => {
    const stage = useHubStageStore.getState();
    const { screen, transition, activeStation, teleportTarget } = stage;
    const isHubVisible =
      screen === 'title' ||
      screen === 'hub' ||
      transition.kind === 'deploy-dive' ||
      transition.kind === 'exit-rise';

    if (!isHubVisible) {
      keysHeldRef.current.clear();
      return;
    }

    const dt = Math.min(0.05, Math.max(0, delta));
    const perfNowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const timeSec = renderNowMs() * 0.001;

    const camRig = camRigRef.current;
    if (transition.kind !== camRig.lastTransitionKind) {
      camRig.startPose = {
        pos: [camRig.pos.x, camRig.pos.y, camRig.pos.z],
        target: [camRig.target.x, camRig.target.y, camRig.target.z],
      };
      camRig.lastTransitionKind = transition.kind;
    }

    const bundle = vrmBundleRef.current;
    if (screen === 'hub' && teleportTarget !== null) {
      ctrlRef.current = teleportCharacterToStation(ctrlRef.current, teleportTarget);
      updateAvatarTransform(avatarRoot, ctrlRef.current);
      bundle?.vrm.springBoneManager?.reset();
      stage.clearTeleport();
    }

    const blocked =
      screen !== 'hub' ||
      transition.kind !== 'idle' ||
      activeStation !== null ||
      useOverlayStore.getState().hasInputBlocker();
    if (blocked) keysHeldRef.current.clear();
    const move = blocked ? { right: 0, forward: 0 } : readMoveInput(keysHeldRef.current);
    ctrlRef.current = stepCharacterController(ctrlRef.current, move, dt);
    updateAvatarTransform(avatarRoot, ctrlRef.current);

    if (screen === 'hub' && transition.kind === 'idle') {
      const nearby = findNearbyStation(ctrlRef.current.x, ctrlRef.current.z);
      if (nearby !== stage.nearbyStation) {
        stage.setNearbyStation(nearby);
      }
    }

    if (bundle !== null) {
      crossFadeVrmClips(bundle, ctrlRef.current.speed > MOVE_ANIM_SPEED_THRESHOLD, activeClipRef);
      bundle.mixer.update(dt);
      updateVrmClamped(bundle.vrm, dt);
    } else {
      walkPhaseRef.current += dt * (4.5 + ctrlRef.current.speed * 1.4);
      animateProceduralCommanderRig(
        proceduralRig,
        ctrlRef.current.speed / AVATAR_MAX_SPEED,
        walkPhaseRef.current,
        timeSec,
      );
    }

    if (screen === 'hub' && transition.kind === 'idle' && activeStation === 'war-table') {
      advanceWarTableOrbitStore(
        dt,
        dragPointerIdRef.current !== null && dragDistSqRef.current >= 16,
      );
    }

    if (!updateHubCameraVectors(stage, ctrlRef.current, dt, perfNowMs, timeSec, camRig)) {
      setAvatarRootVisible(avatarRoot, false);
      return;
    }

    const headDist = Math.hypot(
      camRig.pos.x - ctrlRef.current.x,
      camRig.pos.y - 1.42,
      camRig.pos.z - ctrlRef.current.z,
    );
    setAvatarRootVisible(avatarRoot, headDist >= AVATAR_HIDE_CLEARANCE);

    const { persp } = getSceneCameras(gl);
    const aspect = size.height > 0 ? size.width / size.height : 16 / 9;
    let activeFovDeg = HUB_CAM_FOV_DEG;
    if (transition.kind === 'deploy-dive' && stageDiveState.progress < DIVE_MIDPOINT_RATIO) {
      const u1 = clamp01(stageDiveState.progress / DIVE_MIDPOINT_RATIO);
      const alignU = u1 * u1 * (3 - 2 * u1);
      activeFovDeg = HUB_CAM_FOV_DEG + (SPECTATE_FOV_DEG - HUB_CAM_FOV_DEG) * alignU;
    }
    syncHubCameraProjection(persp, aspect, activeFovDeg);
    persp.position.copy(camRig.pos);
    persp.lookAt(camRig.target);
    persp.updateMatrixWorld();
    if (
      transition.kind === 'deploy-dive' &&
      stageDiveState.progress < DIVE_MIDPOINT_RATIO &&
      stageDiveTarget !== null
    ) {
      const handoff = computeHubDiveHandoffPose(stageDiveTarget, WAR_TABLE_CENTER);
      const proj = portalProjScratchRef.current;
      proj.set(handoff.target[0], handoff.hqWorldY, handoff.target[2]).project(persp);
      stagePortalState.originX = clamp01(proj.x * 0.5 + 0.5);
      stagePortalState.originY = clamp01(proj.y * 0.5 + 0.5);
    }
    if (state.camera !== persp) {
      set({ camera: persp });
    }
    syncActiveSceneCamera(persp);
  }, -490);

  return <primitive object={avatarRoot} />;
}
