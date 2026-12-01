// Mode-layered keyboard translation (ADR 0048): resolves KeyEventLike against
// the merged binding table — MODE layer first, then GLOBAL — and prevents
// default browser actions (e.g. Tab focus, F1-F3 shortcuts).
//
// The merged table comes from input/keymap.ts (defaults + user overrides);
// app/main.tsx passes the live resolver so rebinding takes effect without a
// reload. intentForKey stays pure for tests and pointer-adjacent callers.
import type { PrimaryMode } from '../client/interaction-store';
import type { Intent } from './intents';
import { chordForEvent, chordKey, type ResolvedKeybindings, resolveKeybindings } from './keymap';

export interface KeyEventLike {
  code: string;
  key?: string;
  repeat: boolean;
  target: EventTarget | null;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export type ResolveKeybindings = () => ResolvedKeybindings;

const DEFAULT_RESOLVED: ResolvedKeybindings = resolveKeybindings();

// Duck-typed so the module stays testable without a DOM and usable in any
// document context.
function isTextEntryTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') {
    return false;
  }
  const el = target as { isContentEditable?: boolean; tagName?: string };
  if (el.isContentEditable === true) {
    return true;
  }
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
}

function lookup(
  map: ReadonlyMap<string, Intent>,
  chord: ReturnType<typeof chordForEvent>,
): Intent | undefined {
  const exact = map.get(chordKey(chord));
  if (exact !== undefined) {
    return exact;
  }
  // Shift is also a gesture modifier elsewhere (Shift+Click, Shift+drag); a
  // bare-key binding stays reachable while Shift is held (Shift+Space still
  // pauses). Only plain chords fall back — Ctrl+Shift+Z must not match Ctrl+Z.
  if (chord.shift === true && chord.ctrl !== true && chord.alt !== true) {
    return map.get(chordKey({ ...chord, shift: false }));
  }
  return undefined;
}

export function intentForKey(
  event: KeyEventLike,
  mode: PrimaryMode,
  resolved: ResolvedKeybindings = DEFAULT_RESOLVED,
): Intent | null {
  if (event.repeat || isTextEntryTarget(event.target)) {
    return null;
  }
  const hasCtrlOrMeta = event.ctrlKey === true || event.metaKey === true;
  const hasAlt = event.altKey === true;
  if (
    !hasCtrlOrMeta &&
    !hasAlt &&
    (event.key === '?' || (event.code === 'Slash' && event.shiftKey === true))
  ) {
    return { kind: 'ui.toggle_keymap_help' };
  }
  // With Ctrl/Cmd/Alt held the key belongs to the browser/OS (Ctrl+C is
  // "copy", Alt+key is a menu) unless the user bound that exact combo.
  const chord = chordForEvent(event);
  return lookup(resolved.modes[mode], chord) ?? lookup(resolved.global, chord) ?? null;
}

export function installKeyboard(
  target: Pick<HTMLElement, 'addEventListener' | 'removeEventListener'>,
  getMode: () => PrimaryMode,
  dispatch: (intent: Intent) => void,
  onShiftChange?: (held: boolean) => void,
  getResolved: ResolveKeybindings = () => DEFAULT_RESOLVED,
): () => void {
  const handler = (event: Event): void => {
    const ke = event as KeyboardEvent;
    onShiftChange?.(ke.shiftKey);
    const intent = intentForKey(ke, getMode(), getResolved());
    if (intent !== null) {
      event.preventDefault();
      dispatch(intent);
    }
  };
  target.addEventListener('keydown', handler);
  if (onShiftChange === undefined) {
    return () => {
      target.removeEventListener('keydown', handler);
    };
  }
  const onKeyUp = (event: Event): void => {
    onShiftChange((event as KeyboardEvent).shiftKey);
  };
  const onBlur = (): void => {
    onShiftChange(false);
  };
  target.addEventListener('keyup', onKeyUp);
  target.addEventListener('blur', onBlur);
  return () => {
    target.removeEventListener('keydown', handler);
    target.removeEventListener('keyup', onKeyUp);
    target.removeEventListener('blur', onBlur);
  };
}
