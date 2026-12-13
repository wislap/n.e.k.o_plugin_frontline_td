// Battle scene content & shared canvas bridges (M2 C2 + M3 D):
// exports the battle scene group (SceneLighting, ThemeBackground, feature
// layers, MoveMarker, InputBridge, CameraRig) and shared Canvas probes/bridges
// (PerfProbe, ContextLossBridge) consumed by PersistentStage.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useBoxStore } from '../client/box-store';
import { isCaptureMode, renderNowMs } from '../client/capture-mode';
import type { CanvasIntentHandlerDef } from '../client/canvas-input';
import { useInteractionStore } from '../client/interaction-store';
import { useHubStageStore } from '../client/hub-stage-store';
import { useIntentRouter, type IntentRouter } from '../client/intent';
import { useOverlayStore } from '../client/overlay-store';
import type { SimClient, SnapshotPair } from '../client/sim-client';
import { useSelectionStore } from '../client/selection-store';
import { useUiStore } from '../client/ui-store';
import { terrainY } from '../client/world';
import type { ContentDb, ResolvedMap } from '../content/index';
import type { Snapshot } from '../core/index';
import type { Intent } from '../input/intents';
import type { PanTracker } from '../input/pan';
import { installPointer } from '../input/pointer';
import { isDeployingMatch, mountBattleLayers, startBattlePrewarm } from './deploy-prewarm';
import { scheduleTacticalPrewarm } from './battle-prewarm';
import { CameraRig } from './camera/CameraRig';
import { FRAME_PRIORITY, getActiveSceneCamera } from './composer-ref';
import { installGpuInstrumentation, type GpuInstrumentation } from './gpu-instrument';
import { createCoverUniforms } from './cover-uniforms';
import { OVERLAY_Y } from './overlay-elevation';
import {
  prepareSceneLayers,
  type PreparedSceneLayer,
  type SceneContext,
  type SceneLayerDef,
} from './scene';
import { createFogUniforms } from './shaders';
import {
  getRendererDeviceLabel,
  isWebGPURenderer,
  readRendererPerfSnapshot,
  subscribeRendererLoss,
  type StageRenderer,
} from './stage-renderer';
import { createCanvasInput } from './input-dispatch';
import { LookDevCalibrationRig } from './lookdev/LookDevCalibrationRig';
import { stageCameraOwnerState } from './stage-transition-state';
import { isSoftwareRenderer, SceneLighting, ThemeBackground, VISUAL } from './theme/index';

const MARKER_COLOR = VISUAL.markers.move;
const lastSnapshotsByClient = new WeakMap<SimClient, SnapshotPair>();

function wrapExitFrozenClient(client: SimClient): SimClient {
  return {
    ...client,
    snapshots: () => {
      const live = client.snapshots();
      if (live.latest !== null) {
        lastSnapshotsByClient.set(client, live);
        return live;
      }
      if (useHubStageStore.getState().transition.kind === 'exit-rise') {
        const cached = lastSnapshotsByClient.get(client);
        if (cached !== undefined && cached.latest !== null) {
          return cached;
        }
      }
      return live;
    },
  };
}

export interface BattleSceneProps {
  readonly client: SimClient;
  readonly db: ContentDb;
  readonly map: ResolvedMap;
  readonly layers: readonly SceneLayerDef[];
  readonly canvasIntents: ReadonlyMap<Intent['kind'], CanvasIntentHandlerDef>;
  // Terrain height layer reader — supplied by features/terrain (ADR 0062).
  readonly readHeights: (snapshot: Snapshot | null) => ArrayLike<number> | null;
  readonly panTracker: PanTracker;
  // Hostility from the match relations (observer, faction) → bool.
  readonly isHostile: (observer: number, faction: number) => boolean;
  // External input blocker (overlays, match end, WebGL context loss).
  readonly isInputBlocked?: (() => boolean) | undefined;
  // Registers the active canvas pointer cancel hook so app-level blockers
  // can immediately release pointer capture and abort in-flight drags.
  readonly onPointerCancelReady?: ((cancel: (() => void) | null) => void) | undefined;
  // Controls visibility & lighting/camera ownership during deploy-dive / exit-rise.
  readonly visible: boolean;
  readonly contextLost: boolean;
  readonly matchKey?: number | undefined;
}

