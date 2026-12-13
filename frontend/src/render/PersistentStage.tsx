// Persistent single-<Canvas> stage (3-Tier Architecture):
// mounts one WebGPU/WebGL2-fallback <Canvas> across Level-1 Title, Level-2
// Orbital Command Hub, and Level-3 Battle, coordinating cold-boot & deploy
// shader pre-compilation behind LoadingOverlay and smooth Exit Rise.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { addAfterEffect, Canvas, createPortal, useFrame, useThree } from '@react-three/fiber';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { isCaptureMode } from '../client/capture-mode';
import type { CanvasIntentHandlerDef } from '../client/canvas-input';
import { useHubStageStore } from '../client/hub-stage-store';
import { useOverlayStore } from '../client/overlay-store';
import { areBootAssetsReady, usePreloadStore } from '../client/preload-store';
import type { SimClient } from '../client/sim-client';
import { useUiStore } from '../client/ui-store';
import type { ContentDb, ResolvedMap } from '../content/index';
import type { Snapshot } from '../core/index';
import type { Intent } from '../input/intents';
import { isTextEntryTarget, type PanTracker } from '../input/pan';
import { activateCameraTransitionRenderer, writeCameraTransitionState } from './camera-transition';
import {
  FRAME_PRIORITY,
  activateStageRenderer,
  activeSceneCameraRef,
  getSceneCameras,
  hasActivePostPipeline,
  setRenderPipeline,
} from './composer-ref';
import { BattleSceneContent, CaptureProbe, ContextLossBridge, PerfProbe } from './GameCanvas';
import styles from './GameCanvas.module.css';
import { buildHubBridgeEnvRt } from './hub/hub-bridge-env';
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
  extractAdapterSummary,
  readWebGPUDevice,
  registerWebGPUAdapterInfo,
  type StageRenderer,
} from './stage-renderer';
import {
  createBattlePortalGatedInternal,
  invalidateStageBattleCompiled,
  resetStagePortalState,
  setStageDiveMatchTarget,
  stageCameraOwnerState,
  stageMaterializeState,
} from './stage-transition-state';
import { setFlashElementOpacity, StageTransitionDirector } from './StageTransitionDirector';
import { disposeBattleSkyEnvTexture, getBattleSkyEnvTexture } from './theme/battle-env';
import {
  HUB_SPACE_BG_HEX,
  PostEffects,
  VISUAL,
  applyStageToneMapping,
  isSoftwareRenderer,
} from './theme/index';
import { useGpuResource } from './use-gpu-resource';

const HUB_SPACE_FOG_HEX = '#070c16';
const HUB_SPACE_FOG_DENSITY = 0.011;

interface FoundryShowcaseDescriptor {
  readonly id: string;
  readonly unlocked: boolean;
  readonly silhouette: string;
}

export interface ShowcaseGeometryBundle {
  readonly geometries: Readonly<Record<string, THREE.BufferGeometry>>;
  dispose(): void;
}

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
  readonly foundryShowcase: readonly FoundryShowcaseDescriptor[];
  readonly createShowcaseGeometries: (bevel: number) => ShowcaseGeometryBundle;
  readonly equippedCorpsCounts: EquippedCorpsCounts;
  readonly unreadMailCount: number;
  readonly onDeployDiveComplete: () => void;
  readonly onExitRiseComplete: () => void;
}

function shouldForceWebGL(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('renderer') === 'webgl';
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
  const summary = extractAdapterSummary(readWebGPUDevice(renderer)?.adapterInfo);
  if (summary !== undefined) {
    registerWebGPUAdapterInfo(renderer, summary);
  }
  activateStageRenderer(renderer);
  activateCameraTransitionRenderer(renderer);
  return renderer;
}

/**
 * Owns per-renderer WeakMap activation and GPU resource disposal when a
 * `<Canvas>` mounts/unmounts (separated from tone-mapping sync).
 */
function StageRendererResourcesSync() {
  const gl = useThree((s) => s.gl);
  useLayoutEffect(() => {
    activateStageRenderer(gl);
    activateCameraTransitionRenderer(gl);
    return () => {
      disposeBattleSkyEnvTexture(gl);
    };
  }, [gl]);
  return null;
}

