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
import { useHubStageStore } from '../../client/hub-stage-store';
import { useOverlayStore } from '../../client/overlay-store';
import { usePreloadStore } from '../../client/preload-store';
import { loadCustomVrm } from '../../host/vrm-storage';
import { isTextEntryTarget } from '../../input/pan';
import {
  FRAME_PRIORITY,
  getSceneCameras,
  renderPipelineRef,
  syncActiveSceneCamera,
} from '../composer-ref';
import {
  compileWithPassNodeAsync,
  getRendererBackendKind,
  isRendererInitialized,
  isWebGPURenderer,
} from '../stage-renderer';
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
  createInitialCharacterState,
  findNearbyStation,
  orbitThirdPersonCamera,
  stepCharacterController,
  teleportCharacterToStation,
  zoomThirdPersonCamera,
  type CharacterControllerState,
} from './character-controller';
import {
  HUB_CAM_FOV_DEG,
  clamp01,
  syncHubCameraProjection,
  updateHubCameraVectors,
  type HubCamRigState,
} from './hub-camera-director';
import { createContactShadowDisc } from './orbital-bridge-textures';
import { WAR_TABLE_CENTER } from './room-layout';
import { isWarTablePointerDragging } from './war-table-interaction';
import { advanceWarTableOrbitStore } from './war-table-orbit';
import {
  BUILTIN_VRM_URLS,
  animateProceduralCommanderRig,
  createProceduralCommanderRig,
  disposeVrmAssets,
  loadVrmBundle,
  resetVrmSpringBones,
  updateVrmClamped,
  type LoadedVrmBundle,
} from './vrm-loader';

const CLIP_CROSSFADE_SEC = 0.18;
const MOVE_ANIM_SPEED_THRESHOLD = 0.25;
const POINTER_ORBIT_SENSITIVITY = 0.0055;
const WHEEL_ZOOM_SENSITIVITY = 0.0025;
const AVATAR_HIDE_CLEARANCE = 0.78;
const AVATAR_FACE_FILL_INTENSITY = 0.78;

const clampStep = (v: number, limit: number): number =>
  v < -limit ? -limit : v > limit ? limit : v;

function normalizeWheelDeltaY(ev: WheelEvent): number {
  if (ev.deltaMode === 1) return ev.deltaY * 16;
  if (ev.deltaMode === 2) return ev.deltaY * 400;
  return ev.deltaY;
}

function updateAvatarTransform(group: THREE.Group, ctrl: CharacterControllerState): void {
  group.position.set(ctrl.x, 0, ctrl.z);
  group.rotation.set(0, ctrl.yaw, 0);
}

