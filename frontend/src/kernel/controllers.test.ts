// Controller save/load: a controller's private state is serialized into
// the sim save keyed by faction, restored before the first step, and a
// save/restore mid-match reproduces the uninterrupted run's hash.
import { describe, expect, it } from 'vitest';
import { defineSnapshotChannel } from '../core/index';
import type { Serializable } from '../core/index';
import { createQueuedController } from './controllers';
import { CONTROLLER_STREAM_ID } from './internals';
import { createSimulation, restoreSimulation } from './simulation';
import { SpawnCommand, createExerciseModule, EXERCISE_RNG } from './testing/exercise';
import { baseConfig, F1, F2 } from './testing/helpers';
import type { Controller, SimConfig, SimModule } from './types';

// Stateful test controller: issues one spawn every `period` decides,
// driven entirely by its own counter — no state outside save/load.
function createCountingController(period: number): Controller {
  let decides = 0;
  return {
    faction: F1,
    save() {
      return { decides };
    },
    load(data: Serializable) {
      decides = (data as { decides: number }).decides;
    },
    decide(input) {
      decides += 1;
      if (decides % period === 0) {
        input.issue(SpawnCommand.type, { count: 1 });
      }
    },
  };
}

function config(): SimConfig {
  return baseConfig({
    rngStreams: [
      { id: EXERCISE_RNG, purpose: 'exercise test module' },
      { id: CONTROLLER_STREAM_ID, purpose: 'controller decisions' },
    ],
    controllers: [createCountingController(5)],
  });
}

const TICKS = 40;
const SAVE_AT = 17;

describe('controller save/load', () => {
  it('controller state enters the save and survives restore with identical hash', () => {
    const simA = createSimulation(config(), [createExerciseModule()]);
    let save: ReturnType<typeof simA.serialize> | null = null;
    for (let t = 0; t < TICKS; t++) {
      if (t === SAVE_AT) {
        save = simA.serialize();
      }
      simA.step();
    }
    expect(save).not.toBeNull();
    const savedControllers = (
      save as unknown as { controllerStates: Record<string, { decides: number }> }
    ).controllerStates;
    expect(savedControllers[String(F1)]?.decides).toBe(SAVE_AT);

    const simB = restoreSimulation(config(), [createExerciseModule()], save ?? {});
    for (let t = SAVE_AT; t < TICKS; t++) {
      simB.step();
    }
    expect(simB.tick).toBe(simA.tick);
    expect(simB.hash()).toBe(simA.hash());
  });

  it('a controller without save/load restores cleanly too', () => {
    const bare = baseConfig({ controllers: [{ faction: F1, decide: () => undefined }] });
    const simA = createSimulation(bare, [createExerciseModule()]);
    for (let t = 0; t < 10; t++) {
      simA.step();
    }
    const simB = restoreSimulation(bare, [createExerciseModule()], simA.serialize());
    simA.step();
    simB.step();
    expect(simB.hash()).toBe(simA.hash());
  });

  it('builds controller snapshots lazily: QueuedController never builds and periodic controllers build only on active ticks', () => {
    const ProbeChannel = defineSnapshotChannel<{ built: number }>('frontline_td:test.ctrl.lazy');
    let buildCount = 0;
    const mod: SimModule = {
      id: 'frontline_td:test.ctrl.lazy_mod',
      install(builder) {
        builder.snapshotChannel(ProbeChannel, () => {
          buildCount += 1;
          return { built: buildCount };
        });
      },
    };
    const queued = createQueuedController(F1);
    queued.push({ type: 'frontline_td:nope', payload: {} });
    const periodicTicks: number[] = [];
    const periodic: Controller = {
      faction: F2,
      decide(input) {
        if (input.tick % 5 !== 0) {
          return;
        }
        // Reading snapshot twice within one decide() must reuse the cached snapshot.
        const s1 = input.snapshot;
        const s2 = input.snapshot;
        expect(s1).toBe(s2);
        periodicTicks.push(input.tick);
      },
    };
    const sim = createSimulation(
      baseConfig({
        factions: [{ id: F1 }, { id: F2 }],
        controllers: [queued, periodic],
      }),
      [mod],
    );
    for (let t = 0; t < 12; t++) {
      sim.step();
    }
    // Periodic controller accessed snapshot on ticks 0, 5, 10 (3 builds total);
    // QueuedController triggered 0 builds.
    expect(periodicTicks).toEqual([0, 5, 10]);
    expect(buildCount).toBe(3);
  });

  it('lazy tick-0 snapshot does not leak a rejection emitted earlier in the same decide()', () => {
    let seenEventsCount = -1;
    const ctrl: Controller = {
      faction: F1,
      decide(input) {
        if (input.tick === 0) {
          input.issue('frontline_td:unknown.cmd', {});
          seenEventsCount = input.snapshot.events.length;
        }
      },
    };
    const sim = createSimulation(baseConfig({ controllers: [ctrl] }), []);
    sim.step();
    expect(seenEventsCount).toBe(0);
    // The rejection still lands on tick 0's completed snapshot.
    expect(sim.snapshot(F1).events).toHaveLength(1);
  });
});
