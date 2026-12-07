import { describe, expect, it } from 'vitest';
import {
  defineSnapshotChannel,
  FactionModifiersChannel,
  FactionUnlocksChannel,
} from '../core/index';
import { defineGridLayer, defineStat } from '../kernel/index';
import type { SimModule } from '../kernel/index';
import { createQueuedController, createSimulation } from '../kernel/index';
import { Faction, InWorld } from '../kernel/index';
import type { EntityHandle } from '../core/index';
import { baseConfig, F1 } from '../kernel/testing/helpers';
import { basePackManifest } from '../content/packs';
import { toFactionId } from '../core/index';
import type { MatchSetup, MatchSummary, WorkerToMain } from '../protocol/index';
import { MatchSummaryChannel } from '../protocol/index';
import { createWorkerHandler } from './worker-handler';
import type { Resolved } from './worker-handler';

const WriteLayer = defineGridLayer('frontline_td:test.wh.write', 'u8', { perFaction: false });
const ReadLayer = defineGridLayer('frontline_td:test.wh.read', 'i32', { perFaction: true });
const WRITE_KEY = 'frontline_td:test.wh.write';
const READ_KEY = `frontline_td:test.wh.read#${F1}`;

// Writes the global layer every tick and the per-faction layer only on odd
// ticks, so delta posts can be told apart.
function layerModule(): SimModule {
  return {
    id: 'frontline_td:test.wh',
    install(builder) {
      const write = builder.claimLayerWriter(WriteLayer);
      const read = builder.claimLayerWriter(ReadLayer);
      builder.system({
        id: 'frontline_td:test.wh.writer',
        phase: 'command',
        run(ctx) {
          const view = ctx.writeLayer(write);
          view[0] = ctx.tick;
          if (ctx.tick % 2 === 1) {
            const perFaction = ctx.writeLayer(read, F1);
            perFaction[1] = ctx.tick;
          }
        },
      });
    },
  };
}

function setup(local = true): MatchSetup {
  return {
    formatVersion: 1,
    packs: [basePackManifest()],
    seed: 7,
    factions: [
      { id: F1, controller: local ? 'local' : 'none', carryIn: { unlocks: [] } },
      { id: toFactionId(2), controller: 'none', carryIn: { unlocks: [] } },
    ],
    relations: [],
  };
}

function makeHandler(modules: SimModule[] = [layerModule()]) {
  const posted: WorkerToMain[] = [];
  let now = 0;
  const handler = createWorkerHandler({
    post: (message) => {
      posted.push(message);
    },
    resolve: (): Resolved => {
      const localQueue = createQueuedController(F1);
      const config = baseConfig({
        factions: [{ id: F1 }, { id: toFactionId(2) }],
        controllers: [localQueue],
      });
      const sim = createSimulation(config, modules);
      return { sim, localQueue, observer: F1, config, modules };
    },
    now: () => now,
  });
  return {
    posted,
    handler,
    advance: (ms: number) => {
      now += ms;
      handler.pump();
    },
    snapshots: () =>
      posted.filter((m): m is Extract<WorkerToMain, { kind: 'snapshot' }> => m.kind === 'snapshot'),
    errors: () =>
      posted.filter((m): m is Extract<WorkerToMain, { kind: 'error' }> => m.kind === 'error'),
    stats: () =>
      posted.filter((m): m is Extract<WorkerToMain, { kind: 'stats' }> => m.kind === 'stats'),
  };
}

