// NEKO static-panel display SDK wrapper (M3 E5 / ARCH-01). The host injects
// `window.NekoPluginDisplay` via <script src="/plugin-ui-sdk/display.js">;
// under plain Vite dev that script 404s and everything here degrades to
// 'unsupported'. Typed locally to match the real async display.js contract.

export type DisplayMode = 'fullscreen' | 'focus';
type DisplayStatus = 'applied' | 'declined' | 'unsupported' | 'cancelled' | 'busy' | 'failed';

export interface DisplayState {
  mode: 'normal' | 'fullscreen' | 'focus';
  supportedModes: DisplayMode[];
}

export interface DisplayResult {
  status: DisplayStatus;
  state: DisplayState;
  reason?: string;
}

interface NekoPluginDisplay {
  requestMode(mode: DisplayMode): Promise<DisplayResult>;
  exit(): Promise<DisplayResult>;
  getState(): Promise<DisplayState>;
  onStateChange(listener: (state: DisplayState) => void): () => void;
}

declare global {
  interface Window {
    NekoPluginDisplay?: NekoPluginDisplay;
  }
}

const UNSUPPORTED: DisplayState = { mode: 'normal', supportedModes: [] };

let cachedState: DisplayState = UNSUPPORTED;
let boundApi: NekoPluginDisplay | null = null;
let sdkUnsubscribe: (() => void) | null = null;
let hydrated = false;
let initInFlight: Promise<DisplayState> | null = null;
let cacheEpoch = 0;
let stateVersion = 0;
const listeners = new Set<(state: DisplayState) => void>();

function sdk(): NekoPluginDisplay | undefined {
  return typeof window === 'undefined' ? undefined : window.NekoPluginDisplay;
}

function isDisplayMode(value: unknown): value is DisplayMode {
  return value === 'fullscreen' || value === 'focus';
}

function normalizeDisplayState(raw: unknown): DisplayState | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const mode = rec['mode'];
  if (mode !== 'normal' && mode !== 'fullscreen' && mode !== 'focus') {
    return null;
  }
  const rawModes = rec['supportedModes'];
  if (!Array.isArray(rawModes)) {
    return null;
  }
  return {
    mode,
    supportedModes: rawModes.filter(isDisplayMode),
  };
}

function sameDisplayState(a: DisplayState, b: DisplayState): boolean {
  return (
    a.mode === b.mode &&
    a.supportedModes.length === b.supportedModes.length &&
    a.supportedModes.every((mode, i) => mode === b.supportedModes[i])
  );
}

function notifyListeners(next: DisplayState): void {
  for (const listener of [...listeners]) {
    try {
      listener(next);
    } catch {
      // Isolate listener errors so sibling UI subscribers stay in sync.
    }
  }
}

function applyState(next: DisplayState, authoritative: boolean): void {
  if (authoritative) {
    stateVersion += 1;
    hydrated = true;
  }
  if (sameDisplayState(cachedState, next)) {
    return;
  }
  cachedState = next;
  notifyListeners(next);
}

function ensureSdkBinding(): NekoPluginDisplay | null {
  const api = sdk() ?? null;
  if (api === boundApi) {
    return boundApi;
  }
  sdkUnsubscribe?.();
  sdkUnsubscribe = null;
  cacheEpoch += 1;
  stateVersion = 0;
  hydrated = false;
  initInFlight = null;
  boundApi = api;
  const degraded = !sameDisplayState(cachedState, UNSUPPORTED);
  cachedState = UNSUPPORTED;

  if (api !== null) {
    const boundEpoch = cacheEpoch;
    sdkUnsubscribe = api.onStateChange((raw) => {
      if (boundEpoch !== cacheEpoch || boundApi !== api) {
        return;
      }
      const parsed = normalizeDisplayState(raw);
      if (parsed !== null) {
        applyState(parsed, true);
      }
    });
  }
  if (degraded) {
    notifyListeners(UNSUPPORTED);
  }
  return boundApi;
}

export function initDisplayState(): Promise<DisplayState> {
  const api = ensureSdkBinding();
  if (api === null) {
    return Promise.resolve(UNSUPPORTED);
  }
  if (initInFlight !== null) {
    return initInFlight;
  }
  const epoch = cacheEpoch;
  const startVersion = stateVersion;
  let stateRequest: Promise<DisplayState>;
  try {
    stateRequest = Promise.resolve(api.getState());
  } catch (err: unknown) {
    stateRequest = Promise.reject(err instanceof Error ? err : new Error(String(err)));
  }
  const pending: Promise<DisplayState> = stateRequest
    .then((raw) => {
      if (epoch !== cacheEpoch || boundApi !== api) {
        return cachedState;
      }
      hydrated = true;
      if (stateVersion === startVersion) {
        const parsed = normalizeDisplayState(raw);
        if (parsed !== null) {
          applyState(parsed, false);
        }
      }
      return cachedState;
    })
    .catch(() => {
      // Guard AbortError / timeout rejections so UI mount never hits unhandled rejections.
      return epoch === cacheEpoch && boundApi === api ? cachedState : UNSUPPORTED;
    })
    .finally(() => {
      if (initInFlight === pending) {
        initInFlight = null;
      }
    });
  initInFlight = pending;
  return pending;
}

// Pure synchronous read of the cached display state (safe during React render).
// Call initDisplayState() or onDisplayStateChange() from an effect to bind/hydrate.
export function displayState(): DisplayState {
  if ((sdk() ?? null) !== boundApi) {
    return UNSUPPORTED;
  }
  return cachedState;
}

export async function requestDisplayMode(mode: DisplayMode): Promise<DisplayResult> {
  const api = ensureSdkBinding();
  if (api === null) {
    return { status: 'unsupported', state: UNSUPPORTED };
  }
  const epoch = cacheEpoch;
  const startVersion = stateVersion;
  try {
    const result = await api.requestMode(mode);
    if (epoch === cacheEpoch && boundApi === api && stateVersion === startVersion) {
      const parsed = normalizeDisplayState(result.state);
      if (parsed !== null) {
        applyState(parsed, true);
      }
    }
    return result;
  } catch (err: unknown) {
    return {
      status: 'failed',
      state: cachedState,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function exitDisplayMode(): Promise<DisplayResult> {
  const api = ensureSdkBinding();
  if (api === null) {
    return { status: 'unsupported', state: UNSUPPORTED };
  }
  const epoch = cacheEpoch;
  const startVersion = stateVersion;
  try {
    const result = await api.exit();
    if (epoch === cacheEpoch && boundApi === api && stateVersion === startVersion) {
      const parsed = normalizeDisplayState(result.state);
      if (parsed !== null) {
        applyState(parsed, true);
      }
    }
    return result;
  } catch (err: unknown) {
    return {
      status: 'failed',
      state: cachedState,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

export function onDisplayStateChange(listener: (state: DisplayState) => void): () => void {
  const api = ensureSdkBinding();
  listeners.add(listener);
  if (api !== null && !hydrated && initInFlight === null) {
    void initDisplayState();
  }
  return () => {
    listeners.delete(listener);
  };
}

export function resetDisplayCacheForTests(): void {
  sdkUnsubscribe?.();
  sdkUnsubscribe = null;
  listeners.clear();
  boundApi = null;
  cachedState = UNSUPPORTED;
  hydrated = false;
  initInFlight = null;
  cacheEpoch += 1;
  stateVersion = 0;
}
