import * as THREE from 'three';
import { context, mrt, output, velocity } from 'three/tsl';
import type { MRTNode, PassNode, RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isBootPrewarmRenderGated, usePreloadStore } from '../client/preload-store';
import { prewarmBattleGroupAsync } from './battle-prewarm';
import { setRenderPipeline } from './composer-ref';
import { prewarmHubSceneAsync } from './hub/hub-prewarm';
import { compileWithPassNodeAsync } from './stage-renderer-lifecycle';
import { HUB_TONE_EXPOSURE } from './theme/stage-tone';

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function makeDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeContractRenderer(onCompile?: (scene: THREE.Object3D) => Promise<void>) {
  let activeRt: THREE.RenderTarget | null = null;
  let activeMrt: MRTNode | null = null;
  const baseContext = context({ baseFlag: true });
  const compileAsync = vi.fn<
    (obj: THREE.Object3D, cam?: THREE.Camera, target?: THREE.Scene | null) => Promise<void>
  >((scene: THREE.Object3D) => (onCompile ? onCompile(scene) : Promise.resolve()));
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
    compileAsync,
    onDeviceLost: () => {},
    domElement: null,
  } as unknown as WebGPURenderer;
  return {
    gl,
    compileAsync,
    baseContext,
    getActiveRt: () => activeRt,
    getActiveMrt: () => activeMrt,
  };
}

describe('stage prewarm cross-module invariants', () => {
  afterEach(() => {
    setRenderPipeline(null);
    usePreloadStore.getState().reset();
  });

  it('gates live PostEffects frames throughout boot asset/VRM/shader prewarm until hub_shaders finishes', () => {
    const store = usePreloadStore.getState();
    const sid = store.beginBoot(false);
    expect(isBootPrewarmRenderGated(usePreloadStore.getState())).toBe(true);

    store.completeTask('storage', false, sid);
    store.completeTask('bridge_scene', false, sid);
    store.completeTask('war_table_glb', false, sid);
    store.completeTask('holo_props_glb', false, sid);
    expect(isBootPrewarmRenderGated(usePreloadStore.getState())).toBe(true);

    store.completeTask('vrm_avatar', false, sid);
    expect(isBootPrewarmRenderGated(usePreloadStore.getState())).toBe(true);

    store.completeTask('hub_shaders', false, sid);
    expect(isBootPrewarmRenderGated(usePreloadStore.getState())).toBe(false);

    store.completeTask('steady_frame', false, sid);
    store.finishExit(sid);
    expect(isBootPrewarmRenderGated(usePreloadStore.getState())).toBe(false);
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

  it('prewarms the isolated real battleScene directly without synthetic targetScene drift', async () => {
    const mock = makeContractRenderer();
    const passRt = new THREE.RenderTarget(8, 8);
    const scenePass = {
      camera: new THREE.PerspectiveCamera(),
      renderTarget: passRt,
      options: {},
      contextNode: null,
      getMRT: () => null,
      setSize: vi.fn(),
    } as unknown as PassNode;
    setRenderPipeline({
      pipeline: {} as unknown as RenderPipeline,
      scenePass,
      passCount: 2,
      setCamera: vi.fn(),
      setScene: vi.fn(),
    });

    const battleScene = new THREE.Scene();
    battleScene.fog = new THREE.Fog('#112233', 10, 100);
    await prewarmBattleGroupAsync(mock.gl, battleScene, new THREE.PerspectiveCamera(), {
      software: false,
    });

    expect(mock.compileAsync).toHaveBeenCalledTimes(1);
    expect(mock.compileAsync.mock.calls[0]?.[0]).toBe(battleScene);
    expect(mock.compileAsync.mock.calls[0]?.[2]).toBeNull();
    expect(HUB_TONE_EXPOSURE).toBeGreaterThan(1);
    passRt.dispose();
  });

  it('prewarms all stage pass targets returned by getPrewarmPassNodes() in order (scenePass + normalPre)', async () => {
    const order: string[] = [];
    const sceneRt = new THREE.RenderTarget(8, 8);
    const normalRt = new THREE.RenderTarget(4, 4);
    const sceneMrt = mrt({ output });
    const normalMrt = mrt({ output });
    const scenePass = {
      camera: new THREE.PerspectiveCamera(),
      renderTarget: sceneRt,
      options: {},
      contextNode: null,
      getMRT: () => sceneMrt,
      setSize: vi.fn(),
    } as unknown as PassNode;
    const normalPre = {
      camera: new THREE.PerspectiveCamera(),
      renderTarget: normalRt,
      options: {},
      contextNode: context({ ftdNormalPre: true }),
      getMRT: () => normalMrt,
      setSize: vi.fn(),
    } as unknown as PassNode;

    const mock = makeContractRenderer(() => {
      const rt = mock.getActiveRt();
      order.push(rt === sceneRt ? 'scenePass' : rt === normalRt ? 'normalPre' : 'other');
      return Promise.resolve();
    });

    setRenderPipeline({
      pipeline: {} as unknown as RenderPipeline,
      scenePass,
      passCount: 3,
      setCamera: vi.fn(),
      setScene: vi.fn(),
      getPrewarmTargets: () => [scenePass, normalPre],
    });

    await prewarmBattleGroupAsync(mock.gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
    });

    expect(order).toEqual(['scenePass', 'normalPre']);
    sceneRt.dispose();
    normalRt.dispose();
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