function StageToneMappingSync({
  hubActive,
  hasActiveMatch,
}: {
  readonly hubActive: boolean;
  readonly hasActiveMatch: boolean;
}) {
  const gl = useThree((s) => s.gl);
  const hubActiveRef = useRef(hubActive);
  const hasMatchRef = useRef(hasActiveMatch);
  useLayoutEffect(() => {
    hubActiveRef.current = hubActive;
    hasMatchRef.current = hasActiveMatch;
    if (!hasActivePostPipeline(gl)) {
      applyStageToneMapping(gl, hubActive);
    }
  }, [gl, hasActiveMatch, hubActive]);
  // Only apply default stage tone mapping when PostEffects is inactive (e.g.
  // software rasterizer direct rendering) so we never fight PostEffects' own
  // TSL tone-mapping tail or invalidate WebGPU NodeMaterial program cache keys.
  useFrame(() => {
    if (!hasActivePostPipeline(gl)) {
      const liveHub = hasMatchRef.current
        ? stageCameraOwnerState.owner !== 'battle'
        : hubActiveRef.current;
      applyStageToneMapping(gl, liveHub);
    }
  });
  return null;
}

/**
 * Direct-render fallback for software renderers (e.g. CI SwiftShader) when
 * PostEffects is inactive, rendering whichever isolated world scene owns the
 * current frame synchronously via `stageCameraOwnerState.owner`.
 */
