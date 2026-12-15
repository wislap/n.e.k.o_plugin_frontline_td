// Procedural battlefield synthesis recipes: weapons, impacts, destructions,
// structure/road/capture completions, unit fabrication, tactical alerts, match outcomes, and loops.
import type { CueBuilder, UiDomainCueId } from './recipes-ui';
import {
  addContactTransient,
  addFmModalLayer,
  addNoiseLayer,
  addToneLayer,
  type AudioNodeLike,
  type OfflineContextLike,
} from './synth-offline';
import type { AudioCueId } from './types';

// Subset of AudioCueId owned by the battlefield combat, alert, and match outcome bank.
export type SfxDomainCueId = Exclude<AudioCueId, UiDomainCueId>;

function sfxPitchScale(variation: number): number {
  if (variation === 1) return 0.96;
  if (variation === 2) return 1.045;
  return 1.0;
}

function tone(
  ctx: OfflineContextLike,
  out: AudioNodeLike,
  type: OscillatorType,
  f0: number,
  f1: number,
  duration: number,
  gain: number,
  start = 0,
): void {
  addToneLayer(ctx, out, { type, f0, f1, duration, gain, start });
}

// Offline synthesis builders for all battlefield combat, fabrication, alert, and match cues.
export const SFX_DOMAIN_BUILDERS: Readonly<Record<SfxDomainCueId, CueBuilder>> = {
  'weapon.kinetic.fire': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'triangle', 360 * p, 95 * p, 0.08, 0.34);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'bandpass',
      freq0: 2200 * p,
      freq1: 680 * p,
      q: 1.4,
      gain: 0.38,
      duration: 0.11,
      drive: 2.2,
    });
  },
  'weapon.heavy.fire': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'sawtooth', 210 * p, 52 * p, 0.18, 0.32);
    tone(ctx, out, 'sine', 135 * p, 42 * p, 0.21, 0.36);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'lowpass',
      freq0: 1600,
      freq1: 280,
      gain: 0.34,
      duration: 0.22,
      drive: 3.4,
    });
  },
  'weapon.drone.fire': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'sine', 1320 * p, 480 * p, 0.09, 0.28);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'highpass',
      freq0: 2800,
      freq1: 1400,
      gain: 0.22,
      duration: 0.07,
    });
  },
  'weapon.bio.fire': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'sine', 520 * p, 190 * p, 0.13, 0.26);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'bandpass',
      freq0: 1900 * p,
      freq1: 560 * p,
      q: 4.5,
      gain: 0.36,
      duration: 0.15,
    });
  },
  'weapon.cryo.fire': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'sine', 1760 * p, 1180 * p, 0.19, 0.24);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'bandpass',
      freq0: 4200,
      freq1: 2400,
      q: 2.8,
      gain: 0.28,
      duration: 0.2,
    });
  },
  'weapon.missile.fire': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'triangle', 440 * p, 720 * p, 0.15, 0.24);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'bandpass',
      freq0: 1200,
      freq1: 2800,
      q: 1.8,
      gain: 0.42,
      duration: 0.26,
      attack: 0.025,
    });
  },
  'weapon.mortar.fire': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'sine', 155 * p, 42 * p, 0.26, 0.45);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'lowpass',
      freq0: 1100,
      freq1: 220,
      gain: 0.4,
      duration: 0.3,
      drive: 3.6,
    });
  },
  'impact.kinetic': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'triangle', 280 * p, 75 * p, 0.085, 0.28);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'bandpass',
      freq0: 1900,
      freq1: 520,
      q: 1.6,
      gain: 0.34,
      duration: 0.12,
    });
  },
  'impact.explosive': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'sine', 130 * p, 32 * p, 0.36, 0.46);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'lowpass',
      freq0: 1450,
      freq1: 180,
      gain: 0.42,
      duration: 0.4,
      drive: 4.0,
    });
  },
  'entity.unit_destroy': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'sawtooth', 320 * p, 68 * p, 0.18, 0.28);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'bandpass',
      freq0: 1800,
      freq1: 320,
      q: 1.5,
      gain: 0.36,
      duration: 0.2,
      drive: 2.4,
    });
  },
  'entity.heavy_destroy': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'sine', 165 * p, 38 * p, 0.32, 0.38);
    tone(ctx, out, 'sawtooth', 240 * p, 54 * p, 0.26, 0.2);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'lowpass',
      freq0: 1700,
      freq1: 210,
      gain: 0.36,
      duration: 0.36,
      drive: 3.5,
    });
  },
  'entity.structure_collapse': (ctx, out, v, seed) => {
    const p = sfxPitchScale(v);
    tone(ctx, out, 'sine', 120 * p, 30 * p, 0.4, 0.42);
    tone(ctx, out, 'triangle', 220 * p, 55 * p, 0.32, 0.2, 0.04);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'lowpass',
      freq0: 1400,
      freq1: 160,
      gain: 0.4,
      duration: 0.44,
      drive: 3.8,
    });
  },
  'structure.complete': (ctx, out, _v, seed) => {
    tone(ctx, out, 'triangle', 440, 440, 0.11, 0.26);
    tone(ctx, out, 'sine', 660, 880, 0.18, 0.32, 0.06);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'highpass',
      freq0: 2200,
      freq1: 1400,
      gain: 0.14,
      duration: 0.06,
    });
  },
  'road.complete': (ctx, out, _v, seed) => {
    tone(ctx, out, 'triangle', 520, 780, 0.08, 0.24);
    addNoiseLayer(ctx, out, {
      seed,
      filterType: 'bandpass',
      freq0: 1600,
      freq1: 900,
      q: 1.8,
      gain: 0.22,
      duration: 0.14,
    });
  },
  'capture.complete': (ctx, out) => {
    tone(ctx, out, 'sine', 523.25, 523.25, 0.16, 0.24);
    tone(ctx, out, 'sine', 659.25, 659.25, 0.2, 0.26, 0.09);
    tone(ctx, out, 'sine', 783.99, 1046.5, 0.32, 0.3, 0.18);
  },
  'unit.produced': (ctx, out, v, seed) => {
    const p = v === 1 ? 0.985 : 1.0;
    addContactTransient(ctx, out, {
      seed,
      duration: 0.0022,
      centerHz: 1950 * p,
      q: 3.5,
      lowpassHz: 3400,
      gain: 0.28,
    });
    addNoiseLayer(ctx, out, {
      seed: seed + 11,
      filterType: 'bandpass',
      freq0: 1650 * p,
      freq1: 520 * p,
      q: 2.4,
      attack: 0.006,
      duration: 0.11,
      gain: 0.18,
    });
    addFmModalLayer(ctx, out, {
      carrierType: 'triangle',
      fCarrier: 220.0 * p,
      pitchSnapRatio: 1.05,
      modRatio: 2.0,
      modIndexHz: 110,
      modDecaySec: 0.02,
      cutoff0: 1200,
      cutoff1: 380,
      duration: 0.11,
      gain: 0.28,
    });
    addFmModalLayer(ctx, out, {
      fCarrier: 587.33 * p,
      modRatio: 2.0,
      modIndexHz: 190,
      modDecaySec: 0.016,
      cutoff0: 2600,
      cutoff1: 920,
      start: 0.032,
      duration: 0.085,
      gain: 0.32,
    });
    addFmModalLayer(ctx, out, {
      fCarrier: 880.0 * p,
      modRatio: 2.0,
      modIndexHz: 225,
      modDecaySec: 0.022,
      cutoff0: 3200,
      cutoff1: 1120,
      start: 0.084,
      duration: 0.148,
      gain: 0.36,
    });
  },
  'alert.wave_launch': (ctx, out) => {
    tone(ctx, out, 'triangle', 620, 440, 0.2, 0.34);
    tone(ctx, out, 'triangle', 620, 410, 0.28, 0.36, 0.24);
  },
  'alert.squad_sortie': (ctx, out) => {
    tone(ctx, out, 'sine', 587.3, 784, 0.15, 0.26);
    tone(ctx, out, 'sine', 880, 987.7, 0.22, 0.24, 0.08);
  },
  'alert.power_out': (ctx, out) => {
    tone(ctx, out, 'sawtooth', 420, 110, 0.44, 0.28);
    tone(ctx, out, 'sine', 210, 65, 0.44, 0.32);
  },
  'alert.under_attack': (ctx, out, _v, seed) => {
    addContactTransient(ctx, out, {
      seed,
      duration: 0.0018,
      centerHz: 2100,
      q: 3.6,
      lowpassHz: 3300,
      gain: 0.22,
    });
    addFmModalLayer(ctx, out, {
      carrierType: 'triangle',
      fCarrier: 587.33,
      pitchSnapRatio: 1.03,
      modRatio: 1.5,
      modIndexHz: 220,
      modDecaySec: 0.028,
      cutoff0: 2400,
      cutoff1: 640,
      attackSec: 0.003,
      decay1Sec: 0.028,
      kneeRatio: 0.45,
      duration: 0.155,
      gain: 0.36,
    });
    addFmModalLayer(ctx, out, {
      fCarrier: 622.25,
      modRatio: 2.0,
      modIndexHz: 140,
      modDecaySec: 0.022,
      cutoff0: 2100,
      cutoff1: 580,
      attackSec: 0.004,
      duration: 0.14,
      gain: 0.18,
    });
    addContactTransient(ctx, out, {
      seed: seed + 19,
      start: 0.185,
      duration: 0.0018,
      centerHz: 2100,
      q: 3.6,
      lowpassHz: 3300,
      gain: 0.22,
    });
    addFmModalLayer(ctx, out, {
      carrierType: 'triangle',
      fCarrier: 440.0,
      pitchSnapRatio: 1.03,
      modRatio: 1.5,
      modIndexHz: 240,
      modDecaySec: 0.035,
      cutoff0: 2300,
      cutoff1: 560,
      attackSec: 0.003,
      decay1Sec: 0.036,
      kneeRatio: 0.48,
      start: 0.185,
      duration: 0.245,
      gain: 0.4,
    });
    addFmModalLayer(ctx, out, {
      fCarrier: 466.16,
      modRatio: 2.0,
      modIndexHz: 150,
      modDecaySec: 0.026,
      cutoff0: 2000,
      cutoff1: 520,
      attackSec: 0.004,
      start: 0.185,
      duration: 0.22,
      gain: 0.18,
    });
  },
  'alert.core_eliminated': (ctx, out, _v, seed) => {
    addContactTransient(ctx, out, {
      seed,
      duration: 0.003,
      centerHz: 1350,
      q: 3.0,
      lowpassHz: 2900,
      gain: 0.32,
    });
    addNoiseLayer(ctx, out, {
      seed: seed + 29,
      filterType: 'lowpass',
      freq0: 1450,
      freq1: 160,
      q: 1.4,
      drive: 2.6,
      attack: 0.004,
      duration: 0.34,
      gain: 0.28,
    });
    tone(ctx, out, 'sine', 185, 42, 0.58, 0.38);
    addFmModalLayer(ctx, out, {
      carrierType: 'triangle',
      fCarrier: 293.66,
      pitchSnapRatio: 1.06,
      modRatio: 2.756,
      modIndexHz: 340,
      modDecaySec: 0.085,
      cutoff0: 2600,
      cutoff1: 340,
      attackSec: 0.003,
      decay1Sec: 0.065,
      kneeRatio: 0.44,
      start: 0.012,
      duration: 0.56,
      gain: 0.28,
    });
  },
  'match.victory': (ctx, out) => {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    for (let i = 0; i < notes.length; i++) {
      const f = notes[i] ?? 523.25;
      tone(ctx, out, 'sine', f, f, 0.48 - i * 0.04, 0.24, i * 0.09);
    }
  },
  'match.defeat': (ctx, out) => {
    const notes = [392.0, 349.23, 293.66, 220.0];
    for (let i = 0; i < notes.length; i++) {
      const f = notes[i] ?? 220;
      tone(ctx, out, 'triangle', f, f * 0.94, 0.42, 0.24, i * 0.12);
    }
  },
  'match.draw': (ctx, out) => {
    tone(ctx, out, 'triangle', 440, 440, 0.24, 0.24);
    tone(ctx, out, 'triangle', 440, 440, 0.44, 0.16, 0.22);
    tone(ctx, out, 'sine', 587.33, 587.33, 0.44, 0.2, 0.22);
  },
};

// Offline synthesis builder for the spatialized contested capture-point loop.
export function buildContestedCaptureLoop(ctx: OfflineContextLike, out: AudioNodeLike): void {
  tone(ctx, out, 'sine', 440, 440, 0.26, 0.2, 0.05);
  tone(ctx, out, 'sine', 554.37, 554.37, 0.26, 0.18, 0.85);
}
