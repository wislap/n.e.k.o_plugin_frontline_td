import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SimClient } from '../../../client/sim-client';
import { resetPauseUndoSeq } from '../../../client/pause-undo';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { MoveCommand, MoveOrdersChannel } from '../../movement/protocol';
import { usePausePlanStore } from '../../construction/ui/index';
import { SquadsChannel, SquadsOrder } from '../protocol';
import { usePauseCommandStore } from './pause-command-plan';

function fakeClient(tick = 10): {
  client: SimClient;
  submitted: { type: string; payload: unknown }[];
} {
  const submitted: { type: string; payload: unknown }[] = [];
  const client: SimClient = {
    start: vi.fn(),
    restart: vi.fn(),
    stop: vi.fn(),
    isRunning: () => true,
    submit: (cmd) => {
      submitted.push(cmd);
    },
    setSpeedIndex: vi.fn(),
    togglePause: vi.fn(),
    snapshots: () => ({
      previous: null,
      latest: {
        tick: toTick(tick),
        observer: toFactionId(1),
        channels: {},
        events: [],
        layers: {},
        changedLayers: [],
      },
      receivedAt: 0,
      intervalMs: 0,
    }),
    inspect: vi.fn(),
    inspection: () => null,
    eventsSince: () => ({ events: [], cursor: 0 }),
    subscribe: () => () => undefined,
  };
  return { client, submitted };
}

function makeSnapshot(): Snapshot {
  return {
    tick: toTick(10),
    observer: toFactionId(1),
    channels: {
      [SquadsChannel.id]: {
        squads: [
          {
            id: 3,
            faction: 1,
            memberCount: 2,
            strength: 2,
            order: { kind: 'advance', x: 10, y: 10, radius: 0 },
            phase: 'moving',
            centroid: { x: 4, y: 4 },
            waypoints: [{ kind: 'advance', x: 15, y: 10 }],
          },
        ],
      },
      [MoveOrdersChannel.id]: {
        orders: [{ handle: 41, targetX: 9, targetY: 9, waypoints: [] }],
      },
    },
    events: [],
    layers: {},
    changedLayers: [],
  };
}

