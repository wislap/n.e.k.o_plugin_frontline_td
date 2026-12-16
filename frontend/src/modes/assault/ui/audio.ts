// Assault mode audio contribution (ADR 0019, ADR 0085): match outcome fanfares
// and core elimination stingers stay isolated inside modes/assault/ui/ so removing
// the mode removes its audio cleanly.
import type { AudioContributionDef } from '../../../client/audio-contributions';
import { AssaultEliminated, AssaultEnded } from '../protocol';

// Assault mode client audio contributions for match outcomes and core eliminations.
export const assaultAudioContributions: readonly AudioContributionDef[] = [
  {
    id: 'frontline_td:assault.audio',
    order: 60,
    onTick(ctx) {
      let hasEnded = false;
      let hasEliminated = false;
      for (const ev of ctx.events) {
        if (ev.type === AssaultEnded.type) {
          hasEnded = true;
          const p = ev.payload as { readonly winner: number };
          const cue =
            p.winner === ctx.observer
              ? 'match.victory'
              : p.winner < 0
                ? 'match.draw'
                : 'match.defeat';
          ctx.emitGlobal(cue);
        } else if (ev.type === AssaultEliminated.type) {
          hasEliminated = true;
        }
      }
      if (!hasEnded && hasEliminated) {
        ctx.emitGlobal('alert.core_eliminated');
      }
    },
  },
];
