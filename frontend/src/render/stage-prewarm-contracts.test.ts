import * as THREE from 'three';
import { context, mrt, output, velocity } from 'three/tsl';
import type { MRTNode, PassNode, WebGPURenderer } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBattlePrewarmTargetScene, disposeBattlePrewarmTargetScene } from './battle-prewarm';
import { setRenderPipeline } from './composer-ref';
import { prewarmHubSceneAsync } from './hub/hub-prewarm';
import { compileWithPassNodeAsync } from './stage-renderer-lifecycle';
import { VISUAL } from './theme/visual';

vi.mock('./theme/battle-env', () => ({
  getBattleSkyEnvTexture: vi.fn(() => new THREE.Texture()),
}));

function makeDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function makeContractRenderer(onCompile?: (scene: THREE.Object3D) => Promise<void>) {
  let activeRt: THREE.RenderTarget | null = null;
  let activeMrt: MRTNode | null = null;
  const baseContext = context({ baseFlag: true });
  const gl = {
    isWebGPURenderer: true,
    backend: { isWebGPUBackend: true },
    samples: 4,
    contextNode: baseContext,
    hasInitialized: () => true,
    getDrawingBufferSize: (target: THREE.Vector2) => target.set(1280, 720),
    getOutputBufferType: () => THREE.HalfFloatType,
    getRenderTarget: () => activeRt,
    setRenderTarget: vi.fn((rt: THREE.RenderTarget | null) => {
      activeRt = rt;
    }),
    getMRT: () => activeMrt,
    setMRT: vi.fn((node: MRTNode | null) => {
      activeMrt = node;
    }),
    compileAsync: vi.fn((scene: THREE.Object3D) =>
      onCompile ? onCompile(scene) : Promise.resolve(),
    ),
    onDeviceLost: () => {},
    domElement: null,
  } as unknown as WebGPURenderer;
  return {
    gl,
    baseContext,
    getActiveRt: () => activeRt,
    getActiveMrt: () => activeMrt,
    triggerLoss: () => {
      gl.onDeviceLost({
        api: 'WebGPU',
        reason: 'destroyed',
        message: 'lost',
        originalEvent: new Event('deviceLost'),
      });
    },
  };
}

describe('stage prewarm cross-module invariants', () => {
  afterEach(() => {
    setRenderPipeline(null);
  });

  it('restores RT/MRT before awaiting compileAsync and always restores contextNode on reject', async () => {
    const deferred = makeDeferred();
    let rtInsideCompile: THREE.RenderTarget | null = null;
    let mrtInsideCompile: MRTNode | null = null;
    const prevRt = new THREE.RenderTarget(4, 4);
    const prevMrt = mrt({ output });
    const passMrt = mrt({ output, velocity });
    const passRt = new THREE.RenderTarget(8, 8);
    const mergedContext = context({ merged: true });
    const passNode = {
      renderTarget: passRt,
      contextNode: context({ passFlag: true }),
      options: {},
      getMRT: () => passMrt,
      setSize: vi.fn(),
      _getContextNode: vi.fn(() => mergedContext),
    } as unknown as PassNode;

    const mock = makeContractRenderer(() => {
      rtInsideCompile = mock.getActiveRt();
      mrtInsideCompile = mock.getActiveMrt();
      return deferred.promise;
    });
    mock.gl.setRenderTarget(prevRt);
    mock.gl.setMRT(prevMrt);

    const compilePromise = compileWithPassNodeAsync(
      mock.gl,
      new THREE.Scene(),
      new THREE.PerspectiveCamera(),
      null,
      passNode,
    );
    await flushMicrotasks();

    // Three.js snapshots RT/MRT synchronously; caller restores them BEFORE compileAsync resolves.
    expect(rtInsideCompile).toBe(passRt);
    expect(mrtInsideCompile).toBe(passMrt);
    expect(mock.getActiveRt()).toBe(prevRt);
    expect(mock.getActiveMrt()).toBe(prevMrt);

    deferred.reject(new Error('compile boom'));
    await expect(compilePromise).rejects.toThrow('compile boom');
    expect(mock.gl.contextNode).toBe(mock.baseContext);
    expect(mock.getActiveRt()).toBe(prevRt);
    expect(mock.getActiveMrt()).toBe(prevMrt);
  });

  it('caches Battle prewarm targetScene matching VISUAL lights/fog and clears on loss', () => {
    const mock = makeContractRenderer();
    const s1 = buildBattlePrewarmTargetScene(mock.gl, VISUAL, true);
    const s2 = buildBattlePrewarmTargetScene(mock.gl, VISUAL, true);
    expect(s2).toBe(s1);
    expect(s1.children.some((c) => c instanceof THREE.HemisphereLight)).toBe(true);
    const suns = s1.children.filter(
      (c): c is THREE.DirectionalLight => c instanceof THREE.DirectionalLight,
    );
    expect(suns).toHaveLength(2);
    expect(suns.some((l) => l.castShadow)).toBe(true);
    if (VISUAL.background.haze !== '') {
      expect(s1.fog).toBeInstanceOf(THREE.Fog);
    }

    mock.triggerLoss();
    const s3 = buildBattlePrewarmTargetScene(mock.gl, VISUAL, false);
    expect(s3).not.toBe(s1);
    disposeBattlePrewarmTargetScene(mock.gl);
  });

  it('reveals only named hidden WarTable subtrees synchronously and restores before await settles', async () => {
    const deferred = makeDeferred();
    let warTableVisibleDuringCompile = false;
    let battleGroupVisibleDuringCompile = true;

    const scene = new THREE.Scene();
    const warTable = new THREE.Group();
    warTable.name = 'WarTableDeployPad';
    warTable.visible = false;
    const childMesh = new THREE.Mesh();
    childMesh.visible = false;
    warTable.add(childMesh);

    const battleGroup = new THREE.Group();
    battleGroup.name = 'BattleStageGroup';
    battleGroup.visible = false;
    scene.add(warTable, battleGroup);

    const mock = makeContractRenderer(() => {
      warTableVisibleDuringCompile = warTable.visible && childMesh.visible;
      battleGroupVisibleDuringCompile = battleGroup.visible;
      return deferred.promise;
    });

    const p = prewarmHubSceneAsync(mock.gl, scene, new THREE.PerspectiveCamera(), {
      software: false,
      includeHiddenWarTable: true,
    });
    await flushMicrotasks();

    expect(warTableVisibleDuringCompile).toBe(true);
    expect(battleGroupVisibleDuringCompile).toBe(false);
    // Visibility must be restored synchronously before awaiting shader completion.
    expect(warTable.visible).toBe(false);
    expect(childMesh.visible).toBe(false);

    deferred.resolve();
    await p;
  });
});
