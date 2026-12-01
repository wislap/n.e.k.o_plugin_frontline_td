// Mode-layered key bindings, keyed by KeyboardEvent.code (layout-independent)
// plus declarative help metadata for the `?` overlay (ADR 0048).
//
// KEY_ACTIONS below is the single source of truth: the runtime resolver
// (defaults + per-user overrides), the help rail (K / ?), the right-rail key
// hints and the keybinding settings panel all read it. Do not keep a second
// copy of the bindings anywhere else.
import type { PrimaryMode } from '../client/interaction-store';
import type { Intent } from './intents';

type KeyLayer = 'global' | PrimaryMode;

// One physical key plus the modifiers held with it. Ctrl and Meta are
// normalized to `ctrl` (Cmd behaves like Ctrl for in-game hotkeys), so a
// combo such as Ctrl+Digit1 stays expressible after rebinding.
export interface KeyChord {
  readonly code: string;
  readonly ctrl?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
}

export interface KeybindingAction {
  readonly id: string;
  readonly layer: KeyLayer;
  readonly descKey: string;
  // Default chords. Most actions have one; a few keep a secondary alias
  // (N/Home, C/Del) for muscle memory.
  readonly chords: readonly KeyChord[];
  readonly intent: Intent;
}

const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

function chord(code: string, mods: Omit<KeyChord, 'code'> = {}): KeyChord {
  return { code, ...mods };
}

const GLOBAL_ACTIONS: readonly KeybindingAction[] = [
  {
    id: 'global.pause',
    layer: 'global',
    descKey: 'help.key.pause',
    chords: [chord('Space')],
    intent: { kind: 'runtime.toggle_pause' },
  },
  {
    id: 'global.pause_undo',
    layer: 'global',
    descKey: 'help.key.pause_undo',
    chords: [chord('KeyZ', { ctrl: true })],
    intent: { kind: 'pause.undo' },
  },
  {
    id: 'global.speed_down',
    layer: 'global',
    descKey: 'help.key.speed',
    chords: [chord('Minus')],
    intent: { kind: 'runtime.speed_step', delta: -1 },
  },
  {
    id: 'global.speed_up',
    layer: 'global',
    descKey: 'help.key.speed',
    chords: [chord('Equal')],
    intent: { kind: 'runtime.speed_step', delta: 1 },
  },
  {
    id: 'global.camera_toggle',
    layer: 'global',
    descKey: 'help.key.camera',
    chords: [chord('Tab')],
    intent: { kind: 'camera.toggle_mode' },
  },
  {
    id: 'global.reset_north',
    layer: 'global',
    descKey: 'help.key.reset_north',
    chords: [chord('KeyN'), chord('Home')],
    intent: { kind: 'camera.reset_orientation' },
  },
  {
    id: 'global.mode_command',
    layer: 'global',
    descKey: 'help.key.modes',
    chords: [chord('F1')],
    intent: { kind: 'mode.select', mode: 'command' },
  },
  {
    id: 'global.mode_build',
    layer: 'global',
    descKey: 'help.key.modes',
    chords: [chord('F2')],
    intent: { kind: 'mode.select', mode: 'build' },
  },
  {
    id: 'global.mode_logistics',
    layer: 'global',
    descKey: 'help.key.modes',
    chords: [chord('F3')],
    intent: { kind: 'mode.select', mode: 'logistics' },
  },
  {
    id: 'global.logistics_overlay',
    layer: 'global',
    descKey: 'help.key.logistics_overlay',
    chords: [chord('KeyL')],
    intent: { kind: 'overlay.toggle_logistics' },
  },
  {
    id: 'global.debug_panel',
    layer: 'global',
    descKey: 'help.key.debug',
    chords: [chord('Backquote')],
    intent: { kind: 'dev.toggle_panel' },
  },
  {
    id: 'global.escape',
    layer: 'global',
    descKey: 'help.key.escape',
    chords: [chord('Escape')],
    intent: { kind: 'escape' },
  },
  {
    id: 'global.keymap_help',
    layer: 'global',
    descKey: 'help.key.help',
    chords: [chord('KeyK')],
    intent: { kind: 'ui.toggle_keymap_help' },
  },
];

