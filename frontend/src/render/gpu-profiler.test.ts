// GpuProfiler tests for WebGPURenderer TimestampQuery async paths:
// rolling averages, stale-label expiry, synchronous throw recovery,
// partial Promise.allSettled rejection, and resetHistory/dispose epoch guards.
import { describe, expect, it, vi } from 'vitest';
import { GpuProfiler, type AsyncTimestampSource } from './gpu-profiler';

describe('GpuProfiler', () => {
  it('is a no-op when no timestamp source is available', () => {
    const p = new GpuProfiler(null);
    expect(p.available).toBe(false);
    p.beginFrame();
    p.endFrame();
    expect(p.snapshot()).toEqual({ available: false, totalMs: 0, labels: [] });
  });

  it('recovers from synchronous throws in resolveRenderDurationMs without wedging asyncInFlight', async () => {
    let calls = 0;
    const source: AsyncTimestampSource = {
      isSupported: () => true,
      resolveRenderDurationMs: () => {
        calls += 1;
        if (calls === 1) {
          throw new Error('transient backend state');
        }
        return Promise.resolve(3.25);
      },
    };
    const p = new GpuProfiler(source);
    expect(p.available).toBe(true);

    // Frame 0 throws synchronously — must NOT wedge asyncInFlight.
    p.beginFrame();
    p.endFrame();

    // Frame 1 succeeds and records renderMs.
    p.beginFrame();
    p.endFrame();
    await Promise.resolve();
    await Promise.resolve();

    const snap = p.snapshot();
    expect(snap.labels.find((l) => l.label === 'frame')?.ms).toBeCloseTo(3.25, 4);
    p.dispose();
  });

  it('preserves renderMs via Promise.allSettled when resolveComputeDurationMs rejects', async () => {
    const source: AsyncTimestampSource = {
      isSupported: () => true,
      hasComputeWork: () => true,
      resolveRenderDurationMs: () => Promise.resolve(4.5),
      resolveComputeDurationMs: () => Promise.reject(new Error('compute pool empty')),
    };
    const p = new GpuProfiler(source);
    p.beginFrame();
    p.endFrame();
    await Promise.resolve();
    await Promise.resolve();

    const snap = p.snapshot();
    expect(snap.labels.find((l) => l.label === 'frame')?.ms).toBeCloseTo(4.5, 4);
    expect(snap.labels.find((l) => l.label === 'compute')).toBeUndefined();
    expect(snap.totalMs).toBeCloseTo(4.5, 4);
    p.dispose();
  });

  it('computes rolling averages and expires stale labels after HISTORY_LEN idle frames', async () => {
    const durations = [2.0, 4.0, 6.0];
    let computeOn = true;
    const source: AsyncTimestampSource = {
      isSupported: () => true,
      hasComputeWork: () => computeOn,
      resolveRenderDurationMs: () => Promise.resolve(durations.shift() ?? 1.0),
      resolveComputeDurationMs: () => Promise.resolve(0.5),
    };
    const p = new GpuProfiler(source);
    for (let i = 0; i < 3; i += 1) {
      p.beginFrame();
      p.endFrame();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
    let snap = p.snapshot();
    expect(snap.labels.find((l) => l.label === 'frame')?.ms).toBeCloseTo(4.0, 4);
    expect(snap.labels.find((l) => l.label === 'compute')?.ms).toBeCloseTo(0.5, 4);

    // Stop compute work for > 60 frames so the 'compute' row expires cleanly.
    computeOn = false;
    for (let i = 0; i < 62; i += 1) {
      p.beginFrame();
      p.endFrame();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
    snap = p.snapshot();
    expect(snap.labels.find((l) => l.label === 'compute')).toBeUndefined();
    expect(snap.labels.find((l) => l.label === 'frame')?.ms).toBeCloseTo(1.0, 4);
    p.dispose();
  });

  it('records both render and compute durations and drops stale in-flight reads after resetHistory/dispose', async () => {
    let resolveRender!: (v: number | undefined) => void;
    let resolveCompute!: (v: number | undefined) => void;
    const resolveRenderDurationMs = vi.fn(
      () =>
        new Promise<number | undefined>((r) => {
          resolveRender = r;
        }),
    );
    const resolveComputeDurationMs = vi.fn(
      () =>
        new Promise<number | undefined>((r) => {
          resolveCompute = r;
        }),
    );
    const source: AsyncTimestampSource = {
      isSupported: () => true,
      hasComputeWork: () => true,
      resolveRenderDurationMs,
      resolveComputeDurationMs,
    };
    const p = new GpuProfiler(source);

    // Frame 0 in flight, then invalidated by resetHistory before resolution.
    p.beginFrame();
    p.endFrame();
    p.resetHistory();
    resolveRender(99.0);
    resolveCompute(50.0);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(p.snapshot().labels).toEqual([]);

    // Frame 1 resolves cleanly with both render and compute timings.
    p.beginFrame();
    p.endFrame();
    resolveRender(2.0);
    resolveCompute(0.75);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const snap = p.snapshot();
    expect(snap.labels.find((l) => l.label === 'frame')?.ms).toBeCloseTo(2.0, 4);
    expect(snap.labels.find((l) => l.label === 'compute')?.ms).toBeCloseTo(0.75, 4);
    expect(snap.totalMs).toBeCloseTo(2.75, 4);

    // Frame 2 interrupted by dispose() must not commit.
    p.beginFrame();
    p.endFrame();
    p.dispose();
    resolveRender(12.0);
    resolveCompute(3.0);
    await Promise.resolve();
    await Promise.resolve();
    expect(p.snapshot().labels).toEqual([]);
  });
});
