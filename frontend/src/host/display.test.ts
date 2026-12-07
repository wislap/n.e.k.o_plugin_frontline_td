import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  displayState,
  exitDisplayMode,
  initDisplayState,
  onDisplayStateChange,
  requestDisplayMode,
  resetDisplayCacheForTests,
  type DisplayMode,
  type DisplayResult,
  type DisplayState,
} from './display';

const SUPPORTED_STATE: DisplayState = {
  mode: 'normal',
  supportedModes: ['fullscreen', 'focus'],
};

interface MockSdkControls {
  requestMode: ReturnType<typeof vi.fn<(mode: DisplayMode) => Promise<DisplayResult>>>;
  exit: ReturnType<typeof vi.fn<() => Promise<DisplayResult>>>;
  getState: ReturnType<typeof vi.fn<() => Promise<DisplayState>>>;
  emitState: (state: DisplayState) => void;
}

function installSdk(opts?: {
  getState?: () => Promise<DisplayState>;
  requestResult?: DisplayResult;
  exitResult?: DisplayResult;
}): MockSdkControls {
  const sdkListeners = new Set<(state: DisplayState) => void>();
  const getState = vi.fn(opts?.getState ?? (() => Promise.resolve(SUPPORTED_STATE)));
  const requestMode = vi.fn((mode: DisplayMode): Promise<DisplayResult> =>
    Promise.resolve(
      opts?.requestResult ?? {
        status: 'applied',
        state: { mode, supportedModes: ['fullscreen', 'focus'] },
      },
    ),
  );
  const exit = vi.fn((): Promise<DisplayResult> =>
    Promise.resolve(
      opts?.exitResult ?? {
        status: 'applied',
        state: SUPPORTED_STATE,
      },
    ),
  );
  const sdk = {
    requestMode,
    exit,
    getState,
    onStateChange: (listener: (state: DisplayState) => void) => {
      sdkListeners.add(listener);
      return () => {
        sdkListeners.delete(listener);
      };
    },
  };
  (globalThis as { window?: unknown }).window = { NekoPluginDisplay: sdk };
  return {
    requestMode,
    exit,
    getState,
    emitState: (state: DisplayState) => {
      for (const listener of sdkListeners) listener(state);
    },
  };
}

interface RealDisplaySdk {
  getState(): Promise<DisplayState>;
  requestMode(mode: DisplayMode): Promise<DisplayResult>;
  exit(): Promise<DisplayResult>;
  onStateChange(listener: (state: DisplayState) => void): () => void;
}

type RealDisplayFactory = (options: {
  origin: string;
  reportError?: (scope: string, error: unknown) => void;
}) => RealDisplaySdk;

const HOST_DISPLAY_SDK_URL = new URL(
  '../../../../../../static/plugin-ui-sdk/display.js',
  import.meta.url,
);

function getBuiltinFs(): {
  existsSync: (path: URL) => boolean;
  readFileSync: (path: URL, encoding: 'utf8') => string;
} {
  const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
    .getBuiltinModule;
  if (typeof getBuiltin !== 'function') {
    throw new Error('process.getBuiltinModule is required in Node >= 24');
  }
  return getBuiltin('node:fs') as {
    existsSync: (path: URL) => boolean;
    readFileSync: (path: URL, encoding: 'utf8') => string;
  };
}

function hasHostDisplaySdk(): boolean {
  return getBuiltinFs().existsSync(HOST_DISPLAY_SDK_URL);
}

function loadRealDisplayFactory(): RealDisplayFactory {
  const getBuiltin = (process as unknown as { getBuiltinModule?: (id: string) => unknown })
    .getBuiltinModule;
  if (typeof getBuiltin !== 'function') {
    throw new Error('process.getBuiltinModule is required in Node >= 24');
  }
  const fsMod = getBuiltinFs();
  const vmMod = getBuiltin('node:vm') as {
    runInThisContext: (code: string, options?: { filename?: string }) => unknown;
  };
  const source = fsMod.readFileSync(HOST_DISPLAY_SDK_URL, 'utf8');
  const wrapped = `(function () {\nconst module = { exports: {}, nekoPluginDisplayFactoryOnly: true };\n${source}\nreturn module.exports;\n})()`;
  const factory = vmMod.runInThisContext(wrapped, { filename: 'display.js' });
  if (typeof factory !== 'function') {
    throw new Error('display.js did not export factory when nekoPluginDisplayFactoryOnly=true');
  }
  return factory as RealDisplayFactory;
}

afterEach(() => {
  resetDisplayCacheForTests();
  delete (globalThis as { window?: unknown }).window;
  delete (globalThis as { document?: unknown }).document;
});

