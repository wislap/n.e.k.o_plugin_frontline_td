import * as THREE from 'three';
import { context, mrt, output, velocity } from 'three/tsl';
import type { MRTNode, PassNode, RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import { setRenderPipeline, type StagePipelineHandle } from '../composer-ref';
import { prewarmHubSceneAsync } from './hub-prewarm';

function makeMockRenderer(opts?: {
  readonly hasAsync?: boolean;
  readonly hasSync?: boolean;
  readonly onCompile?: () => void;
}) {
  let activeRt: THREE.WebGLRenderTarget | null = null;
  const setRenderTarget = vi.fn((rt: THREE.WebGLRenderTarget | null) => {
    activeRt = rt;
  });
  const compileAsync =
    opts?.hasAsync === false
      ? undefined
      : vi.fn(() => {
          opts?.onCompile?.();
          return Promise.resolve(new THREE.Scene());
        });
  const compile =
    opts?.hasSync === false
      ? undefined
      : vi.fn(() => {
          opts?.onCompile?.();
        });
  const gl = {
    getRenderTarget: () => activeRt,
    setRenderTarget,
    compileAsync,
    compile,
  } as unknown as THREE.WebGLRenderer;
  return { gl, setRenderTarget, compileAsync, compile };
}

describe('hub-prewarm', () => {
  it('skips compilation on software renderers, aborted signals, or uninitialized WebGPURenderer', async () => {
    const { gl, compileAsync, compile } = makeMockRenderer();
    await prewarmHubSceneAsync(gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: true,
    });
    expect(compileAsync).not.toHaveBeenCalled();
    expect(compile).not.toHaveBeenCalled();

    const abort = new AbortController();
    abort.abort();
    await prewarmHubSceneAsync(gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
      signal: abort.signal,
    });
    expect(compileAsync).not.toHaveBeenCalled();
    expect(compile).not.toHaveBeenCalled();

    const gpuCompileAsync = vi.fn(() => Promise.resolve());
    const uninitGpu = {
      isWebGPURenderer: true,
      hasInitialized: () => false,
      compileAsync: gpuCompileAsync,
    } as unknown as WebGPURenderer;
    await prewarmHubSceneAsync(uninitGpu, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
    });
    expect(gpuCompileAsync).not.toHaveBeenCalled();

    const fallbackGpu = {
      isWebGPURenderer: true,
      backend: { isWebGLBackend: true },
      hasInitialized: () => true,
      compileAsync: gpuCompileAsync,
    } as unknown as WebGPURenderer;
    await prewarmHubSceneAsync(fallbackGpu, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
    });
    expect(gpuCompileAsync).not.toHaveBeenCalled();
  });

  it('binds RenderPipeline scenePass renderTarget during legacy compileAsync and restores previous target', async () => {
    const inputRt = new THREE.WebGLRenderTarget(16, 16);
    const pipelineHandle: StagePipelineHandle = {
      pipeline: {} as unknown as RenderPipeline,
      scenePass: {
        scene: new THREE.Scene(),
        camera: new THREE.PerspectiveCamera(),
        renderTarget: inputRt,
      } as unknown as PassNode,
      passCount: 4,
      setCamera: vi.fn(),
    };

    const observedTargets: Array<THREE.WebGLRenderTarget | null> = [];
    const { gl, compileAsync } = makeMockRenderer({
      onCompile: () => {
        observedTargets.push(gl.getRenderTarget());
      },
    });

    setRenderPipeline(pipelineHandle, gl);
    await prewarmHubSceneAsync(gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
    });

    expect(compileAsync).toHaveBeenCalledTimes(1);
    expect(observedTargets).toEqual([inputRt]);
    expect(gl.getRenderTarget()).toBeNull();
    inputRt.dispose();
  });

  it('routes matching PassNode through compileWithPassNodeAsync with caller camera and reveals hidden tactical subtrees', async () => {
    const hubScene = new THREE.Scene();
    const sectorDiorama = new THREE.Group();
    sectorDiorama.name = 'WarTableSectorDiorama';
    sectorDiorama.visible = false;
    const focusRing = new THREE.Mesh();
    focusRing.visible = false;
    sectorDiorama.add(focusRing);
    const spatialHud = new THREE.Group();
    spatialHud.name = 'WarTableSpatialHoloHud';
    spatialHud.visible = false;
    const battleGroup = new THREE.Group();
    battleGroup.name = 'BattleSceneGroup';
    battleGroup.visible = false;
    hubScene.add(sectorDiorama, spatialHud, battleGroup);

    const passRt = new THREE.RenderTarget(16, 16);
    const passMrt = mrt({ output, velocity });
    const passCompileAsync = vi.fn(() => Promise.resolve());
    const passCamera = new THREE.PerspectiveCamera();
    const callerCamera = new THREE.PerspectiveCamera();
    const passNode = {
      scene: hubScene,
      camera: passCamera,
      renderTarget: passRt,
      options: {},
      contextNode: null,
      getMRT: () => passMrt,
      setSize: vi.fn(),
      compileAsync: passCompileAsync,
    } as unknown as PassNode;
    const handle = {
      pipeline: {} as unknown as RenderPipeline,
      scenePass: passNode,
      passCount: 4,
      setCamera: vi.fn(),
    };

    let activeRt: THREE.RenderTarget | null = null;
    let activeMrt: MRTNode | null = null;
    let observedCamera: THREE.Camera | null = null;
    let observedDioramaVisible = false;
    let observedFocusRingVisible = false;
    let observedSpatialHudVisible = false;
    let observedBattleVisible = true;
    const rendererCompileAsync = vi.fn((_s: THREE.Object3D, cam: THREE.Camera) => {
      observedCamera = cam;
      observedDioramaVisible = sectorDiorama.visible;
      observedFocusRingVisible = focusRing.visible;
      observedSpatialHudVisible = spatialHud.visible;
      observedBattleVisible = battleGroup.visible;
      return Promise.resolve();
    });
    const gpu = {
      isWebGPURenderer: true,
      samples: 0,
      contextNode: null,
      hasInitialized: () => true,
      getDrawingBufferSize: (target: THREE.Vector2) => target.set(800, 600),
      getRenderTarget: () => activeRt,
      setRenderTarget: vi.fn((rt: THREE.RenderTarget | null) => {
        activeRt = rt;
      }),
      getMRT: () => activeMrt,
      setMRT: vi.fn((node: MRTNode | null) => {
        activeMrt = node;
      }),
      compileAsync: rendererCompileAsync,
    } as unknown as WebGPURenderer;
    setRenderPipeline(handle, gpu);

    // Default prewarm leaves hidden War Table holograms hidden during cold boot.
    await prewarmHubSceneAsync(gpu, hubScene, callerCamera, {
      software: false,
    });
    expect(observedDioramaVisible).toBe(false);
    expect(observedSpatialHudVisible).toBe(false);

    await prewarmHubSceneAsync(gpu, hubScene, callerCamera, {
      software: false,
      includeHiddenWarTable: true,
    });

    expect(passCompileAsync).not.toHaveBeenCalled();
    expect(rendererCompileAsync).toHaveBeenCalledTimes(2);
    expect(observedCamera).toBe(callerCamera);
    expect(observedDioramaVisible).toBe(true);
    expect(observedFocusRingVisible).toBe(true);
    expect(observedSpatialHudVisible).toBe(true);
    expect(observedBattleVisible).toBe(false);
    // All hidden hub subtrees are restored after compileAsync finishes.
    expect(sectorDiorama.visible).toBe(false);
    expect(focusRing.visible).toBe(false);
    expect(spatialHud.visible).toBe(false);
    expect(gpu.getRenderTarget()).toBeNull();
    expect(gpu.getMRT()).toBeNull();
    passRt.dispose();
  });

  it('restores hidden tactical hologram visibility and renderer state in finally when compileAsync rejects', async () => {
    const hubScene = new THREE.Scene();
    const sectorDiorama = new THREE.Group();
    sectorDiorama.name = 'WarTableSectorDiorama';
    sectorDiorama.visible = false;
    hubScene.add(sectorDiorama);

    const passRt = new THREE.RenderTarget(16, 16);
    const passNode = {
      scene: hubScene,
      camera: new THREE.PerspectiveCamera(),
      renderTarget: passRt,
      options: {},
      contextNode: null,
      getMRT: () => null,
      setSize: vi.fn(),
    } as unknown as PassNode;
    const handle = {
      pipeline: {} as unknown as RenderPipeline,
      scenePass: passNode,
      passCount: 4,
      setCamera: vi.fn(),
    };

    let activeRt: THREE.RenderTarget | null = null;
    const gpu = {
      isWebGPURenderer: true,
      samples: 0,
      contextNode: null,
      hasInitialized: () => true,
      getDrawingBufferSize: (target: THREE.Vector2) => target.set(800, 600),
      getRenderTarget: () => activeRt,
      setRenderTarget: vi.fn((rt: THREE.RenderTarget | null) => {
        activeRt = rt;
      }),
      getMRT: () => null,
      setMRT: vi.fn(),
      compileAsync: vi.fn(() => Promise.reject(new Error('shader error'))),
    } as unknown as WebGPURenderer;
    setRenderPipeline(handle, gpu);

    await expect(
      prewarmHubSceneAsync(gpu, hubScene, new THREE.PerspectiveCamera(), {
        software: false,
        includeHiddenWarTable: true,
      }),
    ).rejects.toThrow('shader error');

    expect(sectorDiorama.visible).toBe(false);
    expect(gpu.getRenderTarget()).toBeNull();
    passRt.dispose();
  });

  it('aligns MRT and contextNode on WebGPURenderer fallback when compiling an unmatched scene', async () => {
    const passRt = new THREE.RenderTarget(16, 16);
    const passMrt = mrt({ output, velocity });
    const passCtx = context({ aoApplied: true });
    const passNode = {
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      renderTarget: passRt,
      options: {},
      contextNode: passCtx,
      getMRT: () => passMrt,
      setSize: vi.fn(),
    } as unknown as PassNode;
    const handle = {
      pipeline: {} as unknown as RenderPipeline,
      scenePass: passNode,
      passCount: 4,
      setCamera: vi.fn(),
    };

    let activeRt: THREE.RenderTarget | null = null;
    let activeMrt: MRTNode | null = null;
    let observedMrt: MRTNode | null = null;
    const initialContext = context({});
    const gpu = {
      isWebGPURenderer: true,
      samples: 0,
      contextNode: initialContext,
      hasInitialized: () => true,
      getDrawingBufferSize: (target: THREE.Vector2) => target.set(800, 600),
      getRenderTarget: () => activeRt,
      setRenderTarget: vi.fn((rt: THREE.RenderTarget | null) => {
        activeRt = rt;
      }),
      getMRT: () => activeMrt,
      setMRT: vi.fn((node: MRTNode | null) => {
        activeMrt = node;
      }),
      compileAsync: vi.fn(() => {
        observedMrt = activeMrt;
        return Promise.resolve();
      }),
    } as unknown as WebGPURenderer;
    setRenderPipeline(handle, gpu);

    await prewarmHubSceneAsync(gpu, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
    });

    expect(observedMrt).toBe(passMrt);
    expect(gpu.getRenderTarget()).toBeNull();
    expect(gpu.getMRT()).toBeNull();
    expect(gpu.contextNode).toBe(initialContext);
    passRt.dispose();
  });

  it('restores hidden War Table visibility synchronously before awaiting compileAsync so user selections are never clobbered', async () => {
    const hubScene = new THREE.Scene();
    const sectorDiorama = new THREE.Group();
    sectorDiorama.name = 'WarTableSectorDiorama';
    sectorDiorama.visible = false;
    const focusRing = new THREE.Mesh();
    focusRing.visible = false;
    sectorDiorama.add(focusRing);
    hubScene.add(sectorDiorama);

    let releaseCompile!: () => void;
    let visibleInsideSyncProject = false;
    const gpu = {
      isWebGPURenderer: true,
      samples: 0,
      contextNode: null,
      hasInitialized: () => true,
      getDrawingBufferSize: (target: THREE.Vector2) => target.set(800, 600),
      getRenderTarget: () => null,
      setRenderTarget: vi.fn(),
      getMRT: () => null,
      setMRT: vi.fn(),
      compileAsync: vi.fn(() => {
        visibleInsideSyncProject = sectorDiorama.visible && focusRing.visible;
        return new Promise<void>((resolve) => {
          releaseCompile = resolve;
        });
      }),
    } as unknown as WebGPURenderer;

    const promise = prewarmHubSceneAsync(gpu, hubScene, new THREE.PerspectiveCamera(), {
      software: false,
      includeHiddenWarTable: true,
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(visibleInsideSyncProject).toBe(true);
    // Already restored BEFORE the async pipeline compilation resolves (no flash!).
    expect(sectorDiorama.visible).toBe(false);
    expect(focusRing.visible).toBe(false);

    // User clicks into War Table and selects a POI while GPU pipelines are still compiling.
    sectorDiorama.visible = true;
    focusRing.visible = true;

    releaseCompile();
    await promise;

    // Resolving compileAsync must NEVER clobber the user's newly selected visibility!
    expect(sectorDiorama.visible).toBe(true);
    expect(focusRing.visible).toBe(true);
  });

  it('falls back to synchronous gl.compile when compileAsync is unavailable', async () => {
    const { gl, compile } = makeMockRenderer({ hasAsync: false, hasSync: true });
    await prewarmHubSceneAsync(gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
    });
    expect(compile).toHaveBeenCalledTimes(1);
  });
});
