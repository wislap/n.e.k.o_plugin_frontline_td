import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearAssetCache, fetchCachedAssetBytes } from './hub-assets';

describe('fetchCachedAssetBytes', () => {
  afterEach(() => {
    clearAssetCache();
    vi.unstubAllGlobals();
  });

  it('memoizes successful fetches by URL and returns the same ArrayBuffer promise', async () => {
    const payload = new Uint8Array([0x67, 0x6c, 0x54, 0x46]).buffer;
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: () => Promise.resolve(payload),
    });
    vi.stubGlobal('fetch', fetchMock);

    const url = 'https://example.test/war-table-cache-ok.glb';
    const [a, b] = await Promise.all([fetchCachedAssetBytes(url), fetchCachedAssetBytes(url)]);
    const c = await fetchCachedAssetBytes(url);

    expect(a).toBe(payload);
    expect(b).toBe(payload);
    expect(c).toBe(payload);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shares streaming progress across concurrent callers and supports clearAssetCache()', async () => {
    let pullStep = 0;
    let releaseSecondChunk!: () => void;
    const secondChunkGate = new Promise<void>((resolve) => {
      releaseSecondChunk = resolve;
    });
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        pullStep += 1;
        if (pullStep === 1) {
          controller.enqueue(new Uint8Array([1, 2]));
          return;
        }
        if (pullStep === 2) {
          await secondChunkGate;
          controller.enqueue(new Uint8Array([3, 4]));
          controller.close();
        }
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': '4' }),
        body: stream,
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(new Uint8Array([9, 9]).buffer),
      });
    vi.stubGlobal('fetch', fetchMock);

    const url = 'https://example.test/shared-progress.glb';
    const p1Events: number[] = [];
    const p2Events: number[] = [];
    const first = fetchCachedAssetBytes(url, (r) => p1Events.push(r));

    // Wait for first chunk (0.5) to be read before joining with second caller.
    await new Promise((r) => setTimeout(r, 0));
    expect(p1Events).toEqual([0.5]);

    const second = fetchCachedAssetBytes(url, (r) => p2Events.push(r));
    expect(p2Events).toEqual([0.5]);

    releaseSecondChunk();
    const [buf1, buf2] = await Promise.all([first, second]);
    expect(new Uint8Array(buf1)).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(buf2).toBe(buf1);
    expect(p1Events.at(-1)).toBe(1);
    expect(p2Events.at(-1)).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Clearing the cache allows a fresh fetch.
    clearAssetCache(url);
    const reloaded = await fetchCachedAssetBytes(url);
    expect(new Uint8Array(reloaded)).toEqual(new Uint8Array([9, 9]));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('evicts failed HTTP or network fetches from cache so subsequent calls can retry', async () => {
    const payload = new Uint8Array([1, 2, 3, 4]).buffer;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        arrayBuffer: () => Promise.resolve(payload),
      });
    vi.stubGlobal('fetch', fetchMock);

    const url = 'https://example.test/war-table-cache-retry.glb';
    await expect(fetchCachedAssetBytes(url)).rejects.toThrow('HTTP 503');
    const retried = await fetchCachedAssetBytes(url);

    expect(retried).toBe(payload);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
