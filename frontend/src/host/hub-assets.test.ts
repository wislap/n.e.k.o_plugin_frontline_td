import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchCachedAssetBytes } from './hub-assets';

describe('fetchCachedAssetBytes', () => {
  afterEach(() => {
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
