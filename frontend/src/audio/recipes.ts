// Sound bank pre-baker: composes FUI/Hub/order recipes and battlefield SFX
// recipes and renders every variation once via OfflineAudioContext.
import { CUE_SPECS, type CueSpec } from './director';
import { SFX_DOMAIN_BUILDERS, buildContestedCaptureLoop } from './recipes-sfx';
import { STEREO_CUES, UI_DOMAIN_BUILDERS, type CueBuilder } from './recipes-ui';
import {
  renderOfflineRecipe,
  type AudioBufferLike,
  type OfflineContextFactory,
} from './synth-offline';
import type { AudioCueId, AudioLoopId } from './types';

// Immutable pre-rendered AudioBuffer lookup tables for all one-shot cues and loops.
export interface PrebakedSoundBank {
  readonly cues: ReadonlyMap<AudioCueId, readonly AudioBufferLike[]>;
  readonly loops: ReadonlyMap<AudioLoopId, AudioBufferLike>;
}

const CUE_BUILDERS: Readonly<Record<AudioCueId, CueBuilder>> = {
  ...UI_DOMAIN_BUILDERS,
  ...SFX_DOMAIN_BUILDERS,
};

// Pre-renders all procedural cue variations and continuous loop buffers via OfflineAudioContext.
export async function bakeSoundBank(factory: OfflineContextFactory): Promise<PrebakedSoundBank> {
  const cues = new Map<AudioCueId, readonly AudioBufferLike[]>();
  const cueEntries = Object.entries(CUE_SPECS) as [AudioCueId, CueSpec][];

  const tasks: Promise<void>[] = [];
  let seedCounter = 101;
  for (const [cueId, spec] of cueEntries) {
    const builder = CUE_BUILDERS[cueId];
    const buffers: AudioBufferLike[] = [];
    const channels: 1 | 2 = STEREO_CUES.has(cueId) ? 2 : 1;
    for (let v = 0; v < spec.variations; v++) {
      const seed = seedCounter;
      seedCounter += 7919;
      tasks.push(
        renderOfflineRecipe(
          factory,
          Math.max(0.015, spec.durationMs / 1000),
          (ctx, out) => {
            builder(ctx, out, v, seed);
          },
          channels,
        ).then((buf) => {
          buffers[v] = buf;
        }),
      );
    }
    cues.set(cueId, buffers);
  }

  const loops = new Map<AudioLoopId, AudioBufferLike>();
  tasks.push(
    renderOfflineRecipe(factory, 1.6, buildContestedCaptureLoop).then((buf) => {
      loops.set('loop.capture_contested', buf);
    }),
  );

  await Promise.all(tasks);
  return { cues, loops };
}
