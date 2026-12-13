import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSceneCameras } from '../composer-ref';
import type { AovMode } from '../lookdev/aov-debug';
import { resolvePostConfig } from './post-config';
import { createStagePipelineBundle } from './PostEffects';

class MockImage {
  onload: (() => void) | null = null;
  set src(_value: string) {
    // SMAA LUT data URIs need no browser decode in Node unit tests.
  }
}

function makeTestRenderer(): WebGPURenderer {
  return new WebGPURenderer({
    canvas: { width: 1280, height: 720, style: {} } as unknown as HTMLCanvasElement,
  });
}

describe('createStagePipelineBundle AOV pass gating and passCount', () => {
  beforeEach(() => {
    vi.stubGlobal('Image', MockImage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reuses the normal MRT only within its renderer while replacing pass targets', () => {
    const scene = new THREE.Scene();
    function build(renderer: WebGPURenderer, bloom: boolean) {
      const { handle } = createStagePipelineBundle(
        renderer,
        scene,
        getSceneCameras(renderer),
        resolvePostConfig({ n8ao: true, bloom, smaa: true, shadows: true }, 'beauty').layout,
      );
      const normal = handle.getPrewarmTargets?.()[1];
      if (!normal) throw new Error('missing normal pre-pass');
      return { handle, normal };
    }
    const renderer = makeTestRenderer();
    const initial = build(renderer, true);
    const layout = initial.normal.getMRT();
    expect(layout).not.toBeNull();
    const retired = vi.spyOn(initial.normal.renderTarget, 'dispose');
    initial.handle.dispose?.();
    expect(retired).toHaveBeenCalledTimes(1);
    const next = build(renderer, false);
    const replacement = build(makeTestRenderer(), false);
    try {
      expect(next.normal).not.toBe(initial.normal);
      expect(next.normal.renderTarget).not.toBe(initial.normal.renderTarget);
      expect(next.normal.getMRT() === layout).toBe(true);
      expect(replacement.normal.getMRT()).not.toBeNull();
      expect(replacement.normal.getMRT()).not.toBe(layout);
    } finally {
      next.handle.dispose?.();
      replacement.handle.dispose?.();
    }
  });

  it('builds the full beauty pipeline with exact passCount under both SMAA and CAS-owned RTT', () => {
    const renderer = makeTestRenderer();
    const scene = new THREE.Scene();
    const cameras = getSceneCameras(renderer);

    const smaaBundle = createStagePipelineBundle(
      renderer,
      scene,
      cameras,
      resolvePostConfig({ n8ao: true, bloom: true, smaa: true, shadows: true }, 'beauty').layout,
    );
    expect(smaaBundle.portalNode).not.toBeNull();
    expect(smaaBundle.handle.supportsDeployPortal).toBe(true);
    expect(smaaBundle.handle.getPrewarmTargets?.()).toHaveLength(2);
    // scenePass (1) + normalPre (1) + gtao (1) + bloom (1) + smaa (1) + final output (1) = 6
    expect(smaaBundle.handle.passCount).toBe(6);
    expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
    smaaBundle.handle.dispose?.();

    const noAaBundle = createStagePipelineBundle(
      renderer,
      scene,
      cameras,
      resolvePostConfig({ n8ao: true, bloom: true, smaa: false, shadows: true }, 'beauty').layout,
    );
    expect(noAaBundle.portalNode).not.toBeNull();
    // scenePass (1) + normalPre (1) + gtao (1) + bloom (1) + casResult.ownedRttNode (1) + final output (1) = 6
    expect(noAaBundle.handle.passCount).toBe(6);
    noAaBundle.handle.dispose?.();

    const lowBundle = createStagePipelineBundle(
      renderer,
      scene,
      cameras,
      resolvePostConfig({ n8ao: false, bloom: false, smaa: false, shadows: false }, 'beauty')
        .layout,
    );
    expect(lowBundle.portalNode).not.toBeNull();
    // Low preset fast-path: scenePass (1) + inline tonemap/dither output (1) = 2 passes (zero CAS RTT).
    expect(lowBundle.handle.passCount).toBe(2);
    lowBundle.handle.dispose?.();
  });

  it('prunes orphaned SMAA, CAS RTT, DeployPortal, Bloom, and GTAO passes across debug AOVs', () => {
    const renderer = makeTestRenderer();
    const scene = new THREE.Scene();
    const cameras = getSceneCameras(renderer);

    const sceneOnlyAovs: readonly AovMode[] = ['albedo', 'normal', 'roughness', 'direct', 'shadow'];
    for (const aov of sceneOnlyAovs) {
      const bundle = createStagePipelineBundle(
        renderer,
        scene,
        cameras,
        resolvePostConfig({ n8ao: true, bloom: true, smaa: true, shadows: true }, aov).layout,
      );
      expect(bundle.handle.supportsDeployPortal).toBe(false);
      expect(bundle.portalNode, `${aov} portalNode`).toBeNull();
      expect(bundle.handle.getPrewarmTargets?.(), `${aov} prewarm targets`).toHaveLength(1);
      // scenePass (1) + final output (1) = 2
      expect(bundle.handle.passCount, `${aov} passCount`).toBe(2);
      bundle.handle.dispose?.();
    }

    const aoBundle = createStagePipelineBundle(
      renderer,
      scene,
      cameras,
      resolvePostConfig({ n8ao: true, bloom: true, smaa: true, shadows: true }, 'ao').layout,
    );
    expect(aoBundle.portalNode).toBeNull();
    expect(aoBundle.handle.getPrewarmTargets?.()).toHaveLength(2);
    // normalPre (1) + gtao (1) + final output (1) = 3 (scenePass bypassed)
    expect(aoBundle.handle.passCount).toBe(3);
    aoBundle.handle.dispose?.();

    const indirectBundle = createStagePipelineBundle(
      renderer,
      scene,
      cameras,
      resolvePostConfig({ n8ao: true, bloom: true, smaa: true, shadows: true }, 'indirect').layout,
    );
    expect(indirectBundle.portalNode).toBeNull();
    expect(indirectBundle.handle.getPrewarmTargets?.()).toHaveLength(2);
    // scenePass (1) + normalPre (1) + gtao (1) + final output (1) = 4
    expect(indirectBundle.handle.passCount).toBe(4);
    indirectBundle.handle.dispose?.();
  });
});
