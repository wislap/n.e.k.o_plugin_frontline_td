// Construction audio contribution (ADR 0062, ADR 0085): structure/road completions
// and own-faction operational structure under-attack alerts.
import type { AudioContributionDef } from '../../../client/audio-contributions';
import { readChannel } from '../../../core/index';
import {
  ConstructionCompleted,
  RoadSegmentCompleted,
  STATE_OPERATIONAL,
  StructuresChannel,
  type ConstructionCompletedPayload,
  type RoadSegmentCompletedPayload,
} from '../protocol';

// Creates the construction client audio contribution for completions and own-faction structure under-attack alerts.
export function createConstructionAudioContribution(): AudioContributionDef {
  let prevHpByHandle = new Map<number, number>();
  let nextHpByHandle = new Map<number, number>();

  return {
    id: 'frontline_td:construction.audio',
    order: 20,
    reset() {
      prevHpByHandle.clear();
      nextHpByHandle.clear();
    },
    onTick(ctx) {
      for (const ev of ctx.events) {
        if (ev.type === ConstructionCompleted.type) {
          const p = ev.payload as ConstructionCompletedPayload;
          ctx.emitWorld('structure.complete', p.x, p.y, { ownFaction: p.issuer === ctx.observer });
        } else if (ev.type === RoadSegmentCompleted.type) {
          const p = ev.payload as RoadSegmentCompletedPayload;
          if (p.issuer === ctx.observer) {
            ctx.emitGlobal('road.complete');
          }
        }
      }

      const structures = readChannel(ctx.snapshot, StructuresChannel);
      if (structures === null) {
        prevHpByHandle.clear();
        return;
      }

      nextHpByHandle.clear();
      let underAttack = false;
      for (let i = 0; i < structures.handles.length; i++) {
        if (structures.faction[i] !== ctx.observer || structures.state[i] !== STATE_OPERATIONAL) {
          continue;
        }
        const handle = structures.handles[i];
        const hpBp = structures.hpBp[i];
        if (handle === undefined || hpBp === undefined) continue;
        const prevHp = prevHpByHandle.get(handle);
        if (!underAttack && prevHp !== undefined && hpBp < prevHp) {
          underAttack = true;
        }
        nextHpByHandle.set(handle, hpBp);
      }
      const swapped = prevHpByHandle;
      prevHpByHandle = nextHpByHandle;
      nextHpByHandle = swapped;

      if (underAttack) {
        ctx.emitGlobal('alert.under_attack');
      }
    },
  };
}
