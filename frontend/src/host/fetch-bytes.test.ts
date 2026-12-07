import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchAssetBytes, readResponseBytes } from './fetch-bytes';

describe('host/fetch-bytes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('streams chunks with incremental progress when Content-Length and body are present', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([10, 20]));
        controller.enqueue(new Uint8Array([30, 40]));
        controller.close();
      },
    });
    const progress: number[] = [];
    const buf = await readResponseBytes(
      {
        headers: new Headers({ 'content-length': '4' }),
        body: stream,
      } as unknown as Response,
      (r) => progress.push(r),
    );
    expect(new Uint8Array(buf)).toEqual(new Uint8Array([10, 20, 30, 40]));
    expect(progress).toEqual([0.5, 1, 1]);
  });

  it('falls back to arrayBuffer() when Content-Length is absent and labels HTTP errors', async () => {
    const payload = new Uint8Array([1, 2, 3]).buffer;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: null,
        arrayBuffer: () => Promise.resolve(payload),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
      });
    vi.stubGlobal('fetch', fetchMock);

    const progress: number[] = [];
    const okBuf = await fetchAssetBytes('https://example.test/a.vrm', {
      onProgress: (r) => progress.push(r),
      errorLabel: 'VRM asset',
    });
    expect(okBuf).toBe(payload);
    expect(progress).toEqual([1]);

    await expect(
      fetchAssetBytes('https://example.test/missing.vrm', { errorLabel: 'VRM asset' }),
    ).rejects.toThrow("Failed to fetch VRM asset 'https://example.test/missing.vrm': HTTP 404");
  });
});
