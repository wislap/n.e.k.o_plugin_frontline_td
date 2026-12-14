import * as THREE from 'three';
import { context, mrt, output, velocity } from 'three/tsl';
import type { MRTNode, PassNode, RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { contentId } from '../core/index';
import { stageCameraOwnerState } from './stage-transition-state';
import { useCameraStore } from '../client/camera-store';
import { useHubStageStore } from '../client/hub-stage-store';
import { prewarmBattleGroupAsync, scheduleTacticalPrewarm } from './battle-prewarm';
import { getSceneCameras, setRenderPipeline } from './composer-ref';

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
  const compileAsync = vi.fn<
    (
      obj: THREE.Object3D,
      cam?: THREE.Camera,
      target?: THREE.Scene | null,
      onProgress?: (event: ProgressEvent) => void,
    ) => Promise<void>
  >(() => Promise.resolve());
  const webgl = {
    getExtension: vi.fn<(name: string) => object | null>().mockReturnValue(null),
    getParameter: () => 'Test hardware',
    isContextLost: vi.fn(() => false),
  };
  const gl = {
    isWebGPURenderer: true,
    backend: backendKind === 'webgpu' ? { isWebGPUBackend: true } : { isWebGLBackend: true },
    samples: 4,
    contextNode: initialContext,
    hasInitialized: () => initialized,
    getContext: () => (backendKind === 'webgl-fallback' ? webgl : null),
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
    webgl,
    initialContext,
    setRenderTarget,
    setMRT,
    compileAsync,
    getActiveRt: () => activeRt,
    getActiveMrt: () => activeMrt,
  };
}

