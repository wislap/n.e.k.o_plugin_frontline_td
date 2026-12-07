// Assault victory module (mode-owned, symmetric): every 20 ticks a
// non-neutral faction with zero operational Core structures is
// eliminated; when at most one remains the match ends — `assault.ended`
// records the winner (−1 = draw) and tick in serialized state and on
// the `assault.state` channel so the runtime can stop stepping. A
// match time limit ends in a draw. The rule never names factions.
import type { EntityId, FactionId } from '../../core/index';
import { TICKS_PER_SECOND } from '../../core/index';
import { Health } from '../../features/combat/sim/index';
import { Core, Structure } from '../../features/construction/sim/index';
import { Faction, InWorld } from '../../kernel/index';
import type { SimModule, SystemContext } from '../../kernel/index';
import {
  AssaultChannel,
  AssaultEliminated,
  AssaultEnded,
  DirectorBreather,
  DirectorWaveCap,
} from './protocol';

const CHECK_PERIOD = 20;
const DEFAULT_LIMIT_TICKS = 40 * 60 * TICKS_PER_SECOND;

export interface VictoryOptions {
  // Match time limit in ticks (tests pass a short one).
  timeLimitTicks?: number;
}

export interface VictoryOutcome {
  readonly ended: boolean;
  readonly winner: number;
  readonly tick: number;
}

// Per-simulation outcome reader bridge created locally inside assaultModules()
// and keyed directly by builder.factions / ctx.factions() (unique per
// SimInternals) so reusing SimModule[] across createSimulation()/restoreSimulation()
// or mounting arbitrary consumer counts never leaks or cross-wires.
export interface VictoryOutcomeRef {
  register(key: readonly FactionId[], read: () => VictoryOutcome): void;
  read(ctx: SystemContext): VictoryOutcome;
}

const UNENDED_OUTCOME: VictoryOutcome = { ended: false, winner: -1, tick: 0 };

export function createVictoryOutcomeRef(): VictoryOutcomeRef {
  const bySim = new WeakMap<readonly FactionId[], () => VictoryOutcome>();
  return {
    register(key, read) {
      bySim.set(key, read);
    },
    read(ctx) {
      return bySim.get(ctx.factions())?.() ?? UNENDED_OUTCOME;
    },
  };
}

interface VictoryEnv {
  eliminated: Set<number>;
  ended: { winner: number; tick: number } | null;
}

export function createVictoryModule(
  options: VictoryOptions = {},
  outcomeRef?: VictoryOutcomeRef,
): SimModule {
  const limit = options.timeLimitTicks ?? DEFAULT_LIMIT_TICKS;
  return {
    id: 'frontline_td:assault.victory',
    install(builder) {
      const env: VictoryEnv = { eliminated: new Set(), ended: null };
      const readEnv = (): VictoryOutcome => ({
        ended: env.ended !== null,
        winner: env.ended?.winner ?? -1,
        tick: env.ended?.tick ?? 0,
      });
      outcomeRef?.register(builder.factions, readEnv);

      builder.bindStat(DirectorWaveCap, () => false);
      builder.bindStat(DirectorBreather, () => false);
      builder.state('frontline_td:assault.victory', {
        save: () => ({
          eliminated: [...env.eliminated].sort((a, b) => a - b),
          ended: env.ended,
        }),
        load(data) {
          const raw = data as {
            eliminated: number[];
            ended: { winner: number; tick: number } | null;
          };
          env.eliminated = new Set(raw.eliminated);
          env.ended = raw.ended;
        },
      });

      builder.snapshotChannel(AssaultChannel, () => ({
        ended: env.ended === null ? 0 : 1,
        winner: env.ended?.winner ?? -1,
        tick: env.ended?.tick ?? 0,
        eliminated: [...env.eliminated].sort((a, b) => a - b),
      }));

      builder.system({
        id: 'frontline_td:assault.victory.check',
        phase: 'capture_fog',
        everyTicks: CHECK_PERIOD,
        emits: [AssaultEliminated, AssaultEnded],
        run(ctx) {
          if (env.ended !== null) {
            return;
          }
          // Participants: factions that have at least one hostile
          // relation — a faction neutral to everyone is not in the war.
          const factions = ctx.factions();
          const participants = factions.filter((f) =>
            factions.some((o) => o !== f && ctx.isHostile(f, o)),
          );
          const core = new Map<number, number>();
          const healthRead = ctx.read(Health);
          const factionRead = ctx.read(Faction);
          for (const id of ctx.query([Structure, Core, Faction, InWorld])) {
            const eid = id as EntityId;
            // Skip cores killed in this tick's resolve/despawn phase before
            // tick-end structural removal so a core destroyed on the exact
            // time-limit tick does not wrongly trigger a draw.
            if (ctx.isPendingDespawn(eid)) {
              continue;
            }
            if (ctx.has(Health, eid) && (healthRead.hp[eid] ?? 0) <= 0) {
              continue;
            }
            const f = factionRead.id[eid] ?? 0;
            core.set(f, (core.get(f) ?? 0) + 1);
          }
          for (const f of participants) {
            if (!env.eliminated.has(f) && (core.get(f) ?? 0) === 0) {
              env.eliminated.add(f);
              ctx.emit(AssaultEliminated, { faction: f });
            }
          }
          const alive = participants.filter((f) => !env.eliminated.has(f));
          // Why not check pairwise hostility for allied multi-faction victory: ADR 0035
          // intentionally models victory as <=1 surviving participant with a scalar winner;
          // allied team victory requires a protocol/ADR schema change.
          if (alive.length <= 1) {
            const winner = alive[0] ?? -1;
            env.ended = { winner, tick: ctx.tick };
            ctx.emit(AssaultEnded, { winner, tick: ctx.tick });
            return;
          }
          if (ctx.tick >= limit) {
            env.ended = { winner: -1, tick: ctx.tick };
            ctx.emit(AssaultEnded, { winner: -1, tick: ctx.tick });
          }
        },
      });
    },
  };
}
