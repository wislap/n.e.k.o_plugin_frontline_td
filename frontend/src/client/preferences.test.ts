// Preferences sanitization, preset detection, SaveStorage persistence round-trip,
// DebugPanel isolation, pagehide flush race hardening, and ?capture= isolation tests (ADR 0070 / DEBT-02).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../i18n';
import { createLocalSaveStorage } from '../host/storage';
import {
  applyBootstrapPreferences,
  applyGraphicsPreset,
  DEFAULT_GRAPHICS,
  detectGraphicsPreset,
  flushPreferencesOnPageHide,
  flushPreferencesWrite,
  GRAPHICS_PRESETS,
  patchGraphicsPreference,
  resetGraphicsPreferences,
  sanitizePreferences,
} from './preferences';
import { useUiStore } from './ui-store';

function memoryPrefsSink(): {
  saved: unknown[];
  writePrefs: (value: unknown) => Promise<void>;
} {
  const saved: unknown[] = [];
  return {
    saved,
    writePrefs: (value) => {
      saved.push(value);
      return Promise.resolve();
    },
  };
}

describe('preferences', () => {
  const originalLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  beforeEach(() => {
    useUiStore.getState().reset();
    applyBootstrapPreferences(null, memoryPrefsSink());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalLocalStorageDesc !== undefined) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDesc);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });

  it('sanitizes corrupt payloads safely and filters invalid keybinding overrides', () => {
    expect(sanitizePreferences(null)).toEqual({
      schemaVersion: 1,
      graphics: DEFAULT_GRAPHICS,
      keybindings: {},
    });

    const cleaned = sanitizePreferences({
      schemaVersion: 99,
      language: 'fr',
      graphics: {
        renderCost: { n8ao: false, dprCap: 99, bloom: 'yes' },
        grassDensity: 3.5,
        info2d: false,
      },
      keybindings: {
        'global.pause': [{ code: 'KeyP' }],
        'global.escape': [{ code: 'KeyM' }],
      },
    });
    expect(cleaned.language).toBeUndefined();
    expect(cleaned.graphics).toEqual({
      renderCost: { ...DEFAULT_GRAPHICS.renderCost, n8ao: false, dprCap: 0 },
      grassDensity: 1,
      info2d: false,
    });
    expect(cleaned.keybindings).toEqual({ 'global.pause': [{ code: 'KeyP' }] });
  });

  it('detects presets and updates ui-store + SaveStorage cleanly', async () => {
    expect(detectGraphicsPreset(GRAPHICS_PRESETS.low)).toBe('low');
    expect(detectGraphicsPreset(GRAPHICS_PRESETS.medium)).toBe('medium');
    expect(detectGraphicsPreset(GRAPHICS_PRESETS.high)).toBe('high');

    const sink = memoryPrefsSink();
    applyBootstrapPreferences(null, sink);
    applyGraphicsPreset('low');
    await flushPreferencesWrite();
    expect(useUiStore.getState().renderCost.n8ao).toBe(false);
    expect(useUiStore.getState().grassDensity).toBe(0);

    patchGraphicsPreference({ grassDensity: 0.35 });
    await flushPreferencesWrite();
    expect(
      detectGraphicsPreset({
        renderCost: useUiStore.getState().renderCost,
        grassDensity: useUiStore.getState().grassDensity,
        info2d: useUiStore.getState().info2d,
      }),
    ).toBe('custom');
    expect(sink.saved.length).toBe(2);
  });

  it('preserves info2d across useUiStore.reset() while resetting per-match UI flags', () => {
    applyBootstrapPreferences(null, memoryPrefsSink());
    patchGraphicsPreference({ info2d: false, grassDensity: 0.4, renderCost: { bloom: false } });
    useUiStore.getState().toggleDebugPanel();
    useUiStore.getState().toggleLogisticsOverlay();
    useUiStore.getState().toggleKeymapHelp();
    useUiStore.getState().toggleMinimap();

    useUiStore.getState().reset();

    const ui = useUiStore.getState();
    expect(ui.info2d).toBe(false);
    expect(ui.grassDensity).toBe(0.4);
    expect(ui.renderCost.bloom).toBe(false);
    expect(ui.debugPanelOpen).toBe(false);
    expect(ui.logisticsOverlay).toBe(false);
    expect(ui.keymapHelpOpen).toBe(false);
    expect(ui.minimapOpen).toBe(true);
  });

  it('preserves info2d when resetting Graphics preferences', async () => {
    const sink = memoryPrefsSink();
    applyBootstrapPreferences(null, sink);
    patchGraphicsPreference({ info2d: false });
    applyGraphicsPreset('low');
    expect(useUiStore.getState().info2d).toBe(false);
    expect(useUiStore.getState().grassDensity).toBe(0);

    resetGraphicsPreferences();
    await flushPreferencesWrite();

    const ui = useUiStore.getState();
    expect(ui.renderCost).toEqual(DEFAULT_GRAPHICS.renderCost);
    expect(ui.grassDensity).toBe(DEFAULT_GRAPHICS.grassDensity);
    expect(ui.info2d).toBe(false);
    expect(sink.saved.at(-1)).toMatchObject({
      graphics: {
        renderCost: DEFAULT_GRAPHICS.renderCost,
        grassDensity: DEFAULT_GRAPHICS.grassDensity,
        info2d: false,
      },
    });
  });

  it('diffs graphics changes against persisted prefs so DebugPanel toggles never leak into v2.prefs', async () => {
    const sink = memoryPrefsSink();
    applyBootstrapPreferences(
      {
        schemaVersion: 1,
        graphics: {
          renderCost: { ...GRAPHICS_PRESETS.high.renderCost },
          grassDensity: 1,
          info2d: true,
        },
      },
      sink,
    );

    // Simulate dev DebugPanel mutating useUiStore transiently.
    useUiStore.getState().setRenderCost({ n8ao: false, bloom: false, shadows: false });
    useUiStore.getState().setGrassDensity(0.15);

    // User toggles an unrelated preference (info2d): saved renderCost & grassDensity stay at persisted values.
    patchGraphicsPreference({ info2d: false });
    await flushPreferencesWrite();

    expect(sink.saved.at(-1)).toEqual({
      schemaVersion: 1,
      graphics: {
        renderCost: GRAPHICS_PRESETS.high.renderCost,
        grassDensity: 1,
        info2d: false,
      },
      keybindings: {},
    });

    // Transient DebugPanel toggle to info2d does not leak when applying a graphics preset or resetting.
    useUiStore.getState().setInfo2d(true);
    applyGraphicsPreset('medium');
    await flushPreferencesWrite();
    expect(sink.saved.at(-1)).toMatchObject({
      graphics: {
        renderCost: GRAPHICS_PRESETS.medium.renderCost,
        grassDensity: GRAPHICS_PRESETS.medium.grassDensity,
        info2d: false,
      },
    });
  });

  it('recovers cleanly from corrupt JSON and localStorage SecurityError/QuotaExceededError via SaveStorage', async () => {
    const rawMap = new Map<string, string>([['frontline_td.v2.prefs', '{not-valid-json']]);
    const fakeStorage: Storage = {
      get length() {
        return rawMap.size;
      },
      clear: () => {
        rawMap.clear();
      },
      getItem: (k) => rawMap.get(k) ?? null,
      key: (i) => Array.from(rawMap.keys())[i] ?? null,
      removeItem: (k) => {
        rawMap.delete(k);
      },
      setItem: (k, v) => {
        rawMap.set(k, v);
      },
    };
    const localSave = createLocalSaveStorage({ storage: fakeStorage });
    const boot = await localSave.bootstrap();
    const hydrated = applyBootstrapPreferences(boot.prefs, localSave);
    expect(hydrated.graphics).toEqual(DEFAULT_GRAPHICS);
    expect(hydrated.keybindings).toEqual({});

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Access denied', 'SecurityError');
      },
    });
    const blockedSave = createLocalSaveStorage();
    const blockedBoot = await blockedSave.bootstrap();
    expect(() => applyBootstrapPreferences(blockedBoot.prefs, blockedSave)).not.toThrow();
    patchGraphicsPreference({ info2d: false });
    await expect(flushPreferencesWrite()).resolves.toBeUndefined();

    const throwingStorage: Storage = {
      length: 0,
      clear: () => undefined,
      getItem: () => {
        throw new DOMException('Denied', 'SecurityError');
      },
      key: () => null,
      removeItem: () => undefined,
      setItem: () => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    };
    const quotaSave = createLocalSaveStorage({ storage: throwingStorage });
    const quotaBoot = await quotaSave.bootstrap();
    expect(() => applyBootstrapPreferences(quotaBoot.prefs, quotaSave)).not.toThrow();
    patchGraphicsPreference({ info2d: false });
    await expect(flushPreferencesWrite()).resolves.toBeUndefined();
  });

  it('hydrates from SaveStorage bootstrap payload and routes writes safely', async () => {
    const written: unknown[] = [];
    const onKeybindings = vi.fn();
    const hydrated = applyBootstrapPreferences(
      {
        schemaVersion: 1,
        language: 'en',
        graphics: {
          renderCost: { ...DEFAULT_GRAPHICS.renderCost, n8ao: false },
          grassDensity: 0.5,
          info2d: false,
        },
        keybindings: { 'global.pause': [{ code: 'KeyP' }] },
      },
      {
        writePrefs: (value) => {
          written.push(value);
          return Promise.resolve();
        },
      },
      onKeybindings,
    );

    expect(hydrated.language).toBe('en');
    expect(useUiStore.getState().info2d).toBe(false);
    expect(useUiStore.getState().grassDensity).toBe(0.5);
    expect(onKeybindings).toHaveBeenCalledWith({ 'global.pause': [{ code: 'KeyP' }] });

    patchGraphicsPreference({ grassDensity: 0.25 });
    expect(written).toHaveLength(0);
    await flushPreferencesWrite();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      graphics: { grassDensity: 0.25, info2d: false },
    });

    // Rejections from SaveStorage.writePrefs must be swallowed without unhandledRejection.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      applyBootstrapPreferences(null, {
        writePrefs: () => Promise.reject(new Error('disk full')),
      });
      applyGraphicsPreset('low');
      await flushPreferencesWrite();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('coalesces 5 rapid patchGraphicsPreference calls behind 200ms debounce + single-flight queue', async () => {
    vi.useFakeTimers();
    try {
      const written: unknown[] = [];
      applyBootstrapPreferences(null, {
        writePrefs: (value) => {
          written.push(value);
          return Promise.resolve();
        },
      });

      patchGraphicsPreference({ grassDensity: 0.1 });
      patchGraphicsPreference({ grassDensity: 0.2 });
      patchGraphicsPreference({ grassDensity: 0.3 });
      patchGraphicsPreference({ grassDensity: 0.4 });
      patchGraphicsPreference({ grassDensity: 0.55 });

      expect(written).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(199);
      expect(written).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(written).toHaveLength(1);
      expect(written[0]).toMatchObject({ graphics: { grassDensity: 0.55 } });

      // Single-flight + flushPreferencesWrite: a change made while a write is in-flight
      // waits for the in-flight write to settle and flushes the latest snapshot once.
      let resolveFirst!: () => void;
      let calls = 0;
      const flushedDensities: number[] = [];
      applyBootstrapPreferences(null, {
        writePrefs: (value) => {
          calls += 1;
          const v = value as { graphics: { grassDensity: number } };
          flushedDensities.push(v.graphics.grassDensity);
          if (calls === 1) {
            return new Promise<void>((resolve) => {
              resolveFirst = resolve;
            });
          }
          return Promise.resolve();
        },
      });

      patchGraphicsPreference({ grassDensity: 0.2 });
      await vi.advanceTimersByTimeAsync(200);
      expect(calls).toBe(1);

      patchGraphicsPreference({ grassDensity: 0.7 });
      patchGraphicsPreference({ grassDensity: 0.85 });
      let flushDone = false;
      const flushPromise = flushPreferencesWrite().then(() => {
        flushDone = true;
      });
      await Promise.resolve();
      expect(calls).toBe(1);
      expect(flushDone).toBe(false);

      resolveFirst();
      await flushPromise;
      expect(flushDone).toBe(true);
      expect(calls).toBe(2);
      expect(flushedDensities).toEqual([0.2, 0.85]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('flushPreferencesOnPageHide dispatches latest pending prefs synchronously even with an in-flight write', async () => {
    vi.useFakeTimers();
    try {
      let resolveFirst!: () => void;
      const writtenDensities: number[] = [];
      applyBootstrapPreferences(null, {
        writePrefs: (value) => {
          const v = value as { graphics: { grassDensity: number } };
          writtenDensities.push(v.graphics.grassDensity);
          if (writtenDensities.length === 1) {
            return new Promise<void>((resolve) => {
              resolveFirst = resolve;
            });
          }
          return Promise.resolve();
        },
      });

      patchGraphicsPreference({ grassDensity: 0.3 });
      await vi.advanceTimersByTimeAsync(200);
      expect(writtenDensities).toEqual([0.3]);

      // Queue newer write while first is still unresolved, then fire pagehide.
      patchGraphicsPreference({ grassDensity: 0.9 });
      flushPreferencesOnPageHide();
      // Must be dispatched synchronously BEFORE the first write resolves so unload never drops it.
      expect(writtenDensities).toEqual([0.3, 0.9]);

      // Resolving the first write must not trigger a duplicate stale write.
      resolveFirst();
      await flushPreferencesWrite();
      expect(writtenDensities).toEqual([0.3, 0.9]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips applyBootstrapPreferences writes in ?capture= mode', async () => {
    vi.resetModules();
    vi.stubGlobal('location', { search: '?capture=open' });
    await import('../i18n');
    const prefsMod = await import('./preferences');
    const writeSpy = vi.fn(() => Promise.resolve());
    const onKeybindings = vi.fn();

    const hydrated = prefsMod.applyBootstrapPreferences(
      {
        schemaVersion: 1,
        language: 'en',
        graphics: {
          renderCost: prefsMod.GRAPHICS_PRESETS.low.renderCost,
          grassDensity: 0,
          info2d: false,
        },
      },
      { writePrefs: writeSpy },
      onKeybindings,
    );

    expect(hydrated.graphics).toEqual(prefsMod.DEFAULT_GRAPHICS);
    expect(onKeybindings).toHaveBeenCalledWith({});
    prefsMod.applyGraphicsPreset('low');
    prefsMod.patchGraphicsPreference({ info2d: false });
    prefsMod.resetGraphicsPreferences();
    prefsMod.setLanguagePreference('en');
    prefsMod.setKeybindingsPreference({ 'global.pause': [{ code: 'KeyP' }] });
    prefsMod.flushPreferencesOnPageHide();
    await prefsMod.flushPreferencesWrite();
    expect(writeSpy).not.toHaveBeenCalled();
    vi.resetModules();
  });
});
