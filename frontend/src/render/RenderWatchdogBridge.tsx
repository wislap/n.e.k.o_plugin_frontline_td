import { useEffect, type RefObject } from 'react';
import { addAfterEffect, addEffect, useStore } from '@react-three/fiber';
import { useCameraStore } from '../client/camera-store';
import { cameraTransitionState } from './camera-transition';
import { getActivePassCount } from './composer-ref';
import {
  createRenderWatchdog,
  type RenderWatchdogContext,
  type RenderWatchdogSnapshot,
} from './render-watchdog';
import {
  isRendererContextLost,
  isWebGPURenderer,
  readRendererErrorCode,
  readWebGPUDevice,
  subscribeRendererLoss,
  type StageRenderer,
} from './stage-renderer';

const CHECK_INTERVAL_MS = 1000;

interface GlobalWithWatchdog {
  __ftdRenderWatchdog?: () => RenderWatchdogSnapshot;
}

export function RenderWatchdogBridge({
  contextLostRef,
}: {
  readonly contextLostRef: RefObject<boolean>;
}) {
  const store = useStore();

  useEffect(() => {
    const now = performance.now();
    const watchdog = createRenderWatchdog({ nowMs: now });
    const renderer: StageRenderer = store.getState().gl;
    let backendLost = false;
    let disposed = false;

    const unsubLoss = subscribeRendererLoss(renderer, {
      onLost: (event) => {
        backendLost = true;
        watchdog.onWindowError({
          message: `${event.api} device lost: ${event.message}`,
          atMs: performance.now(),
        });
      },
      onRestored: () => {
        backendLost = false;
      },
    });

    const gpuDevice = readWebGPUDevice(renderer);
    if (gpuDevice?.lost !== undefined) {
      void gpuDevice.lost.then((info) => {
        if (disposed) return;
        const reason =
          typeof info === 'object' && info !== null && 'reason' in info
            ? (info as { readonly reason?: unknown }).reason
            : undefined;
        if (reason === 'destroyed') return;
        backendLost = true;
        const message =
          typeof info === 'object' &&
          info !== null &&
          'message' in info &&
          typeof (info as { readonly message?: unknown }).message === 'string'
            ? (info as { readonly message: string }).message
            : 'WebGPU device lost';
        watchdog.onWindowError({
          message,
          atMs: performance.now(),
        });
      });
    }

    let restoreRendererError: (() => void) | null = null;
    if (isWebGPURenderer(renderer)) {
      const prevOnError = renderer.onError;
      const wrappedOnError: typeof renderer.onError = (errorMessage) => {
        if (!disposed) {
          watchdog.onWindowError({
            message: typeof errorMessage === 'string' ? errorMessage : String(errorMessage),
            atMs: performance.now(),
          });
        }
        if (typeof prevOnError === 'function' && prevOnError !== wrappedOnError) {
          prevOnError.call(renderer, errorMessage);
        }
      };
      renderer.onError = wrappedOnError;
      restoreRendererError = () => {
        if (renderer.onError === wrappedOnError) {
          renderer.onError = prevOnError;
        }
      };
    }

    const readContext = (): RenderWatchdogContext => {
      const state = store.getState();
      const activeRenderer: StageRenderer = state.gl;
      return {
        hidden: typeof document !== 'undefined' ? document.hidden : false,
        contextLost: contextLostRef.current,
        frameloop: state.frameloop,
        active: state.internal.active,
        pendingFrames: state.internal.frames,
        priority: state.internal.priority,
        subscribers: state.internal.subscribers.length,
        cameraMode: useCameraStore.getState().mode,
        blend: cameraTransitionState.blend,
        composerPasses: getActivePassCount(),
        glContextLost:
          backendLost || contextLostRef.current || isRendererContextLost(activeRenderer),
        readGlError: () => readRendererErrorCode(activeRenderer) ?? 0,
      };
    };

    const unsubStart = addEffect(() => {
      watchdog.onFrameStart(performance.now());
    });
    const unsubEnd = addAfterEffect(() => {
      const recovered = watchdog.onFrameEnd(performance.now(), readContext());
      if (recovered !== null) {
        console.warn('[FrontlineTD RenderWatchdog] recovered', recovered);
      }
    });

    const onError = (event: ErrorEvent): void => {
      const err: unknown = event.error;
      watchdog.onWindowError({
        message: event.message || (err instanceof Error ? err.message : 'Unknown error'),
        ...(event.filename ? { source: event.filename } : {}),
        ...(event.lineno > 0 ? { line: event.lineno } : {}),
        ...(event.colno > 0 ? { column: event.colno } : {}),
        ...(err instanceof Error && err.stack !== undefined ? { stack: err.stack } : {}),
        atMs: performance.now(),
      });
    };
    window.addEventListener('error', onError);

    const intervalId = window.setInterval(() => {
      const evt = watchdog.checkStall(performance.now(), readContext());
      if (evt !== null) {
        console.error('[FrontlineTD RenderWatchdog]', evt);
      }
    }, CHECK_INTERVAL_MS);

    const globalTarget = globalThis as GlobalWithWatchdog;
    const readSnapshot = (): RenderWatchdogSnapshot => watchdog.snapshot();
    globalTarget.__ftdRenderWatchdog = readSnapshot;

    return () => {
      disposed = true;
      unsubLoss();
      restoreRendererError?.();
      unsubStart();
      unsubEnd();
      window.removeEventListener('error', onError);
      window.clearInterval(intervalId);
      if (globalTarget.__ftdRenderWatchdog === readSnapshot) {
        delete globalTarget.__ftdRenderWatchdog;
      }
    };
  }, [store, contextLostRef]);

  return null;
}
