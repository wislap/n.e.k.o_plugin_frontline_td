// Pure-Node unit tests for host/vrm-storage.ts:
// verifies GLB binary magic/version/length validation, bundled 'sensei'
// default, localStorage preference sanitization (including legacy 'sister'
// normalization), IndexedDB round-trip, and late-resolving onblocked
// IDBDatabase connection cleanup.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_CUSTOM_VRM_BYTES,
  bindVrmAvatarPrefAdapter,
  clearCustomVrm,
  isValidGlbVrmBytes,
  loadCustomVrm,
  loadVrmAvatarPref,
  saveCustomVrm,
  saveCustomVrmDetailed,
  saveVrmAvatarPref,
} from './vrm-storage';

function makeValidGlbBuffer(totalLength = 32): ArrayBuffer {
  const buf = new ArrayBuffer(totalLength);
  const view = new DataView(buf);
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true); // version 2
  view.setUint32(8, totalLength, true);
  return buf;
}

function makeValidGlbBytes(totalLength = 32): Uint8Array {
  return new Uint8Array(makeValidGlbBuffer(totalLength));
}

function createFakeLocalStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => {
      map.clear();
    },
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

interface FakeIdbHarness {
  readonly open: ReturnType<typeof vi.fn>;
  readonly storeMap: Map<string, unknown>;
  readonly closedDbs: Array<{ close: ReturnType<typeof vi.fn> }>;
}

function createFakeIndexedDb(opts?: {
  readonly mode?: 'normal' | 'blocked-then-success';
}): FakeIdbHarness {
  const storeMap = new Map<string, unknown>();
  const closedDbs: Array<{ close: ReturnType<typeof vi.fn> }> = [];
  const mode = opts?.mode ?? 'normal';

  const open = vi.fn(() => {
    const dbClose = vi.fn();
    const fakeDb = {
      objectStoreNames: { contains: () => true },
      createObjectStore: vi.fn(),
      close: dbClose,
      transaction: () => {
        const tx: {
          oncomplete: (() => void) | null;
          onerror: (() => void) | null;
          onabort: (() => void) | null;
          objectStore: () => {
            put: (record: { id: string }) => void;
            get: (id: string) => {
              result: unknown;
              onsuccess: (() => void) | null;
              onerror: (() => void) | null;
            };
            delete: (id: string) => void;
          };
        } = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore: () => ({
            put: (record: { id: string }) => {
              storeMap.set(record.id, record);
              queueMicrotask(() => tx.oncomplete?.());
            },
            get: (id: string) => {
              const req: {
                result: unknown;
                onsuccess: (() => void) | null;
                onerror: (() => void) | null;
              } = {
                result: storeMap.get(id),
                onsuccess: null,
                onerror: null,
              };
              queueMicrotask(() => req.onsuccess?.());
              return req;
            },
            delete: (id: string) => {
              storeMap.delete(id);
              queueMicrotask(() => tx.oncomplete?.());
            },
          }),
        };
        return tx;
      },
    };
    closedDbs.push({ close: dbClose });

    const request: {
      result: unknown;
      onupgradeneeded: (() => void) | null;
      onsuccess: (() => void) | null;
      onerror: (() => void) | null;
      onblocked: (() => void) | null;
    } = {
      result: fakeDb,
      onupgradeneeded: null,
      onsuccess: null,
      onerror: null,
      onblocked: null,
    };

    queueMicrotask(() => {
      if (mode === 'blocked-then-success') {
        request.onblocked?.();
        // Late success after caller already settled null on blocked open.
        queueMicrotask(() => {
          request.onsuccess?.();
        });
        return;
      }
      request.onsuccess?.();
    });

    return request;
  });

  return { open, storeMap, closedDbs };
}