const COMMAND_ACTIONS: readonly KeybindingAction[] = DIGITS.flatMap(
  (digit) =>
    [
      {
        id: `command.squad_select.${digit}`,
        layer: 'command',
        descKey: 'help.key.squad_select',
        chords: [chord(`Digit${digit}`)],
        intent: { kind: 'squad.digit', digit, ctrl: false },
      },
      {
        id: `command.squad_create.${digit}`,
        layer: 'command',
        descKey: 'help.key.squad_create',
        chords: [chord(`Digit${digit}`, { ctrl: true })],
        intent: { kind: 'squad.digit', digit, ctrl: true },
      },
    ] satisfies readonly KeybindingAction[],
);

const BUILD_ACTIONS: readonly KeybindingAction[] = [
  ...DIGITS.map((slot): KeybindingAction => ({
    id: `build.category.${slot}`,
    layer: 'build',
    descKey: 'help.key.build_category',
    chords: [chord(`Digit${slot}`)],
    intent: { kind: 'build.category_digit', slot },
  })),
  {
    id: 'build.activate',
    layer: 'build',
    descKey: 'help.key.activate',
    chords: [chord('KeyG')],
    intent: { kind: 'selection.activate' },
  },
  {
    id: 'build.demolish',
    layer: 'build',
    descKey: 'help.key.demolish',
    chords: [chord('KeyC'), chord('Delete')],
    intent: { kind: 'demolish.press' },
  },
];

const LOGISTICS_ACTIONS: readonly KeybindingAction[] = [
  {
    id: 'logistics.road_toggle',
    layer: 'logistics',
    descKey: 'help.key.road_tool',
    chords: [chord('KeyR')],
    intent: { kind: 'road.toggle' },
  },
  {
    id: 'logistics.road_confirm',
    layer: 'logistics',
    descKey: 'help.key.road_confirm',
    chords: [chord('Enter')],
    intent: { kind: 'road.confirm' },
  },
];

export const KEY_ACTIONS: readonly KeybindingAction[] = [
  ...GLOBAL_ACTIONS,
  ...COMMAND_ACTIONS,
  ...BUILD_ACTIONS,
  ...LOGISTICS_ACTIONS,
];

const ACTIONS_BY_ID = new Map(KEY_ACTIONS.map((action) => [action.id, action]));

export function actionById(id: string): KeybindingAction | undefined {
  return ACTIONS_BY_ID.get(id);
}

// User layer: action id -> chords. Absent id means "use the default chord(s)".
export type KeybindingOverrides = Readonly<Record<string, readonly KeyChord[]>>;

export const DEFAULT_OVERRIDES: KeybindingOverrides = {};

function chordsFor(action: KeybindingAction, overrides: KeybindingOverrides): readonly KeyChord[] {
  return overrides[action.id] ?? action.chords;
}

function normalizeChord(chordValue: KeyChord): Required<KeyChord> {
  return {
    code: chordValue.code,
    ctrl: chordValue.ctrl === true,
    alt: chordValue.alt === true,
    shift: chordValue.shift === true,
  };
}

// Stable identity for a chord, used for map keys and conflict detection.
export function chordKey(chordValue: KeyChord): string {
  const normalized = normalizeChord(chordValue);
  return `${normalized.ctrl ? 'Ctrl+' : ''}${normalized.alt ? 'Alt+' : ''}${
    normalized.shift ? 'Shift+' : ''
  }${normalized.code}`;
}

export interface KeyEventModifiers {
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
}

export function chordForEvent(event: { code: string } & KeyEventModifiers): KeyChord {
  const ctrl = event.ctrlKey === true || event.metaKey === true;
  return {
    code: event.code,
    ...(ctrl ? { ctrl: true } : {}),
    ...(event.altKey === true ? { alt: true } : {}),
    ...(event.shiftKey === true ? { shift: true } : {}),
  };
}

// Modifier keys on their own cannot be bound; the settings capture ignores
// them so pressing Ctrl before the real key does not cancel the capture.
const MODIFIER_ONLY_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
]);

export function isBindableCode(code: string): boolean {
  return code.length > 0 && code !== 'Unidentified' && !MODIFIER_ONLY_CODES.has(code);
}

// Browser/OS-reserved combos: reload, devtools, and tab/window management. A
// page cannot reliably prevent them, so they are rejected while capturing and
// dropped from a persisted payload. Esc is not listed because the capture uses
// it to cancel (so it stays the escape action's default, but cannot be a target).
const RESERVED_CHORDS: ReadonlySet<string> = new Set([
  'F5',
  'F11',
  'F12',
  'Ctrl+KeyW',
  'Ctrl+KeyR',
  'Ctrl+Shift+KeyR',
  'Ctrl+KeyT',
  'Ctrl+KeyN',
  'Ctrl+Shift+KeyW',
  'Ctrl+Shift+KeyT',
  'Ctrl+Shift+KeyN',
  'Ctrl+KeyP',
]);

