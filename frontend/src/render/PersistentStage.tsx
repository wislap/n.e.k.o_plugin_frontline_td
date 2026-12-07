// Persistent single-<Canvas> stage (3-Tier Architecture):
// mounts one WebGPU/WebGL2-fallback <Canvas> across Level-1 Title, Level-2
// Morning Command Hub, and Level-3 Battle, coordinating cold-boot & deploy
// shader pre-compilation behind LoadingOverlay and smooth Exit Rise.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { addAfterEffect, Canvas, useFrame, useThree } from '@react-three/fiber';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import {
  clampSpectateDist,
  effectiveSpectatePitchDeg,
  matchZoomForMode,
} from '../client/camera-math';
import { useCameraStore } from '../client/camera-store';
import { isCaptureMode } from '../client/capture-mode';
import type { CanvasIntentHandlerDef } from '../client/canvas-input';
import { useHubStageStore } from '../client/hub-stage-store';
import { areBattleAssetsReady, areBootAssetsReady, usePreloadStore } from '../client/preload-store';
import type { SimClient } from '../client/sim-client';
import { useUiStore } from '../client/ui-store';
import type { ContentDb, ResolvedMap } from '../content/index';
import type { Snapshot } from '../core/index';
import type { Intent } from '../input/intents';
import { isTextEntryTarget, type PanTracker } from '../input/pan';
import { writeCameraTransitionState } from './camera-transition';
import { getSceneCameras, hasActivePostPipeline } from './composer-ref';
import { BattleSceneContent, CaptureProbe, ContextLossBridge, PerfProbe } from './GameCanvas';
import styles from './GameCanvas.module.css';
import { prewarmHubSceneAsync } from './hub/hub-prewarm';
import { HubAvatarRig } from './hub/HubAvatarRig';
import {
  HubCommandRoom,
  type EquippedCorpsCounts,
  type FoundryShowcaseItem,
  type HubTerrainData,
} from './hub/HubCommandRoom';
import { RenderWatchdogBridge } from './RenderWatchdogBridge';
import type { SceneLayerDef } from './scene';
import {
  applyStageShadowMap,
  generatePmremFromScene,
  readWebGPUDevice,
  registerWebGPUAdapterInfo,
  type StagePmremRenderTarget,
  type StageRenderer,
  type WebGPUAdapterSummary,
} from './stage-renderer';
import {
  DIVE_MIDPOINT_RATIO,
  HANDOFF_DIST_SCALE,
  computeDeployArrivalOffsets,
  resetStageDiveState,
  resetStagePortalState,
  setStageDiveMatchTarget,
  stageDiveState,
  stageMaterializeState,
  stagePortalState,
  stepDeployDiveProgress,
} from './stage-transition-state';
import { isSoftwareRenderer, PostEffects, VISUAL } from './theme/index';

export { stageMaterializeState } from './stage-transition-state';

const HUB_SPACE_BG_HEX = '#04070d';
const HUB_SPACE_FOG_HEX = '#070c16';
const HUB_SPACE_FOG_DENSITY = 0.011;
const DIVE_MAT_INITIAL = 0.34;
const EXIT_CURTAIN_IN_END = 0.36;
const EXIT_RISE_MIDPOINT = 0.45;
const EXIT_CURTAIN_OUT_START = 0.56;

interface PersistentStageMatchProps {
  readonly matchKey: number;
  readonly map: ResolvedMap;
  readonly isHostile: (observer: number, faction: number) => boolean;
}

export interface PersistentStageProps {
  readonly client: SimClient;
  readonly db: ContentDb;
  readonly layers: readonly SceneLayerDef[];
  readonly canvasIntents: ReadonlyMap<Intent['kind'], CanvasIntentHandlerDef>;
  readonly readHeights: (snapshot: Snapshot | null) => ArrayLike<number> | null;
  readonly panTracker: PanTracker;
  readonly isInputBlocked?: (() => boolean) | undefined;
  readonly onPointerCancelReady?: ((cancel: (() => void) | null) => void) | undefined;
  readonly onContextLost?: (() => void) | undefined;
  readonly onContextRestored?: (() => void) | undefined;
  readonly onSoftwareRendererDetected?: ((software: boolean) => void) | undefined;
  readonly activeMatch: PersistentStageMatchProps | null;
  readonly terrainData: HubTerrainData | null;
  readonly foundryShowcase: readonly FoundryShowcaseItem[];
  readonly equippedCorpsCounts: EquippedCorpsCounts;
  readonly doctrinesEquippedCount: number;
  readonly unreadMailCount: number;
  readonly onDeployDiveComplete: () => void;
  readonly onExitRiseComplete: () => void;
}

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

