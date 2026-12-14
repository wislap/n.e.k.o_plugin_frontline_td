import { afterEach, describe, expect, it, vi } from 'vitest';
import { runBake } from './run-bake';

function setup() {
  const postMessage = vi.fn();
  const terminate = vi.fn();
  const worker = { postMessage, terminate } as unknown as Worker;
  const launch = vi.fn(() => worker);
  vi.stubGlobal('Worker', launch);
  const local = vi.fn((input: number) => input * 2);
  return { worker, launch, local, postMessage, terminate };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('render worker ownership', () => {
  it('delivers the worker result and terminates the job', async () => {
    const { worker, launch, local, postMessage, terminate } = setup();
    const result = runBake(launch, 5, local);
    expect(postMessage).toHaveBeenCalledWith(5);
    worker.onmessage?.(new MessageEvent('message', { data: 10 }));
    await expect(result).resolves.toBe(10);
    expect(local).not.toHaveBeenCalled();
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('does not retry cancelled work on the render thread', async () => {
    const { launch, local, terminate } = setup();
    const controller = new AbortController();
    const pending = runBake(launch, 5, local, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expect(runBake(launch, 6, local, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(launch).toHaveBeenCalledOnce();
    expect(terminate).toHaveBeenCalledOnce();
    expect(local).not.toHaveBeenCalled();
  });

  it('falls back to the same baker if the result cannot be decoded', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { worker, launch, local, terminate } = setup();
    const result = runBake(launch, 5, local);
    worker.onmessageerror?.(new MessageEvent('messageerror'));
    await expect(result).resolves.toBe(10);
    expect(local).toHaveBeenCalledWith(5);
    expect(terminate).toHaveBeenCalledOnce();
  });
});
