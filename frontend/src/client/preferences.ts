// User preferences coordinator (ADR 0070 / DEBT-02): separates cross-match
// preferences (language, graphics quality, keybindings, VRM avatar pref) from
// per-match client state, layers transient DebugPanel overrides on top of
// persisted graphics prefs without mutual clobbering, persists exclusively
// through SaveStorage, and skips reads/writes in ?capture= mode.
import { useSyncExternalStore } from 'react';
import i18n from 'i18next';
import type { SaveStorage } from '../host/storage';
import {
  DEFAULT_VRM_AVATAR_PREF,
  bindVrmAvatarPrefAdapter,
  readLegacyVrmAvatarPref,
  sanitizeVrmAvatarPref,
  type StoredVrmAvatarPref,
} from '../host/vrm-storage';
import { DEFAULT_OVERRIDES, type KeybindingOverrides } from '../input/keymap';
import { sanitizeOverrides } from '../input/keymap-conflicts';
import { getCapture } from './capture-mode';
import { useUiStore, type RenderCostToggles } from './ui-store';

export type SupportedLanguage = 'zh-CN' | 'en';
export type GraphicsPresetId = 'low' | 'medium' | 'high' | 'custom';

export interface GraphicsPreferences {
  readonly renderCost: Readonly<RenderCostToggles>;
  readonly grassDensity: number;
  readonly info2d: boolean;
}

export interface GraphicsDebugOverrides {
  readonly renderCost?: Partial<RenderCostToggles>;
  readonly grassDensity?: number;
  readonly info2d?: boolean;
}

export interface UserPreferencesV1 {
  readonly schemaVersion: 1;
  readonly language?: SupportedLanguage;
  readonly graphics: GraphicsPreferences;
  readonly keybindings: KeybindingOverrides;
  readonly vrmAvatar?: StoredVrmAvatarPref;
}

export const GRAPHICS_PRESETS: Readonly<
  Record<Exclude<GraphicsPresetId, 'custom'>, GraphicsPreferences>
> = {
  low: {
    renderCost: {
      n8ao: false,
      bloom: false,
      smaa: false,
      shadows: false,
      scatter: false,
      dprCap: 1,
    },
    grassDensity: 0,
    info2d: true,
  },
  medium: {
    renderCost: {
      n8ao: false,
      bloom: true,
      smaa: true,
      shadows: true,
      scatter: true,
      dprCap: 1.5,
    },
    grassDensity: 0.6,
    info2d: true,
  },
  high: {
    renderCost: {
      n8ao: true,
      bloom: true,
      smaa: true,
      shadows: true,
      scatter: true,
      dprCap: 0,
    },
    grassDensity: 1,
    info2d: true,
  },
};

export const DEFAULT_GRAPHICS: GraphicsPreferences = GRAPHICS_PRESETS.high;

export function detectGraphicsPreset(g: GraphicsPreferences): GraphicsPresetId {
  for (const id of ['low', 'medium', 'high'] as const) {
    const p = GRAPHICS_PRESETS[id];
    if (
      g.renderCost.n8ao === p.renderCost.n8ao &&
      g.renderCost.bloom === p.renderCost.bloom &&
      g.renderCost.smaa === p.renderCost.smaa &&
      g.renderCost.shadows === p.renderCost.shadows &&
      g.renderCost.scatter === p.renderCost.scatter &&
      g.renderCost.dprCap === p.renderCost.dprCap &&
      Math.abs(g.grassDensity - p.grassDensity) < 0.01
    ) {
      return id;
    }
  }
  return 'custom';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeDprCap(raw: unknown, fallback: number): number {
  return raw === 0 || raw === 1 || raw === 1.5 ? raw : fallback;
}

function sanitizeGrassDensity(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, Math.round(raw * 100) / 100));
}

function sanitizeGraphicsPreferences(raw: unknown): GraphicsPreferences {
  if (!isRecord(raw)) {
    return DEFAULT_GRAPHICS;
  }
  const rc = isRecord(raw['renderCost']) ? raw['renderCost'] : {};
  const d = DEFAULT_GRAPHICS.renderCost;
  return {
    renderCost: {
      n8ao: typeof rc['n8ao'] === 'boolean' ? rc['n8ao'] : d.n8ao,
      bloom: typeof rc['bloom'] === 'boolean' ? rc['bloom'] : d.bloom,
      smaa: typeof rc['smaa'] === 'boolean' ? rc['smaa'] : d.smaa,
      shadows: typeof rc['shadows'] === 'boolean' ? rc['shadows'] : d.shadows,
      scatter: typeof rc['scatter'] === 'boolean' ? rc['scatter'] : d.scatter,
      dprCap: sanitizeDprCap(rc['dprCap'], d.dprCap),
    },
    grassDensity: sanitizeGrassDensity(raw['grassDensity'], DEFAULT_GRAPHICS.grassDensity),
    info2d: typeof raw['info2d'] === 'boolean' ? raw['info2d'] : DEFAULT_GRAPHICS.info2d,
  };
}

