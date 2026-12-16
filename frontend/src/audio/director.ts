// Pure audio director: enforces mute/silence gates, three-bus gain routing,
// per-cue cooldown coalescing, priority voice quotas, and deterministic pitch variation.
import { CUE_SPECS, type CueSpec } from './cue-specs';
import { computeWorldSpatial } from './spatial';
import {
  DEFAULT_AUDIO_PREFERENCES,
  type AudioBackend,
  type AudioBusGains,
  type AudioCueId,
  type AudioListenerPose,
  type AudioLoopId,
  type AudioPreferences,
  type AudioPriority,
} from './types';

export { CUE_SPECS, type CueSpec };

const PRIORITY_QUOTAS: Readonly<Record<AudioPriority, number>> = {
  low: 10,
  medium: 8,
  high: 4,
};

const SFX_PITCH_JITTER_TABLE = [1.0, 0.96, 1.04, 0.98, 1.02] as const;
const UI_PITCH_JITTER_TABLE = [1.0, 0.988, 1.012, 0.994, 1.006] as const;
const ALL_LOOP_IDS: readonly AudioLoopId[] = ['loop.capture_contested'];

interface AudioDirectorState {
  readonly prefs: AudioPreferences;
  readonly listenerPose: AudioListenerPose;
  readonly simPaused: boolean;
  readonly documentHidden: boolean;
  readonly contextLost: boolean;
  readonly inMatch: boolean;
}

interface WorldLoopTarget {
  readonly weight: number;
  readonly x: number;
  readonly y: number;
}

interface AppliedLoopOutput {
  readonly gain: number;
  readonly pan: number;
}

// High-level procedural audio coordinator managing silence gates, buses, quotas, and spatialization.
export interface AudioDirector {
  updateState(patch: Partial<AudioDirectorState>): void;
  unlockOnGesture(): void;
  playUi(cue: AudioCueId): boolean;
  playGlobalSfx(cue: AudioCueId): boolean;
  playWorldSfx(cue: AudioCueId, x: number, y: number): boolean;
  setWorldLoop(loop: AudioLoopId, weight: number, x: number, y: number): void;
  clearLoops(): void;
  isSilenced(): boolean;
  dispose(): void;
}

function defaultPose(): AudioListenerPose {
  return { centerX: 0, centerY: 0, yawRad: 0, groundSpan: 26 };
}