function setFlashElementOpacity(el: HTMLDivElement | null, opacity: number): void {
  if (el !== null) {
    el.style.opacity = opacity <= 0.001 ? '0' : opacity.toFixed(3);
  }
}

function shouldForceWebGL(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('renderer') === 'webgl';
}

function readAdapterSummary(raw: unknown): WebGPUAdapterSummary | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const rec = raw as Record<string, unknown>;
  const vendor = typeof rec['vendor'] === 'string' ? rec['vendor'] : undefined;
  const architecture = typeof rec['architecture'] === 'string' ? rec['architecture'] : undefined;
  const device = typeof rec['device'] === 'string' ? rec['device'] : undefined;
  const description = typeof rec['description'] === 'string' ? rec['description'] : undefined;
  const isFallbackAdapter =
    typeof rec['isFallbackAdapter'] === 'boolean' ? rec['isFallbackAdapter'] : undefined;
  if (
    vendor === undefined &&
    architecture === undefined &&
    device === undefined &&
    description === undefined &&
    isFallbackAdapter === undefined
  ) {
    return undefined;
  }
  return {
    ...(vendor !== undefined ? { vendor } : {}),
    ...(architecture !== undefined ? { architecture } : {}),
    ...(device !== undefined ? { device } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(isFallbackAdapter !== undefined ? { isFallbackAdapter } : {}),
  };
}

function applyStageToneMapping(gl: StageRenderer): void {
  if (gl.toneMapping !== THREE.AgXToneMapping) {
    gl.toneMapping = THREE.AgXToneMapping;
  }
  if (Math.abs(gl.toneMappingExposure - VISUAL.post.exposure) > 1e-4) {
    gl.toneMappingExposure = VISUAL.post.exposure;
  }
}

async function createStageRenderer(
  canvas: HTMLCanvasElement | EventTarget,
): Promise<WebGPURenderer> {
  const htmlCanvas = canvas instanceof HTMLCanvasElement ? canvas : undefined;
  const renderer = new WebGPURenderer({
    ...(htmlCanvas !== undefined ? { canvas: htmlCanvas } : {}),
    antialias: false,
    powerPreference: 'high-performance',
    forceWebGL: shouldForceWebGL(),
  });
  await renderer.init();
  const summary = readAdapterSummary(readWebGPUDevice(renderer)?.adapterInfo);
  if (summary !== undefined) {
    registerWebGPUAdapterInfo(renderer, summary);
  }
  applyStageToneMapping(renderer);
  return renderer;
}

function StageToneMappingSync() {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    applyStageToneMapping(gl);
  }, [gl]);
  useFrame(() => {
    applyStageToneMapping(gl);
  });
  return null;
}

function applyHubRendererState(
  gl: StageRenderer,
  scene: THREE.Scene,
  software: boolean,
  hubFog: THREE.FogExp2,
): () => void {
  const restoreShadowMap = applyStageShadowMap(gl, {
    enabled: !software,
    type: THREE.PCFShadowMap,
    autoUpdate: !software,
  });
  const prevFog = scene.fog;
  const prevBackground = scene.background;
  scene.fog = hubFog;
  scene.background = new THREE.Color(HUB_SPACE_BG_HEX);
  writeCameraTransitionState(0, 0, 46, 0);
  return () => {
    restoreShadowMap();
    scene.fog = prevFog;
    scene.background = prevBackground;
  };
}

