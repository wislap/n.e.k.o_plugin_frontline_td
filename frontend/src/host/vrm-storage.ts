// Persistence & asset-fetch adapter for VRM avatars (ADR 0023 / ADR 0070):
// stores custom .vrm binary payloads in IndexedDB (with serialized FIFO ops,
// zero-copy standalone ArrayBuffer handling, and classified write errors),
// routes avatar selection preference through SaveStorage when bound (falling
// back to localStorage for standalone callers), and isolates network fetch()
// calls inside src/host/.
import { fetchAssetBytes } from './fetch-bytes';

export type BuiltinVrmId = 'sensei';
type VrmAvatarSource = 'builtin' | 'custom';

export interface StoredVrmAvatarPref {
  readonly source: VrmAvatarSource;
  readonly builtinId: BuiltinVrmId;
  readonly customName?: string;
}

export interface VrmAvatarPrefAdapter {
  read(): StoredVrmAvatarPref;
  write(pref: StoredVrmAvatarPref): boolean;
}

type CustomVrmWriteErrorReason =
  'invalid_glb' | 'unavailable' | 'blocked' | 'quota' | 'aborted' | 'error';

export type CustomVrmWriteResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: CustomVrmWriteErrorReason };

interface StoredCustomVrm {
  readonly name: string;
  readonly bytes: ArrayBuffer;
  readonly savedAt: number;
}

interface CustomVrmRecord {
  readonly id: string;
  readonly name: string;
  readonly bytes: ArrayBuffer;
  readonly savedAt: number;
}

type OpenDbResult =
  | { readonly ok: true; readonly db: IDBDatabase }
  | { readonly ok: false; readonly reason: 'unavailable' | 'blocked' | 'error' };

const VRM_DB_NAME = 'frontline_td.vrm';
const VRM_DB_VERSION = 1;
const VRM_STORE_NAME = 'custom_vrm';
const ACTIVE_CUSTOM_VRM_ID = 'active';
const VRM_AVATAR_PREF_KEY = 'frontline_td.v2.vrm_avatar_pref';

// glTF 2.0 binary container (GLB) header: 12-byte header ('glTF', version=2,
// total byte length) + at least an 8-byte first chunk header.
const GLB_MAGIC_LE = 0x46546c67; // ASCII 'glTF'
const GLB_VERSION_2 = 2;
const MIN_GLB_BYTES = 20;
export const MAX_CUSTOM_VRM_BYTES = 100 * 1024 * 1024;

export const DEFAULT_VRM_AVATAR_PREF: StoredVrmAvatarPref = {
  source: 'builtin',
  builtinId: 'sensei',
};

let boundAvatarPrefAdapter: VrmAvatarPrefAdapter | null = null;
let idbQueue: Promise<void> = Promise.resolve();