function SoftwareDirectRender({ battleScene }: { readonly battleScene: THREE.Scene | null }) {
  const battleSceneRef = useRef(battleScene);
  const sparseDrawing = Reflect.get(globalThis, '__ftdE2eInteractive') === true;
  const frames = useRef(0);
  useLayoutEffect(() => {
    battleSceneRef.current = battleScene;
  }, [battleScene]);
  useFrame((state) => {
    if (!hasActivePostPipeline(state.gl)) {
      // Throttle only software draws in opt-in UI tests. The debug panel
      // samples actual per-frame draw calls and must always render.
      if (sparseDrawing && !useUiStore.getState().debugPanelOpen && frames.current++ % 6 !== 0) {
        return;
      }
      const mountedBattle = battleSceneRef.current;
      const targetScene =
        mountedBattle !== null && stageCameraOwnerState.owner === 'battle'
          ? mountedBattle
          : state.scene;
      state.gl.render(targetScene, activeSceneCameraRef.current ?? state.camera);
    }
  }, FRAME_PRIORITY.POST_RENDER);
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
  });
  const prevFog = scene.fog;
  const prevBackground = scene.background;
  scene.fog = hubFog;
  scene.background = new THREE.Color(HUB_SPACE_BG_HEX);
  writeCameraTransitionState(0, 0, 46, gl);
  return () => {
    restoreShadowMap();
    scene.fog = prevFog;
    scene.background = prevBackground;
  };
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

  // Apply Hub-owned fog, background, shadow map settings, and PMREM once for the
  // lifetime of this isolated Hub scene; Battle renders in a separate THREE.Scene.
  useLayoutEffect(() => {
    const restoreRenderer = applyHubRendererState(gl, scene, software, hubFog);
    const restoreEnv = applyHubEnvironment(scene, envRt?.texture ?? null);
    return () => {
      restoreEnv();
      restoreRenderer();
    };
  }, [envRt, gl, hubFog, scene, software]);

  useFrame(() => {
    if (active && stageCameraOwnerState.owner === 'hub') {
      writeCameraTransitionState(0, 0, 46, gl);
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
  const tasks = usePreloadStore((s) => s.tasks);
  const prewarmSessionRef = useRef(-1);
  const deferredWarTableSessionRef = useRef(-1);
  const inBattleOrDeploying = useHubStageStore(
    (s) => s.screen === 'match' || s.transition.kind === 'deploy-dive',
  );

  const bootAssetsReady = mode === 'boot' && areBootAssetsReady(tasks);
  const hubShadersStatus = tasks['hub_shaders']?.status;
  const hubShadersDone = hubShadersStatus === 'done' || hubShadersStatus === 'degraded';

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
    // Phase 1 (critical path): compile only visible Title/Bridge + VRM materials so
    // LoadingOverlay dismisses promptly without waiting on ~20 hidden WarTable shaders.
    const { persp } = getSceneCameras(gl);
    void prewarmHubSceneAsync(gl, scene, persp, {
      software,
      includeHiddenWarTable: false,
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

  // Phase 2 (background idle after Title screen unlocks): warm Battle PMREM sky env
  // and hidden WarTable holographic subtrees while idle in Title/Hub; immediately abort
  // if the user starts `deploy-dive` so hidden WarTable shaders never queue ahead of
  // `prewarmBattleGroupAsync` on `compileQueueByRenderer`.
  useEffect(() => {
    if (
      contextLost ||
      software ||
      inBattleOrDeploying ||
      mode !== 'boot' ||
      !hubShadersDone ||
      phase !== 'idle' ||
      deferredWarTableSessionRef.current === sessionId
    ) {
      return;
    }
    const abort = new AbortController();
    const timer = setTimeout(() => {
      if (abort.signal.aborted) return;
      getBattleSkyEnvTexture(gl, VISUAL);
      const { persp } = getSceneCameras(gl);
      void prewarmHubSceneAsync(gl, scene, persp, {
        software,
        includeHiddenWarTable: true,
        signal: abort.signal,
      })
        .then(() => {
          if (!abort.signal.aborted) {
            deferredWarTableSessionRef.current = sessionId;
          }
        })
        .catch(() => undefined);
    }, 80);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [
    contextLost,
    gl,
    hubShadersDone,
    inBattleOrDeploying,
    mode,
    phase,
    scene,
    sessionId,
    software,
  ]);

  useEffect(() => {
    if (contextLost || phase !== 'loading' || mode !== 'boot' || !hubShadersDone) {
      return;
    }
    const targetFrames = 1;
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
  }, [contextLost, hubShadersDone, mode, phase, sessionId]);

  return null;
}

export function dispatchStageContextLost({
  transitionKind,
  onContextLost,
  onDeployDiveComplete,
  onExitRiseComplete,
}: {
  readonly transitionKind: 'idle' | 'title-to-hub' | 'deploy-dive' | 'exit-rise';
  readonly onContextLost?: (() => void) | undefined;
  readonly onDeployDiveComplete: () => void;
  readonly onExitRiseComplete: () => void;
}): void {
  // Notify lifecycle context-loss BEFORE settling any in-flight transition so
  // pendingDiveAutoResume and the 'context-lost' overlay lock are armed before
  // onDeployDiveComplete() checks them.
  onContextLost?.();
  if (transitionKind === 'deploy-dive') {
    onDeployDiveComplete();
  } else if (transitionKind === 'exit-rise') {
    onExitRiseComplete();
  }
}

function HubVisibilitySync({
  hubGroupRef,
  fallbackVisible,
}: {
  readonly hubGroupRef: { current: THREE.Group | null };
  readonly fallbackVisible: boolean;
}) {
  useFrame(() => {
    if (hubGroupRef.current !== null) {
      hubGroupRef.current.visible = stageCameraOwnerState.owner === 'hub' && fallbackVisible;
    }
  }, FRAME_PRIORITY.HUB_CAMERA);
  return null;
}

function BattleWorldPortal({
  activeMatch,
  battleVisible,
  hubVisible,
  softwareGl,
  client,
  db,
  layers,
  canvasIntents,
  readHeights,
  panTracker,
  isInputBlocked,
  onPointerCancelReady,
  contextLost,
}: {
  readonly activeMatch: PersistentStageMatchProps | null;
  readonly battleVisible: boolean;
  readonly hubVisible: boolean;
  readonly softwareGl: boolean;
  readonly client: SimClient;
  readonly db: ContentDb;
  readonly layers: readonly SceneLayerDef[];
  readonly canvasIntents: ReadonlyMap<Intent['kind'], CanvasIntentHandlerDef>;
  readonly readHeights: (snapshot: Snapshot | null) => ArrayLike<number> | null;
  readonly panTracker: PanTracker;
  readonly isInputBlocked: (() => boolean) | undefined;
  readonly onPointerCancelReady: ((cancel: (() => void) | null) => void) | undefined;
  readonly contextLost: boolean;
}) {
  const parentInternal = useThree((s) => s.internal);
  const gatedInternal = useMemo(
    () => createBattlePortalGatedInternal(parentInternal),
    [parentInternal],
  );
  const battleScene = useMemo(() => {
    const s = new THREE.Scene();
    s.name = 'BattleStageScene';
    return s;
  }, []);
  useEffect(() => {
    return () => {
      battleScene.clear();
    };
  }, [battleScene]);

  const mountedBattleScene = activeMatch !== null ? battleScene : null;

  return (
    <>
      {softwareGl && !isCaptureMode() && <SoftwareDirectRender battleScene={mountedBattleScene} />}
      {activeMatch !== null &&
        createPortal(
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
          />,
          battleScene,
          {
            internal: gatedInternal,
            events: { enabled: battleVisible },
          },
        )}
      <PostEffects
        hubActive={hubVisible}
        activeScene={battleVisible ? battleScene : undefined}
        battleScene={mountedBattleScene}
      />
    </>
  );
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
  createShowcaseGeometries,
  equippedCorpsCounts,
  unreadMailCount,
  onDeployDiveComplete,
  onExitRiseComplete,
}: PersistentStageProps) {
  const { t } = useTranslation();
  const [docHidden, setDocHidden] = useState(() =>
    typeof document !== 'undefined' ? document.hidden : false,
  );
  // Single source of truth for GPU context-loss state: backed by useOverlayStore
  // 'context-lost' so PersistentStage, useMatchLifecycle, and input gates never diverge.
  const contextLost = useOverlayStore((s) => s.stack.some((entry) => entry.id === 'context-lost'));
  const contextLostRef = useRef(contextLost);
  useLayoutEffect(() => {
    contextLostRef.current = contextLost;
  }, [contextLost]);
  const [canvasKey, setCanvasKey] = useState(0);
  const [softwareGl, setSoftwareGl] = useState(false);
  const [diveMidpointStartedAtMs, setDiveMidpointStartedAtMs] = useState<number | null>(null);
  const [exitMidpointStartedAtMs, setExitMidpointStartedAtMs] = useState<number | null>(null);
  const curtainRef = useRef<HTMLDivElement>(null);
  const hubGroupRef = useRef<THREE.Group>(null);
  const captureBattleOnly = isCaptureMode() && activeMatch !== null;

  const stageScreen = useHubStageStore((s) => s.screen);
  const transition = useHubStageStore((s) => s.transition);
  const transitionKind = transition.kind;
  const activeStation = useHubStageStore((s) => s.activeStation);
  const nearbyStation = useHubStageStore((s) => s.nearbyStation);

  // Own Foundry showcase Three.js BufferGeometry lifecycle inside render/ (#16-B2).
  // Skip allocating Hub showcase assets during headless Battle ?capture= runs.
  const showcaseBundle = useMemo(
    () => (captureBattleOnly ? null : createShowcaseGeometries(VISUAL.geometry.bevel)),
    [captureBattleOnly, createShowcaseGeometries],
  );
  useGpuResource(showcaseBundle);
  const resolvedFoundryShowcase = useMemo((): readonly FoundryShowcaseItem[] => {
    if (showcaseBundle === null) {
      return [];
    }
    const fallbackGeo =
      showcaseBundle.geometries['block'] ?? Object.values(showcaseBundle.geometries)[0];
    return foundryShowcase.flatMap((item) => {
      const geometry = showcaseBundle.geometries[item.silhouette] ?? fallbackGeo;
      return geometry !== undefined ? [{ id: item.id, unlocked: item.unlocked, geometry }] : [];
    });
  }, [foundryShowcase, showcaseBundle]);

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
    useOverlayStore.getState().openContextLost();
    usePreloadStore.getState().dismiss();
    // Settle any in-flight deploy-dive / exit-rise immediately so remounting
    // <Canvas> never resumes mid-transition with HubAvatarRig & CameraRig
    // fighting over the perspective camera or replaying a stale portal snapshot.
    resetStagePortalState();
    setStageDiveMatchTarget(null);
    invalidateStageBattleCompiled();
    stageMaterializeState.value = 1;
    setFlashElementOpacity(curtainRef.current, 0);
    setDiveMidpointStartedAtMs(null);
    setExitMidpointStartedAtMs(null);
    dispatchStageContextLost({
      transitionKind: useHubStageStore.getState().transition.kind,
      onContextLost,
      onDeployDiveComplete,
      onExitRiseComplete,
    });
  }, [onContextLost, onDeployDiveComplete, onExitRiseComplete]);

  const handleContextRestored = useCallback((): void => {
    contextLostRef.current = false;
    useOverlayStore.getState().closeContextLost();
    // Clear stale camera/pipeline/compile refs from the lost renderer before
    // remounting <Canvas> (WeakMap slots auto-isolate on the new renderer).
    activeSceneCameraRef.current = null;
    setRenderPipeline(null);
    invalidateStageBattleCompiled();
    resetStagePortalState();
    setStageDiveMatchTarget(null);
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
    softwareGl && !isCaptureMode()
      ? 0.5
      : dprCap > 0
        ? Math.min(window.devicePixelRatio, dprCap)
        : undefined;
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
  const hubVisible = !battleVisible && !captureBattleOnly;

  // Seed synchronous frame ownership before first paint (e.g. direct ?capture= boot).
  useLayoutEffect(() => {
    if (transitionKind === 'idle') {
      stageCameraOwnerState.owner = battleVisible ? 'battle' : 'hub';
    }
  }, [battleVisible, transitionKind]);

  return (
    <div className={styles['root']}>
      {/* Why Not `demand`: Active Pause, Orbital Bridge holographic animations,
          VRM SpringBone updates, and deploy-dive transitions require continuous
          per-frame updates; frameloop pauses only when hidden or context-lost. */}
      <Canvas
        key={canvasKey}
        shadows={canvasShadows}
        gl={({ canvas }) => createStageRenderer(canvas)}
        frameloop={frameloop}
        style={{ background: HUB_SPACE_BG_HEX }}
        onCreated={({ gl }) => {
          // R3F v9 root.configure() resets gl.toneMapping = ACESFilmicToneMapping
          // after an async `gl` factory resolves; restore stage tone mapping here
          // unless PostEffects has already locked NoToneMapping.
          if (!hasActivePostPipeline(gl)) {
            applyStageToneMapping(gl, hubVisible);
          }
          const sw = !isCaptureMode() && isSoftwareRenderer(gl);
          setSoftwareGl(sw);
          usePreloadStore.getState().setFast(sw || isCaptureMode());
          onSoftwareRendererDetected?.(sw);
        }}
        {...(effectiveDpr !== undefined ? { dpr: effectiveDpr } : {})}
      >
        <StageRendererResourcesSync />
        <StageToneMappingSync hubActive={hubVisible} hasActiveMatch={activeMatch !== null} />
        <ContextLossBridge
          client={client}
          onLost={handleContextLost}
          onRestored={handleContextRestored}
        />
        {!isCaptureMode() && <RenderWatchdogBridge contextLostRef={contextLostRef} />}
        {!captureBattleOnly && <HubSceneSetup active={hubVisible} />}
        {!captureBattleOnly && <StagePreloadCoordinator contextLost={contextLost} />}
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
        {!captureBattleOnly && (
          <>
            <HubVisibilitySync hubGroupRef={hubGroupRef} fallbackVisible={!captureBattleOnly} />
            <group ref={hubGroupRef} visible={hubVisible}>
              <HubCommandRoom
                active={hubVisible}
                terrainData={terrainData}
                foundryShowcase={resolvedFoundryShowcase}
                equippedCorpsCounts={equippedCorpsCounts}
                unreadMailCount={unreadMailCount}
                activeStation={activeStation}
                nearbyStation={nearbyStation}
              />
              <HubAvatarRig />
            </group>
          </>
        )}
        <BattleWorldPortal
          activeMatch={activeMatch}
          battleVisible={battleVisible}
          hubVisible={hubVisible}
          softwareGl={softwareGl}
          client={client}
          db={db}
          layers={layers}
          canvasIntents={canvasIntents}
          readHeights={readHeights}
          panTracker={panTracker}
          isInputBlocked={isInputBlocked}
          onPointerCancelReady={onPointerCancelReady}
          contextLost={contextLost}
        />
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
