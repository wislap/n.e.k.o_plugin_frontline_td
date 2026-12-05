// Match-summary snapshot channel and outcome contract (ADR 0004):
// mode-agnostic summary published for post-match debrief and meta progression.
import { defineSnapshotChannel } from '../core/index';
import type { ContentId, FactionId, Tick } from '../core/index';

export type MatchOutcome = 'victory' | 'defeat' | 'draw';

export interface FactionMatchSummary {
  readonly faction: FactionId;
  readonly unitsAlive: number;
  readonly structuresAlive: number;
  readonly wavesLaunched: number;
  readonly capturesCompleted: number;
  readonly constructionsCompleted: number;
  readonly roadSegmentsCompleted: number;
  readonly lowestCoreHpBp: number; // 10000 = full, -1 = no core
  readonly powerOutEntityTicks: number;
  readonly interceptedCycles: number;
  readonly peakUnitsAlive: number;
  readonly stock: Readonly<Record<string, number>>; // cargo localName -> whole units
  /** Objective counts aggregated by SubjectTags (never by hardcoded content ID). */
  readonly lossesByTag: Readonly<Record<ContentId, number>>;
  readonly capturesByTag: Readonly<Record<ContentId, number>>;
}

export interface MatchSummary {
  readonly ended: boolean;
  readonly winner: number; // FactionId or -1 for draw
  readonly tick: Tick;
  readonly factions: readonly FactionMatchSummary[];
}

export const MatchSummaryChannel = defineSnapshotChannel<MatchSummary>(
  'frontline_td:match.summary',
);