export function isReservedChord(chordValue: KeyChord): boolean {
  return RESERVED_CHORDS.has(chordKey(chordValue));
}

export interface ResolvedKeybindings {
  readonly global: ReadonlyMap<string, Intent>;
  readonly modes: Readonly<Record<PrimaryMode, ReadonlyMap<string, Intent>>>;
  // Effective chords per action id (override when present, defaults otherwise).
  readonly byAction: ReadonlyMap<string, readonly KeyChord[]>;
}

// Merge the default table with the user layer into chord -> intent maps.
// Mode layers are looked up before the global layer; conflicting chords cannot
// happen through the settings panel (findBindingConflict rejects them) and a
// hand-edited payload is filtered by sanitizeOverrides.
export function resolveKeybindings(
  overrides: KeybindingOverrides = DEFAULT_OVERRIDES,
): ResolvedKeybindings {
  const global = new Map<string, Intent>();
  const modes: Record<PrimaryMode, Map<string, Intent>> = {
    command: new Map(),
    build: new Map(),
    logistics: new Map(),
  };
  const byAction = new Map<string, readonly KeyChord[]>();
  for (const action of KEY_ACTIONS) {
    const chords = chordsFor(action, overrides);
    byAction.set(action.id, chords);
    const target = action.layer === 'global' ? global : modes[action.layer];
    for (const entry of chords) {
      // First action wins on (impossible) duplicates: keep resolution total.
      if (!target.has(chordKey(entry))) {
        target.set(chordKey(entry), action.intent);
      }
    }
  }
  return { global, modes, byAction };
}

export interface BindingConflict {
  readonly actionId: string;
  readonly chord: KeyChord;
}

// Two actions conflict when their chords land in dispatch layers that can be
// live at the same time:
// - same layer always conflicts;
// - global vs any mode layer conflicts, because a global binding is reachable
//   in every mode and a mode binding would silently shadow it there (rebinding
//   F1 to R would kill the logistics R in F3);
// - mode layers may reuse a chord because only one primary mode is active at a
//   time (F2 digits must never fire squad selection, F1 digits must not build).
function layersConflict(a: KeyLayer, b: KeyLayer): boolean {
  return a === b || a === 'global' || b === 'global';
}