export function sanitizePreferences(raw: unknown): UserPreferencesV1 {
  if (!isRecord(raw)) {
    return {
      schemaVersion: 1,
      graphics: DEFAULT_GRAPHICS,
      keybindings: DEFAULT_OVERRIDES,
    };
  }
  const language =
    raw['language'] === 'zh-CN' || raw['language'] === 'en' ? raw['language'] : undefined;
  const vrmAvatar =
    raw['vrmAvatar'] !== undefined ? sanitizeVrmAvatarPref(raw['vrmAvatar']) : undefined;
  return {
    schemaVersion: 1,
    ...(language !== undefined ? { language } : {}),
    graphics: sanitizeGraphicsPreferences(raw['graphics']),
    keybindings: sanitizeOverrides(raw['keybindings']),
    ...(vrmAvatar !== undefined ? { vrmAvatar } : {}),
  };
}

const PREFS_WRITE_DEBOUNCE_MS = 200;

type AsyncPrefsSink = (value: UserPreferencesV1) => Promise<void>;

let activeAsyncSink: AsyncPrefsSink | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let pendingWrite: UserPreferencesV1 | null = null;
let inFlightWrite: Promise<void> | null = null;
let writeEpoch = 0;

let currentPrefs: UserPreferencesV1 = {
  schemaVersion: 1,
  graphics: DEFAULT_GRAPHICS,
  keybindings: DEFAULT_OVERRIDES,
};

// Transient DebugPanel overrides layered on top of persisted graphics prefs.
// Never serialized to SaveStorage; unrelated overrides survive Settings edits.
let debugGraphicsOverride: GraphicsDebugOverrides = {};

const persistedGraphicsListeners = new Set<() => void>();

function notifyPersistedGraphicsListeners(): void {
  for (const listener of [...persistedGraphicsListeners]) {
    if (persistedGraphicsListeners.has(listener)) {
      listener();
    }
  }
}

function subscribePersistedGraphics(listener: () => void): () => void {
  persistedGraphicsListeners.add(listener);
  return () => {
    persistedGraphicsListeners.delete(listener);
  };
}

export function getPersistedGraphicsPreferences(): GraphicsPreferences {
  return currentPrefs.graphics;
}

export function usePersistedGraphicsPreferences(): GraphicsPreferences {
  return useSyncExternalStore(
    subscribePersistedGraphics,
    getPersistedGraphicsPreferences,
    getPersistedGraphicsPreferences,
  );
}

function computeEffectiveGraphics(
  persisted: GraphicsPreferences,
  override: GraphicsDebugOverrides,
): GraphicsPreferences {
  return {
    renderCost: { ...persisted.renderCost, ...override.renderCost },
    grassDensity: override.grassDensity ?? persisted.grassDensity,
    info2d: override.info2d ?? persisted.info2d,
  };
}

function applyEffectiveGraphicsToUiStore(): void {
  const effective = computeEffectiveGraphics(currentPrefs.graphics, debugGraphicsOverride);
  const ui = useUiStore.getState();
  ui.setRenderCost(effective.renderCost);
  ui.setGrassDensity(effective.grassDensity);
  ui.setInfo2d(effective.info2d);
}

function clearDebugOverrideFields(fields: {
  readonly renderCostKeys?: readonly (keyof RenderCostToggles)[];
  readonly allRenderCost?: boolean;
  readonly grassDensity?: boolean;
  readonly info2d?: boolean;
}): void {
  let nextRenderCost = debugGraphicsOverride.renderCost;
  if (fields.allRenderCost === true) {
    nextRenderCost = undefined;
  } else if (fields.renderCostKeys !== undefined && nextRenderCost !== undefined) {
    const copy: Partial<RenderCostToggles> = { ...nextRenderCost };
    for (const key of fields.renderCostKeys) {
      Reflect.deleteProperty(copy, key);
    }
    nextRenderCost = Object.keys(copy).length > 0 ? copy : undefined;
  }
  const nextGrass = fields.grassDensity === true ? undefined : debugGraphicsOverride.grassDensity;
  const nextInfo2d = fields.info2d === true ? undefined : debugGraphicsOverride.info2d;
  debugGraphicsOverride = {
    ...(nextRenderCost !== undefined ? { renderCost: nextRenderCost } : {}),
    ...(nextGrass !== undefined ? { grassDensity: nextGrass } : {}),
    ...(nextInfo2d !== undefined ? { info2d: nextInfo2d } : {}),
  };
}

