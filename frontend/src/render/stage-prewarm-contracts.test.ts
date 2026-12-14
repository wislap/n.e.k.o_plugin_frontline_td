import * as THREE from 'three';
import { context, mrt, output, velocity } from 'three/tsl';
import type { MRTNode, PassNode, RenderPipeline, WebGPURenderer } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isBootPrewarmRenderGated, usePreloadStore } from '../client/preload-store';
import { useHubStageStore } from '../client/hub-stage-store';
import { contentId } from '../core/index';
import {
  hasBattleLayers,
  mountBattleLayers,
  isDeployingMatch,
  startBattlePrewarm,
} from './deploy-prewarm';
import {
  resetStageDiveState,
  stageCameraOwnerState,
  stageDiveState,
} from './stage-transition-state';
import { prewarmBattleGroupAsync } from './battle-prewarm';
import { setRenderPipeline } from './composer-ref';
import { prewarmHubSceneAsync } from './hub/hub-prewarm';
import {
  compileWithPassNodeAsync,
  drawWithIdlePassContext,
  schedulePassNodeDisposal,
  waitForLostRendererCompiles,
} from './stage-renderer-lifecycle';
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
    transparent: true,
    opaque: true,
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
    setRenderPipeline(
      {
        pipeline: {} as unknown as RenderPipeline,
        scenePass,
        passCount: 2,
        setCamera: vi.fn(),
      },
      mock.gl,
    );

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

    setRenderPipeline(
      {
        pipeline: {} as unknown as RenderPipeline,
        scenePass,
        passCount: 3,
        setCamera: vi.fn(),
        getPrewarmTargets: () => [scenePass, normalPre],
      },
      mock.gl,
    );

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

  it('syncs PassNode transparent/opaque flags during compileAsync and restores them before await settles', async () => {
    const deferred = makeDeferred();
    let transparentDuringCompile: boolean | undefined;
    let opaqueDuringCompile: boolean | undefined;

    const normalRt = new THREE.RenderTarget(4, 4);
    const normalPre = {
      renderTarget: normalRt,
      transparent: false,
      opaque: true,
      contextNode: context({ ftdNormalPre: true }),
      options: {},
      getMRT: () => null,
      setSize: vi.fn(),
    } as unknown as PassNode;

    const mock = makeContractRenderer(() => {
      transparentDuringCompile = mock.gl.transparent;
      opaqueDuringCompile = mock.gl.opaque;
      return deferred.promise;
    });

    const p = compileWithPassNodeAsync(
      mock.gl,
      new THREE.Scene(),
      new THREE.PerspectiveCamera(),
      null,
      normalPre,
    );
    await flushMicrotasks();

    expect(transparentDuringCompile).toBe(false);
    expect(opaqueDuringCompile).toBe(true);
    // Restored synchronously before awaiting async shader build so live frames keep transparent draws.
    expect(mock.gl.transparent).toBe(true);
    expect(mock.gl.opaque).toBe(true);

    deferred.resolve();
    await p;
    normalRt.dispose();
  });

  it('reveals deduplicated unique hidden Battle variants synchronously on scenePass while keeping normalPre strictly to visible tick-0 meshes and skipping debug-hidden layers and empty geometries', async () => {
    const deferred = makeDeferred();
    const battleScene = new THREE.Scene();

    const visibleMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    );
    visibleMesh.frustumCulled = true;
    battleScene.add(visibleMesh);

    const activeLayer = new THREE.Group();
    activeLayer.userData['sceneLayerId'] = 'squads.commandOrder';
    const glyphTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const glyphTex2 = new THREE.DataTexture(new Uint8Array([128, 200, 255, 255]), 1, 1);
    const hiddenParent = new THREE.Group();
    hiddenParent.visible = false;
    const hiddenMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ visible: false, transparent: true, map: glyphTex }),
    );
    hiddenMesh.visible = false;
    hiddenMesh.frustumCulled = true;
    // Duplicate sibling inside hiddenParent sharing hiddenMesh.material (visible=true locally)
    // must stay suppressed when hiddenParent is opened for hiddenMesh.
    const duplicateSiblingMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      hiddenMesh.material,
    );
    duplicateSiblingMesh.visible = true;
    // Distinct material instance with identical textured MeshBasicMaterial program flags
    // inside hiddenParent must ALSO stay suppressed (shader-program deduplication, not just UUID).
    const cloneProgramSiblingMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ transparent: true, map: glyphTex2 }),
    );
    cloneProgramSiblingMesh.visible = true;
    hiddenParent.add(hiddenMesh, duplicateSiblingMesh, cloneProgramSiblingMesh);

    const opaqueHiddenGroup = new THREE.Group();
    opaqueHiddenGroup.visible = false;
    const opaqueHiddenMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ transparent: false, map: glyphTex }),
    );
    opaqueHiddenMesh.visible = false;
    opaqueHiddenGroup.add(opaqueHiddenMesh);

    // Trivial flat unlit primitives stay skipped so Deploy Dive only compiles heavy TSL/textured hidden variants.
    const flatUnlitHiddenMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ transparent: true, color: 0xff0000 }),
    );
    flatUnlitHiddenMesh.visible = false;

    const emptyGeoMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    emptyGeoMesh.visible = false;
    activeLayer.add(hiddenParent, opaqueHiddenGroup, flatUnlitHiddenMesh, emptyGeoMesh);

    const debugHiddenLayer = new THREE.Group();
    debugHiddenLayer.userData['sceneLayerId'] = 'logistics.overlay';
    debugHiddenLayer.visible = false;
    const debugHiddenChild = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    );
    debugHiddenChild.visible = false;
    debugHiddenLayer.add(debugHiddenChild);

    battleScene.add(activeLayer, debugHiddenLayer);

    const sceneRt = new THREE.RenderTarget(8, 8);
    const normalRt = new THREE.RenderTarget(4, 4);
    const scenePass = {
      renderTarget: sceneRt,
      transparent: true,
      opaque: true,
      contextNode: null,
      options: {},
      getMRT: () => null,
      setSize: vi.fn(),
    } as unknown as PassNode;
    const normalPre = {
      renderTarget: normalRt,
      transparent: false,
      opaque: true,
      contextNode: context({ ftdNormalPre: true }),
      options: {},
      getMRT: () => null,
      setSize: vi.fn(),
    } as unknown as PassNode;
    const pipeline = {
      pipeline: {} as unknown as RenderPipeline,
      scenePass,
      passCount: 2,
      setCamera: vi.fn(),
      getPrewarmTargets: () => [scenePass, normalPre],
    };

    const snapshotsPerPass: Array<{
      visibleMeshCulled: boolean;
      parentVis: boolean;
      meshVis: boolean;
      matVis: boolean;
      culled: boolean;
      dupSiblingVis: boolean;
      cloneSiblingVis: boolean;
      opaqueGroupVis: boolean;
      opaqueMeshVis: boolean;
      flatUnlitVis: boolean;
      emptyVis: boolean;
      debugVis: boolean;
    }> = [];

    const mock = makeContractRenderer(() => {
      snapshotsPerPass.push({
        visibleMeshCulled: visibleMesh.frustumCulled,
        parentVis: hiddenParent.visible,
        meshVis: hiddenMesh.visible,
        matVis: hiddenMesh.material.visible,
        culled: hiddenMesh.frustumCulled,
        dupSiblingVis: duplicateSiblingMesh.visible,
        cloneSiblingVis: cloneProgramSiblingMesh.visible,
        opaqueGroupVis: opaqueHiddenGroup.visible,
        opaqueMeshVis: opaqueHiddenMesh.visible,
        flatUnlitVis: flatUnlitHiddenMesh.visible,
        emptyVis: emptyGeoMesh.visible,
        debugVis: debugHiddenChild.visible,
      });
      return snapshotsPerPass.length === 3 ? deferred.promise : Promise.resolve();
    });

    // Explicit opt-out (`includeHiddenLayers: false`) keeps mode-hidden subtrees un-revealed while disabling frustumCulled on visibleMesh.
    let arrivalSnapshot: {
      visibleMeshCulled: boolean;
      parentVis: boolean;
      opaqueGroupVis: boolean;
    } | null = null;
    const arrivalMock = makeContractRenderer(() => {
      arrivalSnapshot ??= {
        visibleMeshCulled: visibleMesh.frustumCulled,
        parentVis: hiddenParent.visible,
        opaqueGroupVis: opaqueHiddenGroup.visible,
      };
      return Promise.resolve();
    });
    setRenderPipeline(pipeline, mock.gl);
    setRenderPipeline(pipeline, arrivalMock.gl);
    await prewarmBattleGroupAsync(arrivalMock.gl, battleScene, new THREE.PerspectiveCamera(), {
      software: false,
      includeHiddenLayers: false,
    });
    expect(arrivalSnapshot).toEqual({
      visibleMeshCulled: false,
      parentVis: false,
      opaqueGroupVis: false,
    });
    expect(visibleMesh.frustumCulled).toBe(true);

    // Default (`includeHiddenLayers` omitted -> true) runs two-phase priority prewarm:
    // Phase 1 warms arrival-critical visible meshes across [scenePass, normalPre] FIRST,
    // then Phase 2 warms deduplicated heavy hidden variants across [scenePass, normalPre].
    const p = prewarmBattleGroupAsync(mock.gl, battleScene, new THREE.PerspectiveCamera(), {
      software: false,
    });
    for (let tick = 0; tick < 20 && snapshotsPerPass.length < 3; tick += 1) {
      await flushMicrotasks();
    }

    // Phase 1 (passes 0 & 1): arrival-critical visible meshes only (`frustumCulled = false`), hidden untouched.
    expect(snapshotsPerPass[0]?.parentVis).toBe(false);
    expect(snapshotsPerPass[0]?.visibleMeshCulled).toBe(false);
    expect(snapshotsPerPass[1]?.parentVis).toBe(false);
    expect(snapshotsPerPass[1]?.visibleMeshCulled).toBe(false);

    // Phase 2 Pass 3 (scenePass): reveals hiddenMesh + opaqueHiddenMesh, suppresses duplicate & same-program siblings, skips flatUnlit, empty & debug-hidden.
    expect(snapshotsPerPass[2]).toEqual({
      visibleMeshCulled: false,
      parentVis: true,
      meshVis: true,
      matVis: true,
      culled: false,
      dupSiblingVis: false,
      cloneSiblingVis: false,
      opaqueGroupVis: true,
      opaqueMeshVis: true,
      flatUnlitVis: false,
      emptyVis: false,
      debugVis: false,
    });
    // Restored synchronously before await settles.
    expect(hiddenParent.visible).toBe(false);
    expect(hiddenMesh.visible).toBe(false);
    expect(hiddenMesh.material.visible).toBe(false);
    expect(hiddenMesh.frustumCulled).toBe(true);
    expect(duplicateSiblingMesh.visible).toBe(true);
    expect(cloneProgramSiblingMesh.visible).toBe(true);
    expect(opaqueHiddenGroup.visible).toBe(false);
    expect(opaqueHiddenMesh.visible).toBe(false);
    expect(visibleMesh.frustumCulled).toBe(true);

    deferred.resolve();
    await p;

    // Phase 2 Pass 4 (normalPre, transparent === false): skips transparent hiddenParent/hiddenMesh while revealing opaqueHiddenMesh!
    expect(snapshotsPerPass[3]).toEqual({
      visibleMeshCulled: false,
      parentVis: false,
      meshVis: false,
      matVis: false,
      culled: true,
      dupSiblingVis: true,
      cloneSiblingVis: true,
      opaqueGroupVis: true,
      opaqueMeshVis: true,
      flatUnlitVis: false,
      emptyVis: false,
      debugVis: false,
    });
    expect(opaqueHiddenGroup.visible).toBe(false);
    expect(opaqueHiddenMesh.visible).toBe(false);
    expect(mock.compileAsync).toHaveBeenCalledTimes(4);

    glyphTex.dispose();
    glyphTex2.dispose();
    flatUnlitHiddenMesh.geometry.dispose();
    flatUnlitHiddenMesh.material.dispose();
    cloneProgramSiblingMesh.geometry.dispose();
    cloneProgramSiblingMesh.material.dispose();
    opaqueHiddenMesh.geometry.dispose();
    opaqueHiddenMesh.material.dispose();
    duplicateSiblingMesh.geometry.dispose();
    sceneRt.dispose();
    normalRt.dispose();
    visibleMesh.geometry.dispose();
    visibleMesh.material.dispose();
    hiddenMesh.geometry.dispose();
    hiddenMesh.material.dispose();
    debugHiddenChild.geometry.dispose();
    debugHiddenChild.material.dispose();
  });

  it('disposes PassNodes synchronously when idle and defers disposal until in-flight compileAsync drains', async () => {
    const idleMock = makeContractRenderer();
    const idleRt = new THREE.RenderTarget(4, 4);
    const idlePass = {
      renderTarget: idleRt,
      contextNode: null,
      options: {},
      getMRT: () => null,
      setSize: vi.fn(),
    } as unknown as PassNode;
    let idleDisposed = false;
    schedulePassNodeDisposal(idleMock.gl, [idlePass], () => {
      idleDisposed = true;
      idleRt.dispose();
    });
    expect(idleDisposed).toBe(true);

    const deferred1 = makeDeferred();
    const deferred2 = makeDeferred();
    let compileCallIdx = 0;
    const busyMock = makeContractRenderer(() => {
      compileCallIdx += 1;
      return compileCallIdx === 1 ? deferred1.promise : deferred2.promise;
    });
    const busyRt = new THREE.RenderTarget(8, 8);
    const nextRt = new THREE.RenderTarget(8, 8);
    const busyPass = {
      renderTarget: busyRt,
      contextNode: null,
      options: {},
      getMRT: () => null,
      setSize: vi.fn(),
    } as unknown as PassNode;
    const nextPass = {
      renderTarget: nextRt,
      contextNode: null,
      options: {},
      getMRT: () => null,
      setSize: vi.fn(),
    } as unknown as PassNode;

    const firstCompile = compileWithPassNodeAsync(
      busyMock.gl,
      new THREE.Scene(),
      new THREE.PerspectiveCamera(),
      null,
      busyPass,
    );
    await flushMicrotasks();
    expect(busyMock.compileAsync).toHaveBeenCalledTimes(1);

    const draw = vi.fn();
    expect(drawWithIdlePassContext(busyMock.gl, nextPass, draw)).toBe(false);
    let busyDisposedCount = 0;
    schedulePassNodeDisposal(busyMock.gl, [busyPass], () => {
      busyDisposedCount += 1;
      busyRt.dispose();
    });
    // Must NOT destroy renderTarget depthTexture while compileAsync is still in flight!
    expect(busyDisposedCount).toBe(0);

    // Enqueue a second compile on a newly-built pipeline (rapid post-FX toggle mid-prewarm)
    // plus a skipped compile targeting the retired PassNode.
    const skippedCompile = compileWithPassNodeAsync(
      busyMock.gl,
      new THREE.Scene(),
      new THREE.PerspectiveCamera(),
      null,
      busyPass,
    );
    const chainedCompile = compileWithPassNodeAsync(
      busyMock.gl,
      new THREE.Scene(),
      new THREE.PerspectiveCamera(),
      null,
      nextPass,
    );

    deferred1.resolve();
    await firstCompile;
    await skippedCompile;
    await flushMicrotasks();

    // Queue still has `chainedCompile` in flight — disposal waits until full queue drain!
    expect(busyMock.compileAsync).toHaveBeenCalledTimes(2);
    expect(busyDisposedCount).toBe(0);

    deferred2.resolve();
    await chainedCompile;
    await flushMicrotasks();

    expect(busyDisposedCount).toBe(1);
    expect(drawWithIdlePassContext(busyMock.gl, busyPass, draw)).toBe(false);
    expect(drawWithIdlePassContext(busyMock.gl, nextPass, draw)).toBe(true);
    expect(draw).toHaveBeenCalledOnce();
    nextRt.dispose();
  });
});

