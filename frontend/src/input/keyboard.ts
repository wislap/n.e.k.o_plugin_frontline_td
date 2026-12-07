// Mode-layered keyboard translation (ADR 0048/0070): resolves KeyEventLike
// against the merged binding table — exact chords across MODE then GLOBAL
// first, then Shift-stripped fallback across MODE then GLOBAL — and prevents
// default browser actions. When a blocking modal overlay is active, only Esc
// passes through so the overlay stack handles dismissal cleanly.
import type { Intent, PrimaryMode } from './intents';
import {
  HUB_INTERACT_CHORD,
  chordEquals,
  chordForEvent,
  chordKey,
  resolveKeybindings,
  type ResolvedKeybindings,
} from './keymap';
import { isTextEntryTarget } from './pan';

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

export function hubIntentForKey(event: KeyEventLike): Intent | null {
  if (event.repeat || isTextEntryTarget(event.target)) {
    return null;
  }
  const chord = chordForEvent(event);
  return chordEquals(chord, HUB_INTERACT_CHORD) ? { kind: 'hub.interact' } : null;
}

export function intentForKey(
  event: KeyEventLike,
  mode: PrimaryMode,
  resolved: ResolvedKeybindings = DEFAULT_RESOLVED,
): Intent | null {
  if (event.repeat || isTextEntryTarget(event.target)) {
    return null;
  }
  const chord = chordForEvent(event);
  const exactKey = chordKey(chord);

  // Pass 1: exact chord match (mode layer wins over global).
  const exact = resolved.modes[mode].get(exactKey) ?? resolved.global.get(exactKey);
  if (exact !== undefined) {
    return exact;
  }

  // Pass 2: layout-independent '?' fallback when neither Ctrl/Meta nor Alt is held
  // and the physical key is not bound to a held camera pan/rotate action.
  // Checked before Shift-stripped fallback so layouts where '?' is Shift+Minus (or a
  // bare Slash rebind) do not hijack '?'.
  if (
    chord.ctrl !== true &&
    chord.alt !== true &&
    !Object.hasOwn(resolved.pan.pan, chord.code) &&
    !Object.hasOwn(resolved.pan.rotate, chord.code) &&
    (event.key === '?' || (event.code === 'Slash' && chord.shift === true))
  ) {
    return { kind: 'ui.toggle_keymap_help' };
  }

  // Pass 3: Shift-stripped fallback for legacy Shift+Space / Shift+1..9
  // gestures, checked only after all exact Shift+X bindings across both layers.
  if (chord.shift === true && chord.ctrl !== true && chord.alt !== true) {
    const bareKey = chordKey({ code: chord.code });
    const fallback = resolved.modes[mode].get(bareKey) ?? resolved.global.get(bareKey);
    if (fallback !== undefined) {
      return fallback;
    }
  }

  return null;
}

export function installKeyboard(
  target: Pick<HTMLElement, 'addEventListener' | 'removeEventListener'>,
  getMode: () => PrimaryMode,
  dispatch: (intent: Intent) => void,
  onShiftChange?: (held: boolean) => void,
  getResolved: ResolveKeybindings = () => DEFAULT_RESOLVED,
  isBlocked?: () => boolean,
  resolveBlockedIntent?: (event: KeyboardEvent) => Intent | null,
): () => void {
  const handler = (event: Event): void => {
    const ke = event as KeyboardEvent;
    const blocked = isBlocked?.() === true;
    onShiftChange?.(blocked ? false : ke.shiftKey);
    if (blocked) {
      if (
        !ke.defaultPrevented &&
        !ke.repeat &&
        !ke.isComposing &&
        ke.key !== 'Process' &&
        !ke.ctrlKey &&
        !ke.metaKey &&
        !ke.altKey &&
        !ke.shiftKey &&
        ke.code === 'Escape'
      ) {
        ke.preventDefault();
        dispatch({ kind: 'escape' });
        return;
      }
      if (!ke.defaultPrevented && !ke.isComposing && ke.key !== 'Process') {
        const extraIntent = resolveBlockedIntent?.(ke) ?? null;
        if (extraIntent !== null) {
          ke.preventDefault();
          dispatch(extraIntent);
        }
      }
      return;
    }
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
    onShiftChange(isBlocked?.() === true ? false : (event as KeyboardEvent).shiftKey);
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