export function patchDebugGraphicsOverride(patch: GraphicsDebugOverrides): void {
  const prev = debugGraphicsOverride;
  let nextRenderCost = prev.renderCost;
  if (patch.renderCost !== undefined) {
    const merged: Partial<RenderCostToggles> = { ...prev.renderCost };
    const rc = patch.renderCost;
    if (rc.n8ao !== undefined) merged.n8ao = rc.n8ao;
    if (rc.bloom !== undefined) merged.bloom = rc.bloom;
    if (rc.smaa !== undefined) merged.smaa = rc.smaa;
    if (rc.shadows !== undefined) merged.shadows = rc.shadows;
    if (rc.scatter !== undefined) merged.scatter = rc.scatter;
    if (rc.dprCap !== undefined) {
      merged.dprCap = sanitizeDprCap(rc.dprCap, currentPrefs.graphics.renderCost.dprCap);
    }
    nextRenderCost = merged;
  }
  const nextGrass =
    patch.grassDensity !== undefined
      ? sanitizeGrassDensity(patch.grassDensity, currentPrefs.graphics.grassDensity)
      : prev.grassDensity;
  const nextInfo2d = patch.info2d !== undefined ? patch.info2d : prev.info2d;
  debugGraphicsOverride = {
    ...(nextRenderCost !== undefined ? { renderCost: nextRenderCost } : {}),
    ...(nextGrass !== undefined ? { grassDensity: nextGrass } : {}),
    ...(nextInfo2d !== undefined ? { info2d: nextInfo2d } : {}),
  };
  applyEffectiveGraphicsToUiStore();
}

function resetPendingWrites(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  pendingWrite = null;
  writeEpoch += 1;
}

function invokeSinkSafely(sink: AsyncPrefsSink, snapshot: UserPreferencesV1): Promise<void> {
  try {
    return Promise.resolve(sink(snapshot)).catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

function resumePumpIfReady(): void {
  if (
    inFlightWrite === null &&
    pendingWrite !== null &&
    activeAsyncSink !== null &&
    debounceTimer === null
  ) {
    void pumpAsyncWrite();
  }
}

async function pumpAsyncWrite(): Promise<void> {
  if (inFlightWrite !== null) {
    return inFlightWrite;
  }
  const run = async () => {
    while (pendingWrite !== null && activeAsyncSink !== null && debounceTimer === null) {
      const snapshot = pendingWrite;
      const sink = activeAsyncSink;
      const epoch = writeEpoch;
      pendingWrite = null;
      await invokeSinkSafely(sink, snapshot);
      if (epoch !== writeEpoch) {
        break;
      }
    }
  };
  const promise = run().finally(() => {
    if (inFlightWrite === promise) {
      inFlightWrite = null;
      resumePumpIfReady();
    }
  });
  inFlightWrite = promise;
  return promise;
}

function persistCurrent(): void {
  if (getCapture() !== null || activeAsyncSink === null) {
    return;
  }
  pendingWrite = currentPrefs;
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void pumpAsyncWrite();
  }, PREFS_WRITE_DEBOUNCE_MS);
}

export async function flushPreferencesWrite(): Promise<void> {
  if (getCapture() !== null) {
    return;
  }
  while (
    debounceTimer !== null ||
    inFlightWrite !== null ||
    (pendingWrite !== null && activeAsyncSink !== null)
  ) {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (inFlightWrite !== null) {
      await inFlightWrite;
      continue;
    }
    if (pendingWrite !== null && activeAsyncSink !== null) {
      await pumpAsyncWrite();
    }
  }
}

// Synchronous best-effort dispatch for browser `pagehide`: never awaits an
// already in-flight promise before handing the latest snapshot to the storage
// sink, so localStorage-backed SaveStorage persists synchronously before unload.
// If the page survives (e.g. bfcache) and another write queues while combined
// is settling, `.finally()` resumes the pump once combined completes.
export function flushPreferencesOnPageHide(): void {
  if (getCapture() !== null) {
    return;
  }
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (pendingWrite === null || activeAsyncSink === null) {
    return;
  }
  const snapshot = pendingWrite;
  const sink = activeAsyncSink;
  pendingWrite = null;
  writeEpoch += 1;
  const urgent = invokeSinkSafely(sink, snapshot);
  const prev = inFlightWrite;
  const combined = (prev !== null ? Promise.all([prev, urgent]).then(() => undefined) : urgent)
    .catch(() => undefined)
    .finally(() => {
      if (inFlightWrite === combined) {
        inFlightWrite = null;
        resumePumpIfReady();
      }
    });
  inFlightWrite = combined;
}