// V1 Dark-Titanium Orbital Bridge studio IBL: deep-space dark base with narrow
// golden terminator horizon rim bar, twin thin overhead strip reflectors, and
// a subtle cyan holographic table bounce sphere.
function buildHubBridgeEnvRt(gl: StageRenderer): StagePmremRenderTarget | null {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(HUB_SPACE_BG_HEX);

  const horizonGeo = new THREE.PlaneGeometry(24, 2.2);
  const horizonMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#ffd4a6').multiplyScalar(0.55),
    side: THREE.DoubleSide,
  });
  const horizonMesh = new THREE.Mesh(horizonGeo, horizonMat);
  horizonMesh.position.set(0, 1.5, -16);
  envScene.add(horizonMesh);

  const stripGeo = new THREE.PlaneGeometry(0.45, 16);
  const stripMat = new THREE.MeshBasicMaterial({
    color: '#9cc8f0',
    side: THREE.DoubleSide,
  });
  for (const sx of [-4.8, 4.8]) {
    const strip = new THREE.Mesh(stripGeo, stripMat);
    strip.position.set(sx, 8.5, 0);
    strip.rotation.x = Math.PI / 2;
    envScene.add(strip);
  }

  const holoGeo = new THREE.SphereGeometry(1.6, 12, 10);
  const holoMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#54f0ff').multiplyScalar(0.72),
  });
  const holoMesh = new THREE.Mesh(holoGeo, holoMat);
  holoMesh.position.set(0, -2, 0);
  envScene.add(holoMesh);

  const aftGeo = new THREE.PlaneGeometry(18, 4);
  const aftMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#5a7ea8').multiplyScalar(0.45),
    side: THREE.DoubleSide,
  });
  const aftMesh = new THREE.Mesh(aftGeo, aftMat);
  aftMesh.position.set(0, 3.5, 14);
  envScene.add(aftMesh);

  const rt = generatePmremFromScene(gl, envScene, 0.04);
  horizonGeo.dispose();
  horizonMat.dispose();
  stripGeo.dispose();
  stripMat.dispose();
  holoGeo.dispose();
  holoMat.dispose();
  aftGeo.dispose();
  aftMat.dispose();
  return rt;
}

function applyHubEnvironment(scene: THREE.Scene, envTexture: THREE.Texture | null): () => void {
  if (envTexture === null) {
    return () => undefined;
  }
  const prev = scene.environment;
  const prevIntensity = scene.environmentIntensity;
  scene.environment = envTexture;
  scene.environmentIntensity = 0.5;
  return () => {
    scene.environment = prev;
    scene.environmentIntensity = prevIntensity;
  };
}

function syncHubFogAndTransition(scene: THREE.Scene, hubFog: THREE.FogExp2): void {
  if (scene.fog !== hubFog) {
    scene.fog = hubFog;
  }
  writeCameraTransitionState(0, 0, 46, 0);
}

function HubSceneSetup({ active }: { readonly active: boolean }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);
  const envRt = useMemo(() => (software ? null : buildHubBridgeEnvRt(gl)), [gl, software]);
  const hubFog = useMemo(() => new THREE.FogExp2(HUB_SPACE_FOG_HEX, HUB_SPACE_FOG_DENSITY), []);

  useEffect(() => {
    return () => {
      envRt?.dispose();
    };
  }, [envRt]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const restoreRenderer = applyHubRendererState(gl, scene, software, hubFog);
    const restoreEnv = applyHubEnvironment(scene, envRt?.texture ?? null);
    return () => {
      restoreEnv();
      restoreRenderer();
    };
  }, [active, envRt, gl, hubFog, scene, software]);

  useFrame(() => {
    if (active) {
      syncHubFogAndTransition(scene, hubFog);
    }
  });

  return null;
}