describe('host/vrm-storage', () => {
  afterEach(() => {
    bindVrmAvatarPrefAdapter(null);
    vi.unstubAllGlobals();
  });

  it('validates GLB v2 binary magic, version, and byte length bounds strictly', () => {
    expect(isValidGlbVrmBytes(makeValidGlbBytes(32))).toBe(true);
    expect(isValidGlbVrmBytes(makeValidGlbBuffer(32))).toBe(true);

    // Empty or truncated below 20-byte header + chunk minimum
    expect(isValidGlbVrmBytes(new Uint8Array(0))).toBe(false);
    expect(isValidGlbVrmBytes(new Uint8Array(19))).toBe(false);

    // Wrong magic (e.g. HTML error page)
    const html = new TextEncoder().encode('<!DOCTYPE html><html>404</html>');
    expect(isValidGlbVrmBytes(html)).toBe(false);

    // Wrong GLB version (v1)
    const wrongVersion = makeValidGlbBytes(32);
    new DataView(wrongVersion.buffer).setUint32(4, 1, true);
    expect(isValidGlbVrmBytes(wrongVersion)).toBe(false);

    // Declared length exceeds actual buffer (truncated download)
    const truncated = makeValidGlbBytes(32);
    new DataView(truncated.buffer).setUint32(8, 128, true);
    expect(isValidGlbVrmBytes(truncated)).toBe(false);

    // Oversized buffer rejected before constructing a DataView
    const fakeOversize = {
      buffer: makeValidGlbBuffer(32),
      byteOffset: 0,
      byteLength: MAX_CUSTOM_VRM_BYTES + 1,
    } as unknown as Uint8Array;
    expect(isValidGlbVrmBytes(fakeOversize)).toBe(false);
  });

  it('defaults avatar preference to built-in sensei and normalizes legacy sister or unknown ids to sensei', () => {
    const storage = createFakeLocalStorage();
    vi.stubGlobal('localStorage', storage);

    expect(loadVrmAvatarPref()).toEqual({ source: 'builtin', builtinId: 'sensei' });

    expect(saveVrmAvatarPref({ source: 'builtin', builtinId: 'sensei' })).toBe(true);
    expect(loadVrmAvatarPref()).toEqual({ source: 'builtin', builtinId: 'sensei' });

    // Legacy 'sister' preference safely normalizes to 'sensei'
    storage.setItem(
      'frontline_td.v2.vrm_avatar_pref',
      JSON.stringify({ source: 'builtin', builtinId: 'sister' }),
    );
    expect(loadVrmAvatarPref()).toEqual({ source: 'builtin', builtinId: 'sensei' });

    // Legacy 'sister' paired with custom avatar keeps custom source while normalizing builtinId
    storage.setItem(
      'frontline_td.v2.vrm_avatar_pref',
      JSON.stringify({ source: 'custom', builtinId: 'sister', customName: 'my.vrm' }),
    );
    expect(loadVrmAvatarPref()).toEqual({
      source: 'custom',
      builtinId: 'sensei',
      customName: 'my.vrm',
    });

    // Unknown or corrupted preference safely falls back to sensei
    storage.setItem(
      'frontline_td.v2.vrm_avatar_pref',
      JSON.stringify({ source: 'builtin', builtinId: 'unknown' }),
    );
    expect(loadVrmAvatarPref()).toEqual({ source: 'builtin', builtinId: 'sensei' });

    storage.setItem('frontline_td.v2.vrm_avatar_pref', '{invalid-json');
    expect(loadVrmAvatarPref()).toEqual({ source: 'builtin', builtinId: 'sensei' });
  });

  it('rejects corrupt/empty payloads before opening IndexedDB and round-trips valid GLB bytes', async () => {
    const idb = createFakeIndexedDb();
    vi.stubGlobal('indexedDB', { open: idb.open });

    // Corrupt payload rejected without touching IndexedDB
    expect(await saveCustomVrm('bad.vrm', new Uint8Array(0))).toBe(false);
    expect(await saveCustomVrm('html.vrm', new TextEncoder().encode('<html>not glb</html>'))).toBe(
      false,
    );
    expect(idb.open).not.toHaveBeenCalled();

    // Valid GLB saves, loads back, and clears cleanly
    const valid = makeValidGlbBytes(64);
    expect(await saveCustomVrm('  commander.vrm  ', valid)).toBe(true);
    expect(idb.open).toHaveBeenCalledTimes(1);

    const loaded = await loadCustomVrm();
    expect(loaded).not.toBeNull();
    expect(loaded?.name).toBe('commander.vrm');
    expect(loaded?.bytes.byteLength).toBe(64);

    // Corrupt stored record in IDB is rejected on load
    idb.storeMap.set('active', {
      id: 'active',
      name: 'corrupt.vrm',
      bytes: new Uint8Array([1, 2, 3, 4]).buffer,
      savedAt: 1,
    });
    expect(await loadCustomVrm()).toBeNull();

    await clearCustomVrm();
    expect(idb.storeMap.has('active')).toBe(false);
  });

  it('closes late-resolving IDBDatabase connections after onblocked fires', async () => {
    const idb = createFakeIndexedDb({ mode: 'blocked-then-success' });
    vi.stubGlobal('indexedDB', { open: idb.open });

    const result = await loadCustomVrm();
    expect(result).toBeNull();

    // Allow the late onsuccess microtask to fire
    await new Promise((r) => setTimeout(r, 0));
    expect(idb.closedDbs.length).toBe(1);
    expect(idb.closedDbs[0]?.close).toHaveBeenCalledTimes(1);
  });

  it('avoids copying standalone ArrayBuffers while still slicing sub-views', async () => {
    const idb = createFakeIndexedDb();
    vi.stubGlobal('indexedDB', { open: idb.open });

    const rawBuf = makeValidGlbBuffer(64);
    expect(await saveCustomVrm('direct.vrm', rawBuf)).toBe(true);
    const stored = idb.storeMap.get('active') as { bytes: ArrayBuffer };
    expect(stored.bytes).toBe(rawBuf);
    const loaded = await loadCustomVrm();
    expect(loaded?.bytes).toBe(rawBuf);

    // Sub-view with non-zero byteOffset is sliced down to exact byteLength.
    const padded = new Uint8Array(96);
    padded.set(makeValidGlbBytes(48), 16);
    const subView = padded.subarray(16, 64);
    expect(await saveCustomVrm('subview.vrm', subView)).toBe(true);
    const loadedSub = await loadCustomVrm();
    expect(loadedSub?.bytes.byteLength).toBe(48);
    expect(loadedSub?.bytes).not.toBe(padded.buffer);
  });

  it('classifies IndexedDB write failures and serializes overlapping IDB operations FIFO', async () => {
    expect(await saveCustomVrmDetailed('bad.vrm', new Uint8Array(4))).toEqual({
      ok: false,
      reason: 'invalid_glb',
    });
    // No indexedDB global -> unavailable
    expect(await saveCustomVrmDetailed('ok.vrm', makeValidGlbBuffer(32))).toEqual({
      ok: false,
      reason: 'unavailable',
    });

    // Blocked open -> blocked
    const blockedIdb = createFakeIndexedDb({ mode: 'blocked-then-success' });
    vi.stubGlobal('indexedDB', { open: blockedIdb.open });
    expect(await saveCustomVrmDetailed('ok.vrm', makeValidGlbBuffer(32))).toEqual({
      ok: false,
      reason: 'blocked',
    });

    // QuotaExceededError on transaction -> quota
    vi.stubGlobal('indexedDB', {
      open: () => {
        const req: {
          result: unknown;
          onsuccess: (() => void) | null;
        } = {
          result: {
            objectStoreNames: { contains: () => true },
            close: vi.fn(),
            transaction: () => {
              const tx: {
                error: { name: string };
                oncomplete: (() => void) | null;
                onerror: (() => void) | null;
                onabort: (() => void) | null;
                objectStore: () => { put: () => void };
              } = {
                error: { name: 'QuotaExceededError' },
                oncomplete: null,
                onerror: null,
                onabort: null,
                objectStore: () => ({
                  put: () => {
                    queueMicrotask(() => tx.onerror?.());
                  },
                }),
              };
              return tx;
            },
          },
          onsuccess: null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    });
    expect(await saveCustomVrmDetailed('big.vrm', makeValidGlbBuffer(32))).toEqual({
      ok: false,
      reason: 'quota',
    });

    // Overlapping save -> clear -> save execute strictly in FIFO order.
    const events: string[] = [];
    const storeMap = new Map<string, unknown>();
    let openCount = 0;
    vi.stubGlobal('indexedDB', {
      open: () => {
        const id = ++openCount;
        const req: { result: unknown; onsuccess: (() => void) | null } = {
          result: {
            objectStoreNames: { contains: () => true },
            close: () => {
              events.push(`close:${id}`);
            },
            transaction: () => {
              const tx: {
                oncomplete: (() => void) | null;
                objectStore: () => {
                  put: (rec: { id: string; name: string }) => void;
                  delete: (k: string) => void;
                };
              } = {
                oncomplete: null,
                objectStore: () => ({
                  put: (rec) => {
                    events.push(`put:${id}:${rec.name}`);
                    storeMap.set(rec.id, rec);
                    setTimeout(() => tx.oncomplete?.(), id === 1 ? 15 : 1);
                  },
                  delete: (k) => {
                    events.push(`del:${id}`);
                    storeMap.delete(k);
                    setTimeout(() => tx.oncomplete?.(), 1);
                  },
                }),
              };
              return tx;
            },
          },
          onsuccess: null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    });

    const p1 = saveCustomVrm('first.vrm', makeValidGlbBuffer(32));
    const p2 = clearCustomVrm();
    const p3 = saveCustomVrm('second.vrm', makeValidGlbBuffer(32));
    await Promise.all([p1, p2, p3]);
    expect(events).toEqual([
      'put:1:first.vrm',
      'close:1',
      'del:2',
      'close:2',
      'put:3:second.vrm',
      'close:3',
    ]);
    expect((storeMap.get('active') as { name: string }).name).toBe('second.vrm');
  });
});
