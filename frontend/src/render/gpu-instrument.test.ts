import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { installGpuInstrumentation } from './gpu-instrument';

describe('installGpuInstrumentation', () => {
  it('enables opt-in trackTimestamp, advances info.frame monotonically, reports perf counters, and restores cleanly on uninstall', async () => {
    const info = {
      autoReset: true,
      frame: 0,
      reset: vi.fn(),
      render: { drawCalls: 19, triangles: 4200, lines: 14, points: 3, calls: 2, frameCalls: 2 },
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

    const instr = installGpuInstrumentation(webgpuRenderer);
    expect(backend.trackTimestamp).toBe(true);
    expect(info.autoReset).toBe(false);
    expect(instr.profiler.available).toBe(true);

    expect(instr.readPerfSnapshot()).toEqual({
      backend: 'webgpu',
      drawCalls: 19,
      triangles: 4200,
      lines: 14,
      points: 3,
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
    expect(info.reset).toHaveBeenCalledTimes(1);
    instr.endFrame();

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

    // Post-uninstall calls are safe no-ops.
    instr.beginFrame();
    instr.endFrame();
    expect(info.frame).toBe(2);
  });
});