function enqueueIdbOp<T>(op: () => Promise<T>): Promise<T> {
  const next = idbQueue.then(op, op);
  idbQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export function bindVrmAvatarPrefAdapter(adapter: VrmAvatarPrefAdapter | null): void {
  boundAvatarPrefAdapter = adapter;
}

export function isValidGlbVrmBytes(bytes: ArrayBuffer | Uint8Array): boolean {
  if (bytes.byteLength < MIN_GLB_BYTES || bytes.byteLength > MAX_CUSTOM_VRM_BYTES) {
    return false;
  }
  const view =
    bytes instanceof ArrayBuffer
      ? new DataView(bytes)
      : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const declaredLength = view.getUint32(8, true);
  if (magic !== GLB_MAGIC_LE || version !== GLB_VERSION_2) {
    return false;
  }
  return declaredLength >= MIN_GLB_BYTES && declaredLength <= view.byteLength;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function browserLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function browserIndexedDb(): IDBFactory | null {
  try {
    return typeof indexedDB === 'undefined' ? null : indexedDB;
  } catch {
    return null;
  }
}

function openVrmDatabase(): Promise<OpenDbResult> {
  const idb = browserIndexedDb();
  if (idb === null) {
    return Promise.resolve({ ok: false, reason: 'unavailable' });
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: OpenDbResult): void => {
      if (settled) {
        // If onblocked settled first and onsuccess arrives later, close the
        // late IDBDatabase immediately instead of leaking an open connection.
        if (result.ok) {
          try {
            result.db.close();
          } catch {
            /* Ignore close errors on late-resolving blocked opens. */
          }
        }
        return;
      }
      settled = true;
      resolve(result);
    };
    try {
      const request = idb.open(VRM_DB_NAME, VRM_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(VRM_STORE_NAME)) {
          db.createObjectStore(VRM_STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => {
        finish({ ok: true, db: request.result });
      };
      request.onerror = () => {
        finish({ ok: false, reason: 'error' });
      };
      request.onblocked = () => {
        finish({ ok: false, reason: 'blocked' });
      };
    } catch {
      finish({ ok: false, reason: 'error' });
    }
  });
}

// Avoid duplicating standalone ArrayBuffers (up to 100 MB VRMs): only copy
// when a view covers a sub-range or is backed by a SharedArrayBuffer.
function toOwnedArrayBuffer(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) {
    return bytes;
  }
  if (
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength &&
    bytes.buffer instanceof ArrayBuffer
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function extractRecordBytes(raw: unknown): ArrayBuffer | null {
  if (raw instanceof ArrayBuffer) {
    return raw;
  }
  if (ArrayBuffer.isView(raw)) {
    if (
      raw.byteOffset === 0 &&
      raw.byteLength === raw.buffer.byteLength &&
      raw.buffer instanceof ArrayBuffer
    ) {
      return raw.buffer;
    }
    const view = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy.buffer;
  }
  return null;
}

function classifyTransactionError(
  tx: IDBTransaction,
  fallback: 'aborted' | 'error',
): CustomVrmWriteErrorReason {
  const errName = (tx.error as { readonly name?: string } | null | undefined)?.name;
  if (errName === 'QuotaExceededError') {
    return 'quota';
  }
  return fallback;
}

export function saveCustomVrmDetailed(
  name: string,
  bytes: ArrayBuffer | Uint8Array,
): Promise<CustomVrmWriteResult> {
  if (!isValidGlbVrmBytes(bytes)) {
    return Promise.resolve({ ok: false, reason: 'invalid_glb' });
  }
  return enqueueIdbOp(async () => {
    const opened = await openVrmDatabase();
    if (!opened.ok) {
      return opened;
    }
    const { db } = opened;
    const cleanName = name.trim() === '' ? 'custom.vrm' : name.trim();
    const payload: CustomVrmRecord = {
      id: ACTIVE_CUSTOM_VRM_ID,
      name: cleanName,
      bytes: toOwnedArrayBuffer(bytes),
      savedAt: Date.now(),
    };
    return new Promise<CustomVrmWriteResult>((resolve) => {
      let settled = false;
      const finish = (result: CustomVrmWriteResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        try {
          db.close();
        } catch {
          /* Ignore close errors on torn-down databases. */
        }
        resolve(result);
      };
      try {
        const tx = db.transaction(VRM_STORE_NAME, 'readwrite');
        const store = tx.objectStore(VRM_STORE_NAME);
        store.put(payload);
        tx.oncomplete = () => {
          finish({ ok: true });
        };
        tx.onerror = () => {
          finish({ ok: false, reason: classifyTransactionError(tx, 'error') });
        };
        tx.onabort = () => {
          finish({ ok: false, reason: classifyTransactionError(tx, 'aborted') });
        };
      } catch (err: unknown) {
        const reason: CustomVrmWriteErrorReason =
          err instanceof Error && err.name === 'QuotaExceededError' ? 'quota' : 'error';
        finish({ ok: false, reason });
      }
    });
  });
}

export async function saveCustomVrm(
  name: string,
  bytes: ArrayBuffer | Uint8Array,
): Promise<boolean> {
  const result = await saveCustomVrmDetailed(name, bytes);
  return result.ok;
}

export function loadCustomVrm(): Promise<StoredCustomVrm | null> {
  return enqueueIdbOp(async () => {
    const opened = await openVrmDatabase();
    if (!opened.ok) {
      return null;
    }
    const { db } = opened;
    return new Promise<StoredCustomVrm | null>((resolve) => {
      let settled = false;
      const finish = (result: StoredCustomVrm | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        try {
          db.close();
        } catch {
          /* Ignore close errors on torn-down databases. */
        }
        resolve(result);
      };
      try {
        const tx = db.transaction(VRM_STORE_NAME, 'readonly');
        const store = tx.objectStore(VRM_STORE_NAME);
        const req = store.get(ACTIVE_CUSTOM_VRM_ID);
        req.onsuccess = () => {
          const raw: unknown = req.result;
          if (!isRecord(raw) || typeof raw['name'] !== 'string') {
            finish(null);
            return;
          }
          const bytes = extractRecordBytes(raw['bytes']);
          if (bytes === null || !isValidGlbVrmBytes(bytes)) {
            finish(null);
            return;
          }
          const savedAt =
            typeof raw['savedAt'] === 'number' && Number.isFinite(raw['savedAt'])
              ? raw['savedAt']
              : 0;
          finish({
            name: raw['name'],
            bytes,
            savedAt,
          });
        };
        req.onerror = () => {
          finish(null);
        };
        tx.onerror = () => {
          finish(null);
        };
        tx.onabort = () => {
          finish(null);
        };
      } catch {
        finish(null);
      }
    });
  });
}

export function clearCustomVrm(): Promise<void> {
  return enqueueIdbOp(async () => {
    const opened = await openVrmDatabase();
    if (!opened.ok) {
      return;
    }
    const { db } = opened;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        try {
          db.close();
        } catch {
          /* Ignore close errors on torn-down databases. */
        }
        resolve();
      };
      try {
        const tx = db.transaction(VRM_STORE_NAME, 'readwrite');
        const store = tx.objectStore(VRM_STORE_NAME);
        store.delete(ACTIVE_CUSTOM_VRM_ID);
        tx.oncomplete = () => {
          finish();
        };
        tx.onerror = () => {
          finish();
        };
        tx.onabort = () => {
          finish();
        };
      } catch {
        finish();
      }
    });
  });
}