// Capture mode (?capture=): counts rendered frames so tooling/shots.ts
// waits on a fixed frame count — SwiftShader renders only a few fps, so
// a wall-clock wait catches partially-settled GPU state instead of the
// converged scene.
function CaptureProbe() {
  const frames = useRef(0);
  useFrame(() => {
    frames.current += 1;
    (globalThis as { __ftdFrames?: number }).__ftdFrames = frames.current;
  });
  return null;
}

// Render-cost readout for the dev DebugPanel: rolling frame time plus
// the previous rendered frame's gl.info counters, published to the UI
// store ~2x a second. While mounted it also installs the GPU pass
// instrumentation (render/gpu-instrument.ts): info.autoReset is off, so
// the counters below cover exactly one rendered frame.
const PERF_WINDOW_MS = 500;

function publishPerfStats(
  gl: StageRenderer,
  instr: GpuInstrumentation | null,
  frames: number,
  ms: number,
): void {
  const perf = instr !== null ? instr.readPerfSnapshot() : readRendererPerfSnapshot(gl);
  const frameMs = ms / frames;
  const fps = ms > 0 ? Math.round((frames * 1000) / ms) : 0;
  useUiStore.getState().setRenderStats({
    fps,
    frameMs,
    drawCalls: perf.drawCalls,
    triangles: perf.triangles,
    lines: perf.lines,
    points: perf.points,
    programs: perf.programs,
    geometries: perf.geometries,
    textures: perf.textures,
  });
  if (instr !== null) {
    const snap = instr.profiler.snapshot();
    useUiStore.getState().setGpuStats({
      available: snap.available,
      renderer: getRendererDeviceLabel(gl),
      bufferWidth: perf.drawingBufferWidth,
      bufferHeight: perf.drawingBufferHeight,
      dpr: gl.getPixelRatio(),
      totalMs: snap.totalMs,
      labels: snap.labels.map((l) => ({ label: l.label, ms: l.ms, calls: l.calls })),
    });
  }
}

export function PerfProbe() {
  const gl = useThree((s) => s.gl);
  const acc = useRef({ initialized: false, frames: 0, ms: 0 });
  const instr = useRef<GpuInstrumentation | null>(null);
  useEffect(() => {
    const installed = installGpuInstrumentation(gl);
    instr.current = installed;
    return () => {
      installed.uninstall();
      instr.current = null;
      useUiStore.getState().setRenderStats(null);
      useUiStore.getState().setGpuStats(null);
    };
  }, [gl]);
  // Pure telemetry probe: beginFrame runs before every subscriber and endFrame
  // runs after PostEffects / SoftwareDirectRender (FRAME_PRIORITY.POST_RENDER).
  useFrame(() => {
    instr.current?.beginFrame();
  }, FRAME_PRIORITY.PERF_BEGIN);
  useFrame((state, delta) => {
    instr.current?.endFrame();
    const a = acc.current;
    a.frames += 1;
    a.ms += delta * 1000;
    if (!a.initialized || a.ms >= PERF_WINDOW_MS) {
      publishPerfStats(state.gl, instr.current, a.frames, a.ms);
      a.initialized = true;
      a.frames = 0;
      a.ms = 0;
    }
  }, FRAME_PRIORITY.PERF_END);
  return null;
}