// Toggle only the avatar mesh and contact shadow while keeping avatarRoot and
// avatarFaceFill permanently visible (modulating intensity instead of visible)
// so hubScene's lightsNode cache key never invalidates during Deploy Dive.
function setAvatarVisualVisible(
  modelSlot: THREE.Group,
  shadowMesh: THREE.Object3D,
  faceFill: THREE.PointLight,
  visible: boolean,
): void {
  if (modelSlot.visible !== visible) modelSlot.visible = visible;
  if (shadowMesh.visible !== visible) shadowMesh.visible = visible;
  const targetIntensity = visible ? AVATAR_FACE_FILL_INTENSITY : 0;
  if (faceFill.intensity !== targetIntensity) faceFill.intensity = targetIntensity;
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

export function HubAvatarRig() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const set = useThree((s) => s.set);
  const size = useThree((s) => s.size);
  const avatarPref = useHubStageStore((s) => s.avatarPref);
  const avatarVersion = useHubStageStore((s) => s.avatarVersion);

  const avatarRoot = useMemo(() => new THREE.Group(), []);
  const avatarModelSlot = useMemo(() => new THREE.Group(), []);
  const contactShadow = useMemo(() => createContactShadowDisc(), []);
  const avatarFaceFill = useMemo(() => {
    const light = new THREE.PointLight('#ffebd6', AVATAR_FACE_FILL_INTENSITY, 3.8, 1.5);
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

  const softwareRenderer = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);

  useEffect(() => {
    const store = useHubStageStore.getState();
    const preload = usePreloadStore.getState();
    const sid = preload.sessionId;
    const bootSessionId = preload.mode === 'boot' && preload.phase === 'loading' ? sid : null;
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
    if (bootSessionId !== null) {
      preload.setTaskProgress('vrm_avatar', 0.2, bootSessionId);
    }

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
        // When switching avatars after boot has settled (e.g. Wardrobe), compile
        // MToonNodeMaterial pipelines asynchronously off-screen before attaching.
        if (
          usePreloadStore.getState().phase === 'idle' &&
          isWebGPURenderer(gl) &&
          isRendererInitialized(gl) &&
          getRendererBackendKind(gl) === 'webgpu'
        ) {
          await compileWithPassNodeAsync(
            gl,
            loaded.vrm.scene,
            getSceneCameras(gl).persp,
            scene,
            renderPipelineRef.current?.scenePass ?? null,
            { signal: abort.signal },
          ).catch(() => undefined);
          if (isAborted()) {
            disposeVrmAssets(loaded.vrm, loaded.mixer);
            return;
          }
        }
        activeClipRef.current = 'idle';
        mountedBundle = loaded;
        vrmBundleRef.current = loaded;
        avatarModelSlot.clear();
        avatarModelSlot.add(loaded.vrm.scene);
        updateAvatarTransform(avatarRoot, ctrlRef.current);
        loaded.mixer.update(0);
        resetVrmSpringBones(avatarRoot, loaded.vrm);
        useHubStageStore.getState().setAvatarStatus('loaded');
        if (bootSessionId !== null) {
          usePreloadStore.getState().completeTask('vrm_avatar', false, bootSessionId);
        }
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
        if (bootSessionId !== null) {
          usePreloadStore.getState().completeTask('vrm_avatar', true, bootSessionId);
        }
      }
    };

    const timer = window.setTimeout(() => {
      if (!isAborted()) {
        void run();
      }
    }, 0);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
      vrmBundleRef.current = null;
      avatarModelSlot.clear();
      if (mountedBundle !== null) {
        disposeVrmAssets(mountedBundle.vrm, mountedBundle.mixer);
        mountedBundle = null;
      }
    };
  }, [
    avatarModelSlot,
    avatarPref,
    avatarRoot,
    avatarVersion,
    gl,
    proceduralRig,
    scene,
    softwareRenderer,
  ]);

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
    const isRoamAllowed = (): boolean =>
      isHubInteractive() && useHubStageStore.getState().activeStation === null;
    const releaseDragCapture = (): void => {
      const activeId = dragPointerIdRef.current;
      dragPointerIdRef.current = null;
      if (activeId !== null) {
        try {
          if (typeof dom.hasPointerCapture === 'function' && dom.hasPointerCapture(activeId)) {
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
    const onPointerDown = (ev: PointerEvent): void => {
      if (dragPointerIdRef.current !== null) return;
      if (isRoamAllowed() && (ev.button === 0 || ev.button === 2)) {
        if (ev.button === 2) ev.preventDefault();
        dragPointerIdRef.current = ev.pointerId;
        dragLastPosRef.current = { x: ev.clientX, y: ev.clientY };
        // Capture pointer so releasing outside the N.E.K.O iframe always delivers
        // pointerup/lostpointercapture instead of permanently locking orbit drag.
        try {
          if (typeof dom.setPointerCapture === 'function') {
            dom.setPointerCapture(ev.pointerId);
          }
        } catch {
          // Ignore synthetic pointer events without an active browser pointer ID.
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
      }
    };
    const onWheel = (ev: WheelEvent): void => {
      if (!isRoamAllowed()) return;
      const deltaY = normalizeWheelDeltaY(ev);
      ctrlRef.current = zoomThirdPersonCamera(ctrlRef.current, deltaY * WHEEL_ZOOM_SENSITIVITY);
    };
    const onStageOrOverlayChange = (): void => {
      if (!isRoamAllowed()) {
        releaseDragCapture();
      }
    };

    const unsubStage = useHubStageStore.subscribe(onStageOrOverlayChange);
    const unsubOverlay = useOverlayStore.subscribe(onStageOrOverlayChange);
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
      releaseDragCapture();
      unsubStage();
      unsubOverlay();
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
      if (bundle !== null) {
        resetVrmSpringBones(avatarRoot, bundle.vrm);
      }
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
      advanceWarTableOrbitStore(dt, isWarTablePointerDragging());
    }

    if (!updateHubCameraVectors(stage, ctrlRef.current, dt, perfNowMs, timeSec, camRig)) {
      setAvatarVisualVisible(avatarModelSlot, contactShadow.mesh, avatarFaceFill, false);
      return;
    }

    const headDist = Math.hypot(
      camRig.pos.x - ctrlRef.current.x,
      camRig.pos.y - 1.42,
      camRig.pos.z - ctrlRef.current.z,
    );
    setAvatarVisualVisible(
      avatarModelSlot,
      contactShadow.mesh,
      avatarFaceFill,
      headDist >= AVATAR_HIDE_CLEARANCE,
    );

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
    syncActiveSceneCamera(persp, gl);
  }, FRAME_PRIORITY.HUB_CAMERA);

  return <primitive object={avatarRoot} />;
}
