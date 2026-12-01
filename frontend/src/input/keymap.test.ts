// Keymap resolution, user overrides, combo representation and same-layer
// conflict detection (ADR 0048). The dispatcher itself is covered by
// keyboard.test.ts; these tests lock the rebinding layer.
import { describe, expect, it } from 'vitest';
import { intentForKey } from './keyboard';
import {
  chordForEvent,
  chordKey,
  DEFAULT_OVERRIDES,
  findBindingConflict,
  formatChord,
  formatChords,
  isReservedChord,
  KEYBINDING_GROUPS,
  KEY_ACTIONS,
  keybindingGroups,
  resolveKeybindings,
  sanitizeOverrides,
} from './keymap';

function keyEvent(code: string, modifiers: Record<string, boolean> = {}) {
  return { code, repeat: false, target: null, ...modifiers };
}

describe('resolveKeybindings', () => {
  it('keeps the default table layered by primary mode', () => {
    const resolved = resolveKeybindings();
    expect(resolved.modes.command.get(chordKey({ code: 'Digit1' }))).toEqual({
      kind: 'squad.digit',
      digit: 1,
      ctrl: false,
    });
    expect(resolved.modes.build.get(chordKey({ code: 'Digit1' }))).toEqual({
      kind: 'build.category_digit',
      slot: 1,
    });
    // Build-only keys never leak into command mode and vice versa.
    expect(resolved.modes.command.get(chordKey({ code: 'KeyG' }))).toBeUndefined();
    expect(resolved.modes.logistics.get(chordKey({ code: 'Digit1' }))).toBeUndefined();
    expect(resolved.global.get(chordKey({ code: 'Space' }))).toEqual({
      kind: 'runtime.toggle_pause',
    });
  });

  it('expresses the Ctrl+digit squad-create combo as a chord', () => {
    const resolved = resolveKeybindings();
    const select = resolved.modes.command.get(chordKey({ code: 'Digit3' }));
    const create = resolved.modes.command.get(chordKey({ code: 'Digit3', ctrl: true }));
    expect(select).toEqual({ kind: 'squad.digit', digit: 3, ctrl: false });
    expect(create).toEqual({ kind: 'squad.digit', digit: 3, ctrl: true });
  });

  it('moves a global action to the override chord', () => {
    const resolved = resolveKeybindings({ 'global.pause': [{ code: 'KeyP' }] });
    expect(resolved.global.get(chordKey({ code: 'KeyP' }))).toEqual({
      kind: 'runtime.toggle_pause',
    });
    expect(resolved.global.get(chordKey({ code: 'Space' }))).toBeUndefined();
  });

  it('allows the same chord in different layers (cross-mode reuse)', () => {
    const resolved = resolveKeybindings({ 'command.squad_select.1': [{ code: 'KeyR' }] });
    expect(resolved.modes.command.get(chordKey({ code: 'KeyR' }))).toEqual({
      kind: 'squad.digit',
      digit: 1,
      ctrl: false,
    });
    // R stays the logistics road tool: only one primary mode is live at a time.
    expect(resolved.modes.logistics.get(chordKey({ code: 'KeyR' }))).toEqual({
      kind: 'road.toggle',
    });
  });

  it('still reports the help shortcut through the merged table', () => {
    const resolved = resolveKeybindings();
    expect(intentForKey(keyEvent('KeyK'), 'command', resolved)).toEqual({
      kind: 'ui.toggle_keymap_help',
    });
    expect(intentForKey(keyEvent('KeyK', { ctrlKey: true }), 'command', resolved)).toBeNull();
  });

  it('routes a remapped key through intentForKey and drops the old one', () => {
    const resolved = resolveKeybindings({ 'global.pause': [{ code: 'KeyP' }] });
    expect(intentForKey(keyEvent('KeyP'), 'command', resolved)).toEqual({
      kind: 'runtime.toggle_pause',
    });
    expect(intentForKey(keyEvent('Space'), 'command', resolved)).toBeNull();
  });
});

describe('chords', () => {
  it('normalizes Meta to ctrl (Cmd behaves like Ctrl)', () => {
    const chord = chordForEvent({ code: 'Digit1', metaKey: true });
    expect(chordKey(chord)).toBe('Ctrl+Digit1');
  });

  it('formats single chords and digit families for the help rail', () => {
    expect(formatChord({ code: 'Space' })).toBe('Space');
    expect(formatChord({ code: 'KeyN', ctrl: true, shift: true })).toBe('Ctrl+Shift+N');
    expect(
      formatChords(
        [1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => ({ code: `Digit${digit}`, ctrl: true })),
      ),
    ).toBe('Ctrl+1-9');
    expect(formatChords([{ code: 'KeyN' }, { code: 'Home' }])).toBe('N / Home');
  });

  it('renders the default help groups unchanged', () => {
    const groups = keybindingGroups(resolveKeybindings());
    const helpEntry = groups[0]?.entries.find((entry) => entry.descKey === 'help.key.help');
    expect(helpEntry?.keys).toBe('K');
    expect(groups[0]?.entries.find((entry) => entry.descKey === 'help.key.speed')?.keys).toBe(
      '- / =',
    );
    expect(groups.find((group) => group.mode === 'command')?.entries[1]?.keys).toBe('Ctrl+1-9');
  });

  it('reflects overrides in the merged help groups', () => {
    const groups = keybindingGroups(
      resolveKeybindings({
        'global.reset_north': [{ code: 'KeyM' }],
        'build.demolish': [{ code: 'KeyX' }],
      }),
    );
    const globalEntries = groups[0]?.entries ?? [];
    expect(globalEntries.find((entry) => entry.descKey === 'help.key.reset_north')?.keys).toBe('M');
    const buildGroup = groups.find((group) => group.mode === 'build');
    expect(buildGroup?.entries.find((entry) => entry.descKey === 'help.key.demolish')?.keys).toBe(
      'X',
    );
    // The static metadata used by the i18n coverage test stays the same list.
    expect(KEYBINDING_GROUPS.length).toBe(4);
  });
});

