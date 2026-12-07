// Persistence & asset-fetch adapter for VRM avatars (ADR 0023 / ADR 0070):
// stores custom .vrm binary payloads in IndexedDB, avatar selection preference
// in localStorage, and isolates network fetch() calls inside src/host/.

export type BuiltinVrmId = 'sensei';
type VrmAvatarSource = 'builtin' | 'custom';

interface StoredVrmAvatarPref {
  readonly source: VrmAvatarSource;
  readonly builtinId: BuiltinVrmId;
  readonly customName?: string;
}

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

const DEFAULT_AVATAR_PREF: StoredVrmAvatarPref = {
  source: 'builtin',
  builtinId: 'sensei',
};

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

function openVrmDatabase(): Promise<IDBDatabase | null> {
  const idb = browserIndexedDb();
  if (idb === null) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null): void => {
      if (settled) {
        // If onblocked settled null first and onsuccess arrives later, close the
        // late IDBDatabase immediately instead of leaking an open connection.
        if (db !== null) {
          try {
            db.close();
          } catch {
            /* Ignore close errors on late-resolving blocked opens. */
          }
        }
        return;
      }
      settled = true;
      resolve(db);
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
        finish(request.result);
      };
      request.onerror = () => {
        finish(null);
      };
      request.onblocked = () => {
        finish(null);
      };
    } catch {
      finish(null);
    }
  });
}

function toArrayBufferCopy(bytes: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) {
    return bytes.slice(0);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function extractRecordBytes(raw: unknown): ArrayBuffer | null {
  if (raw instanceof ArrayBuffer) {
    return raw.slice(0);
  }
  if (ArrayBuffer.isView(raw)) {
    const view = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy.buffer;
  }
  return null;
}

export async function saveCustomVrm(
  name: string,
  bytes: ArrayBuffer | Uint8Array,
): Promise<boolean> {
  if (!isValidGlbVrmBytes(bytes)) {
    return false;
  }
  const db = await openVrmDatabase();
  if (db === null) {
    return false;
  }
  const cleanName = name.trim() === '' ? 'custom.vrm' : name.trim();
  const payload: CustomVrmRecord = {
    id: ACTIVE_CUSTOM_VRM_ID,
    name: cleanName,
    bytes: toArrayBufferCopy(bytes),
    savedAt: Date.now(),
  };
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        db.close();
      } catch {
        /* Ignore close errors on torn-down databases. */
      }
      resolve(ok);
    };
    try {
      const tx = db.transaction(VRM_STORE_NAME, 'readwrite');
      const store = tx.objectStore(VRM_STORE_NAME);
      store.put(payload);
      tx.oncomplete = () => {
        finish(true);
      };
      tx.onerror = () => {
        finish(false);
      };
      tx.onabort = () => {
        finish(false);
      };
    } catch {
      finish(false);
    }
  });
}

export async function loadCustomVrm(): Promise<StoredCustomVrm | null> {
  const db = await openVrmDatabase();
  if (db === null) {
    return null;
  }
  return new Promise((resolve) => {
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
}

export async function clearCustomVrm(): Promise<void> {
  const db = await openVrmDatabase();
  if (db === null) {
    return;
  }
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
}

function sanitizeVrmAvatarPref(raw: unknown): StoredVrmAvatarPref {
  if (!isRecord(raw)) {
    return DEFAULT_AVATAR_PREF;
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

export function loadVrmAvatarPref(): StoredVrmAvatarPref {
  const store = browserLocalStorage();
  if (store === null) {
    return DEFAULT_AVATAR_PREF;
  }
  try {
    const raw = store.getItem(VRM_AVATAR_PREF_KEY);
    if (raw === null) {
      return DEFAULT_AVATAR_PREF;
    }
    const parsed: unknown = JSON.parse(raw);
    return sanitizeVrmAvatarPref(parsed);
  } catch {
    return DEFAULT_AVATAR_PREF;
  }
}

export function saveVrmAvatarPref(pref: StoredVrmAvatarPref): boolean {
  const store = browserLocalStorage();
  if (store === null) {
    return false;
  }
  try {
    const sanitized = sanitizeVrmAvatarPref(pref);
    store.setItem(VRM_AVATAR_PREF_KEY, JSON.stringify(sanitized));
    return true;
  } catch {
    return false;
  }
}

export async function fetchVrmAssetBytes(
  url: string,
  signal?: AbortSignal,
  onProgress?: (ratio: number) => void,
): Promise<ArrayBuffer> {
  const response = await fetch(url, signal !== undefined ? { signal } : undefined);
  if (!response.ok) {
    throw new Error(`Failed to fetch VRM asset '${url}': HTTP ${response.status}`);
  }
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
