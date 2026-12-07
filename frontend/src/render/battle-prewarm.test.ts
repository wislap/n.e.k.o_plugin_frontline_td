import * as THREE from 'three';
import { context, mrt, output, velocity } from 'three/tsl';
import type { MRTNode, PassNode, RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildBattlePrewarmTargetScene,
  disposeBattlePrewarmTargetScene,
  prewarmBattleGroupAsync,
} from './battle-prewarm';
import { setRenderPipeline } from './composer-ref';
import { VISUAL } from './theme/visual';

vi.mock('./theme/battle-env', () => ({
  getBattleSkyEnvTexture: vi.fn(() => new THREE.Texture()),
}));

function makeMockWebGPURenderer(
  initialized: boolean,
  backendKind: 'webgpu' | 'webgl-fallback' = 'webgpu',
) {
  let activeRt: THREE.RenderTarget | null = null;
  let activeMrt: MRTNode | null = null;
  const initialContext = context({ baseFlag: true });
  const setRenderTarget = vi.fn((rt: THREE.RenderTarget | null) => {
    activeRt = rt;
  });
  const setMRT = vi.fn((node: MRTNode | null) => {
    activeMrt = node;
  });
  const compileAsync = vi.fn<(obj: THREE.Object3D) => Promise<void>>(() => Promise.resolve());
  const gl = {
    isWebGPURenderer: true,
    backend: backendKind === 'webgpu' ? { isWebGPUBackend: true } : { isWebGLBackend: true },
    samples: 4,
    contextNode: initialContext,
    hasInitialized: () => initialized,
    getDrawingBufferSize: (target: THREE.Vector2) => target.set(1280, 720),
    getOutputBufferType: () => THREE.HalfFloatType,
    getRenderTarget: () => activeRt,
    setRenderTarget,
    getMRT: () => activeMrt,
    setMRT,
    compileAsync,
    onDeviceLost: () => {},
    domElement: null,
  } as unknown as WebGPURenderer;
  return {
    gl,
    initialContext,
    setRenderTarget,
    setMRT,
    compileAsync,
    getActiveRt: () => activeRt,
    getActiveMrt: () => activeMrt,
  };
}

