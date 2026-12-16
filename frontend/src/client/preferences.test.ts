// Preferences sanitization, preset detection, SaveStorage persistence round-trip,
// DebugPanel isolation, pagehide flush race hardening, and ?capture= isolation tests (ADR 0070 / DEBT-02).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../i18n';
import { createLocalSaveStorage } from '../host/storage';
import {
  bindVrmAvatarPrefAdapter,
  loadVrmAvatarPref,
  saveVrmAvatarPref,
} from '../host/vrm-storage';
import {
  applyBootstrapPreferences,
  applyGraphicsPreset,
  DEFAULT_GRAPHICS,
  detectGraphicsPreset,
  flushPreferencesOnPageHide,
  flushPreferencesWrite,
  getAudioPreferences,
  getPersistedGraphicsPreferences,
  GRAPHICS_PRESETS,
  patchAudioPreference,
  patchDebugGraphicsOverride,
  patchGraphicsPreference,
  resetAudioPreferences,
  resetGraphicsPreferences,
  sanitizePreferences,
  subscribeAudioPreferences,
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
    bindVrmAvatarPrefAdapter(null);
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
      }),
    ).toBe('custom');
    expect(sink.saved.length).toBe(2);
  });

  it.each(['low', 'medium', 'high'] as const)(
    'keeps %s reflection policy across unrelated edits and reloads',
    async (preset) => {
      const sink = memoryPrefsSink();
      applyBootstrapPreferences(null, sink);
      applyGraphicsPreset(preset);
      const enabled = preset === 'high';
      for (const patch of [
        { grassDensity: 0.55 },
        { renderCost: { smaa: false } },
        { renderCost: { dprCap: 1 } },
        { renderCost: { scatter: false } },
        { renderCost: { shadows: false } },
        { renderCost: { bloom: false } },
      ]) {
        patchGraphicsPreference(patch);
        expect(useUiStore.getState().renderCost.bridgeReflection).toBe(enabled);
      }
      await flushPreferencesWrite();
      applyBootstrapPreferences(sink.saved.at(-1), sink);
      expect(useUiStore.getState().renderCost.bridgeReflection).toBe(enabled);
      applyGraphicsPreset(preset);
      patchGraphicsPreference({ renderCost: { bridgeReflection: !enabled } });
      expect(detectGraphicsPreset(getPersistedGraphicsPreferences())).toBe('custom');
      await flushPreferencesWrite();
      applyBootstrapPreferences(sink.saved.at(-1), sink);
      expect(useUiStore.getState().renderCost.bridgeReflection).toBe(!enabled);
    },
  );

  // Frozen v1 values from before bridgeReflection existed. Medium used
  // to enable reflections through shadows + bloom.
  const legacyMedium = {
    renderCost: { n8ao: false, bloom: true, smaa: true, shadows: true, scatter: true, dprCap: 1.5 },
    grassDensity: 0.6,
  };
  it.each([
    [
      'low',
      {
        renderCost: {
          n8ao: false,
          bloom: false,
          smaa: false,
          shadows: false,
          scatter: false,
          dprCap: 1,
        },
        grassDensity: 0,
      },
    ],
    ['medium', legacyMedium],
    [
      'high',
      {
        renderCost: {
          n8ao: true,
          bloom: true,
          smaa: true,
          shadows: true,
          scatter: true,
          dprCap: 0,
        },
        grassDensity: 1,
      },
    ],
  ] as const)(
    'migrates v1 %s graphics to the current preset reflection policy',
    (preset, graphics) => {
      expect(sanitizePreferences({ schemaVersion: 1, graphics }).graphics).toEqual(
        GRAPHICS_PRESETS[preset],
      );
    },
  );

  it('inherits the shadows and bloom rule for custom v1 graphics', () => {
    const renderCost = { ...legacyMedium.renderCost };
    const graphics = { renderCost, grassDensity: 0.4 };
    expect(sanitizePreferences({ graphics }).graphics.renderCost.bridgeReflection).toBe(true);
    renderCost.bloom = false;
    expect(sanitizePreferences({ graphics }).graphics.renderCost.bridgeReflection).toBe(false);
  });

  it('preserves persisted graphics preferences across useUiStore.reset() while resetting per-match UI flags', () => {
    applyBootstrapPreferences(null, memoryPrefsSink());
    patchGraphicsPreference({ grassDensity: 0.4, renderCost: { bloom: false } });
    useUiStore.getState().toggleDebugPanel();
    useUiStore.getState().toggleLogisticsOverlay();
    useUiStore.getState().toggleKeymapHelp();
    useUiStore.getState().toggleMinimap();

    useUiStore.getState().reset();

    const ui = useUiStore.getState();
    expect(ui.grassDensity).toBe(0.4);
    expect(ui.renderCost.bloom).toBe(false);
    expect(ui.debugPanelOpen).toBe(false);
    expect(ui.logisticsOverlay).toBe(false);
    expect(ui.keymapHelpOpen).toBe(false);
    expect(ui.minimapOpen).toBe(true);
  });

  it('resets Graphics preferences to defaults cleanly', async () => {
    const sink = memoryPrefsSink();
    applyBootstrapPreferences(null, sink);
    applyGraphicsPreset('low');
    expect(useUiStore.getState().grassDensity).toBe(0);

    resetGraphicsPreferences();
    await flushPreferencesWrite();

    const ui = useUiStore.getState();
    expect(ui.renderCost).toEqual(DEFAULT_GRAPHICS.renderCost);
    expect(ui.grassDensity).toBe(DEFAULT_GRAPHICS.grassDensity);
    expect(sink.saved.at(-1)).toMatchObject({
      graphics: {
        renderCost: DEFAULT_GRAPHICS.renderCost,
        grassDensity: DEFAULT_GRAPHICS.grassDensity,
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
        },
      },
      sink,
    );

    // Simulate dev DebugPanel mutating useUiStore transiently.
    useUiStore.getState().setRenderCost({ n8ao: false, bloom: false, shadows: false });
    useUiStore.getState().setGrassDensity(0.15);

    // User toggles an unrelated preference (smaa): transient DebugPanel mutations do NOT leak into saved prefs.
    patchGraphicsPreference({ renderCost: { smaa: false } });
    await flushPreferencesWrite();

    expect(sink.saved.at(-1)).toEqual({
      schemaVersion: 1,
      graphics: {
        renderCost: { ...GRAPHICS_PRESETS.high.renderCost, smaa: false },
        grassDensity: 1,
      },
      keybindings: {},
    });

    // Transient DebugPanel grassDensity mutation does not leak when applying a graphics preset.
    useUiStore.getState().setGrassDensity(0.2);
    applyGraphicsPreset('medium');
    await flushPreferencesWrite();
    expect(sink.saved.at(-1)).toMatchObject({
      graphics: {
        renderCost: GRAPHICS_PRESETS.medium.renderCost,
        grassDensity: GRAPHICS_PRESETS.medium.grassDensity,
      },
    });
  });

  it('layers DebugPanel overrides over persisted prefs so Settings edits never silently roll back unrelated DebugPanel toggles', async () => {
    const sink = memoryPrefsSink();
    applyBootstrapPreferences(null, sink);

    // DebugPanel disables bloom & n8ao transiently.
    patchDebugGraphicsOverride({ renderCost: { bloom: false, n8ao: false } });
    expect(useUiStore.getState().renderCost.bloom).toBe(false);
    expect(useUiStore.getState().renderCost.n8ao).toBe(false);
    // Persisted prefs (shown in Settings > Graphics) stay untouched.
    expect(getPersistedGraphicsPreferences().renderCost.bloom).toBe(true);
    expect(getPersistedGraphicsPreferences().renderCost.n8ao).toBe(true);

    // User changes an unrelated setting (shadows = false) in Settings.
    patchGraphicsPreference({ renderCost: { shadows: false } });
    await flushPreferencesWrite();

    // Live ui-store MUST keep DebugPanel's bloom=false & n8ao=false overrides alongside shadows=false.
    expect(useUiStore.getState().renderCost.bloom).toBe(false);
    expect(useUiStore.getState().renderCost.n8ao).toBe(false);
    expect(useUiStore.getState().renderCost.shadows).toBe(false);
    // Persisted payload only records shadows=false, never DebugPanel overrides.
    expect(sink.saved.at(-1)).toMatchObject({
      graphics: {
        renderCost: {
          ...GRAPHICS_PRESETS.high.renderCost,
          shadows: false,
        },
      },
    });

    // DebugPanel overrides grassDensity=0.2 and renderCost.bloom=false; patching an unrelated
    // renderCost key clears only that key's override while preserving other debug overrides.
    patchDebugGraphicsOverride({ renderCost: { bloom: false }, grassDensity: 0.2 });
    patchGraphicsPreference({ renderCost: { smaa: false } });
    expect(useUiStore.getState().renderCost.bloom).toBe(false);
    expect(useUiStore.getState().renderCost.smaa).toBe(false);
    expect(useUiStore.getState().grassDensity).toBe(0.2);
    expect(getPersistedGraphicsPreferences().grassDensity).toBe(1);
    expect(getPersistedGraphicsPreferences().renderCost.bloom).toBe(true);
  });

  it('routes VRM avatar preference through SaveStorage and migrates legacy localStorage once', async () => {
    const rawMap = new Map<string, string>([
      [
        'frontline_td.v2.vrm_avatar_pref',
        JSON.stringify({ source: 'custom', builtinId: 'sister', customName: 'legacy.vrm' }),
      ],
    ]);
    vi.stubGlobal('localStorage', {
      get length() {
        return rawMap.size;
      },
      clear: () => {
        rawMap.clear();
      },
      getItem: (k: string) => rawMap.get(k) ?? null,
      key: (i: number) => Array.from(rawMap.keys())[i] ?? null,
      removeItem: (k: string) => {
        rawMap.delete(k);
      },
      setItem: (k: string, v: string) => {
        rawMap.set(k, v);
      },
    });

    const sink = memoryPrefsSink();
    const hydrated = applyBootstrapPreferences(null, sink);
    expect(hydrated.vrmAvatar).toEqual({
      source: 'custom',
      builtinId: 'sensei',
      customName: 'legacy.vrm',
    });
    expect(loadVrmAvatarPref()).toEqual({
      source: 'custom',
      builtinId: 'sensei',
      customName: 'legacy.vrm',
    });
    await flushPreferencesWrite();
    expect(sink.saved.at(-1)).toMatchObject({
      vrmAvatar: { source: 'custom', builtinId: 'sensei', customName: 'legacy.vrm' },
    });

    // Subsequent saveVrmAvatarPref persists via SaveStorage instead of direct localStorage.
    rawMap.clear();
    expect(saveVrmAvatarPref({ source: 'builtin', builtinId: 'sensei' })).toBe(true);
    expect(rawMap.size).toBe(0);
    await flushPreferencesWrite();
    expect(loadVrmAvatarPref()).toEqual({ source: 'builtin', builtinId: 'sensei' });
    expect(sink.saved.at(-1)).toMatchObject({
      vrmAvatar: { source: 'builtin', builtinId: 'sensei' },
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
    patchGraphicsPreference({ grassDensity: 0.5 });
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
    patchGraphicsPreference({ grassDensity: 0.5 });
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
    expect(useUiStore.getState().renderCost.n8ao).toBe(false);
    expect(useUiStore.getState().grassDensity).toBe(0.5);
    expect(onKeybindings).toHaveBeenCalledWith({ 'global.pause': [{ code: 'KeyP' }] });

    patchGraphicsPreference({ grassDensity: 0.25 });
    expect(written).toHaveLength(0);
    await flushPreferencesWrite();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      graphics: { grassDensity: 0.25 },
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

  it('resumes pumping pendingWrite queued during combined pagehide flush once combined settles', async () => {
    vi.useFakeTimers();
    try {
      let resolveFirst!: () => void;
      let resolveUrgent!: () => void;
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
          if (writtenDensities.length === 2) {
            return new Promise<void>((resolve) => {
              resolveUrgent = resolve;
            });
          }
          return Promise.resolve();
        },
      });

      patchGraphicsPreference({ grassDensity: 0.2 });
      await vi.advanceTimersByTimeAsync(200);
      expect(writtenDensities).toEqual([0.2]);

      // Queue second write and flush synchronously via pagehide -> creates combined inFlightWrite.
      patchGraphicsPreference({ grassDensity: 0.5 });
      flushPreferencesOnPageHide();
      expect(writtenDensities).toEqual([0.2, 0.5]);

      // Page survives (bfcache); user changes pref again and debounce fires while combined is still pending.
      patchGraphicsPreference({ grassDensity: 0.85 });
      await vi.advanceTimersByTimeAsync(200);
      expect(writtenDensities).toEqual([0.2, 0.5]);

      // Once combined finishes, its finally hook must automatically pump the stranded 0.85 write
      // without requiring flushPreferencesWrite().
      resolveFirst();
      resolveUrgent();
      await vi.advanceTimersByTimeAsync(0);
      expect(writtenDensities).toEqual([0.2, 0.5, 0.85]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips applyBootstrapPreferences writes in ?capture= mode', async () => {
    vi.resetModules();
    vi.stubGlobal('location', { search: '?capture=open' });
    await import('../i18n');
    const prefsMod = await import('./preferences');
    const vrmMod = await import('../host/vrm-storage');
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
        vrmAvatar: { source: 'custom', builtinId: 'sensei', customName: 'custom.vrm' },
      },
      { writePrefs: writeSpy },
      onKeybindings,
    );

    expect(hydrated.graphics).toEqual(prefsMod.DEFAULT_GRAPHICS);
    expect(prefsMod.getAudioPreferences().muted).toBe(true);
    expect(vrmMod.loadVrmAvatarPref()).toEqual({ source: 'builtin', builtinId: 'sensei' });
    expect(
      vrmMod.saveVrmAvatarPref({ source: 'custom', builtinId: 'sensei', customName: 'x.vrm' }),
    ).toBe(false);
    expect(onKeybindings).toHaveBeenCalledWith({});
    prefsMod.applyGraphicsPreset('low');
    prefsMod.patchGraphicsPreference({ grassDensity: 0.5 });
    prefsMod.resetGraphicsPreferences();
    prefsMod.patchAudioPreference({ muted: false, masterVolume: 0.9 });
    prefsMod.resetAudioPreferences();
    prefsMod.setLanguagePreference('en');
    prefsMod.setKeybindingsPreference({ 'global.pause': [{ code: 'KeyP' }] });
    prefsMod.flushPreferencesOnPageHide();
    await prefsMod.flushPreferencesWrite();
    expect(writeSpy).not.toHaveBeenCalled();
    vi.resetModules();
  });

  it('defaults audio preferences to muted, sanitizes bounds, persists patches, and resets cleanly', async () => {
    expect(getAudioPreferences()).toEqual({
      muted: true,
      masterVolume: 0.6,
      sfxVolume: 0.85,
      uiVolume: 0.8,
    });

    const sanitized = sanitizePreferences({
      schemaVersion: 1,
      graphics: DEFAULT_GRAPHICS,
      keybindings: {},
      audio: {
        muted: 'no',
        masterVolume: 2.5,
        sfxVolume: -0.4,
        uiVolume: 0.333,
      },
    });
    expect(sanitized.audio).toEqual({
      muted: true,
      masterVolume: 1,
      sfxVolume: 0,
      uiVolume: 0.33,
    });

    const sink = memoryPrefsSink();
    applyBootstrapPreferences(null, sink);
    const notify = vi.fn();
    const unsub = subscribeAudioPreferences(notify);

    patchAudioPreference({ muted: false, masterVolume: 0.75 });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(getAudioPreferences()).toEqual({
      muted: false,
      masterVolume: 0.75,
      sfxVolume: 0.85,
      uiVolume: 0.8,
    });

    await flushPreferencesWrite();
    applyBootstrapPreferences(sink.saved.at(-1), sink);
    expect(getAudioPreferences()).toEqual({
      muted: false,
      masterVolume: 0.75,
      sfxVolume: 0.85,
      uiVolume: 0.8,
    });

    resetAudioPreferences();
    expect(notify).toHaveBeenCalledTimes(3);
    expect(getAudioPreferences()).toEqual({
      muted: true,
      masterVolume: 0.6,
      sfxVolume: 0.85,
      uiVolume: 0.8,
    });
    unsub();
  });
});