describe('findBindingConflict', () => {
  it('keeps the default chords unique inside every layer', () => {
    const claims = new Map<string, string>();
    for (const action of KEY_ACTIONS) {
      for (const chord of action.chords) {
        const key = `${action.layer}:${chordKey(chord)}`;
        expect(claims.get(key), key).toBeUndefined();
        claims.set(key, action.id);
      }
    }
  });

  it('keeps the default global layer disjoint from every mode layer', () => {
    const globalKeys = new Set(
      KEY_ACTIONS.filter((action) => action.layer === 'global').flatMap((action) =>
        action.chords.map(chordKey),
      ),
    );
    for (const action of KEY_ACTIONS) {
      if (action.layer === 'global') {
        continue;
      }
      for (const chord of action.chords) {
        expect(globalKeys.has(chordKey(chord)), `${action.id} ${chordKey(chord)}`).toBe(false);
      }
    }
  });
  it('rejects a duplicate inside the same layer', () => {
    expect(
      findBindingConflict('command.squad_select.1', [{ code: 'Digit2' }], DEFAULT_OVERRIDES),
    ).toEqual({ actionId: 'command.squad_select.2', chord: { code: 'Digit2' } });
    expect(findBindingConflict('global.pause', [{ code: 'Tab' }], DEFAULT_OVERRIDES)).toEqual({
      actionId: 'global.camera_toggle',
      chord: { code: 'Tab' },
    });
  });

  it('allows the same chord between mode layers only', () => {
    // R is the logistics road tool; command and build may still use R.
    expect(
      findBindingConflict('command.squad_select.1', [{ code: 'KeyR' }], DEFAULT_OVERRIDES),
    ).toBeNull();
    // G is the build activate key; command mode may reuse it.
    expect(
      findBindingConflict('command.squad_select.2', [{ code: 'KeyG' }], DEFAULT_OVERRIDES),
    ).toBeNull();
  });

  it('treats global vs mode as a conflict in both directions', () => {
    // Rebinding a global action to R would shadow the logistics road tool in F3.
    expect(findBindingConflict('global.pause', [{ code: 'KeyR' }], DEFAULT_OVERRIDES)).toEqual({
      actionId: 'logistics.road_toggle',
      chord: { code: 'KeyR' },
    });
    // The reported case: F1 -> R.
    expect(
      findBindingConflict('global.mode_command', [{ code: 'KeyR' }], DEFAULT_OVERRIDES),
    ).toEqual({ actionId: 'logistics.road_toggle', chord: { code: 'KeyR' } });
    // A mode action cannot take a global default chord either.
    expect(
      findBindingConflict('command.squad_select.1', [{ code: 'Space' }], DEFAULT_OVERRIDES),
    ).toEqual({ actionId: 'global.pause', chord: { code: 'Space' } });
    expect(findBindingConflict('build.activate', [{ code: 'KeyK' }], DEFAULT_OVERRIDES)).toEqual({
      actionId: 'global.keymap_help',
      chord: { code: 'KeyK' },
    });
  });

  it('sees conflicts against previously stored overrides', () => {
    const overrides = { 'command.squad_select.1': [{ code: 'KeyZ' }] };
    expect(findBindingConflict('command.squad_select.2', [{ code: 'KeyZ' }], overrides)).toEqual({
      actionId: 'command.squad_select.1',
      chord: { code: 'KeyZ' },
    });
  });
});

