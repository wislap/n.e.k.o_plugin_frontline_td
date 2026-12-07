// Assault match summary module (mode-owned, symmetric): collects per-faction
// objective counters and SubjectTags losses, publishing MatchSummaryChannel
// only once the match ends so mid-match ticks never leak enemy fog telemetry.
import { localName } from '../../content/index';
import type { ContentDb } from '../../content/index';
import { floorDiv, MILLI, toTick } from '../../core/index';
import type { ContentId, EntityHandle, EntityId, FactionId } from '../../core/index';
import { CaptureCompleted } from '../../features/capture/protocol';
import { CombatDied } from '../../features/combat/protocol';
import { healthFraction } from '../../features/combat/sim/index';
import { ConstructionCompleted, RoadSegmentCompleted } from '../../features/construction/protocol';
import { Core, Structure } from '../../features/construction/sim/index';
import { PowerOffline, type LogisticsModule } from '../../features/logistics/sim/index';
import { SquadsLaunched } from '../../features/squads/protocol';
import { UnitKind } from '../../features/units/sim/index';
import { Faction, InWorld, OPERATIONAL_EXCLUDE, SubjectTags } from '../../kernel/index';
import type { SimModule, SystemContext } from '../../kernel/index';
import { MatchSummaryChannel } from '../../protocol/index';
import type { FactionMatchSummary, MatchSummary } from '../../protocol/index';
import type { VictoryOutcome, VictoryOutcomeRef } from './victory';

// Per-simulation waves counter bridge created locally inside assaultModules()
// and keyed directly by builder.factions / ctx.factions() (unique per
// SimInternals) with zero strong references.
export interface AssaultWavesRef {
  register(key: readonly FactionId[], read: (faction: number) => number): void;
  read(ctx: SystemContext, faction: number): number;
}

export function createAssaultWavesRef(): AssaultWavesRef {
  const bySim = new WeakMap<readonly FactionId[], (faction: number) => number>();
  return {
    register(key, read) {
      bySim.set(key, read);
    },
    read(ctx, faction) {
      return bySim.get(ctx.factions())?.(faction) ?? 0;
    },
  };
}

interface FactionCounters {
  wavesLaunched: number;
  capturesCompleted: number;
  constructionsCompleted: number;
  roadSegmentsCompleted: number;
  powerOutEntityTicks: number;
  interceptedCycles: number;
  peakUnitsAlive: number;
  lossesByTag: Map<ContentId, number>;
  capturesByTag: Map<ContentId, number>;
}

interface SerializedFactionCounters {
  wavesLaunched: number;
  capturesCompleted: number;
  constructionsCompleted: number;
  roadSegmentsCompleted: number;
  powerOutEntityTicks?: number;
  interceptedCycles?: number;
  peakUnitsAlive?: number;
  lossesByTag: Record<string, number>;
  capturesByTag?: Record<string, number>;
}

const UNENDED_SUMMARY: MatchSummary = {
  ended: false,
  winner: -1,
  tick: toTick(0),
  factions: [],
};

function emptyCounters(): FactionCounters {
  return {
    wavesLaunched: 0,
    capturesCompleted: 0,
    constructionsCompleted: 0,
    roadSegmentsCompleted: 0,
    powerOutEntityTicks: 0,
    interceptedCycles: 0,
    peakUnitsAlive: 0,
    lossesByTag: new Map(),
    capturesByTag: new Map(),
  };
}

function toSortedRecord(counts: ReadonlyMap<ContentId, number>): Record<ContentId, number> {
  const out: Record<ContentId, number> = {};
  const keys = [...counts.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const key of keys) {
    const value = counts.get(key);
    if (value !== undefined && value > 0) {
      out[key] = value;
    }
  }
  return out;
}

const UNENDED_OUTCOME: VictoryOutcome = { ended: false, winner: -1, tick: 0 };

