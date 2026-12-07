// Battle scene content & shared canvas bridges (M2 C2 + M3 D):
// exports the battle scene group (SceneLighting, ThemeBackground, feature
// layers, MoveMarker, InputBridge, CameraRig) and shared Canvas probes/bridges
// (CaptureProbe, PerfProbe, ContextLossBridge) consumed by PersistentStage.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useBoxStore } from '../client/box-store';
import {
  SPECTATE_FOV_DEG,
  SPECTATE_PITCH_DEG,
  orbitalCameraPose,
  orthoClipPlanes,
  perspectiveClipPlanes,
} from '../client/camera-math';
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
import { prewarmBattleGroupAsync } from './battle-prewarm';
import { CameraRig } from './camera/CameraRig';
import {
  activeSceneCameraRef,
  getSceneCameras,
  hasActivePostPipeline,
  renderPipelineRef,
} from './composer-ref';
import { installGpuInstrumentation, type GpuInstrumentation } from './gpu-instrument';
import { createCoverUniforms } from './cover-uniforms';
import { OVERLAY_Y } from './overlay-elevation';
import type { SceneContext, SceneLayerDef } from './scene';
import { createFogUniforms } from './shaders';
import {
  compileWithPassNodeAsync,
  getRendererBackendKind,
  getRendererDeviceLabel,
  isWebGPURenderer,
  readRendererPerfSnapshot,
  subscribeRendererLoss,
  type StageRenderer,
} from './stage-renderer';
import { makeDispatch } from './input-dispatch';
import { markStageBattleCompiled } from './stage-transition-state';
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
export function CaptureProbe() {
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
    lines: gl.info.render.lines,
    points: gl.info.render.points,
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
  const scene = useThree((s) => s.scene);
  const gpuPerObject = useUiStore((s) => s.gpuPerObject);
  const acc = useRef({ initialized: false, frames: 0, ms: 0 });
  const instr = useRef<GpuInstrumentation | null>(null);
  useEffect(() => {
    const installed = installGpuInstrumentation(gl, scene, {
      perObject: useUiStore.getState().gpuPerObject,
    });
    instr.current = installed;
    return () => {
      installed.uninstall();
      instr.current = null;
      useUiStore.getState().setRenderStats(null);
      useUiStore.getState().setGpuStats(null);
    };
  }, [gl, scene]);
  useEffect(() => {
    instr.current?.setPerObject(gpuPerObject);
  }, [gpuPerObject]);
  // Frame begin runs before every other subscriber; frame end runs after
  // RenderPipeline's render (priority 1) so gl.info covers the whole frame.
  // Because any positive-priority subscriber disables R3F's built-in render,
  // explicitly render when no post pipeline is active (software fallback).
  useFrame(() => {
    instr.current?.beginFrame();
  }, -1000);
  useFrame((state, delta) => {
    if (!hasActivePostPipeline()) {
      state.gl.render(state.scene, activeSceneCameraRef.current ?? state.camera);
    }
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
  }, 1000);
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
  const camera = useThree((s) => s.camera);
  const cameraRef = useRef(camera);
  useEffect(() => {
    cameraRef.current = camera;
  }, [camera]);
  const isBlockedRef = useRef(isBlocked);
  useEffect(() => {
    isBlockedRef.current = isBlocked;
  }, [isBlocked]);
  const onPointerCancelReadyRef = useRef(onPointerCancelReady);
  useEffect(() => {
    onPointerCancelReadyRef.current = onPointerCancelReady;
  }, [onPointerCancelReady]);
  const size = useThree((s) => s.size);
  const sizeRef = useRef(size);
  useEffect(() => {
    sizeRef.current = size;
  }, [size]);
  const { client, db, heights } = ctx;
  useEffect(() => {
    const el = gl.domElement;
    const dispatch = makeDispatch(
      {
        client,
        db,
        map: ctx.map,
        heights,
        isHostile: ctx.isHostile,
        camera: () => activeSceneCameraRef.current ?? cameraRef.current,
        size: () => sizeRef.current,
        rect: () => el.getBoundingClientRect(),
      },
      canvasIntents,
    );
    router.setCanvasHandler(dispatch);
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
    onPointerCancelReadyRef.current(pointer.cancel);
    return () => {
      onPointerCancelReadyRef.current(null);
      pointer.detach();
      router.setCanvasHandler(null);
    };
  }, [gl, client, db, heights, ctx.map, ctx.isHostile, canvasIntents, router]);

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

// Unconditionally freeze an active match worker on renderer loss without
// gating on stale runtime stats.paused (which lags behind async postMessage).
export function pauseSimOnRendererLoss(
  client: Pick<SimClient, 'isRunning' | 'setSpeedIndex'>,
): void {
  if (client.isRunning()) {
    client.setSpeedIndex(0);
  }
}

// Handles WebGPU device loss and WebGL context loss/restoration on the active
// R3F canvas: pauses a running match on loss and triggers a clean Canvas remount
// once restored or manually rebuilt.
export function ContextLossBridge({
  client,
  onLost,
  onRestored,
}: {
  client: SimClient;
  onLost: () => void;
  onRestored: () => void;
}) {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    const unsubLoss = subscribeRendererLoss(gl, {
      onLost: () => {
        pauseSimOnRendererLoss(client);
        onLost();
      },
      onRestored: () => {
        onRestored();
      },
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
        return;
      }
      gl.domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    };
    const globalTarget = globalThis as { __ftdTriggerRendererLoss?: () => void };
    globalTarget.__ftdTriggerRendererLoss = triggerLoss;
    return () => {
      if (globalTarget.__ftdTriggerRendererLoss === triggerLoss) {
        delete globalTarget.__ftdTriggerRendererLoss;
      }
      unsubLoss();
    };
  }, [gl, client, onLost, onRestored]);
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
  const shadowToggle = useUiStore((s) => s.renderCost.shadows);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);
  const battleGroupRef = useRef<THREE.Group>(null);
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
  const [ready, setReady] = useState(() => {
    const latest = client.snapshots().latest;
    return latest !== null && readHeights(latest) !== null;
  });
  useEffect(() => {
    if (ready) {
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
        setReady(true);
      }
    };
    unsub = client.subscribe(check);
    queueMicrotask(check);
    return () => {
      cancelled = true;
      unsub?.();
      unsub = null;
    };
  }, [client, ready, readHeights]);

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
  const snapshot = ready ? ctxClient.snapshots().latest : null;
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

  const [mountedLayerCount, setMountedLayerCount] = useState(() =>
    visible || isCaptureMode() ? layers.length : 0,
  );
  const activeLayerCount =
    visible || isCaptureMode() ? layers.length : Math.min(layers.length, mountedLayerCount);
  const visibleLayers = useMemo(
    () => layers.slice(0, activeLayerCount),
    [layers, activeLayerCount],
  );

  // Stagger hidden Battle layer mounts across frames during Deploy Dive so
  // initial React/geometry construction stays well under a 16ms frame budget.
  useEffect(() => {
    if (!ready || visible || isCaptureMode() || mountedLayerCount >= layers.length) {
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
  }, [ready, visible, mountedLayerCount, layers.length]);

  // Run full-battle async prewarm after all hidden layers mount (giving initial
  // useFrame passes like StructuresLayer asset binding time to settle), using a
  // battle-posed perspective camera so frustum-culled meshes are not skipped,
  // then mark this match compiled so StageTransitionDirector clears midpoint cleanly.
  useEffect(() => {
    if (!ready || activeLayerCount < layers.length || contextLost) {
      return;
    }
    if (visible || isCaptureMode()) {
      markStageBattleCompiled(matchKey);
      return;
    }
    const group = battleGroupRef.current;
    if (group === null) {
      markStageBattleCompiled(matchKey);
      return;
    }
    const abort = new AbortController();
    const raf1 = requestAnimationFrame(() => {
      if (abort.signal.aborted) return;
      if (software) {
        markStageBattleCompiled(matchKey);
        return;
      }
      const { persp } = getSceneCameras(gl);
      const mapDist = Math.max(40, Math.hypot(grid.width, grid.height) * 0.9);
      const clip = perspectiveClipPlanes(mapDist, grid.width, grid.height);
      const prewarmCam = new THREE.PerspectiveCamera(
        SPECTATE_FOV_DEG,
        persp.aspect > 0 ? persp.aspect : 16 / 9,
        clip.near,
        clip.far,
      );
      prewarmCam.rotation.order = 'YXZ';
      const pose = orbitalCameraPose(
        { x: grid.width * 0.5, y: grid.height * 0.5 },
        0,
        mapDist,
        0,
        SPECTATE_PITCH_DEG,
      );
      prewarmCam.position.set(pose.position.x, pose.position.y, pose.position.z);
      prewarmCam.rotation.set(pose.eulerYXZ.x, pose.eulerYXZ.y, 0);
      prewarmCam.updateProjectionMatrix();
      prewarmCam.updateMatrixWorld();
      void prewarmBattleGroupAsync(gl, group, prewarmCam, {
        theme: VISUAL,
        shadows: shadowToggle,
        software,
        signal: abort.signal,
      })
        .catch(() => {
          // Prewarm failure is non-fatal; pipelines still compile lazily on first draw.
        })
        .finally(() => {
          if (!abort.signal.aborted) {
            markStageBattleCompiled(matchKey);
          }
        });
    });
    return () => {
      abort.abort();
      cancelAnimationFrame(raf1);
    };
  }, [
    ready,
    activeLayerCount,
    layers.length,
    visible,
    contextLost,
    gl,
    grid.width,
    grid.height,
    shadowToggle,
    software,
    matchKey,
  ]);

  const mountedScene = useThree((s) => s.scene);

  // After Battle settles in 3D spectate mode, prewarm the orthographic camera variant in
  // the background on native WebGPU so pressing Tab to enter 2D tactical mode is hitch-free.
  useEffect(() => {
    if (
      !ready ||
      !visible ||
      software ||
      contextLost ||
      isCaptureMode() ||
      activeLayerCount < layers.length ||
      !isWebGPURenderer(gl) ||
      getRendererBackendKind(gl) !== 'webgpu'
    ) {
      return;
    }
    const group = battleGroupRef.current;
    if (group === null) return;
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      if (abort.signal.aborted) return;
      const { persp, ortho } = getSceneCameras(gl);
      // Ensure ortho has a valid top-down frustum covering the map if CameraRig
      // has not entered 2D tactical mode yet.
      if (ortho.position.y < 1) {
        const aspect = persp.aspect > 0 ? persp.aspect : 16 / 9;
        const h = Math.max(grid.height, grid.width / aspect);
        const clip = orthoClipPlanes(200);
        ortho.left = (-h * aspect) / 2;
        ortho.right = (h * aspect) / 2;
        ortho.top = h / 2;
        ortho.bottom = -h / 2;
        ortho.near = clip.near;
        ortho.far = Math.max(clip.far, 400);
        ortho.position.set(grid.width * 0.5, 200, grid.height * 0.5);
        ortho.rotation.set(-Math.PI / 2, 0, 0);
        ortho.updateProjectionMatrix();
        ortho.updateMatrixWorld();
      }
      void compileWithPassNodeAsync(
        gl,
        group,
        ortho,
        mountedScene,
        renderPipelineRef.current?.scenePass ?? null,
      ).catch(() => {
        // Background ortho prewarm failure is non-fatal (e.g. device loss or unmount).
      });
    }, 450);
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [
    ready,
    visible,
    software,
    contextLost,
    activeLayerCount,
    layers.length,
    gl,
    grid.width,
    grid.height,
    mountedScene,
    matchKey,
  ]);

  return (
    <>
      {visible && <SceneLighting ctx={ctx} />}
      <group ref={battleGroupRef} visible={visible}>
        {ready && <ThemeBackground ctx={ctx} />}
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
      {visible && (!isCaptureMode() || ready) && <CameraRig ctx={ctx} panTracker={panTracker} />}
    </>
  );
}
