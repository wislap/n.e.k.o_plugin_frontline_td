import { context } from 'three/tsl';
import type { PassNode, WebGPURenderer } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';
import {
  advanceRendererInfoFrame,
  disposeOwnedRttNode,
  disposeSmaaPassWithInternalRtt,
  isInternalWebGPUDeviceLost,
  isRendererInPrecompilation,
  isRttTextureNode,
  readBackendTrackTimestamp,
  readPassCachedContextNode,
  writeBackendTrackTimestamp,
} from './three-r187-internals';

describe('three-r187-internals adapter', () => {
  it('reads PassNode._getContextNode when available and falls back cleanly when absent', () => {
    const merged = context({ test: 1 });
    const renderer = {} as unknown as WebGPURenderer;
    const withGetter = {
      _getContextNode: vi.fn(() => merged),
    } as unknown as PassNode;
    const withoutGetter = {} as unknown as PassNode;

    expect(readPassCachedContextNode(withGetter, renderer)).toBe(merged);
    expect(readPassCachedContextNode(withoutGetter, renderer)).toBeUndefined();
  });

  it('detects _isDeviceLost and _precompilationState safely on arbitrary inputs', () => {
    const healthy = {} as unknown as WebGPURenderer;
    const lost = { _isDeviceLost: true } as unknown as WebGPURenderer;

    expect(isInternalWebGPUDeviceLost(healthy)).toBe(false);
    expect(isInternalWebGPUDeviceLost(lost)).toBe(true);

    expect(isRendererInPrecompilation(null)).toBe(false);
    expect(isRendererInPrecompilation({ _precompilationState: null })).toBe(false);
    expect(isRendererInPrecompilation({ _precompilationState: {} })).toBe(true);
  });

  it('reads/writes backend.trackTimestamp idempotently and advances info.frame monotonically', () => {
    const backend = { trackTimestamp: false };
    const renderer = { backend, info: { frame: 0 } } as unknown as WebGPURenderer;
    const map = new WeakMap<WebGPURenderer, number>();

    expect(readBackendTrackTimestamp(renderer)).toBe(false);
    const restore = writeBackendTrackTimestamp(renderer, true);
    expect(readBackendTrackTimestamp(renderer)).toBe(true);

    backend.trackTimestamp = false;
    restore();
    expect(backend.trackTimestamp).toBe(false);
    backend.trackTimestamp = true;
    // Second restore call is a no-op so late cleanups cannot clobber newer state.
    restore();
    expect(backend.trackTimestamp).toBe(true);

    advanceRendererInfoFrame(renderer, map);
    expect(renderer.info.frame).toBe(1);
    // Even if Three.js resets info.frame to 0, monotonic counter advances to 2.
    (renderer.info as { frame: number }).frame = 0;
    advanceRendererInfoFrame(renderer, map);
    expect(renderer.info.frame).toBe(2);
  });

  it('identifies and disposes RTTNode instances including SMAANode internal RTT', () => {
    const rttDispose = vi.fn();
    const smaaDispose = vi.fn();
    const rttNode = { isRTTNode: true, dispose: rttDispose };
    const plainNode = { isRTTNode: false, dispose: vi.fn() };

    expect(isRttTextureNode(rttNode)).toBe(true);
    expect(isRttTextureNode(plainNode)).toBe(false);
    expect(isRttTextureNode(null)).toBe(false);

    disposeOwnedRttNode(plainNode);
    expect(plainNode.dispose).not.toHaveBeenCalled();

    disposeSmaaPassWithInternalRtt({ textureNode: rttNode, dispose: smaaDispose });
    expect(rttDispose).toHaveBeenCalledTimes(1);
    expect(smaaDispose).toHaveBeenCalledTimes(1);
  });
});
