// Persisted keybinding overrides (ADR 0048). The default table lives in
// input/keymap.ts; this store keeps only the user layer plus the merged view
// so the dispatcher, the help rail and the settings panel all read the same
// table (no second copy of the bindings).
//
// Overrides persist across matches: like grassDensity/renderCost they are a
// user preference, not per-match state, so registerSessionReset does not clear
// them.
import { create } from 'zustand';
import {
  DEFAULT_OVERRIDES,
  resolveKeybindings,
  sanitizeOverrides,
  type KeybindingOverrides,
  type KeyChord,
  type ResolvedKeybindings,
} from '../input/keymap';

const KEYBINDING_STORAGE_KEY = 'frontline_td.keybindings.v1';

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Storage can throw when the document is sandboxed; treat as unavailable.
    return null;
  }
}

function loadOverrides(): KeybindingOverrides {
  const store = storage();
  if (store === null) {
    return DEFAULT_OVERRIDES;
  }
  try {
    const raw = store.getItem(KEYBINDING_STORAGE_KEY);
    return raw === null ? DEFAULT_OVERRIDES : sanitizeOverrides(JSON.parse(raw) as unknown);
  } catch {
    return DEFAULT_OVERRIDES;
  }
}

function persist(overrides: KeybindingOverrides): void {
  const store = storage();
  if (store === null) {
    return;
  }
  try {
    store.setItem(KEYBINDING_STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Quota/private-mode failures must not break input; keep the in-memory layer.
  }
}

export interface KeybindingState {
  readonly overrides: KeybindingOverrides;
  readonly resolved: ResolvedKeybindings;
  setChords(actionId: string, chords: readonly KeyChord[]): void;
  resetAction(actionId: string): void;
  resetAll(): void;
}

function commit(
  set: (partial: Partial<KeybindingState>) => void,
  overrides: KeybindingOverrides,
): void {
  persist(overrides);
  set({ overrides, resolved: resolveKeybindings(overrides) });
}

export const useKeybindingStore = create<KeybindingState>()((set, get) => {
  const overrides = loadOverrides();
  return {
    overrides,
    resolved: resolveKeybindings(overrides),
    setChords: (actionId, chords) => {
      commit(set, sanitizeOverrides({ ...get().overrides, [actionId]: chords }));
    },
    resetAction: (actionId) => {
      const next = Object.fromEntries(
        Object.entries(get().overrides).filter(([id]) => id !== actionId),
      );
      commit(set, next);
    },
    resetAll: () => {
      commit(set, DEFAULT_OVERRIDES);
    },
  };
});
