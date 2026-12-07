// Worker entry point: thin glue between the worker scope and the testable
// runtime handler (ADR 0004). Interval and scope adaptation live here only;
// the 16 ms pump runs only while a simulation host is actively stepping
// (stopped when idle, paused, match ended, or crashed).
import { createWorkerHandler } from '../runtime/worker-handler';
import type { WorkerPort } from '../runtime/worker-handler';
import { resolveSetup } from './resolve-setup';

const port = globalThis as unknown as WorkerPort;

let pumpTimer: ReturnType<typeof setInterval> | null = null;

const setPumpActive = (active: boolean): void => {
  if (active) {
    if (pumpTimer === null) {
      pumpTimer = setInterval(() => {
        handler.pump();
      }, 16);
    }
  } else if (pumpTimer !== null) {
    clearInterval(pumpTimer);
    pumpTimer = null;
  }
};

const handler = createWorkerHandler({
  post: (message, transfer) => {
    port.postMessage(message, transfer);
  },
  resolve: (setup) => resolveSetup(setup, { timer: () => performance.now() }),
  now: () => performance.now(),
  onActiveChange: setPumpActive,
});

port.addEventListener('message', (event) => {
  handler.onMessage(event.data);
});
