import * as THREE from 'three';
import { context } from 'three/tsl';
import type { PassNode, WebGPURenderer } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import {
  advanceRendererFrame,
  compileWithPassNodeAsync,
  formatRendererError,
  hasTimestampQuerySupport,
  isRendererContextLost,
  isRendererPrecompiling,
  isSoftwareRendererBackend,
  registerWebGPUAdapterInfo,
  setRendererTimestampTracking,
  subscribeRendererError,
  subscribeRendererLoss,
} from './stage-renderer';

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(
    type: string,
    event: Event = { type, preventDefault: vi.fn() } as unknown as Event,
  ): void {
    const set = this.listeners.get(type);
    if (set === undefined) return;
    for (const listener of Array.from(set)) {
      if (typeof listener === 'function') {
        listener(event);
      } else {
        listener.handleEvent(event);
      }
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function makeFakeWebGPURenderer(backendKind: 'webgpu' | 'webgl-fallback' = 'webgpu') {
  const dom = new FakeEventTarget();
  const prevOnDeviceLost = vi.fn();
  const prevOnError = vi.fn();
  let activeRt: THREE.RenderTarget | null = null;
  const baseCtx = context({ root: 1 });
  const backend =
    backendKind === 'webgpu'
      ? { isWebGPUBackend: true, trackTimestamp: false }
      : { isWebGLBackend: true, trackTimestamp: false };

  const compileAsync = vi.fn<(obj: THREE.Object3D) => Promise<void>>(() => Promise.resolve());

  const renderer = {
    isWebGPURenderer: true,
    backend,
    domElement: dom,
    samples: 1,
    contextNode: baseCtx,
    info: { frame: 0 },
    onDeviceLost: prevOnDeviceLost,
    onError: prevOnError,
    hasInitialized: () => true,
    hasFeature: (name: string) => name === 'timestamp-query',
    getDrawingBufferSize: (target: THREE.Vector2) => target.set(800, 600),
    getOutputBufferType: () => THREE.HalfFloatType,
    getRenderTarget: () => activeRt,
    setRenderTarget: vi.fn((rt: THREE.RenderTarget | null) => {
      activeRt = rt;
    }),
    getMRT: () => null,
    setMRT: vi.fn(),
    getContext: () => ({}),
    compileAsync,
  } as unknown as WebGPURenderer;

  return { renderer, dom, backend, baseCtx, prevOnDeviceLost, prevOnError, compileAsync };
}

describe('stage-renderer loss & error hubs', () => {
  it('fires onLost once on webgl-fallback without double-binding webglcontextlost and tracks isRendererContextLost', () => {
    const { renderer, dom, prevOnDeviceLost } = makeFakeWebGPURenderer('webgl-fallback');
    const onLost = vi.fn();
    const onRestored = vi.fn();

    const unsub = subscribeRendererLoss(renderer, { onLost, onRestored });
    // WebGLBackend itself listens to webglcontextlost and forwards to onDeviceLost,
    // so subscribeRendererLoss must NOT add a duplicate webglcontextlost DOM listener.
    expect(dom.listenerCount('webglcontextlost')).toBe(0);
    expect(dom.listenerCount('webglcontextrestored')).toBe(1);
    expect(isRendererContextLost(renderer)).toBe(false);

    renderer.onDeviceLost({
      api: 'WebGL',
      message: 'context lost',
      reason: null,
      originalEvent: null,
    });
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(prevOnDeviceLost).toHaveBeenCalledTimes(1);
    expect(isRendererContextLost(renderer)).toBe(true);

    dom.dispatch('webglcontextrestored');
    expect(onRestored).toHaveBeenCalledTimes(1);
    expect(isRendererContextLost(renderer)).toBe(false);

    unsub();
    expect(renderer.onDeviceLost).toBe(prevOnDeviceLost);
    expect(dom.listenerCount('webglcontextrestored')).toBe(0);
  });

  it('supports non-LIFO unsubscribes on subscribeRendererLoss without leaking wrappers', () => {
    const { renderer, prevOnDeviceLost } = makeFakeWebGPURenderer('webgpu');
    const firstLost = vi.fn();
    const secondLost = vi.fn();

    const unsubFirst = subscribeRendererLoss(renderer, { onLost: firstLost });
    const unsubSecond = subscribeRendererLoss(renderer, { onLost: secondLost });

    // Unsubscribe first BEFORE second (non-LIFO order).
    unsubFirst();
    renderer.onDeviceLost({
      api: 'WebGPU',
      message: 'gpu reset',
      reason: 'unknown',
      originalEvent: null,
    });
    expect(firstLost).not.toHaveBeenCalled();
    expect(secondLost).toHaveBeenCalledTimes(1);

    unsubSecond();
    expect(renderer.onDeviceLost).toBe(prevOnDeviceLost);
  });

  it('formats WebGPU error objects cleanly instead of "[object Object]" and supports non-LIFO unsubscribe', () => {
    expect(
      formatRendererError({
        api: 'WebGPU',
        type: 'GPUValidationError',
        message: 'BindGroup layout mismatch',
      }),
    ).toEqual({
      api: 'WebGPU',
      type: 'GPUValidationError',
      message: 'BindGroup layout mismatch',
      formatted: '[WebGPU GPUValidationError] BindGroup layout mismatch',
    });

    const { renderer, prevOnError } = makeFakeWebGPURenderer('webgpu');
    const seenA: string[] = [];
    const seenB: string[] = [];

    const unsubA = subscribeRendererError(renderer, (e) => seenA.push(e.formatted));
    const unsubB = subscribeRendererError(renderer, (e) => seenB.push(e.formatted));

    unsubA();
    renderer.onError({
      api: 'WebGPU',
      type: 'GPUOutOfMemoryError',
      message: 'allocation failed',
      originalEvent: null,
    } as unknown as Parameters<WebGPURenderer['onError']>[0]);

    expect(seenA).toEqual([]);
    expect(seenB).toEqual(['[WebGPU GPUOutOfMemoryError] allocation failed']);
    expect(seenB[0]).not.toContain('[object Object]');
    expect(prevOnError).toHaveBeenCalledTimes(1);

    unsubB();
    expect(renderer.onError).toBe(prevOnError);
  });
});

describe('compileWithPassNodeAsync serialization & visibility', () => {
  it('serializes overlapping compiles per renderer and reuses cached PassNode contextNode', async () => {
    const { renderer, baseCtx, compileAsync } = makeFakeWebGPURenderer('webgpu');
    const order: string[] = [];
    const seenContexts: unknown[] = [];
    let releaseFirst!: () => void;

    compileAsync
      .mockImplementationOnce((obj: THREE.Object3D) => {
        order.push(`start:1:vis=${String(obj.visible)}`);
        seenContexts.push(renderer.contextNode);
        return new Promise<void>((resolve) => {
          releaseFirst = () => {
            order.push('end:1');
            resolve();
          };
        });
      })
      .mockImplementationOnce((obj: THREE.Object3D) => {
        order.push(`start:2:vis=${String(obj.visible)}`);
        seenContexts.push(renderer.contextNode);
        return Promise.resolve().then(() => {
          order.push('end:2');
        });
      });

    const passRt = new THREE.RenderTarget(16, 16);
    const passNode = {
      renderTarget: passRt,
      options: {},
      contextNode: context({ passFlag: true }),
      getMRT: () => null,
      setSize: vi.fn(),
    } as unknown as PassNode;

    const hiddenGroup = new THREE.Group();
    hiddenGroup.visible = false;
    const cam = new THREE.PerspectiveCamera();

    expect(isRendererPrecompiling(renderer)).toBe(false);
    const p1 = compileWithPassNodeAsync(renderer, hiddenGroup, cam, null, passNode);
    const p2 = compileWithPassNodeAsync(renderer, hiddenGroup, cam, null, passNode);

    await Promise.resolve();
    await Promise.resolve();
    expect(isRendererPrecompiling(renderer)).toBe(true);
    expect(order).toEqual(['start:1:vis=true']);
    // Hidden group was restored synchronously before await so it is never presented.
    expect(hiddenGroup.visible).toBe(false);

    releaseFirst();
    await Promise.all([p1, p2]);

    expect(isRendererPrecompiling(renderer)).toBe(false);
    expect(order).toEqual(['start:1:vis=true', 'end:1', 'start:2:vis=true', 'end:2']);
    expect(seenContexts[0]).toBe(seenContexts[1]);
    expect(renderer.contextNode).toBe(baseCtx);
    passRt.dispose();
  });
});

describe('timestamp tracking, frame advance, and software detection', () => {
  it('toggles trackTimestamp on demand and advances info.frame monotonically', () => {
    const { renderer, backend } = makeFakeWebGPURenderer('webgpu');
    expect(hasTimestampQuerySupport(renderer)).toBe(false);

    const restore = setRendererTimestampTracking(renderer, true);
    expect(backend.trackTimestamp).toBe(true);
    expect(hasTimestampQuerySupport(renderer)).toBe(true);

    advanceRendererFrame(renderer);
    advanceRendererFrame(renderer);
    expect(renderer.info.frame).toBe(2);

    restore();
    expect(backend.trackTimestamp).toBe(false);
    expect(hasTimestampQuerySupport(renderer)).toBe(false);
  });

  it('detects fallback WebGPU adapter as software renderer', () => {
    const { renderer } = makeFakeWebGPURenderer('webgpu');
    expect(isSoftwareRendererBackend(renderer)).toBe(false);
    registerWebGPUAdapterInfo(renderer, { isFallbackAdapter: true, description: 'SwiftShader' });
    expect(isSoftwareRendererBackend(renderer)).toBe(true);
  });
});
