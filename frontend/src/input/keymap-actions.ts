// Declarative keybinding action catalog shared by `keymap.ts` resolution,
// formatting, and help/settings UI derivation (ADR 0048/0070).
import type { Intent, PrimaryMode } from './intents';

export type KeyLayer = 'global' | PrimaryMode;
export type KeyInputKind = 'intent' | 'held';
export type HeldCameraAction =
  'pan_up' | 'pan_down' | 'pan_left' | 'pan_right' | 'rotate_ccw' | 'rotate_cw';

// Physical key + normalized modifiers. Meta is folded into `ctrl` so Cmd works
// identically to Ctrl on macOS.
export interface KeyChord {
  readonly code: string;
  readonly ctrl?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
}

export interface KeybindingAction {
  readonly id: string;
  readonly layer: KeyLayer;
  readonly category: 'global' | 'camera' | PrimaryMode;
  readonly inputKind: KeyInputKind;
  readonly descKey: string;
  readonly chords: readonly KeyChord[];
  readonly intent?: Intent;
  readonly heldAction?: HeldCameraAction;
  readonly bindable?: boolean;
  readonly hiddenInSettings?: boolean;
}

export const MAX_CHORDS_PER_ACTION = 3;

export const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

function chord(code: string, mods: Omit<KeyChord, 'code'> = {}): KeyChord {
  return { code, ...mods };
}

const GLOBAL_ACTIONS: readonly KeybindingAction[] = [
  {
    id: 'global.pause',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.pause',
    chords: [chord('Space')],
    intent: { kind: 'runtime.toggle_pause' },
  },
  {
    id: 'global.pause_undo',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.pause_undo',
    chords: [chord('KeyZ', { ctrl: true })],
    intent: { kind: 'pause.undo' },
  },
  {
    id: 'global.speed_down',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'keybindings.action.speed_down',
    chords: [chord('Minus')],
    intent: { kind: 'runtime.speed_step', delta: -1 },
  },
  {
    id: 'global.speed_up',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'keybindings.action.speed_up',
    chords: [chord('Equal')],
    intent: { kind: 'runtime.speed_step', delta: 1 },
  },
  {
    id: 'global.camera_toggle',
    layer: 'global',
    category: 'camera',
    inputKind: 'intent',
    descKey: 'help.key.camera',
    chords: [chord('Tab')],
    intent: { kind: 'camera.toggle_mode' },
  },
  {
    id: 'global.reset_north',
    layer: 'global',
    category: 'camera',
    inputKind: 'intent',
    descKey: 'help.key.reset_north',
    chords: [chord('KeyN'), chord('Home')],
    intent: { kind: 'camera.reset_orientation' },
  },
  {
    id: 'global.mode_command',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'keybindings.action.mode_command',
    chords: [chord('F1')],
    intent: { kind: 'mode.select', mode: 'command' },
  },
  {
    id: 'global.mode_build',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'keybindings.action.mode_build',
    chords: [chord('F2')],
    intent: { kind: 'mode.select', mode: 'build' },
  },
  {
    id: 'global.mode_logistics',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'keybindings.action.mode_logistics',
    chords: [chord('F3')],
    intent: { kind: 'mode.select', mode: 'logistics' },
  },
  {
    id: 'global.logistics_overlay',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.logistics_overlay',
    chords: [chord('KeyL')],
    intent: { kind: 'overlay.toggle_logistics' },
  },
  {
    id: 'global.debug_panel',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.debug',
    chords: [chord('Backquote')],
    intent: { kind: 'dev.toggle_panel' },
  },
  {
    id: 'global.escape',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.escape',
    chords: [chord('Escape')],
    intent: { kind: 'escape' },
    bindable: false,
  },
  {
    id: 'global.keymap_help',
    layer: 'global',
    category: 'global',
    inputKind: 'intent',
    descKey: 'help.key.help',
    chords: [chord('KeyK')],
    intent: { kind: 'ui.toggle_keymap_help' },
  },
];

