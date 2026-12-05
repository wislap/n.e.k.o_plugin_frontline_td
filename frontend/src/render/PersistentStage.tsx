// Persistent single-<Canvas> stage (3-Tier Architecture):
// mounts one WebGL <Canvas> across Level-1 Title, Level-2 Morning Command Hub,
// and Level-3 Battle, orchestrating seamless Deploy Dive (0->48% camera dive
// + pre-warmed battle compilation, 45->62% cyan-white optical flash veil,
// 55->100% TerrainMesh uMaterialize wave) and reverse Exit Rise without black frames.
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { isCaptureMode } from '../client/capture-mode';
import type { CanvasIntentHandlerDef } from '../client/canvas-input';
import { useHubStageStore } from '../client/hub-stage-store';
import type { SimClient } from '../client/sim-client';
import { useUiStore } from '../client/ui-store';
import type { ContentDb, ResolvedMap } from '../content/index';
import type { Snapshot } from '../core/index';
import type { Intent } from '../input/intents';
import { isTextEntryTarget, type PanTracker } from '../input/pan';
import { writeCameraTransitionState } from './camera-transition';
import { BattleSceneContent, CaptureProbe, ContextLossBridge, PerfProbe } from './GameCanvas';
import styles from './GameCanvas.module.css';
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
  resetStageDiveState,
  stageDiveState,
  stageMaterializeState,
  stepDeployDiveProgress,
} from './stage-transition-state';
import { isSoftwareRenderer, PostEffects } from './theme/index';

export { stageMaterializeState } from './stage-transition-state';

const HUB_SKY_BG_HEX = '#b8d4f0';
const DIVE_FLASH_IN_END = 0.52;
const DIVE_FLASH_START = 0.45;
const DIVE_FLASH_END = 0.62;
const DIVE_MAT_START = 0.55;
const EXIT_FLASH_END = 0.45;
const FLASH_PEAK_OPACITY = 0.55;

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

function setFlashElementOpacity(el: HTMLDivElement | null, opacity: number): void {
  if (el !== null) {
    el.style.opacity = opacity <= 0.001 ? '0' : opacity.toFixed(3);
  }
}

function applyHubRendererState(
  gl: THREE.WebGLRenderer,
  scene: THREE.Scene,
  software: boolean,
): () => void {
  const prev = {
    shadow: gl.shadowMap.enabled,
    shadowType: gl.shadowMap.type,
    shadowAutoUpdate: gl.shadowMap.autoUpdate,
    onShaderError: gl.debug.onShaderError,
    fog: scene.fog,
    background: scene.background,
  };
  gl.shadowMap.enabled = !software;
  gl.shadowMap.type = THREE.PCFShadowMap;
  gl.shadowMap.autoUpdate = !software;
  gl.debug.onShaderError = (
    _ctx: WebGLRenderingContext,
    program: WebGLProgram,
    vertexShader: WebGLShader,
    fragmentShader: WebGLShader,
  ) => {
    const firstLine = (log: string | null): string => (log ?? '').trim().split('\n')[0] ?? '';
    const name = (program as unknown as { name?: string }).name ?? 'unnamed';
    console.error(
      `ShaderCompileError: ${name} | ${firstLine(_ctx.getProgramInfoLog(program))}` +
        ` | vertex: ${firstLine(_ctx.getShaderInfoLog(vertexShader))}` +
        ` | fragment: ${firstLine(_ctx.getShaderInfoLog(fragmentShader))}`,
    );
  };
  scene.fog = null;
  scene.background = new THREE.Color(HUB_SKY_BG_HEX);
  writeCameraTransitionState(0, 0, 46, 0);
  return () => {
    gl.shadowMap.enabled = prev.shadow;
    gl.shadowMap.type = prev.shadowType;
    gl.shadowMap.autoUpdate = prev.shadowAutoUpdate;
    gl.debug.onShaderError = prev.onShaderError;
    scene.fog = prev.fog;
    scene.background = prev.background;
  };
}

