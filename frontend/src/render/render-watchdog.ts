// Pure render-loop watchdog state machine: tracks R3F frame start/end
// lifecycle and detects stalled loops or aborted frames without inspecting
// WebGL errors on the hot path.
interface RenderWatchdogError {
  readonly message: string;
  readonly source?: string;
  readonly line?: number;
  readonly column?: number;
  readonly stack?: string;
  readonly atMs: number;
}

export interface RenderWatchdogContext {
  readonly hidden: boolean;
  readonly contextLost: boolean;
  readonly frameloop: string;
  readonly active: boolean;
  readonly pendingFrames: number;
  readonly priority: number;
  readonly subscribers: number;
  readonly cameraMode: string;
  readonly blend: number;
  readonly composerPasses: number;
  readonly glContextLost: boolean;
  readonly readGlError: () => number;
}

interface RenderWatchdogEvent {
  readonly kind: 'aborted-frame' | 'stalled-loop' | 'recovered';
  readonly atMs: number;
  readonly stalledForMs: number;
  readonly startedFrames: number;
  readonly completedFrames: number;
  readonly abortedFrames: number;
  readonly lastError: RenderWatchdogError | null;
  readonly frameloop: string;
  readonly active: boolean;
  readonly pendingFrames: number;
  readonly priority: number;
  readonly subscribers: number;
  readonly cameraMode: string;
  readonly blend: number;
  readonly composerPasses: number;
  readonly glContextLost: boolean;
  readonly glError: number;
}

export interface RenderWatchdogSnapshot {
  readonly startedFrames: number;
  readonly completedFrames: number;
  readonly abortedFrames: number;
  readonly stalled: boolean;
  readonly lastError: RenderWatchdogError | null;
  readonly lastEvent: RenderWatchdogEvent | null;
}

export interface RenderWatchdog {
  onFrameStart(nowMs: number): void;
  onFrameEnd(
    nowMs: number,
    ctx?: RenderWatchdogContext | (() => RenderWatchdogContext),
  ): RenderWatchdogEvent | null;
  onWindowError(error: RenderWatchdogError): void;
  checkStall(nowMs: number, ctx: RenderWatchdogContext): RenderWatchdogEvent | null;
  snapshot(): RenderWatchdogSnapshot;
}

const DEFAULT_STALL_THRESHOLD_MS = 2500;
const DEFAULT_REPORT_COOLDOWN_MS = 5000;

export function createRenderWatchdog(options?: {
  readonly stallThresholdMs?: number;
  readonly reportCooldownMs?: number;
  readonly nowMs?: number;
}): RenderWatchdog {
  const stallThresholdMs = options?.stallThresholdMs ?? DEFAULT_STALL_THRESHOLD_MS;
  const reportCooldownMs = options?.reportCooldownMs ?? DEFAULT_REPORT_COOLDOWN_MS;
  const initMs = options?.nowMs ?? 0;

  let startedFrames = 0;
  let completedFrames = 0;
  let abortedFrames = 0;
  let lastReportedAbortedFrames = 0;
  let inFrame = false;
  let stalled = false;
  let lastCompleteMs = initMs;
  let resumeBaselineMs = initMs;
  let lastReportMs = -1;
  let lastError: RenderWatchdogError | null = null;
  let lastEvent: RenderWatchdogEvent | null = null;

  const buildEvent = (
    kind: RenderWatchdogEvent['kind'],
    nowMs: number,
    stalledForMs: number,
    ctx: RenderWatchdogContext | undefined,
    glError: number,
  ): RenderWatchdogEvent => ({
    kind,
    atMs: nowMs,
    stalledForMs,
    startedFrames,
    completedFrames,
    abortedFrames,
    lastError,
    frameloop: ctx?.frameloop ?? 'unknown',
    active: ctx?.active ?? false,
    pendingFrames: ctx?.pendingFrames ?? 0,
    priority: ctx?.priority ?? 0,
    subscribers: ctx?.subscribers ?? 0,
    cameraMode: ctx?.cameraMode ?? 'unknown',
    blend: ctx?.blend ?? 0,
    composerPasses: ctx?.composerPasses ?? 0,
    glContextLost: ctx?.glContextLost ?? false,
    glError,
  });

  return {
    onFrameStart() {
      if (inFrame) {
        abortedFrames += 1;
      }
      inFrame = true;
      startedFrames += 1;
    },

    onFrameEnd(nowMs, ctx) {
      inFrame = false;
      completedFrames += 1;
      const baseline = Math.max(lastCompleteMs, resumeBaselineMs);
      lastCompleteMs = nowMs;
      if (!stalled) {
        return null;
      }
      stalled = false;
      const resolvedCtx = typeof ctx === 'function' ? ctx() : ctx;
      const evt = buildEvent('recovered', nowMs, Math.max(0, nowMs - baseline), resolvedCtx, 0);
      lastEvent = evt;
      return evt;
    },

    onWindowError(error) {
      lastError = error;
    },

    checkStall(nowMs, ctx) {
      if (ctx.hidden || ctx.contextLost || ctx.frameloop !== 'always' || !ctx.active) {
        resumeBaselineMs = nowMs;
        inFrame = false;
        return null;
      }

      const baseline = Math.max(lastCompleteMs, resumeBaselineMs);
      const stalledForMs = Math.max(0, nowMs - baseline);
      const hasNewAbort = abortedFrames > lastReportedAbortedFrames;
      const isTimedOut = stalledForMs >= stallThresholdMs;
      if (!hasNewAbort && !isTimedOut) {
        return null;
      }
      if (lastReportMs >= 0 && nowMs - lastReportMs < reportCooldownMs) {
        return null;
      }

      stalled = true;
      lastReportMs = nowMs;
      if (hasNewAbort) {
        lastReportedAbortedFrames = abortedFrames;
      }
      const glError = ctx.readGlError();
      const evt = buildEvent(
        hasNewAbort ? 'aborted-frame' : 'stalled-loop',
        nowMs,
        stalledForMs,
        ctx,
        glError,
      );
      lastEvent = evt;
      return evt;
    },

    snapshot() {
      return {
        startedFrames,
        completedFrames,
        abortedFrames,
        stalled,
        lastError,
        lastEvent,
      };
    },
  };
}