describe('battle-prewarm', () => {
  afterEach(() => {
    setRenderPipeline(null);
  });

  it('builds a synthetic target scene matching SceneLighting lights, fog, and environment', () => {
    const { gl } = makeMockWebGPURenderer(true);
    const targetScene = buildBattlePrewarmTargetScene(gl, VISUAL, true);
    const lights = targetScene.children.filter((c): c is THREE.Light => 'isLight' in c);
    expect(lights.filter((l) => l instanceof THREE.HemisphereLight)).toHaveLength(1);
    const dirLights = lights.filter(
      (l): l is THREE.DirectionalLight => l instanceof THREE.DirectionalLight,
    );
    expect(dirLights).toHaveLength(2);
    expect(dirLights.filter((l) => l.castShadow)).toHaveLength(1);
    expect(targetScene.fog).toBeInstanceOf(THREE.Fog);
    expect(targetScene.environment).toBeInstanceOf(THREE.Texture);
  });

  it('disposes cached sun light and clears synthetic target scene on device loss', () => {
    const { gl } = makeMockWebGPURenderer(true);
    const firstScene = buildBattlePrewarmTargetScene(gl, VISUAL, true);
    const sun = firstScene.children.find(
      (c): c is THREE.DirectionalLight => c instanceof THREE.DirectionalLight && c.castShadow,
    );
    expect(sun).toBeDefined();
    if (sun === undefined) {
      throw new Error('expected shadow-casting directional sun light');
    }
    const disposeSpy = vi.spyOn(sun, 'dispose');

    gl.onDeviceLost({
      api: 'WebGPU',
      message: 'lost',
      reason: 'unknown',
      originalEvent: null,
    });
    expect(disposeSpy).toHaveBeenCalledTimes(1);

    const rebuiltScene = buildBattlePrewarmTargetScene(gl, VISUAL, true);
    expect(rebuiltScene).not.toBe(firstScene);
    disposeBattlePrewarmTargetScene(gl);
  });

  it('unsubscribes renderer loss listener and disposes cached lights in disposeBattlePrewarmTargetScene', () => {
    const { gl } = makeMockWebGPURenderer(true);
    const initialOnDeviceLost = gl.onDeviceLost;
    const firstScene = buildBattlePrewarmTargetScene(gl, VISUAL, true);
    const sun = firstScene.children.find(
      (c): c is THREE.DirectionalLight => c instanceof THREE.DirectionalLight && c.castShadow,
    );
    expect(sun).toBeDefined();
    if (sun === undefined) {
      throw new Error('expected shadow-casting directional sun light');
    }
    const disposeSpy = vi.spyOn(sun, 'dispose');
    expect(gl.onDeviceLost).not.toBe(initialOnDeviceLost);

    disposeBattlePrewarmTargetScene(gl);
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(gl.onDeviceLost).toBe(initialOnDeviceLost);
    expect(firstScene.environment).toBeNull();
    expect(firstScene.children).toHaveLength(0);

    // Rebuilding after dispose creates a fresh scene and re-binds loss subscription.
    const nextScene = buildBattlePrewarmTargetScene(gl, VISUAL, true);
    expect(nextScene).not.toBe(firstScene);
    expect(gl.onDeviceLost).not.toBe(initialOnDeviceLost);
    disposeBattlePrewarmTargetScene(gl);
    expect(gl.onDeviceLost).toBe(initialOnDeviceLost);
  });

  it('returns immediately on software renderers, aborted signals, uninitialized or webgl-fallback WebGPURenderer', async () => {
    const { gl, compileAsync } = makeMockWebGPURenderer(true);
    await prewarmBattleGroupAsync(gl, new THREE.Group(), new THREE.PerspectiveCamera(), {
      theme: VISUAL,
      shadows: true,
      software: true,
    });
    expect(compileAsync).not.toHaveBeenCalled();

    const abort = new AbortController();
    abort.abort();
    await prewarmBattleGroupAsync(gl, new THREE.Group(), new THREE.PerspectiveCamera(), {
      theme: VISUAL,
      shadows: true,
      software: false,
      signal: abort.signal,
    });
    expect(compileAsync).not.toHaveBeenCalled();

    const uninitGpu = makeMockWebGPURenderer(false);
    await prewarmBattleGroupAsync(uninitGpu.gl, new THREE.Group(), new THREE.PerspectiveCamera(), {
      theme: VISUAL,
      shadows: true,
      software: false,
    });
    expect(uninitGpu.compileAsync).not.toHaveBeenCalled();

    const fallbackGpu = makeMockWebGPURenderer(true, 'webgl-fallback');
    await prewarmBattleGroupAsync(
      fallbackGpu.gl,
      new THREE.Group(),
      new THREE.PerspectiveCamera(),
      {
        theme: VISUAL,
        shadows: true,
        software: false,
      },
    );
    expect(fallbackGpu.compileAsync).not.toHaveBeenCalled();
  });

  it('prewarms hidden battleGroup by revealing visible synchronously during compileAsync without presenting', async () => {
    const passRt = new THREE.RenderTarget(32, 32);
    const passMrt = mrt({ output, velocity });
    const passCtx = context({ aoApplied: true });
    const setSize = vi.fn();
    const scenePass = {
      camera: new THREE.PerspectiveCamera(),
      renderTarget: passRt,
      options: {},
      contextNode: passCtx,
      getMRT: () => passMrt,
      setSize,
    } as unknown as PassNode;
    setRenderPipeline({
      pipeline: {} as unknown as RenderPipeline,
      scenePass,
      passCount: 4,
      setCamera: vi.fn(),
    });

    const { gl, initialContext, compileAsync, getActiveRt, getActiveMrt } =
      makeMockWebGPURenderer(true);
    let observedVisibleDuringSyncProject = false;
    let observedRt: THREE.RenderTarget | null = null;
    let observedMrt: MRTNode | null = null;
    let observedCtxValue: unknown = null;
    const deferred: { resolve: (() => void) | null } = { resolve: null };
    compileAsync.mockImplementation((obj: THREE.Object3D) => {
      observedVisibleDuringSyncProject = obj.visible;
      obj.traverse((child) => {
        if ('material' in child) {
          expect(child.material).not.toBeInstanceOf(THREE.MeshDepthMaterial);
        }
      });
      observedRt = getActiveRt();
      observedMrt = getActiveMrt();
      observedCtxValue = gl.contextNode.value;
      return new Promise<void>((resolve) => {
        deferred.resolve = resolve;
      });
    });

    const battleGroup = new THREE.Group();
    battleGroup.visible = false;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial();
    battleGroup.add(new THREE.Mesh(geo, mat));

    const prewarmPromise = prewarmBattleGroupAsync(gl, battleGroup, new THREE.PerspectiveCamera(), {
      theme: VISUAL,
      shadows: true,
      software: false,
    });

    // Wait one microtask for the per-renderer compile queue to start.
    await Promise.resolve();
    await Promise.resolve();

    expect(observedVisibleDuringSyncProject).toBe(true);
    // Visibility and RT/MRT must already be restored synchronously before GPU await finishes.
    expect(battleGroup.visible).toBe(false);
    expect(gl.getRenderTarget()).toBeNull();
    expect(gl.getMRT()).toBeNull();

    if (deferred.resolve === null) {
      throw new Error('expected deferred compileAsync resolver');
    }
    deferred.resolve();
    await prewarmPromise;

    expect(compileAsync).toHaveBeenCalledTimes(1);
    expect(setSize).toHaveBeenCalledWith(1280, 720);
    expect(passRt.samples).toBe(4);
    expect(passRt.texture.type).toBe(THREE.HalfFloatType);
    expect(observedRt).toBe(passRt);
    expect(observedMrt).toBe(passMrt);
    expect(observedCtxValue).toEqual({ baseFlag: true, aoApplied: true });
    expect(gl.getRenderTarget()).toBeNull();
    expect(gl.getMRT()).toBeNull();
    expect(gl.contextNode).toBe(initialContext);

    disposeBattlePrewarmTargetScene(gl);
    geo.dispose();
    mat.dispose();
    passRt.dispose();
  });

  it('skips queued compileAsync when aborted while queued or when drawingBuffer is 0x0', async () => {
    const { gl, compileAsync } = makeMockWebGPURenderer(true);
    let releaseFirst!: () => void;
    compileAsync.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = resolve;
        }),
    );

    const g1 = new THREE.Group();
    const g2 = new THREE.Group();
    const cam = new THREE.PerspectiveCamera();
    const abort2 = new AbortController();

    const p1 = prewarmBattleGroupAsync(gl, g1, cam, {
      theme: VISUAL,
      shadows: false,
      software: false,
    });
    const p2 = prewarmBattleGroupAsync(gl, g2, cam, {
      theme: VISUAL,
      shadows: false,
      software: false,
      signal: abort2.signal,
    });

    await Promise.resolve();
    await Promise.resolve();
    abort2.abort();
    releaseFirst();
    await Promise.all([p1, p2]);
    expect(compileAsync).toHaveBeenCalledTimes(1);

    // 0x0 drawing buffer must skip compileAsync and never pass 0x0 to passNode.setSize.
    gl.getDrawingBufferSize = (target: THREE.Vector2) => target.set(0, 0);
    const setSize = vi.fn();
    const zeroRt = new THREE.RenderTarget(16, 16);
    setRenderPipeline({
      pipeline: {} as unknown as RenderPipeline,
      scenePass: {
        camera: cam,
        renderTarget: zeroRt,
        options: {},
        contextNode: null,
        getMRT: () => null,
        setSize,
      } as unknown as PassNode,
      passCount: 1,
      setCamera: vi.fn(),
    });
    await prewarmBattleGroupAsync(gl, g2, cam, {
      theme: VISUAL,
      shadows: false,
      software: false,
    });
    expect(compileAsync).toHaveBeenCalledTimes(1);
    expect(setSize).not.toHaveBeenCalled();

    disposeBattlePrewarmTargetScene(gl);
    zeroRt.dispose();
  });
});