function buildHubSkyEnvRt(gl: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const geo = new THREE.SphereGeometry(20, 24, 12);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uTop: { value: new THREE.Color('#7cb0e8') },
      uHorizon: { value: new THREE.Color('#e8f2ff') },
      uBottom: { value: new THREE.Color('#dcd4c4') },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uHorizon;
      uniform vec3 uBottom;
      varying vec3 vDir;
      void main() {
        float h = vDir.y;
        vec3 col = h > 0.0
          ? mix(uHorizon, uTop, pow(min(h * 1.5, 1.0), 0.75))
          : mix(uHorizon, uBottom, min(-h * 2.2, 1.0));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const envScene = new THREE.Scene();
  envScene.add(new THREE.Mesh(geo, mat));
  const pmrem = new THREE.PMREMGenerator(gl);
  const rt = pmrem.fromScene(envScene, 0.06);
  pmrem.dispose();
  geo.dispose();
  mat.dispose();
  return rt;
}

function applyHubEnvironment(scene: THREE.Scene, envTexture: THREE.Texture | null): () => void {
  if (envTexture === null) {
    return () => undefined;
  }
  const prev = scene.environment;
  const prevIntensity = scene.environmentIntensity;
  scene.environment = envTexture;
  scene.environmentIntensity = 0.65;
  return () => {
    scene.environment = prev;
    scene.environmentIntensity = prevIntensity;
  };
}

function resetHubFogAndTransition(scene: THREE.Scene): void {
  if (scene.fog !== null) {
    scene.fog = null;
  }
  writeCameraTransitionState(0, 0, 46, 0);
}

function HubSceneSetup({ active }: { readonly active: boolean }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl.getContext()), [gl]);
  const envRt = useMemo(() => (software ? null : buildHubSkyEnvRt(gl)), [gl, software]);

  useEffect(() => {
    return () => {
      envRt?.dispose();
    };
  }, [envRt]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const restoreRenderer = applyHubRendererState(gl, scene, software);
    const restoreEnv = applyHubEnvironment(scene, envRt?.texture ?? null);
    return () => {
      restoreEnv();
      restoreRenderer();
    };
  }, [active, envRt, gl, scene, software]);

  useFrame(() => {
    if (active) {
      resetHubFogAndTransition(scene);
    }
  });

  return null;
}