export function findBindingConflict(
  actionId: string,
  next: readonly KeyChord[],
  overrides: KeybindingOverrides,
): BindingConflict | null {
  const action = ACTIONS_BY_ID.get(actionId);
  if (action === undefined) {
    return null;
  }
  for (const candidate of next) {
    const candidateKey = chordKey(candidate);
    for (const other of KEY_ACTIONS) {
      if (other.id === actionId || !layersConflict(other.layer, action.layer)) {
        continue;
      }
      for (const existing of chordsFor(other, overrides)) {
        if (chordKey(existing) === candidateKey) {
          return { actionId: other.id, chord: candidate };
        }
      }
    }
  }
  return null;
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseChord(value: unknown): KeyChord | null {
  if (!isRecord(value)) {
    return null;
  }
  const code = value['code'];
  if (typeof code !== 'string' || !isBindableCode(code)) {
    return null;
  }
  return {
    code,
    ...(value['ctrl'] === true ? { ctrl: true } : {}),
    ...(value['alt'] === true ? { alt: true } : {}),
    ...(value['shift'] === true ? { shift: true } : {}),
  };
}

const MAX_CHORDS_PER_ACTION = 4;

// Validate a persisted payload: unknown actions, malformed chords and
// browser-reserved chords are dropped; an override that would shadow a live
// binding is discarded. "Live" means a default of an action that is NOT moved
// away by this payload, plus overrides accepted so far — so the
// "move G to J, then bind something else to G" sequence survives a reload.
// Iterated to a fixpoint because dropping an override brings its defaults
// back; each pass only removes chords, so it terminates.
export function sanitizeOverrides(raw: unknown): KeybindingOverrides {
  if (!isRecord(raw)) {
    return DEFAULT_OVERRIDES;
  }
  const requested = new Map<string, readonly KeyChord[]>();
  for (const [id, value] of Object.entries(raw)) {
    if (!ACTIONS_BY_ID.has(id) || !Array.isArray(value)) {
      continue;
    }
    const chords = value
      .map(parseChord)
      .filter((entry): entry is KeyChord => entry !== null)
      .slice(0, MAX_CHORDS_PER_ACTION);
    if (chords.length > 0) {
      requested.set(id, chords);
    }
  }
  if (requested.size === 0) {
    return DEFAULT_OVERRIDES;
  }
  let current: Record<string, readonly KeyChord[]> = Object.fromEntries(requested);
  for (let pass = 0; pass <= KEY_ACTIONS.length; pass += 1) {
    // Defaults of actions moved away by this payload are released; every other
    // default stays claimed. The global layer is cross-checked against every
    // mode layer (a global binding is reachable in all modes), while mode
    // layers stay independent.
    const released = new Set(Object.keys(current));
    const defaultOwners: Record<KeyLayer, Map<string, string>> = {
      global: new Map(),
      command: new Map(),
      build: new Map(),
      logistics: new Map(),
    };
    for (const action of KEY_ACTIONS) {
      if (released.has(action.id)) {
        continue;
      }
      for (const entry of action.chords) {
        defaultOwners[action.layer].set(chordKey(entry), action.id);
      }
    }
    const overrideClaims: Record<KeyLayer, Set<string>> = {
      global: new Set(),
      command: new Set(),
      build: new Set(),
      logistics: new Set(),
    };
    const next: Record<string, readonly KeyChord[]> = {};
    let changed = false;
    for (const action of KEY_ACTIONS) {
      const candidate = current[action.id];
      if (candidate === undefined) {
        continue;
      }
      const kept = candidate.filter((entry) => {
        if (isReservedChord(entry)) {
          return false;
        }
        const key = chordKey(entry);
        for (const layer of Object.keys(defaultOwners) as KeyLayer[]) {
          if (!layersConflict(layer, action.layer)) {
            continue;
          }
          const owner = defaultOwners[layer].get(key);
          if (owner !== undefined && owner !== action.id) {
            return false;
          }
          if (overrideClaims[layer].has(key)) {
            return false;
          }
        }
        overrideClaims[action.layer].add(key);
        return true;
      });
      if (kept.length !== candidate.length) {
        changed = true;
      }
      if (kept.length > 0) {
        next[action.id] = kept;
      }
    }
    current = next;
    if (!changed) {
      break;
    }
  }
  return current;
}

const CODE_LABELS: Readonly<Record<string, string>> = {
  Space: 'Space',
  Tab: 'Tab',
  Enter: 'Enter',
  Escape: 'Esc',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  Delete: 'Del',
  Home: 'Home',
  Slash: '/',
};

const ARROW_LABELS: Readonly<Record<string, string>> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};

function codeLabel(code: string): string {
  const known = CODE_LABELS[code];
  if (known !== undefined) {
    return known;
  }
  const arrow = ARROW_LABELS[code];
  if (arrow !== undefined) {
    return arrow;
  }
  if (code.startsWith('Key') && code.length === 4) {
    return code.slice(3);
  }
  if (code.startsWith('Digit') && code.length === 6) {
    return code.slice(5);
  }
  return code;
}

function modifierPrefix(chordValue: KeyChord): string {
  const normalized = normalizeChord(chordValue);
  return `${normalized.ctrl ? 'Ctrl+' : ''}${normalized.alt ? 'Alt+' : ''}${
    normalized.shift ? 'Shift+' : ''
  }`;
}

export function formatChord(chordValue: KeyChord): string {
  return `${modifierPrefix(chordValue)}${codeLabel(chordValue.code)}`;
}

// Collapse a full 1..9 family into "1-9" (and "Ctrl+1-9" for squad create)
// so the help rail stays readable after rebinding a digit slot.
function isDigitFamily(chords: readonly KeyChord[]): boolean {
  if (chords.length !== DIGITS.length) {
    return false;
  }
  const first = normalizeChord(chords[0] as KeyChord);
  return chords.every((entry, index) => {
    const normalized = normalizeChord(entry);
    return (
      normalized.code === `Digit${DIGITS[index]}` &&
      normalized.ctrl === first.ctrl &&
      normalized.alt === first.alt &&
      normalized.shift === first.shift
    );
  });
}

