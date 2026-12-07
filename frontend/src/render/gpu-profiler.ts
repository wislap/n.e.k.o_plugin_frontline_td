// GPU pass profiler (dev DebugPanel): tracks WebGPURenderer render/compute
// frame durations via Three.js TimestampQuery (resolveTimestampsAsync) and
// feeds a rolling average over the last ~60 frames.
import { TimestampQuery } from 'three/webgpu';
import { hasTimestampQuerySupport, isWebGPURenderer, type StageRenderer } from './stage-renderer';

const HISTORY_LEN = 60;
const GPU_FRAME_LABEL = 'frame';
const GPU_COMPUTE_LABEL = 'compute';

export interface AsyncTimestampSource {
  isSupported(): boolean;
  resolveRenderDurationMs(): Promise<number | undefined>;
  resolveComputeDurationMs?(): Promise<number | undefined>;
  hasComputeWork?(): boolean;
}

interface GpuPassTiming {
  readonly label: string;
  readonly ms: number;
  readonly calls: number;
}

export interface GpuProfilerSnapshot {
  readonly available: boolean;
  readonly totalMs: number;
  readonly labels: readonly GpuPassTiming[];
}

export class GpuProfiler {
  private frame = 0;
  private history = new Map<string, number[]>();
  private callHistory = new Map<string, number[]>();
  private lastSeen = new Map<string, number>();
  private readonly asyncSource: AsyncTimestampSource | null;
  private asyncInFlight = false;
  private asyncEpoch = 0;
  private disposed = false;

  constructor(asyncSource: AsyncTimestampSource | null = null) {
    this.asyncSource = asyncSource;
  }

  get available(): boolean {
    return this.asyncSource !== null && this.asyncSource.isSupported();
  }

  static fromRenderer(renderer: StageRenderer): GpuProfiler {
    if (!isWebGPURenderer(renderer)) {
      return new GpuProfiler(null);
    }
    const source: AsyncTimestampSource = {
      isSupported: () => hasTimestampQuerySupport(renderer),
      resolveRenderDurationMs: () => renderer.resolveTimestampsAsync(TimestampQuery.RENDER),
      resolveComputeDurationMs: () => renderer.resolveTimestampsAsync(TimestampQuery.COMPUTE),
      hasComputeWork: () => renderer.info.compute.frameCalls > 0,
    };
    return new GpuProfiler(source);
  }

  beginFrame(): void {
    // WebGPURenderer timestamps are scoped automatically per render/compute pass.
  }

  endFrame(): void {
    this.pollAsyncTimestamps(this.frame);
    this.frame += 1;
  }

  private appendRollingSample(map: Map<string, number[]>, label: string, value: number): void {
    const hist = map.get(label) ?? [];
    hist.push(value);
    if (hist.length > HISTORY_LEN) {
      hist.shift();
    }
    map.set(label, hist);
  }

  private pushHistorySample(label: string, ms: number, calls: number, frame: number): void {
    this.appendRollingSample(this.history, label, ms);
    this.lastSeen.set(label, frame);
    this.appendRollingSample(this.callHistory, label, calls);
  }

  private pollAsyncTimestamps(targetFrame: number): void {
    const source = this.asyncSource;
    if (this.disposed || source === null || !source.isSupported() || this.asyncInFlight) {
      return;
    }
    this.asyncInFlight = true;
    const epoch = this.asyncEpoch;
    let renderPromise: Promise<number | undefined>;
    let computePromise: Promise<number | undefined>;
    try {
      const includeCompute = source.hasComputeWork?.() ?? false;
      renderPromise = source.resolveRenderDurationMs();
      computePromise =
        includeCompute && source.resolveComputeDurationMs !== undefined
          ? source.resolveComputeDurationMs()
          : Promise.resolve(undefined);
    } catch {
      this.asyncInFlight = false;
      return;
    }

    void Promise.allSettled([renderPromise, computePromise])
      .then(([renderResult, computeResult]) => {
        if (this.disposed || epoch !== this.asyncEpoch) {
          return;
        }
        const renderMs = renderResult.status === 'fulfilled' ? renderResult.value : undefined;
        const computeMs = computeResult.status === 'fulfilled' ? computeResult.value : undefined;
        if (typeof renderMs === 'number' && Number.isFinite(renderMs) && renderMs >= 0) {
          this.pushHistorySample(GPU_FRAME_LABEL, renderMs, 1, targetFrame);
        }
        if (typeof computeMs === 'number' && Number.isFinite(computeMs) && computeMs > 0) {
          this.pushHistorySample(GPU_COMPUTE_LABEL, computeMs, 1, targetFrame);
        }
      })
      .finally(() => {
        this.asyncInFlight = false;
      });
  }

  resetHistory(): void {
    this.asyncEpoch += 1;
    this.history.clear();
    this.callHistory.clear();
    this.lastSeen.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.resetHistory();
  }

  private average(map: Map<string, number[]>, label: string): number {
    const hist = map.get(label);
    if (hist === undefined || hist.length === 0) {
      return 0;
    }
    return hist.reduce((a, b) => a + b, 0) / hist.length;
  }

  snapshot(): GpuProfilerSnapshot {
    const labels: GpuPassTiming[] = [];
    let totalMs = 0;
    for (const label of this.history.keys()) {
      const lastSeen = this.lastSeen.get(label);
      if (lastSeen === undefined || this.frame - lastSeen > HISTORY_LEN) {
        continue;
      }
      const ms = this.average(this.history, label);
      labels.push({ label, ms, calls: this.average(this.callHistory, label) });
      totalMs += ms;
    }
    return { available: this.available, totalMs, labels };
  }
}
