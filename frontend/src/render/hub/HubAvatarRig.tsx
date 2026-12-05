// 3D Hub Avatar Rig & Camera Director: renders either the loaded VRM model
// (with VRMA idle/walk cross-fading and SpringBone updates) or a stylized
// procedural commander figure fallback (software WebGL / missing asset), and
// drives the shared perspective camera across Title, Hub roam, Station focus,
// Deploy Dive, and Exit Rise transitions.

import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { isCaptureMode, renderNowMs } from '../../client/capture-mode';
import {
  useHubStageStore,
  type HubStageState,
  type HubStationId,
} from '../../client/hub-stage-store';
import { useOverlayStore } from '../../client/overlay-store';
import { loadCustomVrm } from '../../host/vrm-storage';
import { isTextEntryTarget } from '../../input/pan';
import { getSceneCameras, syncActiveSceneCamera } from '../composer-ref';
import { DIVE_MIDPOINT_RATIO, stageDiveState } from '../stage-transition-state';
import { isSoftwareRenderer } from '../theme/software-gl';
import { useGpuResource } from '../use-gpu-resource';
import {
  AVATAR_MAX_SPEED,
  computeThirdPersonCameraPose,
  createInitialCharacterState,
  findNearbyStation,
  orbitThirdPersonCamera,
  stepCharacterController,
  teleportCharacterToStation,
  zoomThirdPersonCamera,
  type CharacterControllerState,
} from './character-controller';
import { HUB_STATIONS, WAR_TABLE_CENTER } from './room-layout';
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
const HUB_CAM_FAR = 180;
const CLIP_CROSSFADE_SEC = 0.18;
const MOVE_ANIM_SPEED_THRESHOLD = 0.25;
const POINTER_ORBIT_SENSITIVITY = 0.0055;
const WHEEL_ZOOM_SENSITIVITY = 0.0025;
const EXIT_RISE_START_RATIO = 0.45;
const DIVE_END_POS: readonly [number, number, number] = [0, 1.48, 0.35];
const DIVE_END_TARGET: readonly [number, number, number] = [
  WAR_TABLE_CENTER[0],
  WAR_TABLE_CENTER[1] - 0.03,
  WAR_TABLE_CENTER[2],
];

interface CamSnapshot {
  readonly pos: [number, number, number];
  readonly target: [number, number, number];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

function easeInCubic(t: number): number {
  const u = clamp01(t);
  return u * u * u;
}

function lerp3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
  out: THREE.Vector3,
): void {
  out.set(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t);
}