export function sanitizeVrmAvatarPref(raw: unknown): StoredVrmAvatarPref {
  if (!isRecord(raw)) {
    return DEFAULT_VRM_AVATAR_PREF;
  }
  const source: VrmAvatarSource = raw['source'] === 'custom' ? 'custom' : 'builtin';
  // Normalize legacy 'sister' or any unknown builtinId to the single bundled 'sensei' avatar.
  const builtinId: BuiltinVrmId = 'sensei';
  const customName =
    typeof raw['customName'] === 'string' && raw['customName'].trim() !== ''
      ? raw['customName'].trim()
      : undefined;
  return customName !== undefined ? { source, builtinId, customName } : { source, builtinId };
}

export function readLegacyVrmAvatarPref(): StoredVrmAvatarPref | null {
  const store = browserLocalStorage();
  if (store === null) {
    return null;
  }
  try {
    const raw = store.getItem(VRM_AVATAR_PREF_KEY);
    if (raw === null) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    return sanitizeVrmAvatarPref(parsed);
  } catch {
    return null;
  }
}

export function loadVrmAvatarPref(): StoredVrmAvatarPref {
  if (boundAvatarPrefAdapter !== null) {
    return sanitizeVrmAvatarPref(boundAvatarPrefAdapter.read());
  }
  return readLegacyVrmAvatarPref() ?? DEFAULT_VRM_AVATAR_PREF;
}

export function saveVrmAvatarPref(pref: StoredVrmAvatarPref): boolean {
  const sanitized = sanitizeVrmAvatarPref(pref);
  if (boundAvatarPrefAdapter !== null) {
    return boundAvatarPrefAdapter.write(sanitized);
  }
  const store = browserLocalStorage();
  if (store === null) {
    return false;
  }
  try {
    store.setItem(VRM_AVATAR_PREF_KEY, JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}

export function fetchVrmAssetBytes(
  url: string,
  signal?: AbortSignal,
  onProgress?: (ratio: number) => void,
): Promise<ArrayBuffer> {
  return fetchAssetBytes(url, {
    ...(signal !== undefined ? { signal } : {}),
    ...(onProgress !== undefined ? { onProgress } : {}),
    errorLabel: 'VRM asset',
  });
}
