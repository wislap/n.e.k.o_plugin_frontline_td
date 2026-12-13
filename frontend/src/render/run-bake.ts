// Each worker owns one bake. Map work is scoped to a mount, whereas the
// atlas belongs to the whole page and can outlive a cancelled deployment.
export async function runBake<Input, Output>(
  launch: () => Worker,
  input: Input,
  bake: (input: Input) => Output,
  signal?: AbortSignal,
): Promise<Output> {
  signal?.throwIfAborted();
  // Headless material tests run the same baker without a browser worker.
  if (typeof Worker === 'undefined') return bake(input);
  let worker: Worker | undefined;
  try {
    worker = launch();
    return await requestBake<Output>(worker, input, signal);
  } catch (error) {
    signal?.throwIfAborted();
    // A failed worker script load must not strand the deployment in the Hub.
    console.warn('Render worker failed, baking locally', error);
    return bake(input);
  } finally {
    worker?.terminate();
  }
}

function requestBake<Output>(worker: Worker, input: unknown, signal?: AbortSignal) {
  return new Promise<Output>((resolve, reject) => {
    signal?.addEventListener(
      'abort',
      () => {
        reject(new DOMException('Render preparation cancelled', 'AbortError'));
      },
      { once: true },
    );
    worker.onmessage = (event: MessageEvent<Output>) => {
      resolve(event.data);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      reject(new Error(event.message));
    };
    worker.onmessageerror = () => {
      reject(new Error('Cannot deserialize baked data'));
    };
    worker.postMessage(input);
  });
}
