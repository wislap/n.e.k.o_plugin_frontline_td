// Studio-grade procedural recipes for FUI controls, Orbital Hub, War Table,
// tactical orders/blueprints/demolition, and stage transitions.
import {
  addContactTransient,
  addFmModalLayer,
  addNoiseLayer,
  addToneLayer,
  type AudioNodeLike,
  type OfflineContextLike,
} from './synth-offline';
import type { AudioCueId } from './types';

// Procedural offline builder callback for a single cue variation.
export type CueBuilder = (
  ctx: OfflineContextLike,
  out: AudioNodeLike,
  variation: number,
  seed: number,
) => void;

// Subset of AudioCueId owned by the FUI, Hub, tactical command, and stage transition bank.
export type UiDomainCueId = Extract<
  AudioCueId,
  | `ui.${string}`
  | `hub.${string}`
  | `order.${string}`
  | `squad.${string}`
  | `build.${string}`
  | `stage.${string}`
>;

interface ModalVoiceExtras {
  readonly carrierType?: 'sine' | 'triangle';
  readonly pitchSnapRatio?: number;
  readonly filterQ?: number;
  readonly drive?: number;
  readonly kneeRatio?: number;
  readonly attackSec?: number;
  readonly decay1Sec?: number;
  readonly start?: number;
  readonly pan?: number;
}

const UI_DETUNE_3 = [1.0, 0.988, 1.012] as const;
const UI_DETUNE_4 = [1.0, 0.992, 1.008, 0.996] as const;

// Cues pre-rendered in 2-channel binaural stereo for spacious headphone imaging.
export const STEREO_CUES: ReadonlySet<AudioCueId> = new Set<AudioCueId>([
  'ui.open',
  'ui.close',
  'ui.pause',
  'ui.resume',
  'ui.mode_switch',
  'ui.undo',
  'ui.confirm',
  'hub.proximity',
  'hub.holo_focus',
  'hub.unlock',
  'squad.form',
  'build.demolish_arm',
  'build.demolish',
  'stage.title_enter',
]);

function tap(
  ctx: OfflineContextLike,
  out: AudioNodeLike,
  seed: number,
  durationMs: number,
  centerHz: number,
  q: number,
  lowpassHz: number,
  gain: number,
  start = 0,
  pan?: number,
): void {
  addContactTransient(ctx, out, {
    seed,
    start,
    duration: durationMs / 1000,
    centerHz,
    q,
    lowpassHz,
    gain,
    ...(pan !== undefined ? { pan } : {}),
  });
}

function thud(
  ctx: OfflineContextLike,
  out: AudioNodeLike,
  type: 'sine' | 'triangle',
  f0: number,
  f1: number,
  duration: number,
  gain: number,
  attack = 0.0009,
): void {
  addToneLayer(ctx, out, { type, f0, f1, duration, gain, attack });
}

function modal(
  ctx: OfflineContextLike,
  out: AudioNodeLike,
  fCarrier: number,
  modRatio: number,
  modIndexHz: number,
  modDecaySec: number,
  cutoff0: number,
  cutoff1: number,
  duration: number,
  gain: number,
  extra?: ModalVoiceExtras,
): void {
  addFmModalLayer(ctx, out, {
    fCarrier,
    modRatio,
    modIndexHz,
    modDecaySec,
    cutoff0,
    cutoff1,
    duration,
    gain,
    ...extra,
  });
}

function glassBell(
  ctx: OfflineContextLike,
  out: AudioNodeLike,
  fCarrier: number,
  modIndexHz: number,
  modDecaySec: number,
  cutoff0: number,
  cutoff1: number,
  duration: number,
  gain: number,
  start = 0,
  pan = 0,
  attackSec = 0.0018,
  decay1Sec = 0.022,
  kneeRatio = 0.42,
): void {
  addFmModalLayer(ctx, out, {
    fCarrier,
    modRatio: 2.0,
    modIndexHz,
    modDecaySec,
    cutoff0,
    cutoff1,
    duration,
    gain,
    start,
    pan,
    attackSec,
    decay1Sec,
    kneeRatio,
  });
}

