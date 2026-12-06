// Cached binary static-asset loader for 3D Hub props (ADR 0023):
// isolates network fetch() inside src/host/ and memoizes in-flight Promises by
// URL so remounts reuse the same buffer and never abort active fetches.

const assetPromiseCache = new Map<string, Promise<ArrayBuffer>>();

async function readResponseWithProgress(
  response: Response,
  onProgress?: (ratio: number) => void,
): Promise<ArrayBuffer> {
  if (onProgress === undefined) {
    return response.arrayBuffer();
  }
  const headers = response.headers as Headers | undefined;
  const headerLen =
    headers !== undefined && typeof headers.get === 'function'
      ? headers.get('content-length')
      : null;
  const total = headerLen !== null ? Number.parseInt(headerLen, 10) : 0;
  const body = response.body as ReadableStream<Uint8Array> | null | undefined;
  if (body === null || body === undefined || !Number.isFinite(total) || total <= 0) {
    const buf = await response.arrayBuffer();
    onProgress(1);
    return buf;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    chunks.push(step.value);
    loaded += step.value.byteLength;
    onProgress(Math.min(1, loaded / total));
  }
  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  onProgress(1);
  return merged.buffer;
}

export function fetchCachedAssetBytes(
  url: string,
  onProgress?: (ratio: number) => void,
): Promise<ArrayBuffer> {
  const cached = assetPromiseCache.get(url);
  if (cached !== undefined) {
    return cached.then((buf) => {
      onProgress?.(1);
      return buf;
    });
  }
  const promise = fetch(url).then((response) => {
    if (!response.ok) {
      assetPromiseCache.delete(url);
      throw new Error(`Failed to fetch hub asset '${url}': HTTP ${response.status}`);
    }
    return readResponseWithProgress(response, onProgress);
  });
  promise.catch(() => {
    assetPromiseCache.delete(url);
  });
  assetPromiseCache.set(url, promise);
  return promise;
}
