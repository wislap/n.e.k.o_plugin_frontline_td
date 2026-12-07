import * as THREE from 'three';
import { context, mrt, output, velocity } from 'three/tsl';
import type { MRTNode, PassNode, RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
  afterEach(() => {
    setRenderPipeline(null);
  });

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
    setRenderPipeline(pipelineHandle);

    const observedTargets: Array<THREE.WebGLRenderTarget | null> = [];
    const { gl, compileAsync } = makeMockRenderer({
      onCompile: () => {
        observedTargets.push(gl.getRenderTarget());
      },
    });

    await prewarmHubSceneAsync(gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
    });

    expect(compileAsync).toHaveBeenCalledTimes(1);
    expect(observedTargets).toEqual([inputRt]);
    expect(gl.getRenderTarget()).toBeNull();
    inputRt.dispose();
  });

  it('compiles matching PassNode directly when WebGPURenderer is initialized', async () => {
    const hubScene = new THREE.Scene();
    const passCompileAsync = vi.fn(() => Promise.resolve());
    const passNode = {
      scene: hubScene,
      camera: new THREE.PerspectiveCamera(),
      renderTarget: new THREE.RenderTarget(16, 16),
      compileAsync: passCompileAsync,
    } as unknown as PassNode;
    setRenderPipeline({
      pipeline: {} as unknown as RenderPipeline,
      scenePass: passNode,
      passCount: 4,
      setCamera: vi.fn(),
    });

    const rendererCompileAsync = vi.fn(() => Promise.resolve());
    const gpu = {
      isWebGPURenderer: true,
      hasInitialized: () => true,
      compileAsync: rendererCompileAsync,
      getRenderTarget: () => null,
      setRenderTarget: vi.fn(),
    } as unknown as WebGPURenderer;

    await prewarmHubSceneAsync(gpu, hubScene, new THREE.PerspectiveCamera(), {
      software: false,
    });

    expect(passCompileAsync).toHaveBeenCalledTimes(1);
    expect(passCompileAsync).toHaveBeenCalledWith(gpu);
    expect(rendererCompileAsync).not.toHaveBeenCalled();
    passNode.renderTarget.dispose();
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
    setRenderPipeline({
      pipeline: {} as unknown as RenderPipeline,
      scenePass: passNode,
      passCount: 4,
      setCamera: vi.fn(),
    });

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

    await prewarmHubSceneAsync(gpu, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
    });

    expect(observedMrt).toBe(passMrt);
    expect(gpu.getRenderTarget()).toBeNull();
    expect(gpu.getMRT()).toBeNull();
    expect(gpu.contextNode).toBe(initialContext);
    passRt.dispose();
  });

  it('falls back to synchronous gl.compile when compileAsync is unavailable', async () => {
    const { gl, compile } = makeMockRenderer({ hasAsync: false, hasSync: true });
    await prewarmHubSceneAsync(gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
    });
    expect(compile).toHaveBeenCalledTimes(1);
  });
});