describe('createWorkerHandler', () => {
  it('posts an error with launchFailed for an invalid setup and stamps sessionId', () => {
    const { handler, errors } = makeHandler();
    handler.onMessage({ kind: 'start', setup: { formatVersion: 2 }, sessionId: 3 });
    expect(errors()).toHaveLength(1);
    expect(errors()[0]).toMatchObject({
      kind: 'error',
      sessionId: 3,
      launchFailed: true,
    });
    expect(errors()[0]?.message).toContain('invalid match setup');

    // Handler remains unstarted so a valid start succeeds on sessionId 4.
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 4 });
    expect(errors()).toHaveLength(1);
  });

  it('a throwing resolve posts a launchFailed error instead of crashing the handler', () => {
    const posted: WorkerToMain[] = [];
    const handler = createWorkerHandler({
      post: (message) => {
        posted.push(message);
      },
      resolve: (): Resolved | { error: string } => {
        throw new Error('missing content: frontline_td:hive');
      },
      now: () => 0,
    });
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 2 });
    const errors = posted.filter((m) => m.kind === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      kind: 'error',
      sessionId: 2,
      launchFailed: true,
    });
    expect(errors[0]?.message).toContain('missing content');
    // The handler stays usable: a pump after the failed launch is a no-op.
    handler.pump();
    expect(posted.filter((m) => m.kind === 'error')).toHaveLength(1);
  });

  it('posts a launchFailed error when resolve returns { error }', () => {
    const posted: WorkerToMain[] = [];
    const handler = createWorkerHandler({
      post: (message) => {
        posted.push(message);
      },
      resolve: () => ({ error: 'unknown map' }),
      now: () => 0,
    });
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 5 });
    expect(posted).toEqual([
      { kind: 'error', sessionId: 5, message: 'unknown map', launchFailed: true },
    ]);
  });

  it('posts a launchFailed error stamped with message.sessionId on a second start', () => {
    const { handler, errors } = makeHandler();
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 2 });
    expect(errors()).toHaveLength(1);
    expect(errors()[0]?.sessionId).toBe(2);
    expect(errors()[0]?.launchFailed).toBe(true);
  });

  it('emits tick-0 snapshot unconditionally in launch() and posts stepped snapshot after pump', () => {
    const { handler, advance, snapshots } = makeHandler();
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    expect(snapshots()).toHaveLength(1);
    expect(snapshots()[0]?.sessionId).toBe(1);
    expect(snapshots()[0]?.snapshot.tick).toBe(0);
    advance(0);
    advance(100);
    expect(snapshots()).toHaveLength(2);
    expect(snapshots()[1]?.sessionId).toBe(1);
    expect(snapshots()[1]?.snapshot.tick).toBe(1);
  });

  it('throttles stats posts to 250 ms after initial launch stats', () => {
    const { handler, advance, stats } = makeHandler();
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 7 });
    // launch() immediately posts initial stats at t=0.
    expect(stats()).toHaveLength(1);
    expect(stats()[0]?.stats).toMatchObject({
      tick: 0,
      speedIndex: 1,
      paused: false,
      ackedSpeedSeq: 0,
      tickRate: 0,
    });
    advance(0);
    advance(250);
    advance(250);
    advance(120);
    expect(stats()).toHaveLength(3);
    expect(stats().every((m) => m.sessionId === 7)).toBe(true);
  });

  it('posts every layer on the first snapshot', () => {
    const { handler, snapshots } = makeHandler();
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    const layers = snapshots()[0]?.snapshot.layers ?? {};
    expect(Object.keys(layers).sort()).toEqual([READ_KEY, WRITE_KEY]);
  });

  it('posts only changed layers on later snapshots', () => {
    const { handler, advance, snapshots } = makeHandler();
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    advance(0);
    advance(50); // tick 0: write only
    advance(50); // tick 1: write + read changed
    advance(50); // tick 2: write only
    const first = snapshots()[0]?.snapshot.layers ?? {};
    expect(Object.keys(first).sort()).toEqual([READ_KEY, WRITE_KEY]);
    const tick0 = snapshots()[1]?.snapshot.layers ?? {};
    expect(Object.keys(tick0)).toEqual([WRITE_KEY]);
    const tick1 = snapshots()[2]?.snapshot.layers ?? {};
    expect(Object.keys(tick1).sort()).toEqual([READ_KEY, WRITE_KEY]);
    const tick2 = snapshots()[3]?.snapshot.layers ?? {};
    expect(Object.keys(tick2)).toEqual([WRITE_KEY]);
    expect(snapshots()).toHaveLength(4);
  });

  it('unions changed layers across ticks skipped between posts and syncs snapshot.changedLayers without leaking enemy layers', () => {
    const F2 = toFactionId(2);
    const enemyWriteMod: SimModule = {
      id: 'frontline_td:test.wh.enemy',
      install(builder) {
        const write = builder.claimLayerWriter(WriteLayer);
        const read = builder.claimLayerWriter(ReadLayer);
        builder.system({
          id: 'frontline_td:test.wh.enemy_writer',
          phase: 'command',
          run(ctx) {
            ctx.writeLayer(write)[0] = ctx.tick;
            // Write F1's per-faction layer on tick 1 only (intermediate tick in a 2-tick pump).
            if (ctx.tick === 1) {
              ctx.writeLayer(read, F1)[1] = ctx.tick;
            }
            // Write F2's private per-faction layer every tick — must NEVER appear for observer F1.
            ctx.writeLayer(read, F2)[0] = ctx.tick;
          },
        });
      },
    };
    const { handler, advance, snapshots } = makeHandler([enemyWriteMod]);
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    // First snapshot delivers all observer-visible layers and matches changedLayers.
    expect(snapshots()[0]?.snapshot.changedLayers).toEqual([READ_KEY, WRITE_KEY]);

    advance(0);
    advance(50); // tick 0 — write only (F2 layer hidden from F1)
    expect(Object.keys(snapshots()[1]?.snapshot.layers ?? {})).toEqual([WRITE_KEY]);
    expect(snapshots()[1]?.snapshot.changedLayers).toEqual([WRITE_KEY]);

    // Step ticks 1 and 2 in one pump: tick 1 wrote READ_KEY, tick 2 only wrote WRITE_KEY.
    // The merged wire snapshot must carry both keys in layers AND in changedLayers,
    // without leaking F2's private layer key.
    advance(100);
    const merged = snapshots()[2]?.snapshot;
    expect(Object.keys(merged?.layers ?? {}).sort()).toEqual([READ_KEY, WRITE_KEY]);
    expect(merged?.changedLayers).toEqual([READ_KEY, WRITE_KEY]);
  });

  it('never transfers kernel-held buffers: channel/layer arrays are copies', () => {
    // Channel returns the SAME typed array every snapshot (as a shared
    // live-state channel would); the posted snapshot must carry a copy and
    // the transfer list must never contain a kernel-held buffer.
    interface Chan {
      v: Float32Array;
    }
    const CH = defineSnapshotChannel<Chan>('frontline_td:testwh');
    const shared = new Float32Array(4);
    const channelModule: SimModule = {
      id: 'frontline_td:testwh',
      install(builder) {
        builder.snapshotChannel(CH, () => ({ v: shared }));
      },
    };
    const simBox: { current: ReturnType<typeof createSimulation> | null } = { current: null };
    const posts: WorkerToMain[] = [];
    const transfers: (Transferable[] | undefined)[] = [];
    let now = 0;
    const handler = createWorkerHandler({
      post: (message, transfer) => {
        posts.push(message);
        transfers.push(transfer);
      },
      resolve: (): Resolved | { error: string } => {
        const localQueue = createQueuedController(F1);
        const config = baseConfig({
          factions: [{ id: F1 }, { id: toFactionId(2) }],
          controllers: [localQueue],
        });
        const modules = [layerModule(), channelModule];
        simBox.current = createSimulation(config, modules);
        return { sim: simBox.current, localQueue, observer: F1, config, modules };
      },
      now: () => now,
    });
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    handler.pump(); // establishes the time baseline
    now += 50;
    handler.pump(); // runs tick 0 and posts the snapshot
    const snapIndex = posts.findIndex((m) => m.kind === 'snapshot');
    expect(snapIndex).toBeGreaterThanOrEqual(0);
    const message = posts[snapIndex];
    const transfer = transfers[snapIndex] ?? [];
    if (message === undefined || message.kind !== 'snapshot') {
      throw new Error('no snapshot posted');
    }
    const resolvedSim = simBox.current;
    if (resolvedSim === null) {
      throw new Error('sim was not created');
    }
    // No duplicate buffers in the transfer list.
    expect(new Set(transfer).size).toBe(transfer.length);
    // Buffers held by the kernel snapshot must not appear in the transfer.
    const kernel = resolvedSim.snapshot(F1);
    const kernelBuffers = new Set<ArrayBufferLike>();
    for (const layer of Object.values(kernel.layers)) {
      kernelBuffers.add(layer.buffer);
    }
    for (const value of Object.values(kernel.channels)) {
      for (const prop of Object.values(value as object)) {
        if (ArrayBuffer.isView(prop)) {
          kernelBuffers.add(prop.buffer);
        }
      }
    }
    for (const item of transfer) {
      expect(kernelBuffers.has(item as ArrayBuffer)).toBe(false);
    }
    // Posted channel array is a copy with identical contents.
    const posted = message.snapshot.channels[CH.id] as Chan | undefined;
    expect(posted?.v).not.toBe(shared);
    expect(Array.from(posted?.v ?? [])).toEqual(Array.from(shared));
    expect(transfer).toContain(posted?.v.buffer);
  });

  it('attaches the inspection for the current target to every snapshot', () => {
    let spawned: EntityHandle | null = null;
    const inspectModule: SimModule = {
      id: 'frontline_td:test.wh.inspect',
      install(builder) {
        builder.onStart((ctx) => {
          spawned = ctx.spawn([[Faction, { id: F1 }], [InWorld]]);
        });
        builder.inspector('frontline_td:test.wh.inspect.section', () => ({ tag: 'unit' }));
      },
    };
    const { handler, advance, snapshots } = makeHandler([layerModule(), inspectModule]);
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    expect(snapshots()[0]?.inspection).toBeNull();
    advance(0);
    advance(50);
    expect(snapshots()[1]?.inspection).toBeNull();
    handler.onMessage({ kind: 'inspect', handle: spawned });
    advance(50);
    const inspection = snapshots()[2]?.inspection;
    expect(inspection?.handle).toBe(spawned);
    expect(inspection?.sections['frontline_td:test.wh.inspect.section']).toEqual({
      tag: 'unit',
    });
    handler.onMessage({ kind: 'inspect', handle: null });
    advance(50);
    expect(snapshots()[3]?.inspection).toBeNull();
  });

  it('dispatches set_speed and toggle_pause without errors', () => {
    const { handler, advance, errors } = makeHandler();
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    handler.onMessage({ kind: 'toggle_pause' });
    advance(0);
    advance(200);
    handler.onMessage({ kind: 'set_speed', index: 3 });
    advance(100);
    expect(errors()).toHaveLength(0);
  });

  it('a pump exception posts one error and guards command, set_speed, and toggle_pause while crashed', () => {
    const crashing: SimModule = {
      id: 'frontline_td:test.wh.crash',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.wh.boom',
          phase: 'command',
          run(ctx) {
            if (ctx.tick >= 2) {
              throw new Error('boom');
            }
          },
        });
      },
    };
    const { handler, advance, errors, snapshots, stats } = makeHandler([layerModule(), crashing]);
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    advance(0);
    advance(50);
    advance(50);
    advance(50); // tick 2 throws here
    const before = snapshots().length;
    const statsBefore = stats().length;
    advance(50);
    advance(50); // crashed: no more snapshots, no more errors

    // Crashed guard: command, set_speed, and toggle_pause must not mutate sim or post stats/errors.
    handler.onMessage({ kind: 'command', command: { type: 'x', payload: {} } });
    handler.onMessage({ kind: 'set_speed', index: 2 });
    handler.onMessage({ kind: 'toggle_pause' });

    expect(errors()).toHaveLength(1);
    expect(errors()[0]?.sessionId).toBe(1);
    expect(errors()[0]?.message).toContain('boom');
    expect(snapshots()).toHaveLength(before);
    expect(stats()).toHaveLength(statsBefore);
  });

  it('omits unchanged FactionModifiers/FactionUnlocks channels, resends on epoch bump, and resets on restart', () => {
    const WhStat = defineStat('frontline_td:test.wh.stat');
    const epochMod: SimModule = {
      id: 'frontline_td:test.wh.epochs',
      install(builder) {
        const modDom = builder.claimModifierDomain('frontline_td:test.wh.mod');
        const unlockDom = builder.claimUnlockDomain('frontline_td:test.wh.unlock');
        builder.system({
          id: 'frontline_td:test.wh.epochs.sys',
          phase: 'orders',
          run(ctx) {
            if (ctx.tick === 2) {
              ctx.setModifierDomain(modDom, F1, [
                { stat: WhStat.id, op: 'add', value: 10, source: 'frontline_td:tech.a' },
              ]);
            }
            if (ctx.tick === 3) {
              ctx.setUnlockDomain(unlockDom, F1, ['frontline_td:unit.x']);
            }
          },
        });
      },
    };
    const { handler, advance, snapshots } = makeHandler([layerModule(), epochMod]);
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    // Initial tick-0 snapshot includes both channels at epoch 1.
    expect(snapshots()[0]?.sessionId).toBe(1);
    expect(snapshots()[0]?.snapshot.channels[FactionModifiersChannel.id]).toBeDefined();
    expect(snapshots()[0]?.snapshot.channels[FactionUnlocksChannel.id]).toBeDefined();

    advance(0);
    advance(50); // tick 0 -> epochs unchanged -> both omitted
    expect(snapshots()[1]?.snapshot.channels[FactionModifiersChannel.id]).toBeUndefined();
    expect(snapshots()[1]?.snapshot.channels[FactionUnlocksChannel.id]).toBeUndefined();

    advance(50); // tick 1 -> epochs unchanged -> both omitted
    expect(snapshots()[2]?.snapshot.channels[FactionModifiersChannel.id]).toBeUndefined();
    expect(snapshots()[2]?.snapshot.channels[FactionUnlocksChannel.id]).toBeUndefined();

    advance(50); // tick 2 -> modifierEpoch bumps -> modifier channel sent, unlock omitted
    expect(snapshots()[3]?.snapshot.channels[FactionModifiersChannel.id]).toMatchObject({
      epoch: 2,
    });
    expect(snapshots()[3]?.snapshot.channels[FactionUnlocksChannel.id]).toBeUndefined();

    advance(50); // tick 3 -> unlockEpoch bumps -> unlock channel sent, modifier omitted
    expect(snapshots()[4]?.snapshot.channels[FactionModifiersChannel.id]).toBeUndefined();
    expect(snapshots()[4]?.snapshot.channels[FactionUnlocksChannel.id]).toEqual({
      epoch: 2,
      unlocks: ['frontline_td:unit.x'],
    });

    // Restart resets tracked epochs, switches sessionId, and emits fresh tick-0 snapshot.
    handler.onMessage({ kind: 'restart', setup: setup(), sessionId: 2 });
    const restarted = snapshots()[5];
    expect(restarted?.sessionId).toBe(2);
    expect(restarted?.snapshot.channels[FactionModifiersChannel.id]).toMatchObject({ epoch: 1 });
    expect(restarted?.snapshot.channels[FactionUnlocksChannel.id]).toEqual({
      epoch: 1,
      unlocks: [],
    });
  });

  it('omits MatchSummaryChannel from posted snapshots until ended is true', () => {
    let ended = false;
    const summaryChannelMod: SimModule = {
      id: 'frontline_td:test.wh.summary',
      install(builder) {
        builder.snapshotChannel(MatchSummaryChannel, (ctx): MatchSummary => ({
          ended,
          winner: ended ? 1 : -1,
          tick: ctx.tick,
          factions: [],
        }));
      },
    };
    const { handler, advance, snapshots } = makeHandler([layerModule(), summaryChannelMod]);
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    expect(snapshots()[0]?.snapshot.channels[MatchSummaryChannel.id]).toBeUndefined();
    advance(0);
    advance(50); // tick 0: ended = false -> omitted
    expect(snapshots()[1]?.snapshot.channels[MatchSummaryChannel.id]).toBeUndefined();

    ended = true;
    advance(50); // tick 1: ended = true -> included
    expect(snapshots()[2]?.snapshot.channels[MatchSummaryChannel.id]).toEqual({
      ended: true,
      winner: 1,
      tick: 2,
      factions: [],
    });
  });

  it('posts immediate inspection updates when paused or after match ended', () => {
    const entityHolder: { handle: EntityHandle | null } = { handle: null };
    const inspectMod: SimModule = {
      id: 'frontline_td:test.wh.inspect',
      install(builder) {
        builder.onStart((ctx) => {
          entityHolder.handle = ctx.spawn([[Faction, { id: F1 }], [InWorld]]);
        });
      },
    };
    let endedFlag = false;
    const posted: WorkerToMain[] = [];
    let now = 0;
    const handler = createWorkerHandler({
      post: (message) => {
        posted.push(message);
      },
      resolve: (): Resolved | { error: string } => {
        const localQueue = createQueuedController(F1);
        const config = baseConfig({
          factions: [{ id: F1 }, { id: toFactionId(2) }],
          controllers: [localQueue],
        });
        const modules = [layerModule(), inspectMod];
        const sim = createSimulation(config, modules);
        return { sim, localQueue, observer: F1, config, modules, ended: () => endedFlag };
      },
      now: () => now,
    });

    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 9 });
    now += 0;
    handler.pump();
    now += 50;
    handler.pump(); // tick 0 posted; firstSnapshotPosted = true

    const target = entityHolder.handle;
    expect(target).not.toBeNull();
    if (target === null) {
      return;
    }

    // Active Pause: pump() no longer steps, inspect must still post immediately.
    handler.onMessage({ kind: 'set_speed', index: 0 });
    now += 50;
    handler.pump();
    const beforePause = posted.filter((m) => m.kind === 'inspection').length;
    handler.onMessage({ kind: 'inspect', handle: target });
    const afterPause = posted.filter((m) => m.kind === 'inspection');
    expect(afterPause).toHaveLength(beforePause + 1);
    expect(afterPause[afterPause.length - 1]).toMatchObject({
      kind: 'inspection',
      sessionId: 9,
      inspection: { handle: target },
    });

    // Clearing inspection while paused clears immediately.
    handler.onMessage({ kind: 'inspect', handle: null });
    const afterClear = posted.filter((m) => m.kind === 'inspection');
    expect(afterClear).toHaveLength(beforePause + 2);
    expect(afterClear[afterClear.length - 1]).toEqual({
      kind: 'inspection',
      sessionId: 9,
      inspection: null,
    });

    // Post-match ended: speed is running, ended() stops advance(), inspect still posts.
    handler.onMessage({ kind: 'set_speed', index: 1 });
    endedFlag = true;
    now += 50;
    handler.pump();
    handler.onMessage({ kind: 'inspect', handle: target });
    const afterEnded = posted.filter((m) => m.kind === 'inspection');
    expect(afterEnded).toHaveLength(beforePause + 3);
    expect(afterEnded[afterEnded.length - 1]).toMatchObject({
      kind: 'inspection',
      sessionId: 9,
      inspection: { handle: target },
    });
  });

  it('handles stop idempotently, ignores stale stop sessionId, and allows a clean start afterwards', () => {
    const { handler, advance, snapshots, stats, errors } = makeHandler();
    // Stopping before start posts no error.
    handler.onMessage({ kind: 'stop', sessionId: 1 });
    expect(errors()).toHaveLength(0);

    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 2 });
    advance(0);
    advance(50);
    expect(snapshots()).toHaveLength(2);
    expect(snapshots()[0]?.sessionId).toBe(2);
    expect(snapshots()[1]?.sessionId).toBe(2);

    // Stale stop (sessionId < activeSessionId) must not tear down the active session.
    handler.onMessage({ kind: 'stop', sessionId: 1 });
    advance(50);
    expect(snapshots()).toHaveLength(3);
    expect(snapshots()[2]?.sessionId).toBe(2);

    handler.onMessage({ kind: 'stop', sessionId: 3 });
    handler.onMessage({ kind: 'stop', sessionId: 4 });
    advance(500);
    expect(errors()).toHaveLength(0);
    expect(snapshots()).toHaveLength(3);
    // Only the initial stats from session 2 launch; stopped session posts no stats on pump.
    expect(stats()).toHaveLength(1);
    expect(stats()[0]?.sessionId).toBe(2);

    // Starting again after stop resets layer/epoch tracking and stamps the new sessionId.
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 5 });
    expect(errors()).toHaveLength(0);
    expect(snapshots()).toHaveLength(4);
    expect(snapshots()[3]?.sessionId).toBe(5);
    const restartedLayers = snapshots()[3]?.snapshot.layers ?? {};
    expect(Object.keys(restartedLayers).sort()).toEqual([READ_KEY, WRITE_KEY]);
    expect(snapshots()[3]?.snapshot.channels[FactionModifiersChannel.id]).toMatchObject({
      epoch: 1,
    });
    expect(snapshots()[3]?.snapshot.channels[FactionUnlocksChannel.id]).toEqual({
      epoch: 1,
      unlocks: [],
    });
  });

  it('delivers tick-0 snapshot and inspect when paused immediately after launch or already ended', () => {
    const entityHolder: { handle: EntityHandle | null } = { handle: null };
    const inspectMod: SimModule = {
      id: 'frontline_td:test.wh.tick0_inspect',
      install(builder) {
        builder.onStart((ctx) => {
          entityHolder.handle = ctx.spawn([[Faction, { id: F1 }], [InWorld]]);
        });
      },
    };
    const posted: WorkerToMain[] = [];
    const handler = createWorkerHandler({
      post: (m) => posted.push(m),
      resolve: (): Resolved | { error: string } => {
        const localQueue = createQueuedController(F1);
        const config = baseConfig({
          factions: [{ id: F1 }, { id: toFactionId(2) }],
          controllers: [localQueue],
        });
        const modules = [layerModule(), inspectMod];
        const sim = createSimulation(config, modules);
        // Already ended at tick 0.
        return { sim, localQueue, observer: F1, config, modules, ended: () => true };
      },
      now: () => 0,
    });
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    // Pause immediately before any pump runs.
    handler.onMessage({ kind: 'set_speed', index: 0, speedSeq: 1 });
    handler.pump();
    const snaps = posted.filter((m) => m.kind === 'snapshot');
    expect(snaps).toHaveLength(1);
    expect(snaps[0]?.kind === 'snapshot' && snaps[0].snapshot.tick).toBe(0);
    expect(entityHolder.handle).not.toBeNull();
    handler.onMessage({ kind: 'inspect', handle: entityHolder.handle });
    const inspections = posted.filter((m) => m.kind === 'inspection');
    expect(inspections).toHaveLength(1);
    expect(inspections[0]?.kind === 'inspection' && inspections[0].inspection?.handle).toBe(
      entityHolder.handle,
    );
    const statsMsgs = posted.filter((m) => m.kind === 'stats');
    expect(statsMsgs).toHaveLength(2);
    expect(statsMsgs[0]?.kind === 'stats' && statsMsgs[0].stats.ackedSpeedSeq).toBe(0);
    expect(statsMsgs[1]?.kind === 'stats' && statsMsgs[1].stats.ackedSpeedSeq).toBe(1);
    // Already-ended sim never activates the 62.5Hz pump.
    expect(handler.isActive()).toBe(false);
  });

  it('ignores inspect while host is null and resets inspectHandle across failed start to retry', () => {
    const entityHolder: { handle: EntityHandle | null } = { handle: null };
    const inspectMod: SimModule = {
      id: 'frontline_td:test.wh.stale_inspect',
      install(builder) {
        builder.onStart((ctx) => {
          entityHolder.handle = ctx.spawn([[Faction, { id: F1 }], [InWorld]]);
        });
      },
    };
    let shouldFail = true;
    const posted: WorkerToMain[] = [];
    const activeTransitions: boolean[] = [];
    const handler = createWorkerHandler({
      post: (m) => posted.push(m),
      onActiveChange: (a) => activeTransitions.push(a),
      resolve: (): Resolved | { error: string } => {
        if (shouldFail) {
          return { error: 'transient setup failure' };
        }
        const localQueue = createQueuedController(F1);
        const config = baseConfig({
          factions: [{ id: F1 }, { id: toFactionId(2) }],
          controllers: [localQueue],
        });
        const modules = [layerModule(), inspectMod];
        const sim = createSimulation(config, modules);
        return { sim, localQueue, observer: F1, config, modules };
      },
      now: () => 0,
    });
    expect(handler.isActive()).toBe(false);
    // Failed start -> host stays null.
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    expect(handler.isActive()).toBe(false);
    // In-flight inspect while host === null must be ignored and not leak into retry.
    handler.onMessage({ kind: 'inspect', handle: 1 as EntityHandle });
    expect(posted.filter((m) => m.kind === 'inspection')).toHaveLength(0);

    // Retry succeeds -> initial snapshot must have inspection: null (not handle 1).
    shouldFail = false;
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 2 });
    expect(handler.isActive()).toBe(true);
    const snap = posted.find((m) => m.kind === 'snapshot');
    expect(snap?.kind === 'snapshot' && snap.inspection).toBeNull();
    expect(entityHolder.handle).toBe(1);

    handler.onMessage({ kind: 'stop', sessionId: 3 });
    expect(handler.isActive()).toBe(false);
    expect(activeTransitions).toEqual([true, false]);
  });

  it('stops pump and 4Hz probes when paused or match ends, resumes cleanly without catch-up burst, and never activates an already-ended launch', () => {
    let probeCalls = 0;
    const probeMod: SimModule = {
      id: 'frontline_td:test.wh.probe_counter',
      install(builder) {
        builder.probe('frontline_td:test.wh.probe_count', () => {
          probeCalls += 1;
          return probeCalls;
        });
      },
    };
    let endedAtTick: number | null = 3;
    const posted: WorkerToMain[] = [];
    const activeTransitions: boolean[] = [];
    let now = 0;
    const handler = createWorkerHandler({
      post: (m) => posted.push(m),
      onActiveChange: (a) => activeTransitions.push(a),
      resolve: (): Resolved => {
        const localQueue = createQueuedController(F1);
        const config = baseConfig({
          factions: [{ id: F1 }, { id: toFactionId(2) }],
          controllers: [localQueue],
        });
        const modules = [layerModule(), probeMod];
        const sim = createSimulation(config, modules);
        return {
          sim,
          localQueue,
          observer: F1,
          config,
          modules,
          ended: () => endedAtTick !== null && sim.tick >= endedAtTick,
        };
      },
      now: () => now,
    });

    // Launch normal match: emits tick-0 snapshot + initial stats, activates pump.
    handler.onMessage({ kind: 'start', setup: setup(), sessionId: 1 });
    expect(handler.isActive()).toBe(true);
    expect(activeTransitions).toEqual([true]);
    expect(posted.filter((m) => m.kind === 'stats')).toHaveLength(1);

    // Step 1 tick (tick 0 -> tick 1).
    handler.pump();
    now += 50;
    handler.pump();
    expect(posted.filter((m) => m.kind === 'snapshot')).toHaveLength(2);

    // Pause: posts stats with tickRate: 0 and deactivates pump.
    handler.onMessage({ kind: 'toggle_pause', speedSeq: 1 });
    expect(handler.isActive()).toBe(false);
    expect(activeTransitions).toEqual([true, false]);
    const statsAfterPause = posted.filter((m) => m.kind === 'stats');
    const pauseStats = statsAfterPause[statsAfterPause.length - 1];
    expect(pauseStats?.kind === 'stats' && pauseStats.stats.paused).toBe(true);
    expect(pauseStats?.kind === 'stats' && pauseStats.stats.tickRate).toBe(0);

    // While paused for 5 seconds, manual pump() calls run 0 probes and emit 0 stats/snapshots.
    const probesBeforeIdle = probeCalls;
    const statsBeforeIdle = statsAfterPause.length;
    const snapsBeforeIdle = posted.filter((m) => m.kind === 'snapshot').length;
    for (let k = 0; k < 20; k++) {
      now += 250;
      handler.pump();
    }
    expect(probeCalls).toBe(probesBeforeIdle);
    expect(posted.filter((m) => m.kind === 'stats')).toHaveLength(statsBeforeIdle);
    expect(posted.filter((m) => m.kind === 'snapshot')).toHaveLength(snapsBeforeIdle);

    // Commands submitted during active pause are still accepted cleanly.
    handler.onMessage({ kind: 'command', command: { type: 'frontline_td:noop', payload: {} } });
    expect(posted.filter((m) => m.kind === 'error')).toHaveLength(0);

    // Unpause: reactivates pump and anchors clock so the 5s paused gap does not burst ticks.
    handler.onMessage({ kind: 'toggle_pause', speedSeq: 2 });
    expect(handler.isActive()).toBe(true);
    expect(activeTransitions).toEqual([true, false, true]);
    now += 50;
    handler.pump();
    // Only 1 tick stepped (tick 1 -> tick 2), NOT 5 catch-up ticks.
    const snapsAfterResume = posted.filter((m) => m.kind === 'snapshot');
    const resumeSnap = snapsAfterResume[snapsAfterResume.length - 1];
    expect(resumeSnap?.kind === 'snapshot' && resumeSnap.snapshot.tick).toBe(1);

    // Next tick (tick 2 -> tick 3) triggers matchEnded: posts final snapshot + tickRate:0 stats and stops pump.
    now += 50;
    handler.pump();
    expect(handler.isActive()).toBe(false);
    expect(activeTransitions).toEqual([true, false, true, false]);
    const statsAtEnd = posted.filter((m) => m.kind === 'stats');
    const endStats = statsAtEnd[statsAtEnd.length - 1];
    expect(endStats?.kind === 'stats' && endStats.stats.tick).toBe(3);
    expect(endStats?.kind === 'stats' && endStats.stats.tickRate).toBe(0);

    // After matchEnded, pump() runs 0 probes and posts 0 stats.
    const probesAtEnd = probeCalls;
    const statsCountAtEnd = statsAtEnd.length;
    now += 1000;
    handler.pump();
    expect(probeCalls).toBe(probesAtEnd);
    expect(posted.filter((m) => m.kind === 'stats')).toHaveLength(statsCountAtEnd);

    // Restart into an already-ended match: active stays false (never toggles to true).
    endedAtTick = 0;
    const transitionsBeforeRestart = activeTransitions.length;
    handler.onMessage({ kind: 'restart', setup: setup(), sessionId: 2 });
    expect(handler.isActive()).toBe(false);
    expect(activeTransitions).toHaveLength(transitionsBeforeRestart);
  });
});
