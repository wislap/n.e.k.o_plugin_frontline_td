import { afterEach, describe, expect, it, vi } from 'vitest';
import { configurePauseCommandAdapter, usePauseCommandStore } from './pause-command-store';
import { configurePausePlanAdapter, usePausePlanStore } from './pause-plan-store';
import type { SimClient } from './sim-client';

function makeStubSimClient(tick = 42): SimClient {
  return {
    snapshots: () => ({
      latest: { tick },
      prev: null,
      latestAtMs: 0,
      prevAtMs: 0,
    }),
  } as unknown as SimClient;
}

describe('pause-plan-store & pause-command-store fail-fast adapter invariants', () => {
  afterEach(() => {
    configurePausePlanAdapter(null);
    configurePauseCommandAdapter(null);
    usePausePlanStore.getState().reset();
    usePauseCommandStore.getState().reset();
  });

  it('throws on unconfigured PausePlanStore.flush without wiping queued placements or handle ops', () => {
    configurePausePlanAdapter(null);
    const store = usePausePlanStore.getState();
    store.addPlacement({
      kindId: 'power_node',
      x: 4,
      y: 6,
      w: 2,
      h: 2,
      blueprint: true,
      activate: true,
      queuedAtTick: 10,
    });
    store.toggleCancel(99);

    const client = makeStubSimClient(20);
    expect(() => {
      usePausePlanStore.getState().flush(client);
    }).toThrow(/configurePausePlanAdapter/);

    // Queued drafts and history remain intact (never silently marked flushed or wiped).
    const afterFail = usePausePlanStore.getState();
    expect(afterFail.placements).toHaveLength(1);
    expect(afterFail.placements[0]?.flushed).toBe(false);
    expect(afterFail.cancels).toEqual([99]);
    expect(afterFail.history).toHaveLength(2);

    const submitFlushCommands = vi.fn();
    configurePausePlanAdapter({
      canDirectPlace: () => false,
      submitFlushCommands,
    });
    usePausePlanStore.getState().flush(client);

    expect(submitFlushCommands).toHaveBeenCalledTimes(1);
    const afterFlush = usePausePlanStore.getState();
    expect(afterFlush.placements[0]?.flushed).toBe(true);
    expect(afterFlush.placements[0]?.flushedAtTick).toBe(20);
    expect(afterFlush.cancels).toEqual([]);
    expect(afterFlush.history).toEqual([]);
  });

  it('throws on unconfigured PauseCommandStore.flush without wiping queued squad or unit plans', () => {
    configurePauseCommandAdapter(null);
    usePauseCommandStore.getState().queueOrders({
      snapshot: null,
      squads: [7],
      plainUnits: [13],
      x: 32,
      y: 48,
      guard: false,
      append: false,
      tick: 12,
    });

    const client = makeStubSimClient(25);
    expect(() => {
      usePauseCommandStore.getState().flush(client);
    }).toThrow(/configurePauseCommandAdapter/);

    const afterFail = usePauseCommandStore.getState();
    expect(afterFail.squadPlans).toHaveLength(1);
    expect(afterFail.squadPlans[0]?.flushed).toBe(false);
    expect(afterFail.unitPlans).toHaveLength(1);
    expect(afterFail.unitPlans[0]?.flushed).toBe(false);
    expect(afterFail.history).toHaveLength(1);

    const submitFlushCommands = vi.fn();
    configurePauseCommandAdapter({
      maxSquadWaypoints: 8,
      maxUnitWaypoints: 8,
      existingSquadCount: () => 0,
      existingUnitCount: () => 0,
      submitFlushCommands,
    });
    usePauseCommandStore.getState().flush(client);

    expect(submitFlushCommands).toHaveBeenCalledTimes(1);
    const afterFlush = usePauseCommandStore.getState();
    expect(afterFlush.squadPlans[0]?.flushed).toBe(true);
    expect(afterFlush.squadPlans[0]?.flushedAtTick).toBe(25);
    expect(afterFlush.unitPlans[0]?.flushed).toBe(true);
    expect(afterFlush.history).toEqual([]);
  });
});
