import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectComposerRef } from '../composer-ref';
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
    effectComposerRef.current = null;
  });

  it('skips compilation on software renderers or aborted signals', async () => {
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
  });

  it('binds EffectComposer inputBuffer during compileAsync and restores previous target', async () => {
    const inputRt = new THREE.WebGLRenderTarget(16, 16);
    effectComposerRef.current = {
      inputBuffer: inputRt,
    } as unknown as typeof effectComposerRef.current;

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

  it('falls back to synchronous gl.compile when compileAsync is unavailable', async () => {
    const { gl, compile } = makeMockRenderer({ hasAsync: false, hasSync: true });
    await prewarmHubSceneAsync(gl, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      software: false,
    });
    expect(compile).toHaveBeenCalledTimes(1);
  });
});