describe('host/display', () => {
  test('degrades to unsupported without the SDK global', async () => {
    expect(displayState()).toEqual({ mode: 'normal', supportedModes: [] });
    expect(await initDisplayState()).toEqual({ mode: 'normal', supportedModes: [] });
    expect((await requestDisplayMode('fullscreen')).status).toBe('unsupported');
    expect((await exitDisplayMode()).status).toBe('unsupported');
    const off = onDisplayStateChange(() => undefined);
    off();
  });

  test('hydrates async getState(), updates cache, and notifies listeners', async () => {
    const sdk = installSdk();
    const seen: DisplayState[] = [];
    const off = onDisplayStateChange((state) => {
      seen.push(state);
    });

    // Synchronous read starts at UNSUPPORTED before the async getState() resolves.
    expect(displayState()).toEqual({ mode: 'normal', supportedModes: [] });
    const hydrated = await initDisplayState();
    expect(sdk.getState).toHaveBeenCalledTimes(1);
    expect(hydrated).toEqual(SUPPORTED_STATE);
    expect(displayState()).toEqual(SUPPORTED_STATE);
    expect(seen).toEqual([SUPPORTED_STATE]);

    await requestDisplayMode('fullscreen');
    expect(sdk.requestMode).toHaveBeenCalledWith('fullscreen');
    expect(displayState().mode).toBe('fullscreen');

    await exitDisplayMode();
    expect(sdk.exit).toHaveBeenCalledTimes(1);
    expect(displayState().mode).toBe('normal');
    off();
  });

  test('guards stale getState(), rejected AbortError, reset, and unsubscribed listeners', async () => {
    let resolvePending!: (state: DisplayState) => void;
    const sdk = installSdk({
      getState: () =>
        new Promise<DisplayState>((resolve) => {
          resolvePending = resolve;
        }),
    });

    const received: DisplayState[] = [];
    const off = onDisplayStateChange((state) => {
      received.push(state);
    });
    const initPromise = initDisplayState();

    // Newer authoritative push arrives before initial getState() resolves.
    const livePush: DisplayState = { mode: 'focus', supportedModes: ['focus', 'fullscreen'] };
    sdk.emitState(livePush);
    expect(displayState()).toEqual(livePush);

    // Late stale getState() must NOT clobber the newer authoritative state.
    resolvePending({ mode: 'normal', supportedModes: ['fullscreen'] });
    expect(await initPromise).toEqual(livePush);
    expect(displayState()).toEqual(livePush);
    expect(received).toEqual([livePush]);

    // Unsubscribed listener receives no further updates.
    off();
    sdk.emitState(SUPPORTED_STATE);
    expect(received).toEqual([livePush]);

    // Rejected getState() (e.g. AbortError on pagehide) degrades cleanly and allows retry.
    resetDisplayCacheForTests();
    let attempt = 0;
    installSdk({
      getState: () => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new DOMException('disposed', 'AbortError'));
        }
        return Promise.resolve(SUPPORTED_STATE);
      },
    });
    expect(await initDisplayState()).toEqual({ mode: 'normal', supportedModes: [] });
    expect(await initDisplayState()).toEqual(SUPPORTED_STATE);
  });

  test('ignores stale getState() resolution after resetDisplayCacheForTests()', async () => {
    let resolveStale!: (state: DisplayState) => void;
    installSdk({
      getState: () =>
        new Promise<DisplayState>((resolve) => {
          resolveStale = resolve;
        }),
    });

    const stalePromise = initDisplayState();
    resetDisplayCacheForTests();
    resolveStale(SUPPORTED_STATE);
    await stalePromise;
    expect(displayState()).toEqual({ mode: 'normal', supportedModes: [] });
  });

  test('keeps displayState() side-effect-free during render, guards stale request/exit with stateVersion, and notifies listeners on SDK degradation', async () => {
    let resolveRequest!: (result: DisplayResult) => void;
    let resolveExit!: (result: DisplayResult) => void;
    const sdkListeners = new Set<(state: DisplayState) => void>();
    const getState = vi.fn(() => Promise.resolve(SUPPORTED_STATE));
    const sdk = {
      getState,
      requestMode: vi.fn(
        () =>
          new Promise<DisplayResult>((resolve) => {
            resolveRequest = resolve;
          }),
      ),
      exit: vi.fn(
        () =>
          new Promise<DisplayResult>((resolve) => {
            resolveExit = resolve;
          }),
      ),
      onStateChange: (listener: (state: DisplayState) => void) => {
        sdkListeners.add(listener);
        return () => {
          sdkListeners.delete(listener);
        };
      },
    };
    const emitState = (state: DisplayState) => {
      for (const listener of sdkListeners) listener(state);
    };
    (globalThis as { window?: unknown }).window = { NekoPluginDisplay: sdk };

    // Calling displayState() before init/subscribe must be pure (no getState() RPC or SDK bind).
    expect(displayState()).toEqual({ mode: 'normal', supportedModes: [] });
    expect(getState).not.toHaveBeenCalled();
    expect(sdkListeners.size).toBe(0);

    const seen: DisplayState[] = [];
    const off = onDisplayStateChange((state) => {
      seen.push(state);
    });
    await initDisplayState();
    expect(getState).toHaveBeenCalledTimes(1);

    // Authoritative push during in-flight requestDisplayMode must not be clobbered by stale reply.
    const reqPromise = requestDisplayMode('fullscreen');
    const newerFocus: DisplayState = { mode: 'focus', supportedModes: ['fullscreen', 'focus'] };
    emitState(newerFocus);
    resolveRequest({
      status: 'applied',
      state: { mode: 'fullscreen', supportedModes: ['fullscreen', 'focus'] },
    });
    await reqPromise;
    expect(displayState()).toEqual(newerFocus);

    // Authoritative push during in-flight exitDisplayMode must not be clobbered by stale reply.
    const exitPromise = exitDisplayMode();
    const newerFullscreen: DisplayState = {
      mode: 'fullscreen',
      supportedModes: ['fullscreen', 'focus'],
    };
    emitState(newerFullscreen);
    resolveExit({ status: 'applied', state: SUPPORTED_STATE });
    await exitPromise;
    expect(displayState()).toEqual(newerFullscreen);

    // Removing the SDK degrades state to UNSUPPORTED and notifies listeners.
    (globalThis as { window?: unknown }).window = {};
    expect(displayState()).toEqual({ mode: 'normal', supportedModes: [] });
    await initDisplayState();
    expect(seen.at(-1)).toEqual({ mode: 'normal', supportedModes: [] });
    off();
  });

  // Standalone plugin repo checkouts (e.g. GitHub Actions) do not include the outer N.E.K.O host checkout.
  test.skipIf(!hasHostDisplaySdk())(
    'contract: works end-to-end with real static/plugin-ui-sdk/display.js factory',
    async () => {
      const factory = loadRealDisplayFactory();
      const origin = 'https://host.example';
      const messageListeners: ((event: {
        source: unknown;
        origin: string;
        data: unknown;
      }) => void)[] = [];
      const postedToParent: unknown[] = [];

      const mockParent = {
        postMessage: (msg: unknown) => {
          postedToParent.push(msg);
        },
      };
      const mockWindow: Record<string, unknown> = {
        parent: mockParent,
        location: { origin },
        setTimeout,
        addEventListener: (
          type: string,
          fn: (event: { source: unknown; origin: string; data: unknown }) => void,
        ) => {
          if (type === 'message') messageListeners.push(fn);
        },
      };
      (globalThis as { window?: unknown }).window = mockWindow;
      (globalThis as { document?: unknown }).document = { readyState: 'complete' };

      const realClient = factory({ origin, reportError: () => undefined });
      mockWindow['NekoPluginDisplay'] = realClient;

      const dispatchFromParent = (data: unknown): void => {
        for (const listener of messageListeners) {
          listener({ source: mockParent, origin, data });
        }
      };

      const states: DisplayState[] = [];
      const off = onDisplayStateChange((state) => {
        states.push(state);
      });

      // Real display.js getState() returns a Promise — displayState() stays synchronous & safe.
      expect(displayState()).toEqual({ mode: 'normal', supportedModes: [] });
      const initPromise = initDisplayState();

      // Simulate real host handshake from static/plugin-ui-sdk/display.js.
      dispatchFromParent({ type: 'neko-plugin-display-connect', connectionId: 'conn-1' });
      const readyMsg = postedToParent.find(
        (m): m is { type: string; documentId: string; connectionId: string } =>
          typeof m === 'object' &&
          m !== null &&
          (m as { type?: unknown }).type === 'neko-plugin-display-ready',
      );
      expect(readyMsg).toBeDefined();
      if (readyMsg === undefined) return;

      dispatchFromParent({
        type: 'neko-plugin-display-connected',
        documentId: readyMsg.documentId,
        connectionId: 'conn-1',
        state: SUPPORTED_STATE,
      });

      const getStateReq = postedToParent.find(
        (m): m is { type: string; requestId: string; method: string } =>
          typeof m === 'object' &&
          m !== null &&
          (m as { method?: unknown }).method === 'display.getState',
      );
      expect(getStateReq).toBeDefined();
      if (getStateReq !== undefined) {
        dispatchFromParent({
          type: 'neko-hosted-surface-response',
          documentId: readyMsg.documentId,
          connectionId: 'conn-1',
          requestId: getStateReq.requestId,
          ok: true,
          result: SUPPORTED_STATE,
        });
      }

      expect(await initPromise).toEqual(SUPPORTED_STATE);
      expect(displayState()).toEqual(SUPPORTED_STATE);
      expect(states).toContainEqual(SUPPORTED_STATE);

      // Real requestMode() round-trip through display.js.
      const reqPromise = requestDisplayMode('fullscreen');
      const modeReq = postedToParent.find(
        (m): m is { type: string; requestId: string; method: string } =>
          typeof m === 'object' &&
          m !== null &&
          (m as { method?: unknown }).method === 'display.requestMode',
      );
      expect(modeReq).toBeDefined();
      if (modeReq !== undefined) {
        dispatchFromParent({
          type: 'neko-hosted-surface-response',
          documentId: readyMsg.documentId,
          connectionId: 'conn-1',
          requestId: modeReq.requestId,
          ok: true,
          result: {
            status: 'applied',
            state: { mode: 'fullscreen', supportedModes: ['fullscreen', 'focus'] },
          },
        });
      }
      const modeRes = await reqPromise;
      expect(modeRes.status).toBe('applied');
      expect(displayState().mode).toBe('fullscreen');
      off();
    },
  );
});