export function formatChords(chords: readonly KeyChord[]): string {
  if (chords.length === 0) {
    return '';
  }
  if (isDigitFamily(chords)) {
    return `${modifierPrefix(chords[0] as KeyChord)}1-9`;
  }
  return chords.map(formatChord).join(' / ');
}

interface KeybindingEntryBase {
  readonly descKey: string;
  // Actions whose chords this help row renders; absent for pointer/gesture
  // rows that are not bindable (mouse drag, Shift+Click, ...).
  readonly actions?: readonly string[];
  readonly keys: string;
}

export interface KeybindingGroup {
  readonly titleKey: string;
  readonly mode?: PrimaryMode;
  readonly entries: readonly KeybindingEntryBase[];
}

function bindingEntry(descKey: string, actions: readonly string[]): KeybindingEntryBase {
  const chords = actions.flatMap((id) => ACTIONS_BY_ID.get(id)?.chords ?? []);
  return { descKey, actions, keys: formatChords(chords) };
}

function staticEntry(descKey: string, keys: string): KeybindingEntryBase {
  return { descKey, keys };
}

export const KEYBINDING_GROUPS: readonly KeybindingGroup[] = [
  {
    titleKey: 'help.group.global',
    entries: [
      bindingEntry('help.key.pause', ['global.pause']),
      bindingEntry('help.key.pause_undo', ['global.pause_undo']),
      bindingEntry('help.key.speed', ['global.speed_down', 'global.speed_up']),
      bindingEntry('help.key.camera', ['global.camera_toggle']),
      staticEntry('help.key.pan', 'WASD / Arrows'),
      staticEntry('help.key.rotate_camera', 'Q / E'),
      staticEntry('help.key.orbit_camera', 'MMB / Alt+Drag'),
      staticEntry('help.key.grab_pan', 'Shift+MMB'),
      bindingEntry('help.key.reset_north', ['global.reset_north']),
      bindingEntry('help.key.modes', [
        'global.mode_command',
        'global.mode_build',
        'global.mode_logistics',
      ]),
      bindingEntry('help.key.logistics_overlay', ['global.logistics_overlay']),
      bindingEntry('help.key.debug', ['global.debug_panel']),
      bindingEntry('help.key.escape', ['global.escape']),
      bindingEntry('help.key.help', ['global.keymap_help']),
    ],
  },
  {
    titleKey: 'help.group.command',
    mode: 'command',
    entries: [
      bindingEntry(
        'help.key.squad_select',
        COMMAND_ACTIONS.filter((action) => action.id.startsWith('command.squad_select.')).map(
          (action) => action.id,
        ),
      ),
      bindingEntry(
        'help.key.squad_create',
        COMMAND_ACTIONS.filter((action) => action.id.startsWith('command.squad_create.')).map(
          (action) => action.id,
        ),
      ),
      staticEntry('help.key.move', 'Right-click'),
      staticEntry('help.key.guard', 'Ctrl+Right-click'),
    ],
  },
  {
    titleKey: 'help.group.build',
    mode: 'build',
    entries: [
      bindingEntry(
        'help.key.build_category',
        BUILD_ACTIONS.filter((action) => action.id.startsWith('build.category.')).map(
          (action) => action.id,
        ),
      ),
      staticEntry('help.key.place_blueprint', 'Shift+Click'),
      bindingEntry('help.key.activate', ['build.activate']),
      bindingEntry('help.key.demolish', ['build.demolish']),
      staticEntry('help.key.exit_tool', 'Right-click'),
    ],
  },
  {
    titleKey: 'help.group.logistics',
    mode: 'logistics',
    entries: [
      bindingEntry('help.key.road_tool', ['logistics.road_toggle']),
      staticEntry('help.key.road_toggle_link', 'Shift+Click'),
      bindingEntry('help.key.road_confirm', ['logistics.road_confirm']),
      staticEntry('help.key.exit_tool', 'Right-click'),
    ],
  },
];

// Help rail / settings panel render the merged table: same group metadata,
// keys resolved against the user overrides.
export function keybindingGroups(resolved: ResolvedKeybindings): readonly KeybindingGroup[] {
  return KEYBINDING_GROUPS.map((group) => ({
    ...group,
    entries: group.entries.map((entry) => {
      if (entry.actions === undefined) {
        return entry;
      }
      const chords = entry.actions.flatMap((id) => resolved.byAction.get(id) ?? []);
      return { ...entry, keys: formatChords(chords) };
    }),
  }));
}