// Inside <Canvas>: pointer events feed the app-level router; the router
// forwards canvas-dependent intents back into the handler registered
// here (ray casts need the live camera). Register/unregister on mount.
function InputBridge({
  ctx,
  router,
  canvasIntents,
  isBlocked,
  onPointerCancelReady,
}: {
  ctx: SceneContext;
  // Prop-drilled: React context does not cross the <Canvas> boundary.
  router: IntentRouter;
  canvasIntents: ReadonlyMap<Intent['kind'], CanvasIntentHandlerDef>;
  isBlocked: () => boolean;
  onPointerCancelReady: (cancel: (() => void) | null) => void;
}) {
  const gl = useThree((s) => s.gl);
  const getScene = useThree((s) => s.get);
  const isBlockedRef = useRef(isBlocked);
  useEffect(() => {
    isBlockedRef.current = isBlocked;
  }, [isBlocked]);
  const onPointerCancelReadyRef = useRef(onPointerCancelReady);
  useEffect(() => {
    onPointerCancelReadyRef.current = onPointerCancelReady;
  }, [onPointerCancelReady]);
  const syncCursorRef = useRef<(() => void) | null>(null);
  useFrame(() => {
    syncCursorRef.current?.();
  }, FRAME_PRIORITY.CURSOR_PICK);
  const { client, db, heights } = ctx;
  useEffect(() => {
    const el = gl.domElement;
    const input = createCanvasInput(
      {
        client,
        db,
        map: ctx.map,
        heights,
        isHostile: ctx.isHostile,
        camera: () => getActiveSceneCamera(gl) ?? getScene().camera,
        size: () => getScene().size,
        rect: () => el.getBoundingClientRect(),
      },
      canvasIntents,
    );
    router.setCanvasHandler(input.dispatch);
    const pointer = installPointer(
      el,
      router.dispatch,
      (box) => {
        useBoxStore.getState().setBox(box);
      },
      (event) => ({ x: event.clientX, y: event.clientY }),
      {
        getContext: () => {
          const s = useInteractionStore.getState();
          return { mode: s.mode, tool: s.tool.kind };
        },
        isBlocked: () => isBlockedRef.current(),
      },
    );
    syncCursorRef.current = () => {
      const point = pointer.position();
      input.syncCursor(
        point !== null && stageCameraOwnerState.owner === 'battle' && !isBlockedRef.current()
          ? point
          : null,
      );
    };
    onPointerCancelReadyRef.current(pointer.cancel);
    return () => {
      onPointerCancelReadyRef.current(null);
      syncCursorRef.current = null;
      pointer.detach();
      input.syncCursor(null);
      router.setCanvasHandler(null);
    };
  }, [gl, getScene, client, db, heights, ctx.map, ctx.isHostile, canvasIntents, router]);

  return null;
}

// Short-lived expanding pulse at the last move-command target (click confirmation;
// persistent waypoint anchors live in CommandOrderLayer).
function MoveMarker({ ctx }: { ctx: SceneContext }) {
  const { heights } = ctx;
  const { width: mapWidth, height: mapHeight } = ctx.map.grid;
  const marker = useSelectionStore((s) => s.moveMarker);
  const ref = useRef<THREE.Mesh>(null);
  const material = useRef<THREE.MeshBasicMaterial>(null);

  useFrame(() => {
    if (ref.current === null || material.current === null || marker === null) {
      return;
    }
    const age = renderNowMs() - marker.at;
    const life = 450;
    const t = Math.max(0, Math.min(1, age / life));
    const scale = 0.65 + t * 0.7;
    ref.current.scale.set(scale, scale, 1);
    material.current.opacity = 1 - t;
    ref.current.visible = age >= 0 && age < life;
  });

  if (marker === null) {
    return null;
  }
  const y = terrainY(heights, mapWidth, mapHeight, marker.x, marker.y, ctx.map.grid.ramps);
  return (
    <mesh
      ref={ref}
      position={[marker.x, y + OVERLAY_Y.moveMarker, marker.y]}
      rotation={[-Math.PI / 2, 0, 0]}
      frustumCulled={false}
    >
      <ringGeometry args={[0.4, 0.55, 24]} />
      <meshBasicMaterial
        ref={material}
        color={MARKER_COLOR}
        transparent
        depthWrite={false}
        side={THREE.DoubleSide}
      />
    </mesh>
  );
}