describe('battle-prewarm', () => {
  it.each([
    'idle',
    'landing',
    'beforeHandoff',
    'cancel',
    'switch',
    'exit',
    'replace',
    'fallback',
  ] as const)(
    'prepares only the visible orthographic color pass when still eligible (%s)',
    async (mode) => {
      const { gl, compileAsync } = makeMockWebGPURenderer(
        true,
        mode === 'fallback' ? 'webgl-fallback' : 'webgpu',
      );
      const scene = new THREE.Scene();
      const visible = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
      const hidden = visible.clone();
      hidden.visible = false;
      scene.add(visible, hidden);
      const target = new THREE.RenderTarget(16, 16);
      const createPass = () =>
        ({
          scene,
          renderTarget: target,
          options: {},
          contextNode: null,
          getMRT: () => null,
          setSize: vi.fn(),
        }) as unknown as PassNode;
      const pass = createPass();
      const handle = {
        scenePass: pass,
        pipeline: {} as RenderPipeline,
        passCount: 2,
        setCamera: vi.fn(),
        getPrewarmTargets: () => [pass, pass],
      };
      setRenderPipeline(handle, gl);
      const stage = useHubStageStore.getState();
      const previousOwner = stageCameraOwnerState.owner;
      if (mode === 'landing' || mode === 'beforeHandoff') {
        stage.beginDeployDive(contentId('frontline_td:proto_01'), false, 10);
        stageCameraOwnerState.owner = mode === 'landing' ? 'battle' : 'hub';
      } else {
        stage.finishDeployDive();
      }
      const prev = useCameraStore.getState().mode;
      useCameraStore.setState({ mode: 'spectate' });
      const jobs: Array<() => void> = [];
      vi.stubGlobal('requestIdleCallback', (job: () => void) => jobs.push(job));
      vi.stubGlobal('cancelIdleCallback', vi.fn());
      try {
        const cancel = scheduleTacticalPrewarm(gl, scene);
        expect(compileAsync).not.toHaveBeenCalled();
        expect(jobs).toHaveLength(1);
        jobs[0]?.();
        if (mode === 'cancel') cancel?.();
        if (mode === 'switch') useCameraStore.setState({ mode: 'tactical' });
        if (mode === 'exit') stage.beginExitRise();
        if (mode === 'replace') setRenderPipeline({ ...handle, scenePass: createPass() }, gl);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        const eligible = mode === 'idle' || mode === 'landing' || mode === 'fallback';
        expect(compileAsync).toHaveBeenCalledTimes(eligible ? 1 : 0);
        if (eligible) {
          expect(compileAsync.mock.calls[0]?.slice(0, 3)).toEqual([
            scene,
            getSceneCameras(gl).ortho,
            null,
          ]);
        }
        expect(hidden.visible).toBe(false);
        expect(visible.frustumCulled).toBe(true);
        cancel?.();
      } finally {
        vi.unstubAllGlobals();
        useHubStageStore.getState().reset();
        useCameraStore.setState({ mode: prev });
        stageCameraOwnerState.owner = previousOwner;
        visible.geometry.dispose();
        visible.material.dispose();
        target.dispose();
      }
    },
  );

  it.each(['compile', 'cancel'] as const)(
    'stages sprite and representative badge maps before compiling (%s)',
    async (mode) => {
      const { gl, compileAsync } = makeMockWebGPURenderer(true);
      const init = vi.fn();
      gl.initTexture = init;
      const scene = new THREE.Scene();
      const marker = new THREE.CanvasTexture({} as HTMLCanvasElement);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: marker }));
      sprite.visible = false;
      const roof = new THREE.Mesh(
        new THREE.PlaneGeometry(),
        new THREE.MeshBasicMaterial({
          map: new THREE.CanvasTexture({} as HTMLCanvasElement),
        }),
      );
      roof.visible = false;
      const duplicate = roof.clone();
      duplicate.material = new THREE.MeshBasicMaterial({
        map: new THREE.CanvasTexture({} as HTMLCanvasElement),
      });
      const other = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.Texture() }));
      scene.add(sprite, sprite.clone(), other, roof, duplicate);
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
        frames.push(callback),
      );
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      const controller = new AbortController();
      try {
        const work = prewarmBattleGroupAsync(gl, scene, new THREE.PerspectiveCamera(), {
          software: false,
          signal: controller.signal,
        });
        expect(init.mock.calls).toEqual([[marker], [roof.material.map]]);
        expect(frames).toHaveLength(1);
        expect(compileAsync).not.toHaveBeenCalled();
        if (mode === 'cancel') {
          controller.abort();
          await expect(work).resolves.toBe('cancelled');
          expect(compileAsync).not.toHaveBeenCalled();
        } else {
          frames[0]?.(8);
          await expect(work).resolves.toBe('compiled');
          expect(init).toHaveBeenCalledBefore(compileAsync);
        }
        expect(sprite.visible).toBe(false);
        expect(roof.visible).toBe(false);
        expect(duplicate.visible).toBe(false);
      } finally {
        controller.abort();
        vi.unstubAllGlobals();
        marker.dispose();
        sprite.material.dispose();
        other.material.map?.dispose();
        other.material.dispose();
        roof.geometry.dispose();
        for (const obj of [roof, duplicate]) {
          obj.material.map?.dispose();
          obj.material.dispose();
        }
      }
    },
  );

  it('skips software renderers, aborted signals and uninitialized WebGPURenderers', async () => {
    const { gl, compileAsync } = makeMockWebGPURenderer(true);
    await prewarmBattleGroupAsync(gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: true,
    });
    expect(compileAsync).not.toHaveBeenCalled();

    const abort = new AbortController();
    abort.abort();
    await prewarmBattleGroupAsync(gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
      signal: abort.signal,
    });
    expect(compileAsync).not.toHaveBeenCalled();

    const uninitGpu = makeMockWebGPURenderer(false);
    await prewarmBattleGroupAsync(uninitGpu.gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
    });
    expect(uninitGpu.compileAsync).not.toHaveBeenCalled();
  });

  it('prepares visible hardware WebGL2 materials without exposing hidden variants', async () => {
    const { gl, compileAsync } = makeMockWebGPURenderer(true, 'webgl-fallback');
    const scene = new THREE.Scene();
    const hidden = new THREE.Mesh(
      new THREE.BoxGeometry(),
      new THREE.MeshBasicMaterial({ map: new THREE.Texture() }),
    );
    hidden.visible = false;
    scene.add(hidden);
    const camera = new THREE.PerspectiveCamera();
    const result = await prewarmBattleGroupAsync(gl, scene, camera, { software: false });
    expect(result).toBe('compiled');
    expect(compileAsync).toHaveBeenCalledTimes(1);
    expect(hidden.visible).toBe(false);
    await prewarmBattleGroupAsync(gl, scene, camera, { software: true });
    expect(compileAsync).toHaveBeenCalledTimes(1);
    hidden.geometry.dispose();
    hidden.material.map?.dispose();
    hidden.material.dispose();
  });

  it('stops a synchronous WebGL2 batch at a completed program after context loss', async () => {
    const { gl, webgl, compileAsync } = makeMockWebGPURenderer(true, 'webgl-fallback');
    compileAsync.mockImplementation((_scene, _camera, _target, onProgress) => {
      onProgress?.({} as ProgressEvent);
      webgl.isContextLost.mockReturnValue(true);
      onProgress?.({} as ProgressEvent);
      return Promise.resolve();
    });
    await expect(
      prewarmBattleGroupAsync(gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
        software: false,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('leaves KHR parallel links on their existing first-use path', async () => {
    const { gl, webgl, compileAsync } = makeMockWebGPURenderer(true, 'webgl-fallback');
    webgl.getExtension.mockImplementation((name) =>
      name === 'KHR_parallel_shader_compile' ? {} : null,
    );
    const scene = new THREE.Scene();
    expect(
      await prewarmBattleGroupAsync(gl, scene, new THREE.PerspectiveCamera(), { software: false }),
    ).toBe('skipped-webgl');
    expect(compileAsync).not.toHaveBeenCalled();
    const idle = vi.fn();
    vi.stubGlobal('requestIdleCallback', idle);
    try {
      scheduleTacticalPrewarm(gl, scene);
      expect(idle).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('compiles the isolated battleScene directly with matching PassNode RT/MRT/contextNode', async () => {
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
    const { gl, initialContext, compileAsync, getActiveRt, getActiveMrt } =
      makeMockWebGPURenderer(true);
    setRenderPipeline(
      {
        pipeline: {} as unknown as RenderPipeline,
        scenePass,
        passCount: 4,
        setCamera: vi.fn(),
      },
      gl,
    );

    let observedRt: THREE.RenderTarget | null = null;
    let observedMrt: MRTNode | null = null;
    let observedCtxValue: unknown = null;
    const deferred: { resolve: (() => void) | null } = { resolve: null };
    compileAsync.mockImplementation(() => {
      observedRt = getActiveRt();
      observedMrt = getActiveMrt();
      observedCtxValue = gl.contextNode.value;
      return new Promise<void>((resolve) => {
        deferred.resolve = resolve;
      });
    });

    const battleScene = new THREE.Scene();
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial();
    battleScene.add(new THREE.Mesh(geo, mat));

    const prewarmPromise = prewarmBattleGroupAsync(gl, battleScene, new THREE.PerspectiveCamera(), {
      software: false,
    });

    await Promise.resolve();
    await Promise.resolve();

    // RT/MRT must already be restored synchronously before GPU await finishes.
    expect(gl.getRenderTarget()).toBeNull();
    expect(gl.getMRT()).toBeNull();

    if (deferred.resolve === null) {
      throw new Error('expected deferred compileAsync resolver');
    }
    deferred.resolve();
    await prewarmPromise;

    expect(compileAsync).toHaveBeenCalledTimes(1);
    expect(compileAsync.mock.calls[0]?.[0]).toBe(battleScene);
    expect(compileAsync.mock.calls[0]?.[2]).toBeNull();
    expect(setSize).toHaveBeenCalledWith(1280, 720);
    expect(passRt.samples).toBe(4);
    expect(passRt.texture.type).toBe(THREE.HalfFloatType);
    expect(observedRt).toBe(passRt);
    expect(observedMrt).toBe(passMrt);
    expect(observedCtxValue).toEqual({ baseFlag: true, aoApplied: true });
    expect(gl.getRenderTarget()).toBeNull();
    expect(gl.getMRT()).toBeNull();
    expect(gl.contextNode).toBe(initialContext);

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

    const s1 = new THREE.Scene();
    const s2 = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera();
    const abort2 = new AbortController();

    const p1 = prewarmBattleGroupAsync(gl, s1, cam, { software: false });
    const p2 = prewarmBattleGroupAsync(gl, s2, cam, { software: false, signal: abort2.signal });

    await Promise.resolve();
    await Promise.resolve();
    abort2.abort();
    releaseFirst();
    expect(await Promise.all([p1, p2])).toEqual(['compiled', 'cancelled']);
    expect(compileAsync).toHaveBeenCalledTimes(1);

    // 0x0 drawing buffer must skip compileAsync and never pass 0x0 to passNode.setSize.
    gl.getDrawingBufferSize = (target: THREE.Vector2) => target.set(0, 0);
    const setSize = vi.fn();
    const zeroRt = new THREE.RenderTarget(16, 16);
    setRenderPipeline(
      {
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
      },
      gl,
    );
    expect(await prewarmBattleGroupAsync(gl, s2, cam, { software: false })).toBe('degraded');
    expect(compileAsync).toHaveBeenCalledTimes(1);
    expect(setSize).not.toHaveBeenCalled();

    zeroRt.dispose();
  });
});