function StagePreloadCoordinator({ contextLost }: { readonly contextLost: boolean }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);
  const mode = usePreloadStore((s) => s.mode);
  const phase = usePreloadStore((s) => s.phase);
  const sessionId = usePreloadStore((s) => s.sessionId);
  const fast = usePreloadStore((s) => s.fast);
  const tasks = usePreloadStore((s) => s.tasks);
  const prewarmSessionRef = useRef(-1);

  const bootAssetsReady = mode === 'boot' && areBootAssetsReady(tasks);
  const hubShadersStatus = tasks['hub_shaders']?.status;
  const hubShadersDone = hubShadersStatus === 'done' || hubShadersStatus === 'degraded';
  const battleAssetsReady = mode === 'battle' && areBattleAssetsReady(tasks);

  useEffect(() => {
    if (
      contextLost ||
      mode !== 'boot' ||
      phase !== 'loading' ||
      !bootAssetsReady ||
      hubShadersDone ||
      prewarmSessionRef.current === sessionId
    ) {
      return;
    }
    prewarmSessionRef.current = sessionId;
    if (software) {
      usePreloadStore.getState().completeTask('hub_shaders', false, sessionId);
      return;
    }
    const abort = new AbortController();
    usePreloadStore.getState().setTaskProgress('hub_shaders', 0.25, sessionId);
    const { persp } = getSceneCameras(gl);
    void prewarmHubSceneAsync(gl, scene, persp, {
      software,
      signal: abort.signal,
    }).then(
      () => {
        if (!abort.signal.aborted) {
          usePreloadStore.getState().completeTask('hub_shaders', false, sessionId);
        }
      },
      () => {
        if (!abort.signal.aborted) {
          usePreloadStore.getState().completeTask('hub_shaders', true, sessionId);
        }
      },
    );
    return () => {
      abort.abort();
    };
  }, [bootAssetsReady, contextLost, gl, hubShadersDone, mode, phase, scene, sessionId, software]);

  useEffect(() => {
    if (contextLost || phase !== 'loading') {
      return;
    }
    const canCountBoot = mode === 'boot' && hubShadersDone;
    const canCountBattle = mode === 'battle' && battleAssetsReady;
    if (!canCountBoot && !canCountBattle) {
      return;
    }
    const targetFrames = fast || software ? 1 : 2;
    let rendered = 0;
    let done = false;
    const unsub = addAfterEffect(() => {
      if (done) return;
      rendered += 1;
      usePreloadStore
        .getState()
        .setTaskProgress('steady_frame', rendered / targetFrames, sessionId);
      if (rendered >= targetFrames) {
        done = true;
        unsub();
        usePreloadStore.getState().completeTask('steady_frame', false, sessionId);
      }
    });
    return () => {
      done = true;
      unsub();
    };
  }, [battleAssetsReady, contextLost, fast, hubShadersDone, mode, phase, sessionId, software]);

  return null;
}

