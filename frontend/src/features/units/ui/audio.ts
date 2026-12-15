// Units audio contribution (ADR 0062, ADR 0085): spatialized unit fabrication
// rollout cue at the producing structure's footprint centre for the observer faction.
import type { AudioContributionDef } from '../../../client/audio-contributions';
import type { ContentDb } from '../../../content/index';
import { readChannel } from '../../../core/index';
import { StructuresChannel, type ConstructionStructures } from '../../construction/protocol';
import { UnitsSpawned } from '../protocol';

interface UnitsSpawnedPayload {
  readonly handle: number;
  readonly faction: number;
  readonly kind: string;
  readonly source: number;
}

function findStructureRow(structures: ConstructionStructures | null, handle: number): number {
  if (structures === null) return -1;
  for (let i = 0; i < structures.handles.length; i++) {
    if (structures.handles[i] === handle) {
      return i;
    }
  }
  return -1;
}

// Creates the units client audio contribution for own-faction unit fabrication rollouts.
export function createUnitsAudioContribution(db: ContentDb): AudioContributionDef {
  return {
    id: 'frontline_td:units.audio',
    order: 25,
    onTick(ctx) {
      if (ctx.snapshot.tick <= 0) {
        return;
      }
      let structures: ConstructionStructures | null | undefined;
      for (const ev of ctx.events) {
        if (ev.type !== UnitsSpawned.type) continue;
        const p = ev.payload as unknown as UnitsSpawnedPayload;
        if (p.source === 0 || p.faction !== ctx.observer) continue;
        if (structures === undefined) {
          structures = readChannel(ctx.snapshot, StructuresChannel);
        }
        const row = findStructureRow(structures, p.source);
        if (row >= 0 && structures !== null) {
          const kindIdx = structures.kind[row];
          const kind = kindIdx !== undefined ? db.structures.byIndex(kindIdx) : undefined;
          const cx = (structures.x[row] ?? 0) + (kind?.footprint.w ?? 0) * 0.5;
          const cy = (structures.y[row] ?? 0) + (kind?.footprint.h ?? 0) * 0.5;
          ctx.emitWorld('unit.produced', cx, cy, { ownFaction: true });
        } else {
          ctx.emitGlobal('unit.produced');
        }
      }
    },
  };
}
