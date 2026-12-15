// Audio contribution contract (ADR 0062, ADR 0085): features and modes
// declare AudioContributionDefs, app assembles them, and the host enforces
// Fog-of-War visibility before any world sound reaches the audio director.
import type { AudioCueId, AudioDirector, AudioLoopId } from '../audio/index';
import type { FactionId, Snapshot, SnapshotEventEntry } from '../core/index';

export type { AudioCueId } from '../audio/index';

interface AudioWorldEmitOptions {
  readonly ownFaction?: boolean;
}

// Per-tick Fog-of-War gated audio context passed to feature and mode AudioContributionDefs.
export interface AudioTickContext {
  readonly snapshot: Snapshot;
  readonly events: readonly SnapshotEventEntry[];
  readonly observer: FactionId;
  readonly listenerX: number;
  readonly listenerY: number;
  readonly isHostile: (observer: number, faction: number) => boolean;
  readonly isPointVisible: (x: number, y: number) => boolean;
  emitWorld(cue: AudioCueId, x: number, y: number, opts?: AudioWorldEmitOptions): void;
  emitGlobal(cue: AudioCueId): void;
  setWorldLoop(
    loop: AudioLoopId,
    weight: number,
    x: number,
    y: number,
    opts?: AudioWorldEmitOptions,
  ): void;
}

// Declarative client audio contribution registered by a feature or game mode.
export interface AudioContributionDef {
  readonly id: string;
  readonly order: number;
  reset?(): void;
  onTick(ctx: AudioTickContext): void;
}

// Builds an AudioTickContext that enforces Fog-of-War visibility on world SFX and loops.
export function createAudioTickContext({
  snapshot,
  events,
  observer,
  listenerX,
  listenerY,
  isHostile,
  isPointVisible,
  director,
}: {
  readonly snapshot: Snapshot;
  readonly events: readonly SnapshotEventEntry[];
  readonly observer: FactionId;
  readonly listenerX: number;
  readonly listenerY: number;
  readonly isHostile: (observer: number, faction: number) => boolean;
  readonly isPointVisible: (x: number, y: number) => boolean;
  readonly director: Pick<AudioDirector, 'playWorldSfx' | 'playGlobalSfx' | 'setWorldLoop'>;
}): AudioTickContext {
  return {
    snapshot,
    events,
    observer,
    listenerX,
    listenerY,
    isHostile,
    isPointVisible,
    emitWorld(cue, x, y, opts) {
      if (opts?.ownFaction === true || isPointVisible(x, y)) {
        director.playWorldSfx(cue, x, y);
      }
    },
    emitGlobal(cue) {
      director.playGlobalSfx(cue);
    },
    setWorldLoop(loop, weight, x, y, opts) {
      if (weight <= 0 || (opts?.ownFaction !== true && !isPointVisible(x, y))) {
        director.setWorldLoop(loop, 0, x, y);
        return;
      }
      director.setWorldLoop(loop, weight, x, y);
    },
  };
}
