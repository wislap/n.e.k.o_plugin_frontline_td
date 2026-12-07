// GPU instrumentation installer (dev DebugPanel only): enables on-demand
// WebGPURenderer TimestampQuery tracking, advances `renderer.info.frame`
// monotonically under R3F's RAF loop, and disables `info.autoReset` so
// per-frame render counters cover a complete frame. Restored on uninstall.
import { GpuProfiler } from './gpu-profiler';
import {
  advanceRendererFrame,
  readRendererPerfSnapshot,
  setRendererTimestampTracking,
  type RendererPerfSnapshot,
  type StageRenderer,
} from './stage-renderer';

export interface GpuInstrumentation {
  readonly profiler: GpuProfiler;
  beginFrame(): void;
  endFrame(): void;
  readPerfSnapshot(): RendererPerfSnapshot;
  uninstall(): void;
}

export function installGpuInstrumentation(renderer: StageRenderer): GpuInstrumentation {
  // Enable timestamp tracking on demand while DebugPanel is open so normal
  // gameplay pays zero timestamp query pool overhead.
  const restoreTimestampTracking = setRendererTimestampTracking(renderer, true);
  const profiler = GpuProfiler.fromRenderer(renderer);
  let installed = true;

  const info = renderer.info;
  const prevAutoReset = info.autoReset;
  info.autoReset = false;

  return {
    profiler,
    beginFrame() {
      if (!installed) {
        return;
      }
      advanceRendererFrame(renderer);
      info.reset();
      profiler.beginFrame();
    },
    endFrame() {
      if (!installed) {
        return;
      }
      profiler.endFrame();
    },
    readPerfSnapshot() {
      return readRendererPerfSnapshot(renderer);
    },
    uninstall() {
      if (!installed) {
        return;
      }
      installed = false;
      info.autoReset = prevAutoReset;
      restoreTimestampTracking();
      profiler.dispose();
    },
  };
}
