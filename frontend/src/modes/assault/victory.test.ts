// Focused unit tests for assault victory, shared outcome/waves slots, and
// pending-despawn / hp<=0 core checks (independent of logistics sim internals).
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../content/index';
import type { ResolvedMap } from '../../content/index';
import { readChannel, toFactionId } from '../../core/index';
import type { EntityHandle } from '../../core/index';
import { Health } from '../../features/combat/sim/index';
import { Core, Structure } from '../../features/construction/sim/index';
import type { LogisticsModule } from '../../features/logistics/sim/index';
import { SquadsLaunched } from '../../features/squads/protocol';
import { Faction, InWorld, createSimulation, restoreSimulation } from '../../kernel/index';
import type { SimConfig, SimModule } from '../../kernel/index';
import { must } from '../../testing/index';
import { AssaultChannel, MatchSummaryChannel, assaultModules } from './index';
import { createAssaultProbesModule } from './probes';
import { createAssaultSummaryModule, createAssaultWavesSlot } from './summary';
import { createVictoryModule, createVictoryOutcomeSlot } from './victory';

const DB = loadContent();
const F1 = toFactionId(1);
const F2 = toFactionId(2);
const GROUND = must(DB.surfaces.byId('frontline_td:ground'), 'ground').index;
const W = 8;
const H = 8;
const MAP: ResolvedMap = {
  id: 'frontline_td:test.victory' as ResolvedMap['id'],
  index: 996,
  width: W,
  height: H,
  points: {},
  grid: {
    width: W,
    height: H,
    heights: new Uint8Array(W * H).fill(1),
    surfaces: new Uint16Array(W * H).fill(GROUND),
    ramps: new Uint8Array(W * H).fill(0),
  },
};

function stubLogistics(): LogisticsModule {
  return {
    id: 'frontline_td:test.stub_logistics',
    install() {},
    stockOf: () => [],
    energyBp: () => 0xffff,
    covered: () => false,
    linkPath: () => null,
    hadInterceptedLink: () => false,
    blockersChanged() {},
  } as unknown as LogisticsModule;
}

function baseSimConfig(): SimConfig {
  return {
    seed: 1,
    factions: [
      { id: F1, vision: 'omniscient' },
      { id: F2, vision: 'omniscient' },
    ],
    relations: [{ a: F1, b: F2, relation: 'hostile' }],
    grid: { width: W, height: H },
    rngStreams: [],
    controllers: [],
  };
}