function StageTransitionDirector({
  activeMatchKey,
  activeMapGrid,
  battleVisible,
  curtainRef,
  onDiveMidpoint,
  onExitMidpoint,
  onDeployDiveComplete,
  onExitRiseComplete,
}: {
  readonly activeMatchKey: number;
  readonly activeMapGrid: ResolvedMap['grid'] | null;
  readonly battleVisible: boolean;
  readonly curtainRef: RefObject<HTMLDivElement | null>;
  readonly onDiveMidpoint: (startedAtMs: number) => void;
  readonly onExitMidpoint: (startedAtMs: number) => void;
  readonly onDeployDiveComplete: () => void;
  readonly onExitRiseComplete: () => void;
}) {
  const midpointFiredRef = useRef(false);
  const exitMidpointFiredRef = useRef(false);
  const completionFiredRef = useRef(false);
  const lastKeyRef = useRef('');
  const progressRef = useRef(0);
  const diveStartMsRef = useRef<number | null>(null);

  useFrame((_, delta) => {
    const { transition } = useHubStageStore.getState();
    const key =
      transition.kind === 'idle' ? 'idle' : `${transition.kind}:${transition.startedAtMs}`;
    if (key !== lastKeyRef.current) {
      lastKeyRef.current = key;
      midpointFiredRef.current = false;
      exitMidpointFiredRef.current = false;
      completionFiredRef.current = false;
      progressRef.current = 0;
      diveStartMsRef.current = null;
      resetStagePortalState();
      if (transition.kind === 'deploy-dive') {
        resetStageDiveState(activeMatchKey);
        if (activeMapGrid !== null) {
          const cam = useCameraStore.getState();
          const cx = Math.max(0, Math.min(activeMapGrid.width - 1, Math.round(cam.center.x)));
          const cz = Math.max(0, Math.min(activeMapGrid.height - 1, Math.round(cam.center.y)));
          const hqElevation = activeMapGrid.heights[cz * activeMapGrid.width + cx] ?? 0;
          const battleTargetDist =
            cam.mode === 'spectate'
              ? clampSpectateDist(cam.zoom)
              : clampSpectateDist(matchZoomForMode('spectate', cam.zoom, cam.pitchOffsetDeg));
          const battleTargetPitchDeg = effectiveSpectatePitchDeg(
            battleTargetDist,
            cam.pitchOffsetDeg,
          );
          setStageDiveMatchTarget({
            mapWidth: activeMapGrid.width,
            mapHeight: activeMapGrid.height,
            hqX: cam.center.x,
            hqZ: cam.center.y,
            hqElevation,
            battleTargetDist,
            battleTargetPitchDeg,
          });
        } else {
          setStageDiveMatchTarget(null);
        }
      } else {
        setStageDiveMatchTarget(null);
      }
    }

    if (transition.kind === 'deploy-dive') {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (diveStartMsRef.current === null) {
        diveStartMsRef.current = now;
      }
      const elapsedWallMs = now - diveStartMsRef.current;
      const fastMode = isCaptureMode() || transition.durationMs <= 250;
      const battleCompiled =
        activeMatchKey >= 0 && stageDiveState.compiledMatchKey === activeMatchKey;
      const portalEligible = !fastMode && hasActivePostPipeline();
      const readyToCross = battleCompiled && (!portalEligible || stagePortalState.captured);
      const step = stepDeployDiveProgress(
        progressRef.current,
        delta,
        transition.durationMs,
        readyToCross,
        elapsedWallMs,
        fastMode,
      );
      if (
        portalEligible &&
        battleCompiled &&
        !stagePortalState.captured &&
        step.progress >= DIVE_MIDPOINT_RATIO - 0.005
      ) {
        stagePortalState.captureRequested = true;
      }
      progressRef.current = step.progress;
      stageDiveState.progress = step.progress;
      const rawP = step.progress;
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
        // expanding hexagonal holographic ring once React commits battleVisible = true.
        stageMaterializeState.value = 1;
        const portalU = battleVisible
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

    stageMaterializeState.value = 1;
    setFlashElementOpacity(curtainRef.current, 0);
  }, -495);

  return null;
}

export function PersistentStage({
  client,
  db,
  layers,
  canvasIntents,
  readHeights,
  panTracker,
  isInputBlocked,
  onPointerCancelReady,
  onContextLost,
  onContextRestored,
  onSoftwareRendererDetected,
  activeMatch,
  terrainData,
  foundryShowcase,
  equippedCorpsCounts,
  doctrinesEquippedCount,
  unreadMailCount,
  onDeployDiveComplete,
  onExitRiseComplete,
}: PersistentStageProps) {
  const { t } = useTranslation();
  const [docHidden, setDocHidden] = useState(() =>
    typeof document !== 'undefined' ? document.hidden : false,
  );
  const [contextLost, setContextLost] = useState(false);
  const contextLostRef = useRef(false);
  const [canvasKey, setCanvasKey] = useState(0);
  const [softwareGl, setSoftwareGl] = useState(false);
  const [diveMidpointStartedAtMs, setDiveMidpointStartedAtMs] = useState<number | null>(null);
  const [exitMidpointStartedAtMs, setExitMidpointStartedAtMs] = useState<number | null>(null);
  const curtainRef = useRef<HTMLDivElement>(null);

  const stageScreen = useHubStageStore((s) => s.screen);
  const transition = useHubStageStore((s) => s.transition);
  const transitionKind = transition.kind;
  const activeStation = useHubStageStore((s) => s.activeStation);
  const nearbyStation = useHubStageStore((s) => s.nearbyStation);

  useEffect(() => {
    const onVisibilityChange = (): void => {
      setDocHidden(document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    const onContextMenu = (ev: MouseEvent): void => {
      if (!isTextEntryTarget(ev.target)) {
        ev.preventDefault();
      }
    };
    window.addEventListener('contextmenu', onContextMenu);
    return () => {
      window.removeEventListener('contextmenu', onContextMenu);
    };
  }, []);

  const handleContextLost = useCallback((): void => {
    contextLostRef.current = true;
    setContextLost(true);
    usePreloadStore.getState().dismiss();
    onContextLost?.();
  }, [onContextLost]);

  const handleContextRestored = useCallback((): void => {
    contextLostRef.current = false;
    setContextLost(false);
    setCanvasKey((k) => k + 1);
    onContextRestored?.();
  }, [onContextRestored]);

  const handleDiveMidpoint = useCallback((startedAtMs: number): void => {
    setDiveMidpointStartedAtMs(startedAtMs);
  }, []);

  const handleExitMidpoint = useCallback((startedAtMs: number): void => {
    setExitMidpointStartedAtMs(startedAtMs);
  }, []);

  const dprCap = useUiStore((s) => s.renderCost.dprCap);
  const perfProbe = useUiStore((s) => s.debugPanelOpen);
  const frameloop = (!isCaptureMode() && docHidden) || contextLost ? 'never' : 'always';
  const effectiveDpr =
    dprCap > 0 ? Math.min(window.devicePixelRatio, dprCap) : softwareGl ? 0.5 : undefined;
  const canvasShadows = useMemo(
    () => ({ enabled: !softwareGl, type: THREE.PCFShadowMap }),
    [softwareGl],
  );

  const diveMidpointReached =
    transition.kind === 'deploy-dive' && diveMidpointStartedAtMs === transition.startedAtMs;
  const exitMidpointReached =
    transition.kind === 'exit-rise' && exitMidpointStartedAtMs === transition.startedAtMs;
  const battleVisible =
    activeMatch !== null &&
    ((stageScreen === 'match' && transitionKind === 'idle') ||
      (transitionKind === 'deploy-dive' && diveMidpointReached) ||
      (transitionKind === 'exit-rise' && !exitMidpointReached));
  const hubVisible = !battleVisible;

  return (
    <div className={styles['root']}>
      {/* Why Not `demand`: Active Pause, morning sea-of-clouds animation, VRM
          SpringBone updates, and deploy-dive transitions require continuous
          per-frame updates; frameloop pauses only when hidden or context-lost. */}
      <Canvas
        key={canvasKey}
        shadows={canvasShadows}
        gl={({ canvas }) => createStageRenderer(canvas)}
        frameloop={frameloop}
        style={{ background: HUB_SPACE_BG_HEX }}
        onCreated={({ gl }) => {
          applyStageToneMapping(gl);
          const sw = !isCaptureMode() && isSoftwareRenderer(gl);
          setSoftwareGl(sw);
          usePreloadStore.getState().setFast(sw || isCaptureMode());
          onSoftwareRendererDetected?.(sw);
        }}
        {...(effectiveDpr !== undefined ? { dpr: effectiveDpr } : {})}
      >
        <StageToneMappingSync />
        <ContextLossBridge
          client={client}
          onLost={handleContextLost}
          onRestored={handleContextRestored}
        />
        {!isCaptureMode() && <RenderWatchdogBridge contextLostRef={contextLostRef} />}
        <HubSceneSetup active={hubVisible} />
        <StagePreloadCoordinator contextLost={contextLost} />
        <StageTransitionDirector
          activeMatchKey={activeMatch?.matchKey ?? -1}
          activeMapGrid={activeMatch?.map.grid ?? null}
          battleVisible={battleVisible}
          curtainRef={curtainRef}
          onDiveMidpoint={handleDiveMidpoint}
          onExitMidpoint={handleExitMidpoint}
          onDeployDiveComplete={onDeployDiveComplete}
          onExitRiseComplete={onExitRiseComplete}
        />
        {perfProbe && <PerfProbe />}
        <group visible={hubVisible}>
          <HubCommandRoom
            active={hubVisible}
            terrainData={terrainData}
            foundryShowcase={foundryShowcase}
            equippedCorpsCounts={equippedCorpsCounts}
            doctrinesEquippedCount={doctrinesEquippedCount}
            unreadMailCount={unreadMailCount}
            activeStation={activeStation}
            nearbyStation={nearbyStation}
          />
          <HubAvatarRig />
        </group>
        {activeMatch !== null && (
          <BattleSceneContent
            key={activeMatch.matchKey}
            matchKey={activeMatch.matchKey}
            client={client}
            db={db}
            map={activeMatch.map}
            layers={layers}
            canvasIntents={canvasIntents}
            readHeights={readHeights}
            panTracker={panTracker}
            isHostile={activeMatch.isHostile}
            isInputBlocked={isInputBlocked}
            onPointerCancelReady={onPointerCancelReady}
            visible={battleVisible}
            contextLost={contextLost}
          />
        )}
        <PostEffects />
        {isCaptureMode() && <CaptureProbe />}
      </Canvas>
      <div ref={curtainRef} className={styles['stageCurtain']} aria-hidden="true" />
      {contextLost && (
        <div className={styles['contextOverlay']} role="alert">
          <div className={styles['contextCard']}>
            <p className={styles['contextMessage']}>{t('hud.webgl_lost')}</p>
            <button type="button" className={styles['rebuildBtn']} onClick={handleContextRestored}>
              {t('hud.webgl_rebuild')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
