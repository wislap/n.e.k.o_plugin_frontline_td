// Cached binary static-asset loader for 3D Hub props (ADR 0023):
// isolates network fetch() inside src/host/, memoizes in-flight Promises by
// URL so remounts reuse the same buffer and share streaming progress, and
// supports explicit cache eviction once GPU assets are uploaded.
import { readResponseBytes } from './fetch-bytes';

interface AssetCacheEntry {
  promise: Promise<ArrayBuffer>;
  readonly progressListeners: Set<(ratio: number) => void>;
  lastProgress: number;
  settled: boolean;
}

const assetCache = new Map<string, AssetCacheEntry>();

export function clearAssetCache(url?: string): void {
  if (url !== undefined) {
    assetCache.delete(url);
    return;
  }
  assetCache.clear();
}

export function fetchCachedAssetBytes(
  url: string,
  onProgress?: (ratio: number) => void,
): Promise<ArrayBuffer> {
  const existing = assetCache.get(url);
  if (existing !== undefined) {
    if (existing.settled) {
      return existing.promise.then((buf) => {
        onProgress?.(1);
        return buf;
      });
    }
    if (onProgress !== undefined) {
      existing.progressListeners.add(onProgress);
      if (existing.lastProgress > 0) {
        try {
          onProgress(existing.lastProgress);
        } catch {
          // Isolate listener errors so sibling callers still receive progress.
        }
      }
    }
    return existing.promise;
  }

  const progressListeners = new Set<(ratio: number) => void>();
  if (onProgress !== undefined) {
    progressListeners.add(onProgress);
  }
  const entry: AssetCacheEntry = {
    promise: Promise.resolve(new ArrayBuffer(0)),
    progressListeners,
    lastProgress: 0,
    settled: false,
  };

  const notifyProgress = (ratio: number): void => {
    entry.lastProgress = Math.max(entry.lastProgress, ratio);
    for (const listener of [...entry.progressListeners]) {
      try {
        listener(entry.lastProgress);
      } catch {
        // Isolate listener errors so sibling callers still receive progress.
      }
    }
  };

  const promise = fetch(url)
    .then((response) => {
      if (!response.ok) {
        if (assetCache.get(url) === entry) {
          assetCache.delete(url);
        }
        throw new Error(`Failed to fetch hub asset '${url}': HTTP ${response.status}`);
      }
      return readResponseBytes(response, notifyProgress);
    })
    .then(
      (buf) => {
        entry.settled = true;
        entry.progressListeners.clear();
        return buf;
      },
      (err: unknown) => {
        if (assetCache.get(url) === entry) {
          assetCache.delete(url);
        }
        entry.progressListeners.clear();
        throw err;
      },
    );

  entry.promise = promise;
  assetCache.set(url, entry);
  return promise;
}