function StageTransitionDirector({
  activeMatchKey,
  flashRef,
  onDiveMidpoint,
  onDeployDiveComplete,
  onExitRiseComplete,
}: {
  readonly activeMatchKey: number;
  readonly flashRef: RefObject<HTMLDivElement | null>;
  readonly onDiveMidpoint: (startedAtMs: number) => void;
  readonly onDeployDiveComplete: () => void;
  readonly onExitRiseComplete: () => void;
}) {
  const midpointFiredRef = useRef(false);
  const completionFiredRef = useRef(false);
  const lastKeyRef = useRef('');
  const progressRef = useRef(0);

  useFrame((_, delta) => {
    const { transition } = useHubStageStore.getState();
    const key =
      transition.kind === 'idle' ? 'idle' : `${transition.kind}:${transition.startedAtMs}`;
    if (key !== lastKeyRef.current) {
      lastKeyRef.current = key;
      midpointFiredRef.current = false;
      completionFiredRef.current = false;
      progressRef.current = 0;
      if (transition.kind === 'deploy-dive') {
        resetStageDiveState(activeMatchKey);
      }
    }

    if (transition.kind === 'deploy-dive') {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const elapsedWallMs = now - transition.startedAtMs;
      const fastMode = isCaptureMode() || transition.durationMs <= 250;
      const battleCompiled =
        activeMatchKey >= 0 && stageDiveState.compiledMatchKey === activeMatchKey;
      const step = stepDeployDiveProgress(
        progressRef.current,
        delta,
        transition.durationMs,
        battleCompiled,
        elapsedWallMs,
        fastMode,
      );
      progressRef.current = step.progress;
      stageDiveState.progress = step.progress;
      const rawP = step.progress;
      if (step.reachedMidpoint && !midpointFiredRef.current) {
        midpointFiredRef.current = true;
        onDiveMidpoint(transition.startedAtMs);
      }
      let flashOpacity = 0;
      if (rawP >= DIVE_FLASH_START && rawP < DIVE_FLASH_IN_END) {
        flashOpacity =
          ((rawP - DIVE_FLASH_START) / (DIVE_FLASH_IN_END - DIVE_FLASH_START)) * FLASH_PEAK_OPACITY;
      } else if (rawP >= DIVE_FLASH_IN_END && rawP <= DIVE_FLASH_END) {
        flashOpacity =
          (1 - (rawP - DIVE_FLASH_IN_END) / (DIVE_FLASH_END - DIVE_FLASH_IN_END)) *
          FLASH_PEAK_OPACITY;
      }
      setFlashElementOpacity(flashRef.current, flashOpacity);

      if (rawP < DIVE_MAT_START) {
        stageMaterializeState.value = 0;
      } else {
        stageMaterializeState.value = easeOutCubic((rawP - DIVE_MAT_START) / (1 - DIVE_MAT_START));
      }

      if (step.completed && !completionFiredRef.current) {
        completionFiredRef.current = true;
        stageMaterializeState.value = 1;
        setFlashElementOpacity(flashRef.current, 0);
        onDeployDiveComplete();
      }
      return;
    }

    if (transition.kind === 'exit-rise') {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const rawP = clamp01((now - transition.startedAtMs) / Math.max(1, transition.durationMs));
      const flashOpacity = (1 - clamp01(rawP / EXIT_FLASH_END)) * FLASH_PEAK_OPACITY;
      setFlashElementOpacity(flashRef.current, flashOpacity);
      stageMaterializeState.value = 1;
      if (rawP >= 1 && !completionFiredRef.current) {
        completionFiredRef.current = true;
        setFlashElementOpacity(flashRef.current, 0);
        onExitRiseComplete();
      }
      return;
    }

    stageMaterializeState.value = 1;
    setFlashElementOpacity(flashRef.current, 0);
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
  const flashRef = useRef<HTMLDivElement>(null);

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

  const dprCap = useUiStore((s) => s.renderCost.dprCap);
  const perfProbe = useUiStore((s) => s.debugPanelOpen);
  const frameloop = (!isCaptureMode() && docHidden) || contextLost ? 'never' : 'always';
  const effectiveDpr =
    dprCap > 0 ? Math.min(window.devicePixelRatio, dprCap) : softwareGl ? 0.5 : undefined;

  const diveMidpointReached =
    transition.kind === 'deploy-dive' && diveMidpointStartedAtMs === transition.startedAtMs;
  const battleVisible =
    activeMatch !== null &&
    ((stageScreen === 'match' && transitionKind === 'idle') ||
      (transitionKind === 'deploy-dive' && diveMidpointReached));
  const hubVisible = !battleVisible;

  return (
    <div className={styles['root']}>
      {/* Why Not `demand`: Active Pause, morning sea-of-clouds animation, VRM
          SpringBone updates, and deploy-dive transitions require continuous
          per-frame updates; frameloop pauses only when hidden or context-lost. */}
      <Canvas
        key={canvasKey}
        flat
        gl={{ antialias: false }}
        frameloop={frameloop}
        style={{ background: HUB_SKY_BG_HEX }}
        onCreated={({ gl }) => {
          const sw = !isCaptureMode() && isSoftwareRenderer(gl.getContext());
          setSoftwareGl(sw);
          onSoftwareRendererDetected?.(sw);
        }}
        {...(effectiveDpr !== undefined ? { dpr: effectiveDpr } : {})}
      >
        <ContextLossBridge
          client={client}
          onLost={handleContextLost}
          onRestored={handleContextRestored}
        />
        {!isCaptureMode() && <RenderWatchdogBridge contextLostRef={contextLostRef} />}
        <HubSceneSetup active={hubVisible} />
        <StageTransitionDirector
          activeMatchKey={activeMatch?.matchKey ?? -1}
          flashRef={flashRef}
          onDiveMidpoint={handleDiveMidpoint}
          onDeployDiveComplete={onDeployDiveComplete}
          onExitRiseComplete={onExitRiseComplete}
        />
        {perfProbe && <PerfProbe />}
        <group visible={hubVisible}>
          <HubCommandRoom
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
      <div
        ref={flashRef}
        aria-hidden="true"
        style={{
          position: 'fixed',
          inset: 0,
          pointerEvents: 'none',
          zIndex: 'calc(var(--z-modal) + 5)',
          opacity: 0,
          background:
            'radial-gradient(circle at 50% 48%, var(--ink-white) 0%, var(--hub-cyan-accent) 72%, var(--hub-cyan-dim) 100%)',
        }}
      />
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