describe('deploy prewarm ownership', () => {
  const sector = contentId('frontline_td:sector_proto_01');

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useHubStageStore.getState().reset();
    resetStageDiveState(-1);
    stageCameraOwnerState.owner = 'hub';
  });

  it.each(['completed', 'rejected', 'stalled'] as const)(
    'keeps the lost Canvas alive for a %s compile with a bounded wait',
    async (mode) => {
      vi.useFakeTimers();
      try {
        const running = makeDeferred();
        const { gl } = makeContractRenderer(() => running.promise);
        const work = compileWithPassNodeAsync(
          gl,
          new THREE.Scene(),
          new THREE.PerspectiveCamera(),
          null,
          null,
        );
        await flushMicrotasks();
        const rebuild = vi.fn();
        const wait = waitForLostRendererCompiles(gl, 2500).then(rebuild);
        await vi.advanceTimersByTimeAsync(100);
        expect(rebuild).not.toHaveBeenCalled();
        if (mode === 'completed') running.resolve();
        if (mode === 'rejected') running.reject(new Error('device lost'));
        if (mode === 'stalled') await vi.advanceTimersByTimeAsync(2400);
        await wait;
        expect(rebuild).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
        running.resolve();
        await work.catch(() => undefined);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('rejects queued hidden hub work when deployment wins the renderer queue', async () => {
    const running = makeDeferred();
    const { gl, compileAsync } = makeContractRenderer(() => running.promise);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const live = compileWithPassNodeAsync(gl, scene, camera, null, null);
    await flushMicrotasks();
    const queued = prewarmHubSceneAsync(gl, scene, camera, {
      software: false,
      includeHiddenWarTable: true,
    });
    useHubStageStore.getState().beginDeployDive(sector, false, 3);
    running.resolve();
    expect(await live).toBe(true);
    expect(await queued).toBe(false);
    expect(compileAsync).toHaveBeenCalledTimes(1);
  });

  it('does not start a second warmup on exit-rise or for a different match', () => {
    const stage = useHubStageStore.getState();
    stage.beginDeployDive(sector, false, 3);
    expect(isDeployingMatch(useHubStageStore.getState(), 3)).toBe(true);
    expect(isDeployingMatch(useHubStageStore.getState(), 2)).toBe(false);
    stage.finishDeployDive();
    stage.beginExitRise();
    expect(isDeployingMatch(useHubStageStore.getState(), 3)).toBe(false);
  });

  it('isolates battle layer mounts from stale cleanup, renderer recovery and director reset', () => {
    const renderer = {};
    const old = mountBattleLayers(renderer, 1);
    resetStageDiveState(1);
    expect(hasBattleLayers(renderer, 1)).toBe(true);
    expect(hasBattleLayers({}, 1)).toBe(false);
    expect(hasBattleLayers(renderer, 2)).toBe(false);
    const current = mountBattleLayers(renderer, 2);
    old();
    expect(hasBattleLayers(renderer, 2)).toBe(true);
    current();
    expect(hasBattleLayers(renderer, 2)).toBe(false);
  });

  it.each(['late', 'rejected', 'cancelled'] as const)(
    'handles %s compilation after both instance seed frames',
    async (mode) => {
      const frames: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      const running = makeDeferred();
      const { gl, compileAsync } = makeContractRenderer(() => running.promise);
      const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const stage = useHubStageStore.getState();
      stage.beginDeployDive(sector, false, 3);
      resetStageDiveState(3);
      const cancel = startBattlePrewarm({
        gl,
        scene: new THREE.Scene(),
        matchKey: 3,
        width: 64,
        height: 64,
      });
      frames.shift()?.(16);
      await flushMicrotasks();
      expect(compileAsync).not.toHaveBeenCalled();
      expect(hasBattleLayers(gl, 3)).toBe(false);
      frames.shift()?.(32);
      await flushMicrotasks();
      expect(hasBattleLayers(gl, 3)).toBe(true);
      expect(compileAsync).toHaveBeenCalledTimes(1);
      if (mode === 'cancelled') cancel();
      if (mode === 'late') {
        stage.beginDeployDive(sector, false, 4);
        resetStageDiveState(4);
      }
      running.reject(new Error('shader failed'));
      await flushMicrotasks(12);
      expect(stageDiveState.prewarm).toBe(mode === 'rejected' ? 'degraded' : null);
      expect(warning).toHaveBeenCalledTimes(mode === 'rejected' ? 1 : 0);
      cancel();
      expect(hasBattleLayers(gl, 3)).toBe(false);
    },
  );
});