const CAMERA_HELD_ACTIONS: readonly KeybindingAction[] = [
  {
    id: 'camera.pan_up',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.pan_up',
    chords: [chord('KeyW'), chord('ArrowUp')],
    heldAction: 'pan_up',
  },
  {
    id: 'camera.pan_down',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.pan_down',
    chords: [chord('KeyS'), chord('ArrowDown')],
    heldAction: 'pan_down',
  },
  {
    id: 'camera.pan_left',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.pan_left',
    chords: [chord('KeyA'), chord('ArrowLeft')],
    heldAction: 'pan_left',
  },
  {
    id: 'camera.pan_right',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.pan_right',
    chords: [chord('KeyD'), chord('ArrowRight')],
    heldAction: 'pan_right',
  },
  {
    id: 'camera.rotate_ccw',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.rotate_ccw',
    chords: [chord('KeyQ')],
    heldAction: 'rotate_ccw',
  },
  {
    id: 'camera.rotate_cw',
    layer: 'global',
    category: 'camera',
    inputKind: 'held',
    descKey: 'keybindings.action.rotate_cw',
    chords: [chord('KeyE')],
    heldAction: 'rotate_cw',
  },
];

export const COMMAND_ACTIONS: readonly KeybindingAction[] = DIGITS.flatMap((digit) => [
  {
    id: `command.squad_select.${digit}`,
    layer: 'command' as const,
    category: 'command' as const,
    inputKind: 'intent' as const,
    descKey: 'help.key.squad_select',
    chords: [chord(`Digit${digit}`)],
    intent: { kind: 'squad.digit', digit, ctrl: false },
  },
  {
    id: `command.squad_create.${digit}`,
    layer: 'command' as const,
    category: 'command' as const,
    inputKind: 'intent' as const,
    descKey: 'help.key.squad_create',
    chords: [chord(`Digit${digit}`, { ctrl: true })],
    intent: { kind: 'squad.digit', digit, ctrl: true },
  },
]);

export const BUILD_ACTIONS: readonly KeybindingAction[] = [
  ...DIGITS.map((slot): KeybindingAction => ({
    id: `build.category.${slot}`,
    layer: 'build',
    category: 'build',
    inputKind: 'intent',
    descKey: 'help.key.build_category',
    chords: [chord(`Digit${slot}`)],
    intent: { kind: 'build.category_digit', slot },
    // Hidden in Settings' flat row list to avoid 9 ungrouped digit rows,
    // but live in build mode and a full participant in conflict/rebind checks.
    hiddenInSettings: true,
  })),
  {
    id: 'build.activate',
    layer: 'build',
    category: 'build',
    inputKind: 'intent',
    descKey: 'help.key.activate',
    chords: [chord('KeyG')],
    intent: { kind: 'selection.activate' },
  },
  {
    id: 'build.demolish',
    layer: 'build',
    category: 'build',
    inputKind: 'intent',
    descKey: 'help.key.demolish',
    chords: [chord('KeyC'), chord('Delete')],
    intent: { kind: 'demolish.press' },
  },
];

const LOGISTICS_ACTIONS: readonly KeybindingAction[] = [
  {
    id: 'logistics.road_toggle',
    layer: 'logistics',
    category: 'logistics',
    inputKind: 'intent',
    descKey: 'help.key.road_tool',
    chords: [chord('KeyR')],
    intent: { kind: 'road.toggle' },
  },
  {
    id: 'logistics.road_confirm',
    layer: 'logistics',
    category: 'logistics',
    inputKind: 'intent',
    descKey: 'help.key.road_confirm',
    chords: [chord('Enter')],
    intent: { kind: 'road.confirm' },
  },
];

export const KEY_ACTIONS: readonly KeybindingAction[] = [
  ...GLOBAL_ACTIONS,
  ...CAMERA_HELD_ACTIONS,
  ...COMMAND_ACTIONS,
  ...BUILD_ACTIONS,
  ...LOGISTICS_ACTIONS,
];

const ACTIONS_BY_ID = new Map(KEY_ACTIONS.map((action) => [action.id, action]));

export function actionById(id: string): KeybindingAction | undefined {
  return ACTIONS_BY_ID.get(id);
}
