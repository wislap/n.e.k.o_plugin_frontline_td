import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRuntimeStore } from '../../../client/runtime-store';
import { useSelectionStore } from '../../../client/selection-store';
import { resetClientState } from '../../../client/session';
import type { SimClient, SnapshotPair } from '../../../client/sim-client';
import { loadContent } from '../../../content/index';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import {
  STATE_BLUEPRINT,
  STATE_WAITING,
  StructuresChannel,
  type ConstructionStructures,
} from '../protocol';
import { activateSelectedBlueprints, deactivateSelectedBlueprints } from './pause-actions';
import { usePausePlanStore } from './pause-plan';

const db = loadContent();
const TURRET = db.structures.byId('frontline_td:turret');
if (TURRET === undefined) {
  throw new Error('turret missing');
}
const TURRET_INDEX = TURRET.index;

function makePausedClient(handles: number[], states: number[]): SimClient {
  const structures: ConstructionStructures = {
    handles: Float64Array.from(handles),
    kind: Uint16Array.from(handles.map(() => TURRET_INDEX)),
    x: Uint16Array.from(handles.map((_, i) => i * 2)),
    y: Uint16Array.from(handles.map(() => 2)),
    faction: Uint16Array.from(handles.map(() => 1)),
    state: Uint8Array.from(states),
    progressBp: Uint16Array.from(handles.map(() => 0)),
    hpBp: Uint16Array.from(handles.map(() => 10000)),
    paidCostBp: Uint32Array.from(handles.map(() => 0)),
  };
  const latest: Snapshot = {
    tick: toTick(10),
    observer: toFactionId(1),
    channels: { [StructuresChannel.id]: structures },
    events: [],
    layers: {},
    changedLayers: [],
  };
  return {
    snapshots: (): SnapshotPair => ({ previous: null, latest, receivedAt: 0, intervalMs: 0 }),
    submit: vi.fn(),
  } as unknown as SimClient;
}

describe('pause-actions batch atomicity', () => {
  beforeEach(() => {
    resetClientState();
    useRuntimeStore.getState().setStats({
      tick: toTick(10),
      tickRate: 0,
      speedIndex: 0,
      paused: true,
      ackedSpeedSeq: 1,
      entityCount: 0,
      systems: [],
      probes: {},
    });
  });

  afterEach(() => {
    resetClientState();
  });

  it('records one atomic history entry when activating mixed waiting(deactivated) and blueprint handles', () => {
    const client = makePausedClient(
      [10, 11, 12, 13],
      [STATE_WAITING, STATE_WAITING, STATE_BLUEPRINT, STATE_BLUEPRINT],
    );
    // Pre-queue deactivates for waiting handles 10 and 11.
    usePausePlanStore.getState().queueDeactivates([10, 11]);
    const historyBefore = usePausePlanStore.getState().history.length;

    const notifications = vi.fn();
    const unsub = usePausePlanStore.subscribe(notifications);

    useSelectionStore.getState().setSelection(new Set([10, 11, 12, 13]), false);
    activateSelectedBlueprints(client, db);
    unsub();

    const stateAfter = usePausePlanStore.getState();
    expect(stateAfter.deactivates).toEqual([]);
    expect(stateAfter.activates).toEqual([12, 13]);
    expect(stateAfter.history.length).toBe(historyBefore + 1);
    expect(notifications).toHaveBeenCalledTimes(1);

    // Single Ctrl+Z reverts both the un-deactivated waiting handles and activated blueprints.
    expect(usePausePlanStore.getState().undo()).toBe(true);
    const stateUndone = usePausePlanStore.getState();
    expect(stateUndone.deactivates).toEqual([10, 11]);
    expect(stateUndone.activates).toEqual([]);
  });

  it('records one atomic history entry when deactivating mixed blueprint(activated) and waiting handles', () => {
    const client = makePausedClient(
      [20, 21, 22, 23],
      [STATE_BLUEPRINT, STATE_BLUEPRINT, STATE_WAITING, STATE_WAITING],
    );
    // Pre-queue activates for blueprint handles 20 and 21.
    usePausePlanStore.getState().queueActivates([20, 21]);
    const historyBefore = usePausePlanStore.getState().history.length;

    const notifications = vi.fn();
    const unsub = usePausePlanStore.subscribe(notifications);

    useSelectionStore.getState().setSelection(new Set([20, 21, 22, 23]), false);
    deactivateSelectedBlueprints(client, db);
    unsub();

    const stateAfter = usePausePlanStore.getState();
    expect(stateAfter.activates).toEqual([]);
    expect(stateAfter.deactivates).toEqual([22, 23]);
    expect(stateAfter.history.length).toBe(historyBefore + 1);
    expect(notifications).toHaveBeenCalledTimes(1);

    // Single Ctrl+Z reverts the entire batch atomically.
    expect(usePausePlanStore.getState().undo()).toBe(true);
    const stateUndone = usePausePlanStore.getState();
    expect(stateUndone.activates).toEqual([20, 21]);
    expect(stateUndone.deactivates).toEqual([]);
  });
});
