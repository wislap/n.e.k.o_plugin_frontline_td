// Sim-safe assault mode entry (no meta/scenario imports): safe for
// src/app/modes.ts -> src/app/resolve-setup.ts -> src/app/sim-worker.ts
// without pulling src/content/meta.ts into the worker bundle (ARCH-04).
import { readChannel } from '../../core/index';
import type { FactionId, Snapshot } from '../../core/index';
import type { ContentDb, ResolvedMap } from '../../content/index';
import type { LogisticsModule } from '../../features/logistics/sim/index';
import type { Controller, SimModule } from '../../kernel/index';
import { MatchSummaryChannel } from '../../protocol/index';
import { AssaultChannel } from './protocol';
import type { AssaultState } from './protocol';
import { createDirectorController } from './director';
import type { VictoryOptions } from './victory';
import { createVictoryModule, createVictoryOutcomeSlot } from './victory';
import { createAssaultProbesModule } from './probes';
import { createAssaultSummaryModule, createAssaultWavesSlot } from './summary';

export const ASSAULT_MODE_ID = 'frontline_td:assault';

// A required named map point: missing entries are content bugs, not
// (0,0) spawn positions.
function requirePoint(
  map: { id: string; points: Record<string, { x: number; y: number } | undefined> },
  name: string,
): { x: number; y: number } {
  const point = map.points[name];
  if (point === undefined) {
    throw new Error(`map '${map.id}' is missing required point '${name}'`);
  }
  return point;
}

// Mode-wiring context passed to assaultModules by src/app/.
export interface AssaultModeContext {
  db: ContentDb;
  map: ResolvedMap;
  factions: readonly FactionId[];
  logistics: LogisticsModule;
}

// Create the assault mode sim modules (victory checks, match probes, and summary).
export function assaultModules(ctx: AssaultModeContext, options: VictoryOptions = {}): SimModule[] {
  const outcomeSlot = createVictoryOutcomeSlot();
  const wavesSlot = createAssaultWavesSlot();
  return [
    createVictoryModule(options, outcomeSlot),
    createAssaultProbesModule(ctx.db, ctx.logistics, ctx.factions, wavesSlot),
    createAssaultSummaryModule(ctx.db, ctx.logistics, ctx.factions, outcomeSlot, wavesSlot),
  ];
}

// Create the deterministic assault AI director controller for `faction`.
export function assaultDirector(
  faction: FactionId,
  ctx: { db: ContentDb; map: ResolvedMap; hostile: ReadonlySet<number> },
): Controller {
  return createDirectorController({
    faction,
    db: ctx.db,
    rally: requirePoint(ctx.map, 'enemy_rally'),
    hostile: ctx.hostile,
  });
}

// Predicate checking whether the assault match has ended in `snapshot`.
export function assaultEnded(snapshot: Snapshot): boolean {
  return (readChannel(snapshot, AssaultChannel)?.ended ?? 0) === 1;
}

export { AssaultChannel, MatchSummaryChannel };
export type { AssaultState };