export function createAssaultSummaryModule(
  db: ContentDb,
  logistics: LogisticsModule,
  factions: readonly FactionId[],
  outcomeRef?: VictoryOutcomeRef,
  wavesRef?: AssaultWavesRef,
): SimModule {
  return {
    id: 'frontline_td:assault.summary',
    install(builder) {
      const counters = new Map<number, FactionCounters>();
      for (const f of factions) {
        counters.set(f, emptyCounters());
      }
      wavesRef?.register(builder.factions, (faction) => counters.get(faction)?.wavesLaunched ?? 0);

      function ensureCounter(faction: number): FactionCounters {
        let entry = counters.get(faction);
        if (entry === undefined) {
          entry = emptyCounters();
          counters.set(faction, entry);
        }
        return entry;
      }

      builder.state('frontline_td:assault.summary', {
        save: () => ({
          factions: Object.fromEntries(
            [...counters.entries()]
              .sort((a, b) => a[0] - b[0])
              .map(([f, c]) => [
                String(f),
                {
                  wavesLaunched: c.wavesLaunched,
                  capturesCompleted: c.capturesCompleted,
                  constructionsCompleted: c.constructionsCompleted,
                  roadSegmentsCompleted: c.roadSegmentsCompleted,
                  powerOutEntityTicks: c.powerOutEntityTicks,
                  interceptedCycles: c.interceptedCycles,
                  peakUnitsAlive: c.peakUnitsAlive,
                  lossesByTag: toSortedRecord(c.lossesByTag),
                  capturesByTag: toSortedRecord(c.capturesByTag),
                },
              ]),
          ),
        }),
        load(data) {
          const raw = data as {
            factions?: Record<string, SerializedFactionCounters>;
          };
          counters.clear();
          for (const f of factions) {
            counters.set(f, emptyCounters());
          }
          for (const [k, entry] of Object.entries(raw.factions ?? {})) {
            const lossesByTag = new Map<ContentId, number>();
            for (const [tag, count] of Object.entries(entry.lossesByTag)) {
              lossesByTag.set(tag as ContentId, count);
            }
            const capturesByTag = new Map<ContentId, number>();
            for (const [tag, count] of Object.entries(entry.capturesByTag ?? {})) {
              capturesByTag.set(tag as ContentId, count);
            }
            counters.set(Number(k), {
              wavesLaunched: entry.wavesLaunched,
              capturesCompleted: entry.capturesCompleted,
              constructionsCompleted: entry.constructionsCompleted,
              roadSegmentsCompleted: entry.roadSegmentsCompleted,
              powerOutEntityTicks: entry.powerOutEntityTicks ?? 0,
              interceptedCycles: entry.interceptedCycles ?? 0,
              peakUnitsAlive: entry.peakUnitsAlive ?? 0,
              lossesByTag,
              capturesByTag,
            });
          }
        },
      });

      // Collects same-tick events from orders/resolve/construction and next-tick
      // CaptureCompleted (capture also runs in capture_fog, so same-tick reads are
      // deferred across the phase boundary); runs before tick-end applyStructural
      // so dead entities still retain their SubjectTags for loss attribution.
      builder.system({
        id: 'frontline_td:assault.summary.collect',
        phase: 'capture_fog',
        reads: [
          SquadsLaunched,
          CombatDied,
          ConstructionCompleted,
          RoadSegmentCompleted,
          CaptureCompleted,
        ],
        run(ctx) {
          for (const e of ctx.read(SquadsLaunched)) {
            ensureCounter(e.faction).wavesLaunched += 1;
          }
          for (const e of ctx.read(CaptureCompleted)) {
            const c = ensureCounter(e.faction);
            c.capturesCompleted += 1;
            const kind = db.structures.byIndex(e.kind);
            if (kind !== undefined) {
              for (const tag of kind.tags) {
                c.capturesByTag.set(tag, (c.capturesByTag.get(tag) ?? 0) + 1);
              }
            }
          }
          for (const e of ctx.read(ConstructionCompleted)) {
            ensureCounter(e.issuer).constructionsCompleted += 1;
          }
          for (const e of ctx.read(RoadSegmentCompleted)) {
            ensureCounter(e.issuer).roadSegmentsCompleted += 1;
          }
          for (const e of ctx.read(CombatDied)) {
            const id = ctx.resolve(e.handle as EntityHandle);
            if (id === null || !ctx.has(SubjectTags, id)) {
              continue;
            }
            const losses = ensureCounter(e.faction).lossesByTag;
            for (const tag of ctx.tagsOf(id)) {
              const key = tag as ContentId;
              losses.set(key, (losses.get(key) ?? 0) + 1);
            }
          }

          const facRead = ctx.read(Faction);
          for (const id of ctx.query([Faction, InWorld, PowerOffline], OPERATIONAL_EXCLUDE)) {
            const eid = id as EntityId;
            if (!ctx.isPendingDespawn(eid)) {
              ensureCounter(facRead.id[eid] ?? 0).powerOutEntityTicks += 1;
            }
          }

          if (ctx.tick % db.logistics.cycleTicks === 0) {
            for (const f of ctx.factions()) {
              if (logistics.hadInterceptedLink(f)) {
                ensureCounter(Number(f)).interceptedCycles += 1;
              }
            }
          }

          const liveUnits = new Map<number, number>();
          for (const id of ctx.query([UnitKind, Faction, InWorld])) {
            const eid = id as EntityId;
            if (!ctx.isPendingDespawn(eid)) {
              const f = facRead.id[eid] ?? 0;
              liveUnits.set(f, (liveUnits.get(f) ?? 0) + 1);
            }
          }
          for (const [f, count] of liveUnits) {
            const c = ensureCounter(f);
            if (count > c.peakUnitsAlive) {
              c.peakUnitsAlive = count;
            }
          }
        },
      });

      builder.snapshotChannel(MatchSummaryChannel, (ctx) => {
        const outcome = outcomeRef?.read(ctx) ?? UNENDED_OUTCOME;
        if (!outcome.ended) {
          return UNENDED_SUMMARY;
        }

        const facRead = ctx.read(Faction);
        const unitsAlive = new Map<number, number>();
        for (const id of ctx.query([UnitKind, Faction, InWorld])) {
          const f = facRead.id[id as EntityId] ?? 0;
          unitsAlive.set(f, (unitsAlive.get(f) ?? 0) + 1);
        }
        const structuresAlive = new Map<number, number>();
        for (const id of ctx.query([Structure, Faction, InWorld], OPERATIONAL_EXCLUDE)) {
          const f = facRead.id[id as EntityId] ?? 0;
          structuresAlive.set(f, (structuresAlive.get(f) ?? 0) + 1);
        }
        const lowestCore = new Map<number, number>();
        for (const id of ctx.query([Structure, Core, Faction, InWorld])) {
          const f = facRead.id[id as EntityId] ?? 0;
          const bp = healthFraction(ctx, id);
          const prev = lowestCore.get(f);
          if (prev === undefined || bp < prev) {
            lowestCore.set(f, bp);
          }
        }

        const factionSummaries: FactionMatchSummary[] = factions.map((f) => {
          const c = counters.get(f) ?? emptyCounters();
          const stock: Record<string, number> = {};
          const rawStock = logistics.stockOf(f);
          for (const cargo of db.cargos.list) {
            stock[localName(cargo.id)] = floorDiv(rawStock[cargo.index] ?? 0, MILLI);
          }
          return {
            faction: f,
            unitsAlive: unitsAlive.get(f) ?? 0,
            structuresAlive: structuresAlive.get(f) ?? 0,
            wavesLaunched: c.wavesLaunched,
            capturesCompleted: c.capturesCompleted,
            constructionsCompleted: c.constructionsCompleted,
            roadSegmentsCompleted: c.roadSegmentsCompleted,
            lowestCoreHpBp: lowestCore.get(f) ?? -1,
            powerOutEntityTicks: c.powerOutEntityTicks,
            interceptedCycles: c.interceptedCycles,
            peakUnitsAlive: Math.max(c.peakUnitsAlive, unitsAlive.get(f) ?? 0),
            stock,
            lossesByTag: toSortedRecord(c.lossesByTag),
            capturesByTag: toSortedRecord(c.capturesByTag),
          };
        });

        return {
          ended: true,
          winner: outcome.winner,
          tick: toTick(outcome.tick),
          factions: factionSummaries,
        };
      });
    },
  };
}
