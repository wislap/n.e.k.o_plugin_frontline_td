export interface DevWebGpuWatchOptions {
  readonly isSettled: () => boolean;
  readonly onWarn?: (message: string) => void;
  readonly batchDelayMs?: number;
  readonly target?: object;
}

const DEFAULT_BATCH_DELAY_MS = 120;
const TOP_LABEL_LIMIT = 5;

function readDescriptorLabel(desc: unknown): string {
  if (typeof desc === 'object' && desc !== null) {
    const label: unknown = Reflect.get(desc, 'label');
    if (typeof label === 'string' && label !== '') {
      return label;
    }
  }
  return 'unnamed';
}

export function installDevWebGpuPipelineWatch(options: DevWebGpuWatchOptions): () => void {
  const target = options.target ?? globalThis;
  const gpuDeviceCtor: unknown = Reflect.get(target, 'GPUDevice');
  if (typeof gpuDeviceCtor !== 'function') {
    return () => undefined;
  }
  const proto: unknown = Reflect.get(gpuDeviceCtor, 'prototype');
  if (typeof proto !== 'object' || proto === null) {
    return () => undefined;
  }
  const origSync: unknown = Reflect.get(proto, 'createRenderPipeline');
  if (typeof origSync !== 'function') {
    return () => undefined;
  }

  const batchDelayMs = options.batchDelayMs ?? DEFAULT_BATCH_DELAY_MS;
  const onWarn =
    options.onWarn ??
    ((message: string) => {
      console.warn(message);
    });
  const counts = new Map<string, number>();
  let totalPending = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let installed = true;

  const flush = (): void => {
    flushTimer = null;
    if (totalPending <= 0) {
      return;
    }
    const topLabels = [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, TOP_LABEL_LIMIT)
      .map(([label, count]) => `${label}(${count})`)
      .join(', ');
    const countSnapshot = totalPending;
    counts.clear();
    totalPending = 0;
    onWarn(
      `[dev:webgpu] ${countSnapshot} sync render pipeline(s) compiled after boot settled: ${topLabels}`,
    );
  };

  function wrappedCreateRenderPipeline(this: unknown, desc: unknown): unknown {
    // Capture descriptor label synchronously before Three.js resets _renderPipelineDescriptor.
    const label = readDescriptorLabel(desc);
    if (options.isSettled()) {
      counts.set(label, (counts.get(label) ?? 0) + 1);
      totalPending += 1;
      flushTimer ??= setTimeout(flush, batchDelayMs);
    }
    return (origSync as (this: unknown, descriptor: unknown) => unknown).call(this, desc);
  }

  Reflect.set(proto, 'createRenderPipeline', wrappedCreateRenderPipeline);

  return () => {
    if (!installed) {
      return;
    }
    installed = false;
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    counts.clear();
    totalPending = 0;
    if (Reflect.get(proto, 'createRenderPipeline') === wrappedCreateRenderPipeline) {
      Reflect.set(proto, 'createRenderPipeline', origSync);
    }
  };
}
