// Audio engine contracts (ADR 0085): three-bus topology (ui, sfx, loop),
// cue/loop identifiers, listener pose, preferences, and backend port.

// Voice quota priority tier for concurrent one-shot throttling.
export type AudioPriority = 'low' | 'medium' | 'high';

// Canonical procedural one-shot sound cue identifiers across UI, Hub, tactical orders, combat, alerts, and match flow.
export type AudioCueId =
  | 'ui.tick'
  | 'ui.tab'
  | 'ui.click'
  | 'ui.toggle_on'
  | 'ui.toggle_off'
  | 'ui.select'
  | 'ui.open'
  | 'ui.close'
  | 'ui.pause'
  | 'ui.resume'
  | 'ui.mode_switch'
  | 'ui.draft_place'
  | 'ui.undo'
  | 'ui.confirm'
  | 'ui.reject'
  | 'hub.proximity'
  | 'hub.holo_focus'
  | 'hub.unlock'
  | 'order.move'
  | 'order.guard'
  | 'squad.form'
  | 'build.blueprint'
  | 'build.demolish_arm'
  | 'build.demolish'
  | 'stage.title_enter'
  | 'stage.deploy_dive'
  | 'stage.exit_rise'
  | 'weapon.kinetic.fire'
  | 'weapon.heavy.fire'
  | 'weapon.drone.fire'
  | 'weapon.bio.fire'
  | 'weapon.cryo.fire'
  | 'weapon.missile.fire'
  | 'weapon.mortar.fire'
  | 'impact.kinetic'
  | 'impact.explosive'
  | 'entity.unit_destroy'
  | 'entity.heavy_destroy'
  | 'entity.structure_collapse'
  | 'structure.complete'
  | 'road.complete'
  | 'capture.complete'
  | 'unit.produced'
  | 'alert.wave_launch'
  | 'alert.squad_sortie'
  | 'alert.power_out'
  | 'alert.under_attack'
  | 'alert.core_eliminated'
  | 'match.victory'
  | 'match.defeat'
  | 'match.draw';

// Continuous spatialized loop sound identifiers.
export type AudioLoopId = 'loop.capture_contested';

// Persisted user audio mute and per-bus volume preferences.
export interface AudioPreferences {
  readonly muted: boolean;
  readonly masterVolume: number;
  readonly sfxVolume: number;
  readonly uiVolume: number;
}

// Default muted until the user opts in via Settings -> Audio.
export const DEFAULT_AUDIO_PREFERENCES: AudioPreferences = {
  muted: true,
  masterVolume: 0.6,
  sfxVolume: 0.85,
  uiVolume: 0.8,
};

// Camera-aligned 2D listener pose used for stereo panning and distance culling.
export interface AudioListenerPose {
  readonly centerX: number;
  readonly centerY: number;
  readonly yawRad: number;
  readonly groundSpan: number;
}

// Target linear gain levels for the master, UI, SFX, and continuous loop buses.
export interface AudioBusGains {
  readonly master: number;
  readonly ui: number;
  readonly sfx: number;
  readonly loop: number;
}

// Spatialized one-shot playback request dispatched from AudioDirector to AudioBackend.
export interface OneShotRequest {
  readonly cue: AudioCueId;
  readonly bus: 'ui' | 'sfx';
  readonly gain: number;
  readonly pan: number;
  readonly playbackRate: number;
  readonly variation: number;
}

// Continuous loop gain and stereo pan update dispatched from AudioDirector to AudioBackend.
export interface LoopUpdateRequest {
  readonly loop: AudioLoopId;
  readonly gain: number;
  readonly pan: number;
}

// Low-level audio playback port implemented by WebAudioBackend and NoopAudioBackend.
export interface AudioBackend {
  ensureReady(): Promise<boolean> | boolean;
  setSuspended(suspended: boolean): void;
  setBusGains(gains: AudioBusGains): void;
  playOneShot(req: OneShotRequest): void;
  setLoop(req: LoopUpdateRequest): void;
  dispose(): void;
}