export function applyBootstrapPreferences(
  raw: unknown,
  storage: Pick<SaveStorage, 'writePrefs'>,
  onKeybindings?: (overrides: KeybindingOverrides) => void,
): UserPreferencesV1 {
  resetPendingWrites();
  debugGraphicsOverride = {};
  activeAsyncSink = (value) => storage.writePrefs(value);
  if (getCapture() !== null) {
    currentPrefs = {
      schemaVersion: 1,
      graphics: DEFAULT_GRAPHICS,
      keybindings: DEFAULT_OVERRIDES,
    };
    bindVrmAvatarPrefAdapter({
      read: () => DEFAULT_VRM_AVATAR_PREF,
      write: () => false,
    });
    notifyPersistedGraphicsListeners();
    applyEffectiveGraphicsToUiStore();
    onKeybindings?.(DEFAULT_OVERRIDES);
    return currentPrefs;
  }
  let hydrated = sanitizePreferences(raw);
  let migratedAvatar = false;
  if (hydrated.vrmAvatar === undefined) {
    const legacyAvatar = readLegacyVrmAvatarPref();
    if (legacyAvatar !== null) {
      hydrated = { ...hydrated, vrmAvatar: legacyAvatar };
      migratedAvatar = true;
    }
  }
  currentPrefs = hydrated;
  bindVrmAvatarPrefAdapter({
    read: () => currentPrefs.vrmAvatar ?? DEFAULT_VRM_AVATAR_PREF,
    write: (pref) => {
      currentPrefs = { ...currentPrefs, vrmAvatar: sanitizeVrmAvatarPref(pref) };
      persistCurrent();
      return true;
    },
  });
  if (migratedAvatar) {
    persistCurrent();
  }
  if (
    i18n.isInitialized &&
    currentPrefs.language !== undefined &&
    i18n.language !== currentPrefs.language
  ) {
    void i18n.changeLanguage(currentPrefs.language);
  }
  notifyPersistedGraphicsListeners();
  applyEffectiveGraphicsToUiStore();
  onKeybindings?.(currentPrefs.keybindings);
  return currentPrefs;
}

export function setLanguagePreference(language: SupportedLanguage): void {
  if (i18n.isInitialized) {
    void i18n.changeLanguage(language);
  }
  currentPrefs = { ...currentPrefs, language };
  persistCurrent();
}

function commitGraphicsPreference(graphics: GraphicsPreferences): void {
  const sanitized = sanitizeGraphicsPreferences(graphics);
  currentPrefs = { ...currentPrefs, graphics: sanitized };
  notifyPersistedGraphicsListeners();
  applyEffectiveGraphicsToUiStore();
  persistCurrent();
}

export function patchGraphicsPreference(patch: {
  readonly renderCost?: Partial<RenderCostToggles>;
  readonly grassDensity?: number;
  readonly info2d?: boolean;
}): void {
  const prev = currentPrefs.graphics;
  const renderCostKeys =
    patch.renderCost !== undefined
      ? (Object.keys(patch.renderCost) as (keyof RenderCostToggles)[]).filter(
          (key) => patch.renderCost?.[key] !== undefined,
        )
      : undefined;
  clearDebugOverrideFields({
    ...(renderCostKeys !== undefined ? { renderCostKeys } : {}),
    ...(patch.grassDensity !== undefined ? { grassDensity: true } : {}),
    ...(patch.info2d !== undefined ? { info2d: true } : {}),
  });
  commitGraphicsPreference({
    renderCost: { ...prev.renderCost, ...patch.renderCost },
    grassDensity: patch.grassDensity ?? prev.grassDensity,
    info2d: patch.info2d ?? prev.info2d,
  });
}

export function applyGraphicsPreset(preset: Exclude<GraphicsPresetId, 'custom'>): void {
  const base = GRAPHICS_PRESETS[preset];
  const prev = currentPrefs.graphics;
  clearDebugOverrideFields({ allRenderCost: true, grassDensity: true });
  commitGraphicsPreference({
    renderCost: { ...base.renderCost },
    grassDensity: base.grassDensity,
    info2d: prev.info2d,
  });
}

export function resetGraphicsPreferences(): void {
  const prev = currentPrefs.graphics;
  clearDebugOverrideFields({ allRenderCost: true, grassDensity: true });
  commitGraphicsPreference({
    renderCost: { ...DEFAULT_GRAPHICS.renderCost },
    grassDensity: DEFAULT_GRAPHICS.grassDensity,
    info2d: prev.info2d,
  });
}

export function setKeybindingsPreference(overrides: KeybindingOverrides): void {
  currentPrefs = { ...currentPrefs, keybindings: overrides };
  persistCurrent();
}
