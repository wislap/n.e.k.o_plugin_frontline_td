import { describe, expect, it } from 'vitest';
import { createSimulation, restoreSimulation } from './simulation';
import { defineComponent } from './components';
import { defineEvent } from '../core/index';
import { defineGridLayer } from './layers';
import { defineModifier, defineStat, isModifierRef } from './stats';
import { InWorld } from './contracts';
import type { SimModule } from './types';
import { baseConfig, F1, F2 } from './testing/helpers';
import { EXERCISE_RNG } from './testing/exercise';

const OnStartMarker = defineComponent('frontline_td:test.onstart.marker', { v: 'i32' });
const TestEventA = defineEvent<{ n: number }>('frontline_td:test.onstart.ev', 'all');

const Fog = defineGridLayer('frontline_td:test.fog', 'u8', { perFaction: true });

describe('kernel misc', () => {
  it('snapshots expose all observer-visible layers plus a changedLayers list', () => {
    const mod: SimModule = {
      id: 'frontline_td:test.layers',
      install(builder) {
        const fog = builder.claimLayerWriter(Fog);
        builder.system({
          id: 'frontline_td:test.fogwriter',
          phase: 'capture_fog',
          run(ctx) {
            if (ctx.tick === 0) {
              const layer = ctx.writeLayer(fog, F1);
              layer[0] = 7;
            }
          },
        });
      },
    };
    const sim = createSimulation(baseConfig(), [mod]);
    sim.step();
    const first = sim.snapshot(F1);
    // Full observer view: the per-faction layer is always present (read-only
    // reference); changedLayers carries the delta information.
    expect(Object.keys(first.layers)).toEqual(['frontline_td:test.fog#1']);
    expect(first.layers['frontline_td:test.fog#1']?.[0]).toBe(7);
    expect(first.changedLayers).toEqual(['frontline_td:test.fog#1']);
    expect(sim.changedLayers()).toEqual(first.changedLayers);
    sim.step();
    const second = sim.snapshot(F1);
    expect(Object.keys(second.layers)).toEqual(['frontline_td:test.fog#1']);
    expect(second.changedLayers).toEqual([]);
  });

  it('defineGridLayer rejects a duplicate id with different shape', () => {
    expect(() => defineGridLayer('frontline_td:test.fog', 'i32', { perFaction: true })).toThrow(
      /already defined/,
    );
    expect(() => defineGridLayer('frontline_td:test.fog', 'u8', { perFaction: false })).toThrow(
      /already defined/,
    );
    // Identical redefinition returns the exact same instance (static module-level defs).
    const sameFog = defineGridLayer('frontline_td:test.fog', 'u8', { perFaction: true });
    expect(sameFog).toBe(Fog);
  });

  it('snapshot.changedLayers filters per-faction layers to the observer', () => {
    const GlobalLayer = defineGridLayer('frontline_td:test.global_vis', 'u8', {
      perFaction: false,
    });
    const mod: SimModule = {
      id: 'frontline_td:test.obs_layers',
      install(builder) {
        const fogW = builder.claimLayerWriter(Fog);
        const globalW = builder.claimLayerWriter(GlobalLayer);
        builder.system({
          id: 'frontline_td:test.obs_layers.sys',
          phase: 'capture_fog',
          run(ctx) {
            if (ctx.tick === 0) {
              ctx.writeLayer(globalW)[0] = 1;
              ctx.writeLayer(fogW, F2)[0] = 9;
            } else if (ctx.tick === 1) {
              ctx.writeLayer(fogW, F1)[0] = 3;
              ctx.writeLayer(fogW, F2)[0] = 4;
            }
          },
        });
      },
    };
    const sim = createSimulation(baseConfig({ factions: [{ id: F1 }, { id: F2 }] }), [mod]);
    sim.step();
    const s1t0 = sim.snapshot(F1);
    const s2t0 = sim.snapshot(F2);
    // Tick 0 wrote global + F2's fog: F1 must NOT see F2's private layer key.
    expect(s1t0.changedLayers).toEqual(['frontline_td:test.global_vis']);
    expect(s2t0.changedLayers).toEqual(['frontline_td:test.fog#2', 'frontline_td:test.global_vis']);
    for (const key of s1t0.changedLayers) {
      expect(Object.hasOwn(s1t0.layers, key)).toBe(true);
    }

    sim.step();
    const s1t1 = sim.snapshot(F1);
    const s2t1 = sim.snapshot(F2);
    expect(s1t1.changedLayers).toEqual(['frontline_td:test.fog#1']);
    expect(s2t1.changedLayers).toEqual(['frontline_td:test.fog#2']);
  });

  it('defineComponent and defineModifier are idempotent on compatible shapes and protect ModifierRef identity', () => {
    const Comp = defineComponent('frontline_td:test.idem.comp', { a: 'i32', b: 'f64' });
    // Key order differences are still compatible and return the exact same ref.
    const CompSame = defineComponent('frontline_td:test.idem.comp', { b: 'f64', a: 'i32' });
    expect(CompSame).toBe(Comp);
    expect(() => defineComponent('frontline_td:test.idem.comp', { a: 'u32', b: 'f64' })).toThrow(
      /already defined/,
    );

    const IdemStat = defineStat('frontline_td:test.idem.stat');
    const Mod = defineModifier('frontline_td:test.idem.mod', IdemStat, 'add');
    const ModAgain = defineModifier('frontline_td:test.idem.mod', IdemStat, 'add');
    expect(ModAgain).toBe(Mod);
    // Redefining the modifier id via defineComponent must return the ModifierRef intact.
    const CompAsMod = defineComponent('frontline_td:test.idem.mod', { value: 'i32' });
    expect(CompAsMod).toBe(Mod);
    expect(isModifierRef(CompAsMod)).toBe(true);

    // A plain component with { value: 'i32' } cannot be hijacked by defineModifier.
    defineComponent('frontline_td:test.idem.plain', { value: 'i32' });
    expect(() => defineModifier('frontline_td:test.idem.plain', IdemStat, 'add')).toThrow(
      /conflicts/,
    );
  });

  it('system registration validates everyTicks and offset', () => {
    const mod = (spec: { everyTicks?: number; offset?: number }): SimModule => ({
      id: 'frontline_td:test.throttle2',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.throttle2.sys',
          phase: 'orders',
          ...spec,
          run() {},
        });
      },
    });
    expect(() => createSimulation(baseConfig(), [mod({ everyTicks: 0 })])).toThrow(/everyTicks/);
    expect(() => createSimulation(baseConfig(), [mod({ everyTicks: 1.5 })])).toThrow(/everyTicks/);
    expect(() => createSimulation(baseConfig(), [mod({ everyTicks: 3, offset: 3 })])).toThrow(
      /offset/,
    );
    expect(() => createSimulation(baseConfig(), [mod({ everyTicks: 3, offset: -1 })])).toThrow(
      /offset/,
    );
  });

  it('ctx.rng throws for undeclared streams', () => {
    const mod: SimModule = {
      id: 'frontline_td:test.rngr',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.rngr.sys',
          phase: 'orders',
          run(ctx) {
            ctx.rng('frontline_td:undeclared');
          },
        });
      },
    };
    const sim = createSimulation(baseConfig(), [mod]);
    expect(() => {
      sim.step();
    }).toThrow(/undeclared rng stream/);
  });

  it('declared rng streams are reachable and deterministic', () => {
    const draws: number[] = [];
    const mod: SimModule = {
      id: 'frontline_td:test.rngr2',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.rngr2.sys',
          phase: 'orders',
          run(ctx) {
            draws.push(ctx.rng(EXERCISE_RNG)[0] ?? 0);
          },
        });
      },
    };
    const a = createSimulation(baseConfig(), [mod]);
    a.step();
    draws.splice(0);
    const b = createSimulation(baseConfig(), [mod]);
    b.step();
    expect(draws).toHaveLength(1);
  });

  it('everyTicks/offset throttle system runs', () => {
    const runs: number[] = [];
    const mod: SimModule = {
      id: 'frontline_td:test.throttle',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.throttle.sys',
          phase: 'orders',
          everyTicks: 3,
          offset: 1,
          run(ctx) {
            runs.push(ctx.tick);
          },
        });
      },
    };
    const sim = createSimulation(baseConfig(), [mod]);
    for (let t = 0; t < 8; t++) {
      sim.step();
    }
    expect(runs).toEqual([1, 4, 7]);
  });

  it('zero modules: 100 deterministic ticks with built-in probes', () => {
    const make = () => createSimulation(baseConfig({ controllers: [] }), []);
    const a = make();
    const b = make();
    for (let t = 0; t < 100; t++) {
      a.step();
      b.step();
    }
    expect(a.hash()).toBe(b.hash());
    expect(a.probes()['frontline_td:kernel.tick']).toBe(100);
    expect(a.probes()['frontline_td:kernel.entities']).toBe(0);
  });

  it('onStart hooks run in order, can spawn, and forbid emit/read/schedule', () => {
    const Marker = OnStartMarker;
    const order: number[] = [];
    const modA: SimModule = {
      id: 'frontline_td:test.onstart.a',
      install(builder) {
        builder.onStart((ctx) => {
          order.push(1);
          ctx.spawn([[Marker, { v: 1 }]]);
          expect(() => {
            ctx.emit(TestEventA, { n: 1 });
          }).toThrow(/onStart/);
          expect(() => {
            ctx.schedule('frontline_td:test.noeffect', 1, {}, []);
          }).toThrow(/onStart/);
        });
      },
    };
    const modB: SimModule = {
      id: 'frontline_td:test.onstart.b',
      install(builder) {
        builder.onStart(() => {
          order.push(2);
        });
      },
    };
    const sim = createSimulation(baseConfig(), [modA, modB]);
    expect(order).toEqual([1, 2]);
    // The spawn queued inside onStart was applied before tick 0.
    expect(sim.probes()['frontline_td:kernel.entities']).toBe(1);
  });

  it('onPostStart runs once after onStart -> applyStructural -> onAfterStructural, allows layer/component writes, forbids structural/channel/domain ops, and skips step/restore', () => {
    const PostLayer = defineGridLayer('frontline_td:test.poststart.layer', 'u8', {
      perFaction: true,
    });
    const order: string[] = [];
    let postStartRuns = 0;
    let seenEntityCount = -1;
    let seenMarkerValue = -1;

    const makeMod = (): SimModule => ({
      id: 'frontline_td:test.poststart',
      install(builder) {
        const markerW = builder.claimWriter(OnStartMarker);
        const layerW = builder.claimLayerWriter(PostLayer);
        const modDomain = builder.claimModifierDomain('frontline_td:test.poststart.mod');
        const unlockDomain = builder.claimUnlockDomain('frontline_td:test.poststart.unlock');
        let spawned = 0 as ReturnType<
          Parameters<Parameters<typeof builder.onStart>[0]>[0]['spawn']
        >;

        builder.onStart((ctx) => {
          order.push('onStart');
          spawned = ctx.spawn([[OnStartMarker, { v: 10 }]]);
        });
        builder.onAfterStructural((ctx) => {
          order.push('onAfterStructural');
          const view = ctx.write(markerW);
          for (const id of ctx.query([OnStartMarker])) {
            view.v[id] = (view.v[id] ?? 0) + 5;
          }
        });
        builder.onPostStart((ctx) => {
          order.push('onPostStart');
          postStartRuns += 1;
          const ids = ctx.query([OnStartMarker]);
          seenEntityCount = ids.length;
          seenMarkerValue = ctx.read(OnStartMarker).v[ids[0] ?? 0] ?? -1;
          // Allowed: component & grid layer writes (e.g. tick-0 vision).
          ctx.write(markerW).v[ids[0] ?? 0] = seenMarkerValue + 1;
          ctx.writeLayer(layerW, F1)[0] = 42;

          // Forbidden inside onPostStart.
          expect(() => ctx.spawn([[InWorld]])).toThrow(/onPostStart/);
          expect(() => {
            ctx.despawn(spawned);
          }).toThrow(/onPostStart/);
          expect(() => {
            ctx.addComponent(markerW, spawned);
          }).toThrow(/onPostStart/);
          expect(() => {
            ctx.removeComponent(markerW, spawned);
          }).toThrow(/onPostStart/);
          expect(() => {
            ctx.emit(TestEventA, { n: 1 });
          }).toThrow(/onPostStart/);
          expect(() => ctx.read(TestEventA)).toThrow(/onPostStart/);
          expect(() => {
            ctx.schedule('frontline_td:test.fx', 1, null, []);
          }).toThrow(/onPostStart/);
          expect(() => {
            ctx.reject('no');
          }).toThrow(/onPostStart/);
          expect(() => {
            ctx.setModifierDomain(modDomain, F1, []);
          }).toThrow(/onPostStart/);
          expect(() => {
            ctx.clearModifierDomain(modDomain);
          }).toThrow(/onPostStart/);
          expect(() => {
            ctx.setUnlockDomain(unlockDomain, F1, []);
          }).toThrow(/onPostStart/);
        });
      },
    });

    const cfg = baseConfig({ factions: [{ id: F1 }, { id: F2 }] });
    const sim = createSimulation(cfg, [makeMod()]);
    expect(order).toEqual(['onStart', 'onAfterStructural', 'onPostStart']);
    expect(postStartRuns).toBe(1);
    expect(seenEntityCount).toBe(1);
    expect(seenMarkerValue).toBe(15);
    // Layer written in onPostStart is captured in pre-tick-0 snapshot and cleared before tick 0.
    const snap0 = sim.snapshot(F1);
    expect(snap0.layers['frontline_td:test.poststart.layer#1']?.[0]).toBe(42);
    expect(snap0.changedLayers).toEqual(['frontline_td:test.poststart.layer#1']);

    // Stepping runs onAfterStructural, NOT onPostStart.
    sim.step();
    expect(postStartRuns).toBe(1);
    expect(sim.snapshot(F1).changedLayers).toEqual([]);

    // Restoring does NOT run onPostStart.
    const saved = sim.serialize();
    const restored = restoreSimulation(cfg, [makeMod()], saved);
    expect(postStartRuns).toBe(1);
    expect(restored.snapshot(F1).layers['frontline_td:test.poststart.layer#1']?.[0]).toBe(42);
  });

  it('builder.factions exposes the exact same per-simulation reference as ctx.factions()', () => {
    const installed: (readonly number[])[] = [];
    const observed: (readonly number[])[] = [];
    const mod: SimModule = {
      id: 'frontline_td:test.builder_factions',
      install(builder) {
        const ref = builder.factions;
        installed.push(ref);
        builder.onPostStart((ctx) => {
          expect(ctx.factions()).toBe(ref);
        });
        builder.probe('frontline_td:test.builder_factions.probe', (ctx) => {
          observed.push(ctx.factions());
          expect(ctx.factions()).toBe(ref);
          return ctx.factions().length;
        });
      },
    };
    const cfg = baseConfig({ factions: [{ id: F2 }, { id: F1 }] });
    const simA = createSimulation(cfg, [mod]);
    const simB = createSimulation(cfg, [mod]);
    const simRestored = restoreSimulation(cfg, [mod], simA.serialize());

    expect(simA.probes()['frontline_td:test.builder_factions.probe']).toBe(2);
    expect(simB.probes()['frontline_td:test.builder_factions.probe']).toBe(2);
    expect(simRestored.probes()['frontline_td:test.builder_factions.probe']).toBe(2);
    expect(installed).toHaveLength(3);
    expect(observed).toHaveLength(3);
    expect(installed[0]).toEqual([F1, F2]);
    expect(installed[0]).toBe(observed[0]);
    expect(installed[1]).toBe(observed[1]);
    expect(installed[2]).toBe(observed[2]);
    expect(installed[0]).not.toBe(installed[1]);
    expect(installed[0]).not.toBe(installed[2]);
    expect(installed[1]).not.toBe(installed[2]);
  });
});
