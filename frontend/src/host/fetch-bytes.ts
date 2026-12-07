// Shared streaming binary response reader for host/ asset loaders (ADR 0023):
// avoids duplicating ReadableStream progress assembly across VRM and hub-prop
// loaders while falling back cleanly when Content-Length or ReadableStream is absent.

export async function readResponseBytes(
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
  try {
    for (;;) {
      const step = await reader.read();
      if (step.done) break;
      chunks.push(step.value);
      loaded += step.value.byteLength;
      onProgress(Math.min(1, loaded / total));
    }
  } finally {
    if (typeof reader.releaseLock === 'function') {
      reader.releaseLock();
    }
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

export async function fetchAssetBytes(
  url: string,
  options?: {
    readonly signal?: AbortSignal;
    readonly onProgress?: (ratio: number) => void;
    readonly errorLabel?: string;
  },
): Promise<ArrayBuffer> {
  const signal = options?.signal;
  const response = await fetch(url, signal !== undefined ? { signal } : undefined);
  if (!response.ok) {
    const label = options?.errorLabel ?? 'asset';
    throw new Error(`Failed to fetch ${label} '${url}': HTTP ${response.status}`);
  }
  return readResponseBytes(response, options?.onProgress);
}