function sanitizeUnitGain(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function sanitizePrefs(prefs: AudioPreferences): AudioPreferences {
  return {
    muted: prefs.muted,
    masterVolume: sanitizeUnitGain(prefs.masterVolume),
    sfxVolume: sanitizeUnitGain(prefs.sfxVolume),
    uiVolume: sanitizeUnitGain(prefs.uiVolume),
  };
}

function sameBusGains(a: AudioBusGains, b: AudioBusGains): boolean {
  return (
    Math.abs(a.master - b.master) <= 1e-6 &&
    Math.abs(a.ui - b.ui) <= 1e-6 &&
    Math.abs(a.sfx - b.sfx) <= 1e-6 &&
    Math.abs(a.loop - b.loop) <= 1e-6
  );
}

// Creates a pure three-bus audio director bound to an AudioBackend and monotonic clock.
export function createAudioDirector(
  backend: AudioBackend,
  nowMs: () => number = () => performance.now(),
): AudioDirector {
  let state: AudioDirectorState = {
    prefs: sanitizePrefs(DEFAULT_AUDIO_PREFERENCES),
    listenerPose: defaultPose(),
    simPaused: false,
    documentHidden: false,
    contextLost: false,
    inMatch: false,
  };
  let disposed = false;

  const lastPlayedAt = new Map<AudioCueId, number>();
  const variationSeq = new Map<AudioCueId, number>();
  const activeUntil: Record<AudioPriority, number[]> = {
    low: [],
    medium: [],
    high: [],
  };
  const loopTargets = new Map<AudioLoopId, WorldLoopTarget>();
  const appliedLoops = new Map<AudioLoopId, AppliedLoopOutput>();
  let lastSuspended: boolean | null = null;
  let lastBusGains: AudioBusGains | null = null;

  const silenced = (): boolean =>
    disposed ||
    state.prefs.muted ||
    state.prefs.masterVolume <= 0 ||
    state.documentHidden ||
    state.contextLost;

  const computeBusGains = (isOff: boolean): AudioBusGains => ({
    master: isOff ? 0 : state.prefs.masterVolume,
    ui: state.prefs.uiVolume,
    sfx: state.prefs.sfxVolume,
    loop: isOff || state.simPaused || !state.inMatch ? 0 : state.prefs.sfxVolume,
  });

  const syncLoops = (isOff: boolean): void => {
    if (!state.inMatch) {
      loopTargets.clear();
    }
    const loopMuted = isOff || state.simPaused || !state.inMatch || state.prefs.sfxVolume <= 0;
    for (const loopId of ALL_LOOP_IDS) {
      const target = loopTargets.get(loopId);
      let desiredGain = 0;
      let desiredPan = 0;
      if (!loopMuted && target !== undefined) {
        const spatial = computeWorldSpatial(target.x, target.y, state.listenerPose);
        if (spatial !== null) {
          const g = Math.max(0, Math.min(1, 0.34 * target.weight * spatial.gain));
          if (g > 0) {
            desiredGain = g;
            desiredPan = spatial.pan;
          }
        }
      }
      const prev = appliedLoops.get(loopId) ?? { gain: 0, pan: 0 };
      if (desiredGain === 0) {
        if (prev.gain > 0) {
          appliedLoops.set(loopId, { gain: 0, pan: 0 });
          backend.setLoop({ loop: loopId, gain: 0, pan: 0 });
        }
      } else if (
        prev.gain === 0 ||
        Math.abs(desiredGain - prev.gain) > 1e-4 ||
        Math.abs(desiredPan - prev.pan) > 1e-4
      ) {
        appliedLoops.set(loopId, { gain: desiredGain, pan: desiredPan });
        backend.setLoop({ loop: loopId, gain: desiredGain, pan: desiredPan });
      }
    }
  };

  const syncBackendState = (): void => {
    const isOff = silenced();
    if (lastSuspended !== isOff) {
      lastSuspended = isOff;
      backend.setSuspended(isOff);
    }
    const nextGains = computeBusGains(isOff);
    if (lastBusGains === null || !sameBusGains(lastBusGains, nextGains)) {
      lastBusGains = nextGains;
      backend.setBusGains(nextGains);
    }
    syncLoops(isOff);
  };

  const pruneActive = (priority: AudioPriority, t: number): void => {
    const bucket = activeUntil[priority];
    let write = 0;
    for (let i = 0; i < bucket.length; i++) {
      const exp = bucket[i] ?? 0;
      if (exp > t) {
        bucket[write] = exp;
        write += 1;
      }
    }
    bucket.length = write;
  };

  const trigger = (cue: AudioCueId, gainScale: number, pan: number): boolean => {
    if (silenced() || !Number.isFinite(gainScale) || !Number.isFinite(pan)) {
      return false;
    }
    const spec = CUE_SPECS[cue];
    if (spec.bus === 'ui' && state.prefs.uiVolume <= 0) {
      return false;
    }
    if (spec.bus === 'sfx' && state.prefs.sfxVolume <= 0) {
      return false;
    }
    const t = nowMs();
    const prev = lastPlayedAt.get(cue);
    if (prev !== undefined && t - prev < spec.cooldownMs) {
      return false;
    }

    pruneActive(spec.priority, t);
    const bucket = activeUntil[spec.priority];
    if (bucket.length >= PRIORITY_QUOTAS[spec.priority]) {
      return false;
    }

    lastPlayedAt.set(cue, t);
    bucket.push(t + spec.durationMs);

    const seq = variationSeq.get(cue) ?? 0;
    variationSeq.set(cue, seq + 1);
    const variation = spec.variations > 1 ? seq % spec.variations : 0;
    const jitterTable = spec.bus === 'ui' ? UI_PITCH_JITTER_TABLE : SFX_PITCH_JITTER_TABLE;
    const playbackRate = spec.pitchJitter ? (jitterTable[seq % jitterTable.length] ?? 1.0) : 1.0;

    backend.playOneShot({
      cue,
      bus: spec.bus,
      gain: Math.max(0, Math.min(1, spec.baseGain * gainScale)),
      pan: Math.max(-1, Math.min(1, pan)),
      playbackRate,
      variation,
    });
    return true;
  };

  syncBackendState();

  return {
    updateState(patch) {
      if (disposed) return;
      state = {
        ...state,
        ...patch,
        prefs: patch.prefs !== undefined ? sanitizePrefs(patch.prefs) : state.prefs,
      };
      syncBackendState();
    },
    unlockOnGesture() {
      if (silenced()) return;
      void backend.ensureReady();
    },
    playUi(cue) {
      if (CUE_SPECS[cue].bus !== 'ui') return false;
      return trigger(cue, 1, 0);
    },
    playGlobalSfx(cue) {
      if (CUE_SPECS[cue].bus !== 'sfx') return false;
      return trigger(cue, 1, 0);
    },
    playWorldSfx(cue, x, y) {
      if (CUE_SPECS[cue].bus !== 'sfx') return false;
      if (silenced() || state.simPaused || !state.inMatch) return false;
      const spatial = computeWorldSpatial(x, y, state.listenerPose);
      if (spatial === null) return false;
      return trigger(cue, spatial.gain, spatial.pan);
    },
    setWorldLoop(loop, weight, x, y) {
      if (disposed) return;
      if (
        !state.inMatch ||
        !Number.isFinite(weight) ||
        weight <= 0 ||
        !Number.isFinite(x) ||
        !Number.isFinite(y)
      ) {
        loopTargets.delete(loop);
      } else {
        loopTargets.set(loop, { weight: Math.min(1, weight), x, y });
      }
      syncLoops(silenced());
    },
    clearLoops() {
      if (disposed) return;
      loopTargets.clear();
      syncLoops(silenced());
    },
    isSilenced: silenced,
    dispose() {
      if (disposed) return;
      disposed = true;
      loopTargets.clear();
      appliedLoops.clear();
      lastPlayedAt.clear();
      variationSeq.clear();
      backend.dispose();
    },
  };
}
