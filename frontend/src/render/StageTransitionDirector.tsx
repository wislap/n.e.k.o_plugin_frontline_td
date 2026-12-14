// Stage transition frame director (priority -510): drives deploy-dive progress,
// scale-matched dive target locking, GPU portal capture/expansion, and exit-rise
// curtain strictly before CameraRig (-500), HubAvatarRig (-490), and PostEffects (+1).
import { useRef, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import { effectiveSpectatePitchDeg } from '../client/camera-math';
import { spectateDistance, useCameraStore } from '../client/camera-store';
import { isCaptureMode } from '../client/capture-mode';
import { useHubStageStore } from '../client/hub-stage-store';
import { useRuntimeStore } from '../client/runtime-store';
import type { ResolvedMap } from '../content/index';
import { hasBattleLayers } from './deploy-prewarm';
import { FRAME_PRIORITY, getRenderPipeline } from './composer-ref';
import {
  DIVE_MIDPOINT_RATIO,
  EXIT_RISE_MIDPOINT,
  HANDOFF_DIST_SCALE,
  getDiveReadiness,
  type DiveReadiness,
  computeDeployArrivalOffsets,
  resetStageDiveState,
  resetStagePortalState,
  setStageDiveMatchTarget,
  stageCameraOwnerState,
  stageDiveState,
  stageExitRiseState,
  stageMaterializeState,
  stagePortalState,
  stepDeployDiveProgress,
} from './stage-transition-state';

const DIVE_MAT_INITIAL = 0.34;
const EXIT_CURTAIN_IN_END = 0.36;
const EXIT_CURTAIN_OUT_START = 0.56;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

function smoothstep01(t: number): number {
  const u = clamp01(t);
  return u * u * (3 - 2 * u);
}

export function setFlashElementOpacity(el: HTMLDivElement | null, opacity: number): void {
  if (el !== null) {
    el.style.opacity = opacity <= 0.001 ? '0' : opacity.toFixed(3);
  }
}

export interface StageTransitionDirectorProps {
  readonly softwareGl: boolean;
  readonly activeMatchKey: number;
  readonly activeMapGrid: ResolvedMap['grid'] | null;
  readonly battleVisible: boolean;
  readonly curtainRef: RefObject<HTMLDivElement | null>;
  readonly onDiveMidpoint: (startedAtMs: number) => void;
  readonly onExitMidpoint: (startedAtMs: number) => void;
  readonly onDeployDiveComplete: () => void;
  readonly onExitRiseComplete: () => void;
}

export function StageTransitionDirector({
  softwareGl,
  activeMatchKey,
  activeMapGrid,
  battleVisible,
  curtainRef,
  onDiveMidpoint,
  onExitMidpoint,
  onDeployDiveComplete,
  onExitRiseComplete,
}: StageTransitionDirectorProps) {
  const midpointFiredRef = useRef(false);
  const exitMidpointFiredRef = useRef(false);
  const completionFiredRef = useRef(false);
  const lastKeyRef = useRef('');
  const targetReadyKeyRef = useRef('');
  const progressRef = useRef(0);
  const diveStartMsRef = useRef<number | null>(null);

  // Priority -510 runs strictly BEFORE CameraRig (-500), HubAvatarRig (-490),
  // and PostEffects (+1) so camera arrival offsets and portal uniforms never lag
  // by a frame during deploy-dive.
  useFrame(({ gl }, delta) => {
    const { transition } = useHubStageStore.getState();
    stageDiveState.holdFrame = false;
    const key =
      transition.kind === 'idle' ? 'idle' : `${transition.kind}:${transition.startedAtMs}`;
    const expectedMatchKey = transition.kind === 'deploy-dive' ? transition.matchKey : undefined;
    if (key !== lastKeyRef.current) {
      lastKeyRef.current = key;
      targetReadyKeyRef.current = '';
      midpointFiredRef.current = false;
      exitMidpointFiredRef.current = false;
      completionFiredRef.current = false;
      progressRef.current = 0;
      diveStartMsRef.current = null;
      resetStagePortalState();
      setStageDiveMatchTarget(null);
      if (transition.kind === 'deploy-dive') {
        resetStageDiveState(expectedMatchKey ?? activeMatchKey);
      }
    }

    if (transition.kind === 'deploy-dive') {
      // Wait for React to commit activeMatch/activeMapGrid before locking the
      // scale-matched dive target (fixes beginDeployDive() synchronous store
      // write racing React's async setActiveMatch commit).
      if (
        targetReadyKeyRef.current !== key &&
        activeMapGrid !== null &&
        (expectedMatchKey === undefined || activeMatchKey === expectedMatchKey)
      ) {
        const cam = useCameraStore.getState();
        const cx = Math.max(0, Math.min(activeMapGrid.width - 1, Math.round(cam.center.x)));
        const cz = Math.max(0, Math.min(activeMapGrid.height - 1, Math.round(cam.center.y)));
        const hqElevation = activeMapGrid.heights[cz * activeMapGrid.width + cx] ?? 0;
        const battleTargetDist = spectateDistance(cam);
        const battleTargetPitchDeg = effectiveSpectatePitchDeg(
          battleTargetDist,
          cam.pitchOffsetDeg,
        );
        stageDiveState.matchKey = activeMatchKey;
        setStageDiveMatchTarget({
          mapWidth: activeMapGrid.width,
          mapHeight: activeMapGrid.height,
          hqX: cam.center.x,
          hqZ: cam.center.y,
          hqElevation,
          battleTargetDist,
          battleTargetPitchDeg,
        });
        targetReadyKeyRef.current = key;
      }

      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (diveStartMsRef.current === null) {
        diveStartMsRef.current = now;
      }
      const elapsedWallMs = now - diveStartMsRef.current;
      const capture = isCaptureMode();
      const fastMode = capture || softwareGl;
      const targetReady = targetReadyKeyRef.current === key;
      const portalEligible = !fastMode && getRenderPipeline(gl)?.supportsDeployPortal === true;
      // Capture has its own readiness probe. Failed launches must still reach
      // the HUD so it can report the worker error and offer recovery.
      const failed = useRuntimeStore.getState().error !== null;
      const mounted = targetReady && hasBattleLayers(gl, activeMatchKey);
      let readiness: DiveReadiness = 'layers-pending';
      if (capture || (targetReady && failed)) {
        readiness = 'ready';
      } else if (mounted) {
        readiness = softwareGl ? 'ready' : getDiveReadiness(activeMatchKey, portalEligible);
      }
      const step = stepDeployDiveProgress(
        progressRef.current,
        delta,
        transition.durationMs,
        readiness,
        elapsedWallMs,
        fastMode,
      );
      if (readiness === 'snapshot-pending' && step.progress >= DIVE_MIDPOINT_RATIO - 0.005) {
        stagePortalState.captureRequested = true;
      }
      progressRef.current = step.progress;
      stageDiveState.progress = step.progress;
      stageDiveState.holdFrame = step.holdDirectFrame;
      const rawP = step.progress;
      stageCameraOwnerState.owner = rawP >= DIVE_MIDPOINT_RATIO ? 'battle' : 'hub';
      // Zero dark curtain during deploy dive: true scale-matched single-take shot.
      setFlashElementOpacity(curtainRef.current, 0);
      if (step.reachedMidpoint && !midpointFiredRef.current) {
        midpointFiredRef.current = true;
        onDiveMidpoint(transition.startedAtMs);
      }
      if (rawP < DIVE_MIDPOINT_RATIO) {
        stageMaterializeState.value = DIVE_MAT_INITIAL;
      } else if (portalEligible && stagePortalState.captured) {
        // True GPU dual-buffer portal transition: full sunlit battlefield opens inside the
        // expanding hexagonal holographic ring on the exact midpoint frame (synchronized
        // via stageCameraOwnerState.owner === 'battle' without waiting 1 frame for React state).
        stageMaterializeState.value = 1;
        const portalU =
          activeMatchKey >= 0 || battleVisible
            ? clamp01((rawP - DIVE_MIDPOINT_RATIO) / (0.92 - DIVE_MIDPOINT_RATIO))
            : 0;
        stagePortalState.active = portalU < 1;
        stagePortalState.progress = easeOutCubic(portalU);
        const curDistScale = computeDeployArrivalOffsets(rawP).distScale;
        stagePortalState.zoomRatio = HANDOFF_DIST_SCALE / Math.max(0.5, curDistScale);
        stagePortalState.timeSec = now * 0.001;
      } else {
        stagePortalState.active = false;
        const waveU = clamp01((rawP - DIVE_MIDPOINT_RATIO) / (1 - DIVE_MIDPOINT_RATIO));
        stageMaterializeState.value =
          DIVE_MAT_INITIAL + (1 - DIVE_MAT_INITIAL) * easeOutCubic(waveU);
      }
      if (step.completed && !completionFiredRef.current) {
        completionFiredRef.current = true;
        stageMaterializeState.value = 1;
        resetStagePortalState();
        setStageDiveMatchTarget(null);
        onDeployDiveComplete();
      }
      return;
    }

    if (transition.kind === 'exit-rise') {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const rawP = clamp01((now - transition.startedAtMs) / Math.max(1, transition.durationMs));
      stageExitRiseState.progress = rawP;
      stageCameraOwnerState.owner = rawP >= EXIT_RISE_MIDPOINT ? 'hub' : 'battle';
      const curtainOpacity =
        rawP < EXIT_CURTAIN_IN_END
          ? smoothstep01(rawP / EXIT_CURTAIN_IN_END)
          : rawP <= EXIT_CURTAIN_OUT_START
            ? 1
            : 1 - smoothstep01((rawP - EXIT_CURTAIN_OUT_START) / (1 - EXIT_CURTAIN_OUT_START));
      setFlashElementOpacity(curtainRef.current, curtainOpacity);
      if (rawP >= EXIT_RISE_MIDPOINT && !exitMidpointFiredRef.current) {
        exitMidpointFiredRef.current = true;
        onExitMidpoint(transition.startedAtMs);
      }
      stageMaterializeState.value = 1;
      if (rawP >= 1 && !completionFiredRef.current) {
        completionFiredRef.current = true;
        setFlashElementOpacity(curtainRef.current, 0);
        onExitRiseComplete();
      }
      return;
    }

    // Restart replaces the portal contents without a dive. Retain the last
    // submitted frame until the new match has a snapshot and all its layers.
    stageDiveState.holdFrame = battleVisible && !hasBattleLayers(gl, activeMatchKey);
    stageExitRiseState.progress = 0;
    stageCameraOwnerState.owner = battleVisible ? 'battle' : 'hub';
    stageMaterializeState.value = 1;
    setFlashElementOpacity(curtainRef.current, 0);
  }, FRAME_PRIORITY.TRANSITION_DIRECTOR);

  return null;
}