describe('usePauseCommandStore', () => {
  beforeEach(() => {
    usePauseCommandStore.getState().reset();
    usePausePlanStore.getState().reset();
    resetPauseUndoSeq();
  });

  it('queues replace/append paused plans, enforces cap, undoes step-by-step, and flushes atomically', () => {
    const snap = makeSnapshot();
    const store = usePauseCommandStore.getState();

    // Append onto squad 3 (already has 1 active + 1 queued = 2) and unit 41 (1 active = 1).
    const r1 = store.queueOrders({
      snapshot: snap,
      squads: [3],
      plainUnits: [41, 42],
      x: 20,
      y: 12,
      guard: false,
      append: true,
      tick: 10,
    });
    expect(r1).toEqual({ applied: true, capped: false });
    expect(usePauseCommandStore.getState().squadPlans[0]?.mode).toBe('append');
    expect(usePauseCommandStore.getState().unitPlans).toHaveLength(2);
    expect(usePauseCommandStore.getState().unitPlans.find((u) => u.handle === 42)?.mode).toBe(
      'replace',
    );

    const r2 = store.queueOrders({
      snapshot: snap,
      squads: [3],
      plainUnits: [41, 42],
      x: 25,
      y: 14,
      guard: true,
      append: true,
      tick: 10,
    });
    expect(r2).toEqual({ applied: true, capped: false });
    expect(usePauseCommandStore.getState().squadPlans[0]?.waypoints).toEqual([
      { kind: 'advance', x: 20, y: 12 },
      { kind: 'guard', x: 25, y: 14, radius: 6 },
    ]);

    // Undo second step restores first step.
    expect(usePauseCommandStore.getState().undo()).toBe(true);
    expect(usePauseCommandStore.getState().squadPlans[0]?.waypoints).toEqual([
      { kind: 'advance', x: 20, y: 12 },
    ]);

    // Flush submits SquadsOrder + batched MoveCommand and marks flushedAtTick.
    const { client, submitted } = fakeClient(10);
    usePauseCommandStore.getState().flush(client);
    expect(submitted).toEqual([
      {
        type: SquadsOrder.type,
        payload: { squad: 3, kind: 'advance', x: 20, y: 12, append: true },
      },
      {
        type: MoveCommand.type,
        payload: { units: [41], x: 20, y: 12, append: true },
      },
      {
        type: MoveCommand.type,
        payload: { units: [42], x: 20, y: 12 },
      },
    ]);
    expect(usePauseCommandStore.getState().pendingCount()).toBe(0);

    // Prunes only at currentTick >= flushedAtTick + 2.
    usePauseCommandStore.getState().pruneExecuted(11);
    expect(usePauseCommandStore.getState().squadPlans).toHaveLength(1);
    usePauseCommandStore.getState().pruneExecuted(12);
    expect(usePauseCommandStore.getState().squadPlans).toHaveLength(0);
    expect(usePauseCommandStore.getState().unitPlans).toHaveLength(0);
  });

  it('orders chronological undo sequences across construction pause-plan and command pause-plan', () => {
    const plan = usePausePlanStore.getState();
    const cmd = usePauseCommandStore.getState();

    plan.addPlacement({
      kindId: 'frontline_td:depot',
      x: 1,
      y: 1,
      w: 2,
      h: 2,
      blueprint: true,
      activate: false,
      queuedAtTick: 5,
    });
    const seq1 = usePausePlanStore.getState().lastHistorySeq();

    cmd.queueOrders({
      snapshot: null,
      squads: [1],
      plainUnits: [],
      x: 8,
      y: 8,
      guard: false,
      append: false,
      facing: { hx: 0, hy: 1 },
      tick: 5,
    });
    const seq2 = usePauseCommandStore.getState().lastHistorySeq();
    expect(seq2).toBeGreaterThan(seq1);

    const { client, submitted } = fakeClient(5);
    cmd.flush(client);
    expect(submitted).toEqual([
      {
        type: SquadsOrder.type,
        payload: { squad: 1, kind: 'advance', x: 8, y: 8, hx: 0, hy: 1 },
      },
    ]);
  });

  it('bumps monotonic revision on togglePlacementMode and beyond MAX_HISTORY=128', () => {
    const plan = usePausePlanStore.getState();
    const id = plan.addPlacement({
      kindId: 'frontline_td:turret',
      x: 3,
      y: 3,
      w: 1,
      h: 1,
      blueprint: true,
      activate: false,
      queuedAtTick: 1,
    });
    expect(id).not.toBeNull();
    const revBeforeToggle = usePausePlanStore.getState().revision;
    if (id !== null) {
      plan.togglePlacementMode(id);
    }
    expect(usePausePlanStore.getState().revision).toBeGreaterThan(revBeforeToggle);

    const cmd = usePauseCommandStore.getState();
    for (let i = 0; i < 130; i++) {
      cmd.queueOrders({
        snapshot: null,
        squads: [1],
        plainUnits: [],
        x: 5 + (i % 10),
        y: 5,
        guard: false,
        append: false,
        tick: 1,
      });
    }
    expect(usePauseCommandStore.getState().history.length).toBe(128);
    const revAtCap = usePauseCommandStore.getState().revision;
    cmd.queueOrders({
      snapshot: null,
      squads: [1],
      plainUnits: [],
      x: 12,
      y: 12,
      guard: false,
      append: false,
      tick: 1,
    });
    expect(usePauseCommandStore.getState().history.length).toBe(128);
    expect(usePauseCommandStore.getState().revision).toBe(revAtCap + 1);
  });

  it('isolates flushed plans from undo history so pruneExecuted followed by undo never resurrects zombie routes', () => {
    const cmd = usePauseCommandStore.getState();

    // Queue order A at tick 10 and flush it (flushed: true, flushedAtTick: 10).
    cmd.queueOrders({
      snapshot: null,
      squads: [3],
      plainUnits: [41],
      x: 10,
      y: 10,
      guard: false,
      append: false,
      tick: 10,
    });
    const { client } = fakeClient(10);
    cmd.flush(client);
    expect(usePauseCommandStore.getState().squadPlans).toHaveLength(1);
    expect(usePauseCommandStore.getState().squadPlans[0]?.flushed).toBe(true);
    expect(usePauseCommandStore.getState().unitPlans).toHaveLength(1);
    expect(usePauseCommandStore.getState().unitPlans[0]?.flushed).toBe(true);

    // At tick 11 (before pruneExecuted), re-pause and queue order B1 and B2.
    cmd.queueOrders({
      snapshot: null,
      squads: [3],
      plainUnits: [41],
      x: 20,
      y: 20,
      guard: false,
      append: false,
      tick: 11,
    });
    cmd.queueOrders({
      snapshot: null,
      squads: [3],
      plainUnits: [41],
      x: 30,
      y: 30,
      guard: true,
      append: true,
      tick: 11,
    });
    expect(usePauseCommandStore.getState().squadPlans).toHaveLength(2);
    expect(usePauseCommandStore.getState().unitPlans).toHaveLength(2);

    // Worker tick 12 arrives and prunes the executed flushed plan A.
    cmd.pruneExecuted(12);
    expect(usePauseCommandStore.getState().squadPlans).toHaveLength(1);
    expect(usePauseCommandStore.getState().squadPlans[0]?.flushed).toBe(false);
    expect(usePauseCommandStore.getState().unitPlans).toHaveLength(1);
    expect(usePauseCommandStore.getState().unitPlans[0]?.flushed).toBe(false);

    // First undo reverts B2 -> B1 without resurrecting A.
    expect(usePauseCommandStore.getState().undo()).toBe(true);
    expect(usePauseCommandStore.getState().squadPlans).toHaveLength(1);
    expect(usePauseCommandStore.getState().squadPlans[0]?.flushed).toBe(false);
    expect(usePauseCommandStore.getState().squadPlans[0]?.waypoints).toEqual([
      { kind: 'advance', x: 20, y: 20 },
    ]);
    expect(usePauseCommandStore.getState().unitPlans).toHaveLength(1);
    expect(usePauseCommandStore.getState().unitPlans[0]?.flushed).toBe(false);

    // Second undo reverts B1 -> empty without resurrecting A.
    expect(usePauseCommandStore.getState().undo()).toBe(true);
    expect(usePauseCommandStore.getState().squadPlans).toEqual([]);
    expect(usePauseCommandStore.getState().unitPlans).toEqual([]);
  });

  it('preserves still-in-flight flushed plans when undoing before pruneExecuted', () => {
    const cmd = usePauseCommandStore.getState();
    cmd.queueOrders({
      snapshot: null,
      squads: [5],
      plainUnits: [],
      x: 4,
      y: 4,
      guard: false,
      append: false,
      tick: 10,
    });
    const { client } = fakeClient(10);
    cmd.flush(client);

    cmd.queueOrders({
      snapshot: null,
      squads: [5],
      plainUnits: [],
      x: 9,
      y: 9,
      guard: false,
      append: false,
      tick: 11,
    });
    expect(usePauseCommandStore.getState().undo()).toBe(true);
    expect(usePauseCommandStore.getState().squadPlans).toHaveLength(1);
    expect(usePauseCommandStore.getState().squadPlans[0]?.flushed).toBe(true);
    expect(usePauseCommandStore.getState().squadPlans[0]?.waypoints).toEqual([
      { kind: 'advance', x: 4, y: 4 },
    ]);
  });
});
