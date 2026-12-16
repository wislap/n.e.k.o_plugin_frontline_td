// Squads audio contribution (ADR 0062, ADR 0085): hostile wave launch alerts
// and friendly squad sortie cues.
import type { AudioContributionDef } from '../../../client/audio-contributions';
import { SquadsLaunched } from '../protocol';

// Squads client audio contributions for hostile wave launches and own squad sorties.
export const squadsAudioContributions: readonly AudioContributionDef[] = [
  {
    id: 'frontline_td:squads.audio',
    order: 40,
    onTick(ctx) {
      for (const ev of ctx.events) {
        if (ev.type !== SquadsLaunched.type) continue;
        const p = ev.payload as { readonly faction: number };
        if (ctx.isHostile(ctx.observer, p.faction)) {
          ctx.emitGlobal('alert.wave_launch');
        } else if (p.faction === ctx.observer) {
          ctx.emitGlobal('alert.squad_sortie');
        }
      }
    },
  },
];
