import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { installGpuInstrumentation, materialLabel, resolveSceneLayerId } from './gpu-instrument';

const EXT = { TIME_ELAPSED_EXT: 0x88bf, GPU_DISJOINT_EXT: 0x8fbb };
const QUERY_RESULT_AVAILABLE = 0x8867;

interface FakeQuery {
  id: number;
}

function createFakeRendererAndGl() {
  let nextId = 0;
  let open: FakeQuery | null = null;
  const results = new Map<number, number>();
  const deletedIds: number[] = [];

  const gl = {
    getExtension(name: string) {
      return name === 'EXT_disjoint_timer_query_webgl2' ? EXT : null;
    },
    createQuery(): object {
      return { id: nextId++ };
    },
    deleteQuery(q: object): void {
      deletedIds.push((q as FakeQuery).id);
    },
    beginQuery(_target: number, q: object): void {
      open = q as FakeQuery;
    },
    endQuery(): void {
      if (open !== null) {
        results.set(open.id, 10_000);
        open = null;
      }
    },
    getQueryParameter(q: object, pname: number): unknown {
      const ns = results.get((q as FakeQuery).id);
      if (ns === undefined) {
        return undefined;
      }
      return pname === QUERY_RESULT_AVAILABLE ? true : ns;
    },
    getParameter(pname: number): unknown {
      return pname === EXT.GPU_DISJOINT_EXT ? false : undefined;
    },
  };

  const info = {
    autoReset: true,
    reset: vi.fn(),
    render: { calls: 4, triangles: 120 },
    memory: { geometries: 2, textures: 3 },
    programs: [{}, {}],
  };
  const shadowRender = vi.fn();
  const shadowMap = { render: shadowRender };

  const renderer = {
    getContext: () => gl,
    getDrawingBufferSize: (target: THREE.Vector2) => target.set(1280, 720),
    render: vi.fn(),
    info,
    shadowMap,
  } as unknown as THREE.WebGLRenderer;

  return { renderer, info, shadowMap, shadowRender, deletedIds };
}

type FakeObject = {
  parent: FakeObject | null;
  userData: Record<string, unknown>;
};

const obj = (
  userData: Record<string, unknown> = {},
  parent: FakeObject | null = null,
): FakeObject => ({
  parent,
  userData,
});

describe('resolveSceneLayerId', () => {
  it('finds the nearest ancestor carrying sceneLayerId', () => {
    const tagged = obj({ sceneLayerId: 'units' });
    const mid = obj({}, tagged);
    const leaf = obj({}, mid);
    expect(resolveSceneLayerId(leaf)).toBe('units');
    expect(resolveSceneLayerId(tagged)).toBe('units');
  });

  it('uses the nearest tag when nested groups both carry ids', () => {
    const outer = obj({ sceneLayerId: 'terrain' });
    const inner = obj({ sceneLayerId: 'overlay' }, outer);
    expect(resolveSceneLayerId(obj({}, inner))).toBe('overlay');
  });

  it('falls back to shell outside the registry layers', () => {
    const root = obj({});
    const leaf = obj({}, root);
    expect(resolveSceneLayerId(leaf)).toBe('shell');
    expect(resolveSceneLayerId(root)).toBe('shell');
  });
});

describe('materialLabel', () => {
  it('prefers an authored material name over the type', () => {
    expect(materialLabel({ name: 'coverRing', type: 'MeshBasicMaterial' })).toBe('coverRing');
  });

  it('falls back to the material type', () => {
    expect(materialLabel({ name: '', type: 'MeshStandardMaterial' })).toBe('MeshStandardMaterial');
    expect(materialLabel({ type: 'MeshDepthMaterial' })).toBe('MeshDepthMaterial');
  });

  it('handles arrays and missing material', () => {
    expect(materialLabel([{ type: 'MeshBasicMaterial' }])).toBe('multi');
    expect(materialLabel(null)).toBe('none');
  });
});

