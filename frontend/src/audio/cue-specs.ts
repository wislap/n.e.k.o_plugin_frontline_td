// Static mixing, bus routing, cooldown, priority, and variation specifications
// for all 51 procedural sound cues across UI, Orbital Hub, orders, and combat.
import type { AudioCueId, AudioPriority } from './types';

// Mixing, priority, cooldown, and variation metadata for a single procedural cue.
export interface CueSpec {
  readonly bus: 'ui' | 'sfx';
  readonly priority: AudioPriority;
  readonly cooldownMs: number;
  readonly durationMs: number;
  readonly baseGain: number;
  readonly variations: number;
  readonly pitchJitter: boolean;
}

function spec(
  bus: 'ui' | 'sfx',
  priority: AudioPriority,
  cooldownMs: number,
  durationMs: number,
  baseGain: number,
  variations: number,
  pitchJitter: boolean,
): CueSpec {
  return { bus, priority, cooldownMs, durationMs, baseGain, variations, pitchJitter };
}

// Static cue mixing table covering all UI, Hub, tactical command, stage, combat, alert, and match cues.
export const CUE_SPECS: Readonly<Record<AudioCueId, CueSpec>> = {
  // Core FUI tactile controls
  'ui.tick': spec('ui', 'low', 28, 24, 0.17, 3, true),
  'ui.tab': spec('ui', 'medium', 32, 46, 0.25, 3, true),
  'ui.click': spec('ui', 'medium', 32, 54, 0.3, 4, true),
  'ui.toggle_on': spec('ui', 'medium', 40, 76, 0.32, 2, false),
  'ui.toggle_off': spec('ui', 'medium', 40, 72, 0.28, 2, false),
  'ui.select': spec('ui', 'medium', 45, 68, 0.3, 3, true),
  'ui.open': spec('ui', 'high', 70, 135, 0.35, 1, false),
  'ui.close': spec('ui', 'high', 60, 105, 0.3, 1, false),
  'ui.pause': spec('ui', 'high', 70, 145, 0.38, 1, false),
  'ui.resume': spec('ui', 'high', 70, 135, 0.38, 1, false),
  'ui.mode_switch': spec('ui', 'high', 50, 115, 0.38, 2, false),
  'ui.draft_place': spec('ui', 'medium', 38, 92, 0.34, 3, true),
  'ui.undo': spec('ui', 'high', 55, 120, 0.36, 1, false),
  'ui.confirm': spec('ui', 'high', 80, 210, 0.44, 1, false),
  'ui.reject': spec('ui', 'high', 130, 175, 0.42, 1, false),

  // Orbital Hub, War Table & Meta progression
  'hub.proximity': spec('ui', 'low', 450, 130, 0.24, 1, false),
  'hub.holo_focus': spec('ui', 'medium', 75, 165, 0.34, 2, false),
  'hub.unlock': spec('ui', 'high', 120, 360, 0.48, 1, false),

  // Tactical orders, squads, blueprints & demolition ('ui' bus so active during Tactical Pause)
  'order.move': spec('ui', 'medium', 45, 95, 0.34, 3, true),
  'order.guard': spec('ui', 'medium', 50, 115, 0.36, 2, true),
  'squad.form': spec('ui', 'high', 70, 145, 0.38, 1, false),
  'build.blueprint': spec('ui', 'medium', 35, 82, 0.31, 3, true),
  'build.demolish_arm': spec('ui', 'high', 80, 160, 0.4, 1, false),
  'build.demolish': spec('ui', 'high', 65, 155, 0.4, 2, false),

  // Stage transitions
  'stage.title_enter': spec('sfx', 'high', 400, 560, 0.62, 1, false),
  'stage.deploy_dive': spec('sfx', 'high', 400, 700, 0.68, 1, false),
  'stage.exit_rise': spec('sfx', 'high', 400, 620, 0.64, 1, false),

  // Weapons & impacts
  'weapon.kinetic.fire': spec('sfx', 'low', 45, 130, 0.42, 3, true),
  'weapon.heavy.fire': spec('sfx', 'medium', 70, 240, 0.6, 3, true),
  'weapon.drone.fire': spec('sfx', 'low', 50, 120, 0.38, 3, true),
  'weapon.bio.fire': spec('sfx', 'low', 60, 170, 0.42, 3, true),
  'weapon.cryo.fire': spec('sfx', 'low', 90, 220, 0.4, 2, true),
  'weapon.missile.fire': spec('sfx', 'medium', 75, 280, 0.56, 2, true),
  'weapon.mortar.fire': spec('sfx', 'medium', 90, 320, 0.65, 2, true),
  'impact.kinetic': spec('sfx', 'low', 55, 140, 0.44, 3, true),
  'impact.explosive': spec('sfx', 'medium', 75, 420, 0.72, 3, true),

  // Destructions, completions & fabrication
  'entity.unit_destroy': spec('sfx', 'low', 65, 220, 0.48, 3, true),
  'entity.heavy_destroy': spec('sfx', 'medium', 85, 380, 0.68, 2, true),
  'entity.structure_collapse': spec('sfx', 'medium', 90, 460, 0.74, 2, true),
  'structure.complete': spec('sfx', 'medium', 120, 280, 0.64, 1, false),
  'road.complete': spec('sfx', 'medium', 140, 220, 0.54, 1, false),
  'capture.complete': spec('sfx', 'high', 250, 520, 0.78, 1, false),
  'unit.produced': spec('sfx', 'medium', 140, 240, 0.56, 2, true),

  // Alerts & match outcomes
  'alert.wave_launch': spec('sfx', 'high', 1200, 560, 0.76, 1, false),
  'alert.squad_sortie': spec('sfx', 'high', 600, 360, 0.64, 1, false),
  'alert.power_out': spec('sfx', 'high', 5000, 480, 0.74, 1, false),
  'alert.under_attack': spec('sfx', 'high', 6500, 440, 0.72, 1, false),
  'alert.core_eliminated': spec('sfx', 'high', 800, 640, 0.78, 1, false),
  'match.victory': spec('sfx', 'high', 1000, 900, 0.82, 1, false),
  'match.defeat': spec('sfx', 'high', 1000, 900, 0.82, 1, false),
  'match.draw': spec('sfx', 'high', 1000, 720, 0.76, 1, false),
};