describe('sanitizeOverrides', () => {
  it('drops unknown actions and malformed chords', () => {
    expect(
      sanitizeOverrides({
        'global.pause': [{ code: 'KeyP' }],
        'nope.nope': [{ code: 'KeyQ' }],
        'global.escape': [{ code: 42 }],
      }),
    ).toEqual({ 'global.pause': [{ code: 'KeyP' }] });
  });

  it('drops same-layer duplicates so a hand-edited payload cannot shadow a binding', () => {
    // Tab is the camera toggle default; the pause override must not win it.
    expect(sanitizeOverrides({ 'global.pause': [{ code: 'Tab' }] })).toEqual({});
  });

  it('keeps reuse between mode layers but not between global and a mode layer', () => {
    expect(sanitizeOverrides({ 'command.squad_select.1': [{ code: 'KeyR' }] })).toEqual({
      'command.squad_select.1': [{ code: 'KeyR' }],
    });
    // R belongs to the logistics road tool, so a global override would shadow it.
    expect(sanitizeOverrides({ 'global.pause': [{ code: 'KeyR' }] })).toEqual({});
    expect(sanitizeOverrides({ 'command.squad_select.1': [{ code: 'Space' }] })).toEqual({});
  });

  it('drops browser-reserved chords from a persisted payload', () => {
    expect(sanitizeOverrides({ 'global.pause': [{ code: 'F5' }] })).toEqual({});
    expect(sanitizeOverrides({ 'global.pause': [{ code: 'KeyW', ctrl: true }] })).toEqual({});
    expect(sanitizeOverrides({ 'global.pause': [{ code: 'KeyP' }] })).toEqual({
      'global.pause': [{ code: 'KeyP' }],
    });
  });

  it('keeps a rebind onto a key freed by another override', () => {
    // Move build activate G->J first, then bind the global pause to G.
    expect(
      sanitizeOverrides({
        'build.activate': [{ code: 'KeyJ' }],
        'global.pause': [{ code: 'KeyG' }],
      }),
    ).toEqual({
      'build.activate': [{ code: 'KeyJ' }],
      'global.pause': [{ code: 'KeyG' }],
    });
    // Without moving the build action away, G is still a live default.
    expect(sanitizeOverrides({ 'global.pause': [{ code: 'KeyG' }] })).toEqual({});
  });

  it('allows the sequential rebind the settings panel accepts', () => {
    // Camera toggle Tab->P, then pause Space->Tab: both are legal one at a time.
    const first = { 'global.camera_toggle': [{ code: 'KeyP' }] };
    expect(findBindingConflict('global.pause', [{ code: 'Tab' }], first)).toBeNull();
    expect(sanitizeOverrides({ ...first, 'global.pause': [{ code: 'Tab' }] })).toEqual({
      'global.camera_toggle': [{ code: 'KeyP' }],
      'global.pause': [{ code: 'Tab' }],
    });
  });

  it('returns the empty layer for non-object payloads', () => {
    expect(sanitizeOverrides(null)).toEqual({});
    expect(sanitizeOverrides([1, 2])).toEqual({});
  });
});

describe('shift fallback', () => {
  it('prefers an explicit Shift+X binding over the bare X binding', () => {
    const resolved = resolveKeybindings({ 'global.reset_north': [{ code: 'KeyM', shift: true }] });
    expect(intentForKey(keyEvent('KeyM', { shiftKey: true }), 'command', resolved)).toEqual({
      kind: 'camera.reset_orientation',
    });
    // Shift-only override does not make the bare key fire.
    expect(intentForKey(keyEvent('KeyM'), 'command', resolved)).toBeNull();
  });

  it('falls back to the bare binding when Shift+X is unbound', () => {
    const resolved = resolveKeybindings();
    // Legacy behaviour: Shift+Space still pauses, Shift+1 still selects squad 1.
    expect(intentForKey(keyEvent('Space', { shiftKey: true }), 'command', resolved)).toEqual({
      kind: 'runtime.toggle_pause',
    });
    expect(intentForKey(keyEvent('Digit1', { shiftKey: true }), 'command', resolved)).toEqual({
      kind: 'squad.digit',
      digit: 1,
      ctrl: false,
    });
  });

  it('treats X and Shift+X as distinct chords for conflict detection', () => {
    // Tab is the camera toggle; Shift+Tab is a free binding.
    expect(
      findBindingConflict('global.pause', [{ code: 'Tab', shift: true }], DEFAULT_OVERRIDES),
    ).toBeNull();
    // The shift-stripped fallback still means the bare binding wins keyspace,
    // so a real duplicate of Tab itself is rejected.
    expect(findBindingConflict('global.pause', [{ code: 'Tab' }], DEFAULT_OVERRIDES)).toEqual({
      actionId: 'global.camera_toggle',
      chord: { code: 'Tab' },
    });
  });
});

describe('reserved chords', () => {
  it('flags browser-reserved combos but keeps game keys bindable', () => {
    expect(isReservedChord({ code: 'F5' })).toBe(true);
    expect(isReservedChord({ code: 'F11' })).toBe(true);
    expect(isReservedChord({ code: 'KeyW', ctrl: true })).toBe(true);
    expect(isReservedChord({ code: 'KeyR', ctrl: true })).toBe(true);
    expect(isReservedChord({ code: 'KeyR', ctrl: true, shift: true })).toBe(true);
    expect(isReservedChord({ code: 'KeyR' })).toBe(false);
    expect(isReservedChord({ code: 'F1' })).toBe(false);
    expect(isReservedChord({ code: 'KeyM', shift: true })).toBe(false);
  });
});
