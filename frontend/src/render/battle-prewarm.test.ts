import * as THREE from 'three';
import { context, mrt, output, velocity } from 'three/tsl';
import type { MRTNode, PassNode, RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBattlePrewarmTargetScene, prewarmBattleGroupAsync } from './battle-prewarm';
import { setRenderPipeline, type StagePipelineHandle } from './composer-ref';
import { VISUAL } from './theme/visual';

vi.mock('./theme/battle-env', () => ({
  getBattleSkyEnvTexture: vi.fn(() => new THREE.Texture()),
}));

function makeMockRenderer(compileAsyncImpl?: THREE.WebGLRenderer['compileAsync']): {
  gl: THREE.WebGLRenderer;
  setRenderTarget: ReturnType<typeof vi.fn>;
  compileAsync: ReturnType<typeof vi.fn>;
} {
  let activeRt: THREE.WebGLRenderTarget | null = null;
  const setRenderTarget = vi.fn((rt: THREE.WebGLRenderTarget | null) => {
    activeRt = rt;
  });
  const compileAsync = vi.fn(compileAsyncImpl ?? (() => Promise.resolve(new THREE.Scene())));
  const gl = {
    getRenderTarget: () => activeRt,
    setRenderTarget,
    compileAsync,
    render: vi.fn(),
    domElement: null,
  } as unknown as THREE.WebGLRenderer;
  return { gl, setRenderTarget, compileAsync };
}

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
    const { gl } = makeMockRenderer();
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

  it('returns immediately on software renderers, aborted signals, uninitialized WebGPURenderer, or missing compileAsync', async () => {
    const { gl, compileAsync } = makeMockRenderer();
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

    const noAsyncGl = {
      getRenderTarget: () => null,
      setRenderTarget: vi.fn(),
      compileAsync: undefined,
      render: vi.fn(),
      domElement: null,
    } as unknown as THREE.WebGLRenderer;
    await prewarmBattleGroupAsync(noAsyncGl, new THREE.Group(), new THREE.PerspectiveCamera(), {
      theme: VISUAL,
      shadows: true,
      software: false,
    });
  });

  it('binds RenderPipeline scenePass renderTarget during legacy compileAsync and restores previous render target', async () => {
    const inputRt = new THREE.WebGLRenderTarget(32, 32);
    const pipelineHandle: StagePipelineHandle = {
      pipeline: {} as unknown as RenderPipeline,
      scenePass: {
        camera: new THREE.PerspectiveCamera(),
        renderTarget: inputRt,
      } as unknown as PassNode,
      passCount: 4,
      setCamera: vi.fn(),
    };
    setRenderPipeline(pipelineHandle);

    const observedTargets: Array<THREE.WebGLRenderTarget | null> = [];
    const { gl, compileAsync } = makeMockRenderer(() => {
      observedTargets.push(gl.getRenderTarget());
      return Promise.resolve(new THREE.Scene());
    });

    const battleGroup = new THREE.Group();
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial();
    const customDepth = new THREE.MeshDepthMaterial();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.customDepthMaterial = customDepth;
    battleGroup.add(mesh);

    await prewarmBattleGroupAsync(gl, battleGroup, new THREE.PerspectiveCamera(), {
      theme: VISUAL,
      shadows: true,
      software: false,
    });

    expect(compileAsync).toHaveBeenCalledTimes(2);
    expect(observedTargets[0]).toBe(inputRt);
    expect(observedTargets[1]).toBeNull();
    expect(gl.getRenderTarget()).toBeNull();

    geo.dispose();
    mat.dispose();
    customDepth.dispose();
    inputRt.dispose();
  });

  it('prewarms initialized WebGPURenderer with matching PassNode renderTarget, MRT, and contextNode without MeshDepthMaterial', async () => {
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
    let observedRt: THREE.RenderTarget | null = null;
    let observedMrt: MRTNode | null = null;
    let observedCtxValue: unknown = null;
    compileAsync.mockImplementation((obj: THREE.Object3D) => {
      // Never compile MeshDepthMaterial on WebGPURenderer.
      obj.traverse((child) => {
        if ('material' in child) {
          expect(child.material).not.toBeInstanceOf(THREE.MeshDepthMaterial);
        }
      });
      observedRt = getActiveRt();
      observedMrt = getActiveMrt();
      observedCtxValue = gl.contextNode.value;
      return Promise.resolve();
    });

    const battleGroup = new THREE.Group();
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial();
    battleGroup.add(new THREE.Mesh(geo, mat));

    await prewarmBattleGroupAsync(gl, battleGroup, new THREE.PerspectiveCamera(), {
      theme: VISUAL,
      shadows: true,
      software: false,
    });

    expect(compileAsync).toHaveBeenCalledTimes(1);
    expect(compileAsync).toHaveBeenCalledWith(
      battleGroup,
      expect.any(THREE.PerspectiveCamera),
      expect.any(THREE.Scene),
    );
    expect(setSize).toHaveBeenCalledWith(1280, 720);
    expect(passRt.samples).toBe(4);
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
});