// Forward renderer events. Match lifecycle owns the forced pause.
export function ContextLossBridge({
  onLost,
  onRestored,
}: {
  onLost: (renderer: StageRenderer) => void;
  onRestored: () => void;
}) {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    const unsubLoss = subscribeRendererLoss(gl, {
      onLost: () => {
        onLost(gl);
      },
      onRestored,
    });
    const triggerLoss = (): void => {
      const renderer: StageRenderer = gl;
      if (isWebGPURenderer(renderer)) {
        renderer.onDeviceLost({
          api: 'WebGPU',
          message: 'Simulated WebGPU device loss',
          reason: null,
          originalEvent: null,
        });
      }
    };
    const globalTarget = globalThis as { __ftdTriggerRendererLoss?: () => void };
    globalTarget.__ftdTriggerRendererLoss = triggerLoss;
    return () => {
      if (globalTarget.__ftdTriggerRendererLoss === triggerLoss) {
        delete globalTarget.__ftdTriggerRendererLoss;
      }
      unsubLoss();
    };
  }, [gl, onLost, onRestored]);
  return null;
}

export function BattleSceneContent({
  client,
  db,
  map,
  layers,
  canvasIntents,
  readHeights,
  panTracker,
  isHostile,
  isInputBlocked,
  onPointerCancelReady,
  visible,
  contextLost,
  matchKey = 0,
}: BattleSceneProps) {
  const gl = useThree((s) => s.gl);
  const mountedScene = useThree((s) => s.scene);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);
  const router = useIntentRouter();
  const pointerCancelRef = useRef<(() => void) | null>(null);
  const contextLostRef = useRef(contextLost);
  useEffect(() => {
    contextLostRef.current = contextLost;
  }, [contextLost]);

  useEffect(() => {
    let prevBlocked = useOverlayStore.getState().hasInputBlocker();
    return useOverlayStore.subscribe(() => {
      const nextBlocked = useOverlayStore.getState().hasInputBlocker();
      if (!prevBlocked && nextBlocked) {
        pointerCancelRef.current?.();
      }
      prevBlocked = nextBlocked;
    });
  }, []);

  const handlePointerCancelReady = useCallback(
    (cancel: (() => void) | null): void => {
      pointerCancelRef.current = cancel;
      onPointerCancelReady?.(cancel);
    },
    [onPointerCancelReady],
  );

  const isPointerBlocked = useCallback((): boolean => {
    return (
      contextLostRef.current ||
      useOverlayStore.getState().hasInputBlocker() ||
      isInputBlocked?.() === true
    );
  }, [isInputBlocked]);

  // Wait for the first snapshot (terrain layers + observer) before
  // mounting the scene content.
  const [snapshotReady, setSnapshotReady] = useState(() => {
    const latest = client.snapshots().latest;
    return latest !== null && readHeights(latest) !== null;
  });
  useEffect(() => {
    if (snapshotReady) {
      return;
    }
    let cancelled = false;
    let unsub: (() => void) | null = null;
    const check = (): void => {
      if (cancelled) {
        return;
      }
      const latest = client.snapshots().latest;
      if (latest !== null && readHeights(latest) !== null) {
        unsub?.();
        unsub = null;
        setSnapshotReady(true);
      }
    };
    unsub = client.subscribe(check);
    queueMicrotask(check);
    return () => {
      cancelled = true;
      unsub?.();
      unsub = null;
    };
  }, [client, snapshotReady, readHeights]);

  const grid = map.grid;
  useEffect(() => {
    const captureLive = (): void => {
      const live = client.snapshots();
      if (live.latest !== null) {
        lastSnapshotsByClient.set(client, live);
      }
    };
    captureLive();
    return client.subscribe(captureLive);
  }, [client]);
  const ctxClient = useMemo(() => wrapExitFrozenClient(client), [client]);
  const snapshot = snapshotReady ? ctxClient.snapshots().latest : null;
  const heights = readHeights(snapshot) ?? grid.heights;
  const fogUniforms = useMemo(() => createFogUniforms(), []);
  const coverUniforms = useMemo(() => createCoverUniforms(), []);
  const hiddenLayers = useUiStore((s) => s.hiddenSceneLayers);
  const ctx = useMemo<SceneContext>(
    () => ({
      client: ctxClient,
      db,
      map,
      heights,
      isHostile,
      fog: fogUniforms,
      cover: coverUniforms,
    }),
    [ctxClient, db, map, heights, isHostile, fogUniforms, coverUniforms],
  );

  // BattleSceneContent is keyed by match. Never publish an old worker's
  // result after cancellation or renderer replacement.
  const [preparedLayers, setPreparedLayers] = useState<readonly PreparedSceneLayer[] | null>(null);
  useEffect(() => {
    if (!snapshotReady || contextLost || preparedLayers !== null) return;
    const controller = new AbortController();
    const { signal } = controller;
    void prepareSceneLayers(layers, ctx, software, signal).then(
      (resolved) => {
        if (!signal.aborted) setPreparedLayers(resolved);
      },
      (error: unknown) => {
        if (signal.aborted) return;
        setPreparedLayers(() => {
          throw error;
        });
      },
    );
    return () => {
      controller.abort();
    };
  }, [snapshotReady, contextLost, preparedLayers, layers, ctx, software]);
  const ready = preparedLayers !== null;

  const deploying = useHubStageStore((stage) => isDeployingMatch(stage, matchKey));
  const inMatch = useHubStageStore(
    (stage) => stage.screen === 'match' && stage.transition.kind === 'idle',
  );
  const stagger = deploying && !visible && !software && !isCaptureMode();
  const [mountedLayerCount, setMountedLayerCount] = useState(0);
  const activeLayerCount = stagger ? Math.min(layers.length, mountedLayerCount) : layers.length;
  const visibleLayers = useMemo(
    () => preparedLayers?.slice(0, activeLayerCount) ?? [],
    [preparedLayers, activeLayerCount],
  );

  // Keep the ground's GPU setup and the remaining layer mounts on separate frames.
  useEffect(() => {
    if (!ready || !stagger || mountedLayerCount >= layers.length) {
      return;
    }
    const rafId = requestAnimationFrame(() => {
      setMountedLayerCount((prev) => {
        if (prev >= layers.length) return prev;
        // Mount TerrainMesh first, then batch the remaining layers on the next frame.
        return prev === 0 ? 1 : layers.length;
      });
    });
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [ready, stagger, mountedLayerCount, layers.length]);

  useLayoutEffect(() => {
    if (software && ready && !contextLost) return mountBattleLayers(gl, matchKey);
  }, [gl, matchKey, software, ready, contextLost]);

  const prepare = stagger && ready && activeLayerCount === layers.length && !contextLost;
  useEffect(() => {
    if (!prepare) return;
    return startBattlePrewarm({
      gl,
      scene: mountedScene,
      matchKey,
      width: grid.width,
      height: grid.height,
    });
  }, [prepare, gl, mountedScene, matchKey, grid.width, grid.height]);

  // Visible becomes true after the first battle draw. Keep this job alive
  // across touchdown so Tab can use the remaining flight time without gating it.
  const warmTactical = visible && (deploying || inMatch) && ready && !contextLost && !software;
  useEffect(() => {
    if (!warmTactical || isCaptureMode()) return;
    return scheduleTacticalPrewarm(gl, mountedScene);
  }, [warmTactical, gl, mountedScene]);

  return (
    <>
      {snapshotReady && <SceneLighting ctx={ctx} />}
      <group>
        {snapshotReady && <ThemeBackground ctx={ctx} />}
        {ready && (
          <>
            {visibleLayers.map((layer) => (
              <group
                key={layer.id}
                visible={!hiddenLayers.has(layer.id)}
                userData={{ sceneLayerId: layer.id }}
              >
                <layer.Component ctx={ctx} />
              </group>
            ))}
            <MoveMarker ctx={ctx} />
            <LookDevCalibrationRig ctx={ctx} />
            {visible && (
              <InputBridge
                ctx={ctx}
                router={router}
                canvasIntents={canvasIntents}
                isBlocked={isPointerBlocked}
                onPointerCancelReady={handlePointerCancelReady}
              />
            )}
          </>
        )}
      </group>
      {isCaptureMode() && ready && <CaptureProbe />}
      {(!isCaptureMode() || ready) && <CameraRig ctx={ctx} panTracker={panTracker} />}
    </>
  );
}