function syncHubCameraProjection(persp: THREE.PerspectiveCamera, aspect: number): void {
  let dirty = false;
  if (Math.abs(persp.fov - HUB_CAM_FOV_DEG) > 1e-4) {
    persp.fov = HUB_CAM_FOV_DEG;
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

function crossFadeVrmClips(
  bundle: LoadedVrmBundle,
  moving: boolean,
  activeClipRef: { current: 'idle' | 'walk' },
): void {
  const desired: 'idle' | 'walk' = moving ? 'walk' : 'idle';
  if (activeClipRef.current === desired) {
    return;
  }
  const fromAction = activeClipRef.current === 'walk' ? bundle.walkAction : bundle.idleAction;
  const toAction = desired === 'walk' ? bundle.walkAction : bundle.idleAction;
  if (toAction === null) {
    return;
  }
  activeClipRef.current = desired;
  toAction.reset();
  toAction.setEffectiveTimeScale(1);
  toAction.setEffectiveWeight(1);
  toAction.play();
  if (fromAction !== null && fromAction !== toAction) {
    fromAction.crossFadeTo(toAction, CLIP_CROSSFADE_SEC, true);
  }
}

function readMoveInput(held: ReadonlySet<string>): {
  readonly right: number;
  readonly forward: number;
} {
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
  startPose: CamSnapshot,
  camPos: THREE.Vector3,
  camTarget: THREE.Vector3,
  scratchPos: THREE.Vector3,
  scratchTarget: THREE.Vector3,
  initializedRef: { current: boolean },
): boolean {
  const { screen, transition, activeStation } = stage;
  if (transition.kind === 'deploy-dive') {
    const rawP = stageDiveState.progress;
    if (rawP >= DIVE_MIDPOINT_RATIO) {
      return false;
    }
    const diveU = easeInCubic(clamp01(rawP / 0.48));
    lerp3(startPose.pos, DIVE_END_POS, diveU, camPos);
    lerp3(startPose.target, DIVE_END_TARGET, diveU, camTarget);
    return true;
  }
  if (transition.kind === 'exit-rise') {
    const rawP = clamp01((perfNowMs - transition.startedAtMs) / Math.max(1, transition.durationMs));
    const riseU = easeOutCubic(
      clamp01((rawP - EXIT_RISE_START_RATIO) / (1 - EXIT_RISE_START_RATIO)),
    );
    const hubPose = computeThirdPersonCameraPose(ctrl);
    lerp3(DIVE_END_POS, hubPose.position, riseU, camPos);
    lerp3(DIVE_END_TARGET, hubPose.target, riseU, camTarget);
    return true;
  }
  if (screen === 'title') {
    camPos.set(
      -1.85 + Math.sin(timeSec * 0.22) * 0.34,
      1.82 + Math.sin(timeSec * 0.31) * 0.07,
      4.65 + Math.cos(timeSec * 0.19) * 0.2,
    );
    camTarget.set(0.45, 1.12, -0.5);
    initializedRef.current = true;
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
  const desired =
    activeStation !== null
      ? {
          position: HUB_STATIONS[activeStation].focusCameraPos,
          target: HUB_STATIONS[activeStation].focusCameraTarget,
        }
      : computeThirdPersonCameraPose(ctrl);
  const alpha = initializedRef.current
    ? 1 - Math.exp(-dt / (activeStation !== null ? 0.14 : 0.06))
    : 1;
  initializedRef.current = true;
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
  const proceduralRig = useMemo(() => createProceduralCommanderRig(), []);
  useGpuResource(proceduralRig.resources);

  const vrmBundleRef = useRef<LoadedVrmBundle | null>(null);
  const ctrlRef = useRef<CharacterControllerState>(createInitialCharacterState());
  const keysHeldRef = useRef<Set<string>>(new Set());
  const dragPointerIdRef = useRef<number | null>(null);
  const dragLastPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const activeClipRef = useRef<'idle' | 'walk'>('idle');
  const walkPhaseRef = useRef(0);
  const lastNearbyRef = useRef<HubStationId | null>(null);
  const camPosRef = useRef(new THREE.Vector3(-1.85, 1.82, 4.65));
  const camTargetRef = useRef(new THREE.Vector3(0.45, 1.12, -0.5));
  const scratchPosRef = useRef(new THREE.Vector3());
  const scratchTargetRef = useRef(new THREE.Vector3());
  const camInitializedRef = useRef(false);
  const transitionStartPoseRef = useRef<CamSnapshot>({
    pos: [-1.85, 1.82, 4.65],
    target: [0.45, 1.12, -0.5],
  });
  const lastTransitionKindRef = useRef<string>('idle');

  const softwareRenderer = useMemo(
    () => !isCaptureMode() && isSoftwareRenderer(gl.getContext()),
    [gl],
  );

  useEffect(() => {
    const store = useHubStageStore.getState();
    const attachFallback = (): void => {
      avatarRoot.clear();
      avatarRoot.add(proceduralRig.group);
      updateAvatarTransform(avatarRoot, ctrlRef.current);
    };
    vrmBundleRef.current = null;
    attachFallback();
    if (softwareRenderer) {
      store.setAvatarStatus('fallback');
      return;
    }

    const abort = new AbortController();
    const isAborted = (): boolean => abort.signal.aborted;
    let mountedBundle: LoadedVrmBundle | null = null;
    store.setAvatarStatus('loading');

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
        const loaded = await loadVrmBundle(source, abort.signal);
        if (isAborted()) {
          disposeVrmAssets(loaded.vrm, loaded.mixer);
          return;
        }
        activeClipRef.current = 'idle';
        mountedBundle = loaded;
        vrmBundleRef.current = loaded;
        avatarRoot.clear();
        avatarRoot.add(loaded.vrm.scene);
        updateAvatarTransform(avatarRoot, ctrlRef.current);
        useHubStageStore.getState().setAvatarStatus('loaded');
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
      }
    };

    void run();
    return () => {
      abort.abort();
      vrmBundleRef.current = null;
      avatarRoot.clear();
      if (mountedBundle !== null) {
        disposeVrmAssets(mountedBundle.vrm, mountedBundle.mixer);
        mountedBundle = null;
      }
    };
  }, [avatarPref, avatarRoot, avatarVersion, proceduralRig, softwareRenderer]);

  useEffect(() => {
    const dom = gl.domElement;
    const isRoamAllowed = (): boolean => {
      const s = useHubStageStore.getState();
      return (
        s.screen === 'hub' &&
        s.transition.kind === 'idle' &&
        s.activeStation === null &&
        !useOverlayStore.getState().hasInputBlocker()
      );
    };
    const releaseDragCapture = (): void => {
      const activeId = dragPointerIdRef.current;
      dragPointerIdRef.current = null;
      if (activeId !== null) {
        try {
          if (dom.hasPointerCapture(activeId)) {
            dom.releasePointerCapture(activeId);
          }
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
    const onKeyUp = (ev: KeyboardEvent): void => {
      keysHeldRef.current.delete(ev.code);
    };
    const onBlur = (): void => {
      clearInput();
    };
    const onVisibilityChange = (): void => {
      if (typeof document !== 'undefined' && document.hidden) {
        clearInput();
      }
    };
    const onCanvasContextMenu = (ev: MouseEvent): void => {
      ev.preventDefault();
    };
    const onWindowContextMenu = (ev: MouseEvent): void => {
      if (!ev.defaultPrevented) {
        clearInput();
      }
    };
    const onPointerDown = (ev: PointerEvent): void => {
      if (isRoamAllowed() && (ev.button === 0 || ev.button === 2)) {
        if (ev.button === 2) {
          ev.preventDefault();
        }
        dragPointerIdRef.current = ev.pointerId;
        dragLastPosRef.current = { x: ev.clientX, y: ev.clientY };
        try {
          dom.setPointerCapture(ev.pointerId);
        } catch {
          // Ignore synthetic pointers without active capture support.
        }
      }
    };
    const onPointerMove = (ev: PointerEvent): void => {
      if (dragPointerIdRef.current !== ev.pointerId) return;
      if (!isRoamAllowed() || ev.buttons === 0) {
        releaseDragCapture();
        return;
      }
      const dx = ev.clientX - dragLastPosRef.current.x;
      const dy = ev.clientY - dragLastPosRef.current.y;
      dragLastPosRef.current = { x: ev.clientX, y: ev.clientY };
      ctrlRef.current = orbitThirdPersonCamera(
        ctrlRef.current,
        dx * POINTER_ORBIT_SENSITIVITY,
        dy * POINTER_ORBIT_SENSITIVITY,
      );
    };
    const onPointerUp = (ev: PointerEvent): void => {
      if (dragPointerIdRef.current === ev.pointerId) {
        releaseDragCapture();
      }
    };
    const onLostPointerCapture = (ev: PointerEvent): void => {
      if (dragPointerIdRef.current === ev.pointerId) {
        dragPointerIdRef.current = null;
      }
    };
    const onWheel = (ev: WheelEvent): void => {
      if (isRoamAllowed()) {
        ctrlRef.current = zoomThirdPersonCamera(
          ctrlRef.current,
          ev.deltaY * WHEEL_ZOOM_SENSITIVITY,
        );
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('contextmenu', onWindowContextMenu);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    dom.addEventListener('contextmenu', onCanvasContextMenu);
    dom.addEventListener('pointerdown', onPointerDown);
    dom.addEventListener('lostpointercapture', onLostPointerCapture);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    dom.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('contextmenu', onWindowContextMenu);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      dom.removeEventListener('contextmenu', onCanvasContextMenu);
      dom.removeEventListener('pointerdown', onPointerDown);
      dom.removeEventListener('lostpointercapture', onLostPointerCapture);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      dom.removeEventListener('wheel', onWheel);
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

    if (transition.kind !== lastTransitionKindRef.current) {
      transitionStartPoseRef.current = {
        pos: [camPosRef.current.x, camPosRef.current.y, camPosRef.current.z],
        target: [camTargetRef.current.x, camTargetRef.current.y, camTargetRef.current.z],
      };
      lastTransitionKindRef.current = transition.kind;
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
      if (nearby !== lastNearbyRef.current) {
        lastNearbyRef.current = nearby;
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

    if (
      !updateHubCameraVectors(
        stage,
        ctrlRef.current,
        dt,
        perfNowMs,
        timeSec,
        transitionStartPoseRef.current,
        camPosRef.current,
        camTargetRef.current,
        scratchPosRef.current,
        scratchTargetRef.current,
        camInitializedRef,
      )
    ) {
      return;
    }

    const { persp } = getSceneCameras(gl);
    const aspect = size.height > 0 ? size.width / size.height : 16 / 9;
    syncHubCameraProjection(persp, aspect);
    persp.position.copy(camPosRef.current);
    persp.lookAt(camTargetRef.current);
    persp.updateMatrixWorld();
    if (state.camera !== persp) {
      set({ camera: persp });
    }
    syncActiveSceneCamera(persp);
  }, -490);

  return <primitive object={avatarRoot} />;
}