describe('assault victory and shared slots', () => {
  it('skips cores queued for despawn on the exact time-limit check tick and declares winner', () => {
    let f2Core: EntityHandle | null = null;
    const coreMod: SimModule = {
      id: 'frontline_td:test.victory.cores_despawn',
      install(builder) {
        builder.ownComponent(Structure);
        builder.ownComponent(Core);
        builder.ownComponent(Health);
        builder.onStart((ctx) => {
          ctx.spawn([
            [Structure],
            [Core],
            [Faction, { id: F1 }],
            [InWorld],
            [Health, { hp: 100, max: 100 }],
          ]);
          f2Core = ctx.spawn([
            [Structure],
            [Core],
            [Faction, { id: F2 }],
            [InWorld],
            [Health, { hp: 100, max: 100 }],
          ]);
        });
        builder.system({
          id: 'frontline_td:test.victory.despawn_at_limit',
          phase: 'resolve',
          run(ctx) {
            if (ctx.tick === 20 && f2Core !== null) {
              ctx.despawn(f2Core);
            }
          },
        });
      },
    };
    const mods = [
      coreMod,
      ...assaultModules(
        { db: DB, map: MAP, factions: [F1, F2], logistics: stubLogistics() },
        { timeLimitTicks: 20 },
      ),
    ];
    const sim = createSimulation(baseSimConfig(), mods);
    for (let t = 0; t <= 20; t++) {
      sim.step();
    }
    expect(readChannel(sim.snapshot(F1), AssaultChannel)).toMatchObject({
      ended: 1,
      winner: F1,
      tick: 20,
    });
    expect(readChannel(sim.snapshot(F1), MatchSummaryChannel)).toMatchObject({
      ended: true,
      winner: F1,
      tick: 20,
    });
  });

  it('skips cores with hp <= 0 on the exact time-limit check tick even before despawn', () => {
    let f2Core: EntityHandle | null = null;
    const coreMod: SimModule = {
      id: 'frontline_td:test.victory.cores_zero_hp',
      install(builder) {
        builder.ownComponent(Structure);
        builder.ownComponent(Core);
        const healthW = builder.claimWriter(Health);
        builder.onStart((ctx) => {
          ctx.spawn([
            [Structure],
            [Core],
            [Faction, { id: F1 }],
            [InWorld],
            [Health, { hp: 100, max: 100 }],
          ]);
          f2Core = ctx.spawn([
            [Structure],
            [Core],
            [Faction, { id: F2 }],
            [InWorld],
            [Health, { hp: 100, max: 100 }],
          ]);
        });
        builder.system({
          id: 'frontline_td:test.victory.zero_hp_at_limit',
          phase: 'resolve',
          run(ctx) {
            if (ctx.tick === 20 && f2Core !== null) {
              const id = ctx.resolve(f2Core);
              if (id !== null) {
                ctx.write(healthW).hp[id] = 0;
              }
            }
          },
        });
      },
    };
    const mods = [
      coreMod,
      ...assaultModules(
        { db: DB, map: MAP, factions: [F1, F2], logistics: stubLogistics() },
        { timeLimitTicks: 20 },
      ),
    ];
    const sim = createSimulation(baseSimConfig(), mods);
    for (let t = 0; t <= 20; t++) {
      sim.step();
    }
    expect(readChannel(sim.snapshot(F1), AssaultChannel)).toMatchObject({
      ended: 1,
      winner: F1,
      tick: 20,
    });
  });

  it('pairs outcome and waves slots regardless of registration order and isolates restoreSimulation reuse', () => {
    const coreMod: SimModule = {
      id: 'frontline_td:test.victory.order_cores',
      install(builder) {
        builder.ownComponent(Structure);
        builder.ownComponent(Core);
        builder.onStart((ctx) => {
          ctx.spawn([[Structure], [Core], [Faction, { id: F1 }], [InWorld]]);
          ctx.spawn([[Structure], [Core], [Faction, { id: F2 }], [InWorld]]);
        });
        builder.system({
          id: 'frontline_td:test.victory.emit_waves',
          phase: 'orders',
          emits: [SquadsLaunched],
          run(ctx) {
            if (ctx.tick === 5 || ctx.tick === 15) {
              ctx.emit(SquadsLaunched, { squad: ctx.tick, faction: F2, x: 4, y: 4 });
            }
          },
        });
      },
    };
    const outcomeSlot = createVictoryOutcomeSlot();
    const wavesSlot = createAssaultWavesSlot();
    const logistics = stubLogistics();
    // Deliberately reversed order: summary -> probes -> victory.
    const sharedMods: SimModule[] = [
      coreMod,
      createAssaultSummaryModule(DB, logistics, [F1, F2], outcomeSlot, wavesSlot),
      createAssaultProbesModule(DB, logistics, [F1, F2], wavesSlot),
      createVictoryModule({ timeLimitTicks: 20 }, outcomeSlot),
    ];

    const simA = createSimulation(baseSimConfig(), sharedMods);
    for (let t = 0; t < 10; t++) {
      simA.step();
    }
    expect(simA.probes()[`frontline_td:assault.waves.f${F2}`]).toBe(1);

    const savedAt10 = simA.serialize();
    const simB = restoreSimulation(baseSimConfig(), sharedMods, savedAt10);
    // Advance simB to tick 20 (hits tick 15 wave + time-limit draw); simA stays at tick 10.
    for (let t = 0; t <= 10; t++) {
      simB.step();
    }
    expect(simB.probes()[`frontline_td:assault.waves.f${F2}`]).toBe(2);
    expect(readChannel(simB.snapshot(F1), MatchSummaryChannel)).toMatchObject({
      ended: true,
      winner: -1,
      tick: 20,
    });
    expect(
      readChannel(simB.snapshot(F1), MatchSummaryChannel)?.factions.find((f) => f.faction === F2)
        ?.wavesLaunched,
    ).toBe(2);

    // simA must remain uncontaminated at tick 10 with 1 wave and unended.
    expect(simA.probes()[`frontline_td:assault.waves.f${F2}`]).toBe(1);
    expect(readChannel(simA.snapshot(F1), MatchSummaryChannel)?.ended).toBe(false);

    // Restore an already-ended sim and immediately read MatchSummaryChannel without stepping.
    const restoredEnded = restoreSimulation(baseSimConfig(), sharedMods, simB.serialize());
    expect(readChannel(restoredEnded.snapshot(F1), MatchSummaryChannel)).toMatchObject({
      ended: true,
      winner: -1,
      tick: 20,
    });
    expect(restoredEnded.probes()[`frontline_td:assault.waves.f${F2}`]).toBe(2);
  });
});
