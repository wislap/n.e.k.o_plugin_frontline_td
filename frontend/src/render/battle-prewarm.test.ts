import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectComposerRef } from './composer-ref';
import { buildBattlePrewarmTargetScene, prewarmBattleGroupAsync } from './battle-prewarm';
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

describe('battle-prewarm', () => {
  afterEach(() => {
    effectComposerRef.current = null;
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

  it('returns immediately on software renderers, aborted signals, or missing compileAsync', async () => {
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

  it('binds EffectComposer inputBuffer during compileAsync and restores previous render target', async () => {
    const inputRt = new THREE.WebGLRenderTarget(32, 32);
    effectComposerRef.current = {
      inputBuffer: inputRt,
    } as unknown as typeof effectComposerRef.current;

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
});