// Offline synthesis builders for all FUI, Hub, tactical order, blueprint, and stage cues.
export const UI_DOMAIN_BUILDERS: Readonly<Record<UiDomainCueId, CueBuilder>> = {
  'ui.tick': (ctx, out, v, seed) => {
    const p = UI_DETUNE_3[v] ?? 1.0;
    tap(ctx, out, seed, 1.4, 1950 * p, 3.8, 3250, 0.42);
    thud(ctx, out, 'sine', 420 * p, 320 * p, 0.011, 0.32, 0.0008);
  },
  'ui.tab': (ctx, out, v, seed) => {
    const p = UI_DETUNE_3[v] ?? 1.0;
    const c0 = ([2200, 2060, 2340] as const)[v] ?? 2200;
    tap(ctx, out, seed, 1.8, 2150 * p, 3.3, 3350, 0.28);
    modal(ctx, out, 587.33 * p, 2.0, 165, 0.014, c0, 800, 0.042, 0.46, {
      pitchSnapRatio: 1.028,
      attackSec: 0.0012,
      decay1Sec: 0.011,
      kneeRatio: 0.34,
    });
  },
  'ui.click': (ctx, out, v, seed) => {
    const p = UI_DETUNE_4[v] ?? 1.0;
    const fCer = (([783.99, 880.0, 830.61, 783.99] as const)[v] ?? 783.99) * p;
    const c0 = ([2420, 2280, 2520, 2360] as const)[v] ?? 2420;
    tap(ctx, out, seed, 1.6, 2400 * p, 3.7, 3500, 0.38);
    thud(ctx, out, 'triangle', 240 * p, 165 * p, 0.014, 0.35);
    modal(ctx, out, fCer, 2.756, 195, 0.009, c0, 750, 0.039, 0.38, {
      pitchSnapRatio: 1.032,
      attackSec: 0.0011,
      decay1Sec: 0.01,
      kneeRatio: 0.28,
      start: 0.001,
    });
  },
  'ui.toggle_on': (ctx, out, v, seed) => {
    const ms = v === 1 ? 1.08 : 1.0;
    tap(ctx, out, seed, 1.5, 2300, 3.5, 3450, 0.26);
    modal(ctx, out, 440.0, 2.0, 155 * ms, 0.01, 1950, 880, 0.03, 0.38, { pitchSnapRatio: 1.03 });
    modal(ctx, out, 659.25, 2.0, 225 * ms, 0.016, 2800, 1080, 0.058, 0.48, {
      pitchSnapRatio: 1.025,
      start: 0.014,
    });
  },
  'ui.toggle_off': (ctx, out, v, seed) => {
    const cs = v === 1 ? 0.93 : 1.0;
    tap(ctx, out, seed, 1.4, 1650, 3.0, 2850, 0.22);
    modal(ctx, out, 587.33, 2.0, 120, 0.009, 1750 * cs, 680, 0.028, 0.36);
    modal(ctx, out, 392.0, 1.5, 95, 0.011, 1600 * cs, 480, 0.054, 0.44, {
      carrierType: 'triangle',
      pitchSnapRatio: 1.02,
      start: 0.014,
    });
    modal(ctx, out, 150.0, 1.0, 0, 0.01, 420, 210, 0.044, 0.24, { start: 0.014 });
  },
  'ui.select': (ctx, out, v, seed) => {
    const p = [1.0, 0.996, 1.004][v] ?? 1.0;
    const ms = [1.0, 0.92, 1.08][v] ?? 1.0;
    tap(ctx, out, seed, 1.5, 2500, 3.8, 3600, 0.25);
    modal(ctx, out, 523.25 * p, 2.0, 175 * ms, 0.014, 2450, 840, 0.06, 0.44, {
      pitchSnapRatio: 1.025,
    });
    modal(ctx, out, 1046.5 * p, 3.0, 135 * ms, 0.01, 3150, 980, 0.055, 0.22, { start: 0.004 });
  },
  'ui.open': (ctx, out, _v, seed) => {
    tap(ctx, out, seed, 1.8, 1850, 2.8, 3100, 0.2);
    glassBell(ctx, out, 180.0, 45, 0.024, 620, 280, 0.115, 0.26, 0, 0, 0.006, 0.028, 0.52);
    glassBell(ctx, out, 440.0, 185, 0.02, 2300, 840, 0.112, 0.36, 0.004, -0.16, 0.0025);
    glassBell(ctx, out, 659.25, 215, 0.022, 2950, 980, 0.104, 0.4, 0.026, 0.16, 0.003);
  },
  'ui.close': (ctx, out, _v, seed) => {
    tap(ctx, out, seed, 1.5, 1700, 3.0, 2900, 0.18);
    glassBell(ctx, out, 587.33, 145, 0.012, 1900, 660, 0.056, 0.36, 0, 0.15, 0.0018, 0.014);
    modal(ctx, out, 440.0, 2.0, 115, 0.014, 1800, 420, 0.08, 0.42, {
      carrierType: 'triangle',
      attackSec: 0.002,
      start: 0.02,
      pan: -0.15,
    });
  },
  'ui.pause': (ctx, out, _v, seed) => {
    tap(ctx, out, seed, 1.8, 2150, 3.6, 3300, 0.24);
    modal(ctx, out, 293.66, 2.0, 130, 0.014, 1450, 420, 0.055, 0.34, {
      carrierType: 'triangle',
      pitchSnapRatio: 1.04,
      pan: -0.15,
    });
    modal(ctx, out, 220.0, 1.5, 95, 0.018, 1100, 310, 0.122, 0.42, {
      pitchSnapRatio: 1.05,
      kneeRatio: 0.44,
      start: 0.018,
    });
    modal(ctx, out, 880.0, 3.0, 235, 0.012, 2550, 400, 0.115, 0.25, {
      kneeRatio: 0.26,
      start: 0.004,
      pan: 0.16,
    });
  },
  'ui.resume': (ctx, out, _v, seed) => {
    tap(ctx, out, seed, 1.6, 2500, 3.8, 3600, 0.25);
    modal(ctx, out, 220.0, 2.0, 115, 0.012, 1350, 540, 0.052, 0.34, { pitchSnapRatio: 1.04 });
    glassBell(ctx, out, 440.0, 190, 0.014, 2350, 920, 0.068, 0.36, 0.012, -0.16, 0.0014, 0.014);
    glassBell(ctx, out, 659.25, 240, 0.018, 3100, 1140, 0.098, 0.42, 0.032, 0.16, 0.0014, 0.014);
  },
  'ui.mode_switch': (ctx, out, v, seed) => {
    const panDir = v === 1 ? -1 : 1;
    tap(ctx, out, seed, 2.2, 2350, 4.2, 3550, 0.32);
    thud(ctx, out, 'triangle', 255, 175, 0.014, 0.26);
    modal(ctx, out, 493.88, 2.756, 230, 0.013, 2500, 820, 0.058, 0.38, {
      pitchSnapRatio: 1.035,
      start: 0.002,
      pan: -0.17 * panDir,
    });
    modal(ctx, out, 739.99, 2.0, 255, 0.016, 3100, 1040, 0.086, 0.42, {
      pitchSnapRatio: 1.03,
      start: 0.024,
      pan: 0.17 * panDir,
    });
  },
  'ui.draft_place': (ctx, out, v, seed) => {
    const p = UI_DETUNE_3[v] ?? 1.0;
    tap(ctx, out, seed, 1.7, 2100 * p, 3.6, 3400, 0.28);
    thud(ctx, out, 'sine', 215 * p, 170 * p, 0.016, 0.38, 0.001);
    modal(ctx, out, 659.25 * p, 3.0, 235, 0.015, 2900, 920, 0.068, 0.42, {
      pitchSnapRatio: 1.03,
      kneeRatio: 0.34,
      start: 0.003,
    });
  },
  'ui.undo': (ctx, out, _v, seed) => {
    tap(ctx, out, seed, 1.4, 2050, 3.4, 3200, 0.22);
    modal(ctx, out, 659.25, 2.0, 165, 0.011, 2200, 740, 0.054, 0.38, { pan: 0.16 });
    modal(ctx, out, 493.88, 2.0, 135, 0.014, 1850, 520, 0.091, 0.44, {
      carrierType: 'triangle',
      pitchSnapRatio: 1.02,
      start: 0.024,
      pan: -0.16,
    });
  },
  'ui.confirm': (ctx, out, _v, seed) => {
    tap(ctx, out, seed, 1.6, 2450, 3.2, 3500, 0.18);
    glassBell(ctx, out, 440.0, 210, 0.02, 2450, 860, 0.165, 0.34, 0, -0.2);
    glassBell(ctx, out, 554.37, 225, 0.02, 2700, 900, 0.16, 0.32, 0.028, 0.2, 0.0018, 0.022, 0.4);
    glassBell(ctx, out, 880.0, 260, 0.022, 3150, 940, 0.148, 0.36, 0.056, 0, 0.0018, 0.024);
  },
  'ui.reject': (ctx, out, _v, seed) => {
    tap(ctx, out, seed, 1.8, 1200, 3.0, 2400, 0.24);
    modal(ctx, out, 207.65, 2.0, 145, 0.016, 1250, 340, 0.068, 0.44, {
      carrierType: 'triangle',
      pitchSnapRatio: 1.045,
      filterQ: 1.1,
      drive: 1.35,
      attackSec: 0.0014,
      decay1Sec: 0.015,
      kneeRatio: 0.36,
    });
    tap(ctx, out, seed + 17, 1.5, 1050, 2.8, 2150, 0.18, 0.062);
    modal(ctx, out, 185.0, 2.0, 125, 0.018, 1150, 310, 0.108, 0.48, {
      carrierType: 'triangle',
      pitchSnapRatio: 1.04,
      filterQ: 1.1,
      drive: 1.35,
      attackSec: 0.0015,
      decay1Sec: 0.018,
      kneeRatio: 0.38,
      start: 0.062,
    });
  },
  'hub.proximity': (ctx, out) => {
    glassBell(ctx, out, 880.0, 110, 0.028, 2900, 1150, 0.118, 0.34, 0, -0.18, 0.0055, 0.028, 0.46);
    glassBell(ctx, out, 1318.51, 95, 0.024, 3400, 1380, 0.106, 0.26, 0.018, 0.18, 0.006, 0.026);
  },
  'hub.holo_focus': (ctx, out, v, seed) => {
    const panDir = v === 1 ? -1 : 1;
    tap(ctx, out, seed, 1.7, 2450, 3.9, 3550, 0.24);
    modal(ctx, out, 659.25, 1.5, 195, 0.035, 2700, 920, 0.135, 0.34, {
      pitchSnapRatio: 1.025,
      attackSec: 0.003,
      decay1Sec: 0.03,
      kneeRatio: 0.45,
      pan: -0.19 * panDir,
    });
    modal(ctx, out, 880.0, 2.0, 215, 0.032, 3300, 1120, 0.132, 0.36, {
      pitchSnapRatio: 1.02,
      attackSec: 0.003,
      decay1Sec: 0.032,
      kneeRatio: 0.44,
      start: 0.026,
      pan: 0.19 * panDir,
    });
  },
  'hub.unlock': (ctx, out, _v, seed) => {
    tap(ctx, out, seed, 1.6, 2650, 3.6, 3650, 0.2);
    modal(ctx, out, 293.66, 2.0, 85, 0.045, 1450, 480, 0.29, 0.24, {
      carrierType: 'triangle',
      attackSec: 0.004,
      decay1Sec: 0.05,
      kneeRatio: 0.48,
    });
    glassBell(ctx, out, 587.33, 220, 0.028, 2750, 960, 0.25, 0.3, 0, -0.22, 0.0018, 0.032, 0.44);
    glassBell(ctx, out, 880.0, 240, 0.03, 3200, 1120, 0.25, 0.3, 0.052, 0.22, 0.0018, 0.034, 0.44);
    glassBell(ctx, out, 1318.51, 260, 0.035, 3650, 1280, 0.246, 0.32, 0.106, 0, 0.002, 0.042, 0.46);
  },
  'order.move': (ctx, out, v, seed) => {
    const p = UI_DETUNE_3[v] ?? 1.0;
    tap(ctx, out, seed, 1.5, 2450 * p, 3.8, 3550, 0.26);
    modal(ctx, out, 659.25 * p, 2.0, 180, 0.01, 2500, 920, 0.036, 0.38, {
      pitchSnapRatio: 1.03,
      attackSec: 0.0012,
      decay1Sec: 0.01,
      kneeRatio: 0.3,
    });
    modal(ctx, out, 880.0 * p, 2.0, 205, 0.013, 3100, 1080, 0.066, 0.44, {
      pitchSnapRatio: 1.025,
      attackSec: 0.0012,
      decay1Sec: 0.012,
      kneeRatio: 0.32,
      start: 0.024,
    });
  },
  'order.guard': (ctx, out, v, seed) => {
    const p = v === 1 ? 0.992 : 1.0;
    tap(ctx, out, seed, 1.9, 1750, 3.5, 3000, 0.28);
    thud(ctx, out, 'triangle', 210 * p, 155 * p, 0.015, 0.32);
    modal(ctx, out, 293.66 * p, 1.5, 140, 0.014, 1650, 520, 0.068, 0.36, {
      carrierType: 'triangle',
      pitchSnapRatio: 1.04,
    });
    modal(ctx, out, 440.0 * p, 2.0, 185, 0.016, 2200, 740, 0.092, 0.4, { start: 0.018 });
  },
  'squad.form': (ctx, out, _v, seed) => {
    tap(ctx, out, seed, 1.5, 2350, 3.8, 3500, 0.22, 0, -0.2);
    tap(ctx, out, seed + 13, 1.5, 2600, 3.8, 3600, 0.22, 0.01, 0.2);
    glassBell(ctx, out, 587.33, 180, 0.014, 2500, 880, 0.065, 0.36, 0.004, -0.18, 0.0014, 0.014);
    glassBell(ctx, out, 880.0, 220, 0.018, 3200, 1120, 0.112, 0.42, 0.026, 0.18, 0.0014, 0.014);
  },
  'build.blueprint': (ctx, out, v, seed) => {
    const p = UI_DETUNE_3[v] ?? 1.0;
    tap(ctx, out, seed, 1.3, 2700 * p, 4.0, 3650, 0.24);
    modal(ctx, out, 880.0 * p, 3.0, 210, 0.012, 3300, 1120, 0.076, 0.42, {
      pitchSnapRatio: 1.025,
      kneeRatio: 0.3,
    });
    modal(ctx, out, 1318.51 * p, 2.0, 130, 0.009, 3600, 1350, 0.064, 0.2, {
      kneeRatio: 0.25,
      start: 0.004,
    });
  },
  'build.demolish_arm': (ctx, out, _v, seed) => {
    tap(ctx, out, seed, 2.0, 2200, 3.8, 3400, 0.26);
    modal(ctx, out, 349.23, 2.756, 165, 0.016, 2150, 680, 0.062, 0.32, {
      carrierType: 'triangle',
      pan: -0.16,
    });
    modal(ctx, out, 493.88, 2.0, 175, 0.014, 2450, 820, 0.06, 0.26, { pan: 0.16 });
    modal(ctx, out, 349.23, 2.756, 185, 0.018, 2300, 720, 0.086, 0.34, {
      carrierType: 'triangle',
      start: 0.068,
      pan: -0.16,
    });
    modal(ctx, out, 493.88, 2.0, 195, 0.016, 2600, 860, 0.086, 0.28, { start: 0.068, pan: 0.16 });
  },
  'build.demolish': (ctx, out, v, seed) => {
    const p = v === 1 ? 0.985 : 1.0;
    tap(ctx, out, seed, 2.4, 1650 * p, 3.4, 3000, 0.32);
    modal(ctx, out, 392.0 * p, 2.756, 210, 0.014, 1950, 540, 0.056, 0.36, {
      carrierType: 'triangle',
      pitchSnapRatio: 1.04,
      pan: 0.15,
    });
    tap(ctx, out, seed + 23, 3.0, 880 * p, 2.6, 1850, 0.22, 0.018);
    modal(ctx, out, 196.0 * p, 1.5, 145, 0.022, 1250, 280, 0.126, 0.44, {
      carrierType: 'triangle',
      pitchSnapRatio: 1.06,
      drive: 1.3,
      start: 0.022,
      pan: -0.15,
    });
  },
  'stage.title_enter': (ctx, out, _v, seed) => {
    tap(ctx, out, seed, 2.4, 1850, 3.4, 3200, 0.26);
    addNoiseLayer(ctx, out, {
      seed: seed + 7,
      filterType: 'bandpass',
      freq0: 1350,
      freq1: 380,
      q: 2.2,
      attack: 0.018,
      duration: 0.28,
      gain: 0.15,
    });
    modal(ctx, out, 146.83, 2.0, 65, 0.08, 680, 240, 0.48, 0.3, {
      carrierType: 'triangle',
      attackSec: 0.016,
      decay1Sec: 0.09,
      kneeRatio: 0.55,
    });
    glassBell(ctx, out, 293.66, 160, 0.09, 2100, 720, 0.46, 0.28, 0.025, -0.22, 0.022, 0.08, 0.5);
    glassBell(ctx, out, 440.0, 210, 0.11, 2850, 960, 0.44, 0.3, 0.095, 0.22, 0.028, 0.09, 0.52);
  },
  'stage.deploy_dive': (ctx, out, _v, seed) => {
    addToneLayer(ctx, out, { type: 'sine', f0: 190, f1: 52, gain: 0.38, duration: 0.65 });
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'bandpass',
      freq0: 1400,
      freq1: 240,
      q: 1.1,
      gain: 0.3,
      duration: 0.66,
      attack: 0.08,
    });
  },
  'stage.exit_rise': (ctx, out, _v, seed) => {
    addToneLayer(ctx, out, { type: 'sine', f0: 120, f1: 360, gain: 0.26, duration: 0.56 });
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'bandpass',
      freq0: 360,
      freq1: 1800,
      q: 1.3,
      gain: 0.24,
      duration: 0.58,
      attack: 0.06,
    });
  },
};