describe('installGpuInstrumentation perObject gate', () => {
  it('defaults perObject to false and skips scene.traverse in endFrame', () => {
    const { renderer } = createFakeRendererAndGl();
    const scene = new THREE.Scene();
    const group = new THREE.Group();
    group.userData['sceneLayerId'] = 'units';
    const mesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ name: 'unitMat' }),
    );
    const origBefore: unknown = Reflect.get(mesh, 'onBeforeRender');
    const origAfter: unknown = Reflect.get(mesh, 'onAfterRender');
    group.add(mesh);
    scene.add(group);

    const traverseSpy = vi.spyOn(scene, 'traverse');
    const instr = installGpuInstrumentation(renderer, scene);

    expect(traverseSpy).not.toHaveBeenCalled();
    expect(Reflect.get(mesh, 'onBeforeRender')).toBe(origBefore);
    expect(Reflect.get(mesh, 'onAfterRender')).toBe(origAfter);

    instr.beginFrame();
    instr.endFrame();

    expect(traverseSpy).not.toHaveBeenCalled();
    expect(Reflect.get(mesh, 'onBeforeRender')).toBe(origBefore);
    instr.uninstall();
  });

  it('wraps objects when setPerObject(true) and restores/resets cleanly on false -> true -> uninstall', () => {
    const { renderer, info, shadowRender, deletedIds } = createFakeRendererAndGl();
    const scene = new THREE.Scene();
    const group = new THREE.Group();
    group.userData['sceneLayerId'] = 'structures';
    const mesh = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ name: 'padMat' }),
    );
    const origBefore: unknown = Reflect.get(mesh, 'onBeforeRender');
    const origAfter: unknown = Reflect.get(mesh, 'onAfterRender');
    group.add(mesh);
    scene.add(group);

    const traverseSpy = vi.spyOn(scene, 'traverse');
    const instr = installGpuInstrumentation(renderer, scene);

    instr.setPerObject(true);
    expect(traverseSpy).toHaveBeenCalledTimes(1);
    expect(Reflect.get(mesh, 'onBeforeRender')).not.toBe(origBefore);
    expect(Reflect.get(mesh, 'onAfterRender')).not.toBe(origAfter);

    const camera = new THREE.PerspectiveCamera();
    const geo = mesh.geometry;
    const mat = mesh.material;

    instr.beginFrame();
    mesh.onBeforeRender(renderer, scene, camera, geo, mat, group);
    mesh.onAfterRender(renderer, scene, camera, geo, mat, group);
    instr.endFrame();

    // Next frame commits frame 0.
    instr.beginFrame();
    instr.endFrame();

    let snap = instr.profiler.snapshot();
    expect(snap.labels.some((l) => l.label === 'structures/padMat')).toBe(true);

    // Toggle off: restores original callbacks, stops traverse, clears history.
    traverseSpy.mockClear();
    instr.setPerObject(false);
    expect(Reflect.get(mesh, 'onBeforeRender')).toBe(origBefore);
    expect(Reflect.get(mesh, 'onAfterRender')).toBe(origAfter);
    snap = instr.profiler.snapshot();
    expect(snap.labels).toEqual([]);

    instr.beginFrame();
    instr.endFrame();
    expect(traverseSpy).not.toHaveBeenCalled();

    // Re-enable: wraps again cleanly (wrappedObjects reset).
    instr.setPerObject(true);
    expect(Reflect.get(mesh, 'onBeforeRender')).not.toBe(origBefore);

    // Uninstall restores both objects and shadow/info wrappers and disposes profiler.
    instr.uninstall();
    expect(Reflect.get(mesh, 'onBeforeRender')).toBe(origBefore);
    expect(Reflect.get(mesh, 'onAfterRender')).toBe(origAfter);
    expect(info.autoReset).toBe(true);
    expect(Reflect.get(renderer.shadowMap, 'render')).toBe(shadowRender);
    expect(deletedIds.length).toBeGreaterThan(0);
  });

  it('enables opt-in trackTimestamp, advances info.frame monotonically, and skips perObject traverse on WebGPURenderer', async () => {
    const info = {
      autoReset: true,
      frame: 0,
      reset: vi.fn(),
      render: { drawCalls: 19, triangles: 4200, calls: 2, frameCalls: 2 },
      compute: { calls: 0, frameCalls: 0, timestamp: 0 },
      memory: {
        programs: 7,
        geometries: 11,
        textures: 5,
        renderTargets: 2,
        total: 65_536,
      },
    };
    const backend = { isWebGPUBackend: true, trackTimestamp: false };
    const webgpuRenderer = {
      isWebGPURenderer: true,
      backend,
      hasInitialized: () => true,
      hasFeature: (name: string) => name === 'timestamp-query',
      resolveTimestampsAsync: vi.fn(() => Promise.resolve(2.5)),
      getDrawingBufferSize: (target: THREE.Vector2) => target.set(1920, 1080),
      getContext: () => ({}),
      shadowMap: { enabled: true, transmitted: false, type: THREE.PCFShadowMap },
      info,
    } as unknown as WebGPURenderer;

    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    scene.add(mesh);
    const origBefore: unknown = Reflect.get(mesh, 'onBeforeRender');
    const traverseSpy = vi.spyOn(scene, 'traverse');

    const instr = installGpuInstrumentation(webgpuRenderer, scene, { perObject: true });
    expect(backend.trackTimestamp).toBe(true);
    expect(instr.profiler.available).toBe(true);
    expect(instr.profiler.supportsPerObject).toBe(false);
    expect(traverseSpy).not.toHaveBeenCalled();
    expect(Reflect.get(mesh, 'onBeforeRender')).toBe(origBefore);

    instr.setPerObject(true);
    expect(traverseSpy).not.toHaveBeenCalled();

    expect(instr.readPerfSnapshot()).toEqual({
      backend: 'webgpu',
      drawCalls: 19,
      triangles: 4200,
      calls: 2,
      frameCalls: 2,
      programs: 7,
      geometries: 11,
      textures: 5,
      renderTargets: 2,
      totalMemoryBytes: 65_536,
      drawingBufferWidth: 1920,
      drawingBufferHeight: 1080,
    });

    instr.beginFrame();
    expect(info.frame).toBe(1);
    instr.endFrame();
    expect(traverseSpy).not.toHaveBeenCalled();

    instr.beginFrame();
    expect(info.frame).toBe(2);
    instr.endFrame();

    await Promise.resolve();
    await Promise.resolve();

    const snap = instr.profiler.snapshot();
    expect(snap.available).toBe(true);
    expect(snap.labels.some((l) => l.label === 'frame' && l.ms === 2.5)).toBe(true);
    instr.uninstall();
    expect(info.autoReset).toBe(true);
    expect(backend.trackTimestamp).toBe(false);
    mesh.geometry.dispose();
    mesh.material.dispose();
  });
});
