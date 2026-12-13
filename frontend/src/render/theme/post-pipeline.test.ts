import * as THREE from 'three';
import { NodeFrame, WebGPURenderer, type PassNode } from 'three/webgpu';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getSceneCameras,
  getPrewarmPassNodes,
  hasActivePostPipeline,
  syncActiveSceneCamera,
  type StagePipelineHandle,
} from '../composer-ref';
import type { AovMode } from '../lookdev/aov-debug';
import { compileWithPassNodeAsync } from '../stage-renderer-lifecycle';
import { resolvePostConfig } from './post-config';
import { createScenePasses } from './scene-passes';
import { createPostPipeline } from './post-pipeline';

class MockImage {
  onload: (() => void) | null = null;
  set src(_value: string) {
    // SMAA LUT data URIs need no browser decode in Node unit tests.
  }
}

const high = { n8ao: true, bloom: true, smaa: true, shadows: true };
const low = { n8ao: false, bloom: false, smaa: false, shadows: false };

function fixture() {
  const renderer = new WebGPURenderer({
    canvas: { width: 1280, height: 720, style: {} } as unknown as HTMLCanvasElement,
  });
  const cameras = getSceneCameras(renderer);
  const scene = new THREE.Scene();
  const pipeline = createPostPipeline(renderer, cameras);
  const configure = (settings = high, mode: AovMode = 'beauty') =>
    pipeline.configure(scene, resolvePostConfig(settings, mode).layout);
  return { renderer, cameras, scene, pipeline, configure };
}

function normalPass(handle: StagePipelineHandle): PassNode {
  const pass = handle.getPrewarmTargets?.()[1];
  if (!pass) throw new Error('missing normal pre-pass');
  return pass;
}

describe('post-processing pipeline lifecycle', () => {
  beforeEach(() => {
    vi.stubGlobal('Image', MockImage);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses the prewarmed context for normals even when drawn inside the color pass', async () => {
    const { renderer, cameras, scene } = fixture();
    const passes = createScenePasses(renderer, scene, cameras, true);
    const normal = passes.targets[1];
    if (!normal) throw new Error('missing normal pass');
    const base = renderer.contextNode;
    let warmContext: typeof base | undefined;
    const frame = new NodeFrame();
    frame.renderer = renderer;
    vi.spyOn(renderer, 'compileAsync').mockImplementation(() => {
      warmContext = renderer.contextNode;
      return Promise.resolve();
    });
    try {
      await compileWithPassNodeAsync(renderer, scene, cameras.persp, null, normal);
      expect(warmContext).toBeDefined();
      expect(warmContext).not.toBe(base);
      passes.syncFrameState(0, false, { crease: true, contactShadows: true });
      const parent = passes.scenePass.contextNode;
      if (!parent) throw new Error('missing scene AO context');
      renderer.contextNode = parent;
      const drawn: (typeof base)[] = [];
      vi.spyOn(renderer, 'render').mockImplementation(() => {
        drawn.push(renderer.contextNode);
      });
      normal.updateBefore(frame);
      expect(renderer.contextNode).toBe(parent);
      expect(drawn).toHaveLength(1);
      expect(drawn[0]).toBe(warmContext);
    } finally {
      renderer.contextNode = base;
      passes.dispose();
    }
  });

  it('keeps both scene passes through output changes and applies the active camera and world', () => {
    const { configure, renderer, pipeline, cameras, scene } = fixture();
    const initial = configure();
    const normal = normalPass(initial);
    const depth = initial.scenePass.getTextureNode('depth');
    const retired = vi.spyOn(initial.pipeline, 'dispose');
    const released = vi.spyOn(normal.renderTarget, 'dispose');
    const color = vi.spyOn(initial.scenePass.renderTarget, 'dispose');
    expect(configure({ ...high, shadows: false })).toBe(initial);
    expect(retired).not.toHaveBeenCalled();
    syncActiveSceneCamera(cameras.ortho, renderer);
    const next = configure({ ...high, bloom: false });
    expect(next.pipeline).not.toBe(initial.pipeline);
    expect(retired).toHaveBeenCalledTimes(1);
    expect(next.scenePass).toBe(initial.scenePass);
    expect(next.scenePass.getTextureNode('depth')).toBe(depth);
    expect(normalPass(next)).toBe(normal);
    const battle = new THREE.Scene();
    const cas = pipeline.configure(
      battle,
      resolvePostConfig({ ...high, smaa: false }, 'beauty').layout,
    );
    expect(cas.scenePass).toBe(initial.scenePass);
    expect(normalPass(cas)).toBe(normal);
    expect(getPrewarmPassNodes(renderer)).toHaveLength(2);
    for (const pass of getPrewarmPassNodes(renderer)) {
      expect(pass.camera).toBe(cameras.ortho);
      expect(pass.scene).toBe(battle);
    }
    expect(pipeline.configure(scene, resolvePostConfig(high, 'beauty').layout)).not.toBe(cas);
    expect(released).not.toHaveBeenCalled();
    expect(color).not.toHaveBeenCalled();
    pipeline.dispose();
    pipeline.dispose();
    expect(released).toHaveBeenCalledTimes(1);
    expect(color).toHaveBeenCalledTimes(1);
    expect(hasActivePostPipeline(renderer)).toBe(false);
  });

  it('binds an existing camera on first mount and across GTAO replacement without leaking on recovery', () => {
    const { renderer, cameras, configure, pipeline } = fixture();
    const recovered = fixture();
    try {
      syncActiveSceneCamera(cameras.ortho, renderer);
      const first = configure();
      expect(first.scenePass.camera).toBe(cameras.ortho);
      expect(normalPass(first).camera).toBe(cameras.ortho);
      expect(configure(low).scenePass.camera).toBe(cameras.ortho);
      const rebuilt = configure();
      expect(normalPass(rebuilt).camera).toBe(cameras.ortho);
      const current = recovered.configure();
      syncActiveSceneCamera(cameras.persp, renderer);
      expect(rebuilt.scenePass.camera).toBe(cameras.persp);
      expect(normalPass(rebuilt).camera).toBe(cameras.persp);
      expect(current.scenePass.camera).toBe(recovered.cameras.persp);
      expect(normalPass(current).camera).toBe(recovered.cameras.persp);
    } finally {
      pipeline.dispose();
      recovered.pipeline.dispose();
    }
  });

  it('retires scene targets on GTAO changes, keeping the MRT layout local to each renderer', () => {
    const { configure, pipeline } = fixture();
    const first = configure();
    const normal = normalPass(first);
    const layout = normal.getMRT();
    expect(layout).not.toBeNull();
    const retired = vi.spyOn(normal.renderTarget, 'dispose');
    const replacement = fixture();
    try {
      const noAo = configure({ ...high, n8ao: false });
      expect(retired).toHaveBeenCalledTimes(1);
      expect(noAo.scenePass).not.toBe(first.scenePass);
      expect(noAo.getPrewarmTargets?.()).toHaveLength(1);
      const next = normalPass(configure());
      expect(next).not.toBe(normal);
      expect(next.renderTarget).not.toBe(normal.renderTarget);
      expect(next.getMRT()).toBe(layout);
      const other = normalPass(replacement.configure());
      expect(other.getMRT()).not.toBeNull();
      expect(other.getMRT()).not.toBe(layout);
    } finally {
      pipeline.dispose();
      replacement.pipeline.dispose();
    }
  });

  it('retires successive outputs once on unmount even if the in-flight compile rejects', async () => {
    const { renderer, scene, cameras, configure, pipeline } = fixture();
    const first = configure();
    const normal = normalPass(first);
    const color = vi.spyOn(first.scenePass, 'dispose');
    const normals = vi.spyOn(normal, 'dispose');
    let reject!: (reason: Error) => void;
    const pending = new Promise<void>((_, fail) => {
      reject = fail;
    });
    const compile = vi.spyOn(renderer, 'compileAsync').mockReturnValueOnce(pending);
    const active = compileWithPassNodeAsync(renderer, scene, cameras.persp, null, normal);
    await vi.waitFor(() => {
      expect(compile).toHaveBeenCalledTimes(1);
    });
    const retired = [vi.spyOn(first.pipeline, 'dispose')];
    for (const cost of [{ ...high, bloom: false }, { ...high, smaa: false }, high]) {
      const next = configure(cost);
      retired.push(vi.spyOn(next.pipeline, 'dispose'));
    }
    pipeline.dispose();
    expect(hasActivePostPipeline(renderer)).toBe(false);
    expect(color).not.toHaveBeenCalled();
    expect(normals).not.toHaveBeenCalled();
    for (const spy of retired) expect(spy).not.toHaveBeenCalled();
    reject(new Error('lost device'));
    await expect(active).rejects.toThrow('lost device');
    await vi.waitFor(() => {
      expect(color).toHaveBeenCalledTimes(1);
    });
    expect(normals).toHaveBeenCalledTimes(1);
    for (const spy of retired) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('allows queued work on shared passes and drains output before retiring scene resources', async () => {
    const { renderer, cameras, scene, pipeline, configure } = fixture();
    const first = configure();
    const normal = normalPass(first);
    const order: string[] = [];
    const oldOutput = vi.spyOn(first.pipeline, 'dispose').mockImplementation(() => {
      order.push('first');
    });
    const release = vi.spyOn(normal, 'dispose').mockImplementation(() => {
      order.push('normal');
    });
    let resolve!: () => void;
    const pending = new Promise<void>((done) => {
      resolve = done;
    });
    const compile = vi
      .spyOn(renderer, 'compileAsync')
      .mockReturnValueOnce(pending)
      .mockResolvedValue(undefined);
    const warm = (target: PassNode) =>
      compileWithPassNodeAsync(renderer, scene, cameras.persp, null, target);
    const active = warm(first.scenePass);
    await vi.waitFor(() => {
      expect(compile).toHaveBeenCalledTimes(1);
    });
    const next = configure({ ...high, bloom: false });
    const queued = warm(normal);
    expect(oldOutput).not.toHaveBeenCalled();
    resolve();
    expect(await active).toBe(true);
    expect(await queued).toBe(true);
    await vi.waitFor(() => {
      expect(oldOutput).toHaveBeenCalledTimes(1);
    });
    expect(release).not.toHaveBeenCalled();
    vi.spyOn(next.pipeline, 'dispose').mockImplementation(() => {
      order.push('second');
    });
    const other = configure(low);
    expect(order).toEqual(['first', 'second', 'normal']);
    expect(await warm(normal)).toBe(false);
    expect(await warm(other.scenePass)).toBe(true);
    pipeline.dispose();
  });
});

describe('post-processing outputs', () => {
  beforeEach(() => {
    vi.stubGlobal('Image', MockImage);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['beauty', high, 6, 2],
    ['beauty', { ...high, smaa: false }, 6, 2],
    ['beauty', low, 2, 1],
    ['beauty', { ...low, shadows: true }, 3, 1],
    ['ao', high, 3, 2],
    ['ao', low, 2, 1],
    ['indirect', high, 4, 2],
    ['direct', high, 2, 1],
    ['normal', high, 2, 1],
    ['albedo', high, 2, 1],
    ['roughness', high, 2, 1],
    ['shadow', high, 2, 1],
  ] as const)('preserves %s passes and warmup targets with %o', (mode, cost, count, targets) => {
    const { configure, pipeline, renderer } = fixture();
    const handle = configure(cost, mode);
    expect(handle.supportsDeployPortal).toBe(mode === 'beauty');
    expect(handle.passCount).toBe(count);
    expect(handle.getPrewarmTargets?.()).toHaveLength(targets);
    expect(handle.getPrewarmTargets?.()[0]).toBe(handle.scenePass);
    expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
    pipeline.dispose();
  });
});
