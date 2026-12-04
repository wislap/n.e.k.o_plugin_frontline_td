import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useInspectorStore } from '../../../client/inspector-store';
import { useRuntimeStore } from '../../../client/runtime-store';
import { resetClientState } from '../../../client/session';
import type { SimClient, SnapshotPair } from '../../../client/sim-client';
import { loadContent } from '../../../content/index';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { SERVICE_LAYER_ID } from '../../logistics/protocol';
import { TERRAIN_BLOCKED_LAYER_ID } from '../../terrain/protocol';
import {
  ActivateCommand,
  CancelCommand,
  DeactivateCommand,
  PlaceCommand,
  STATE_BLUEPRINT,
  STATE_DEMOLISHING,
  STATE_OPERATIONAL,
  STATE_RUIN,
  STATE_SITE,
  STATE_WAITING,
  StructuresChannel,
} from '../protocol';
import { evaluatePlacement } from '../rules/index';
import { submitOrQueueCancel } from './pause-actions';
import { freedHandlesForSnapshot, usePausePlanStore } from './pause-plan';

function makeSnapshot(
  tick: number,
  rows: { handle: number; state: number; faction?: number }[],
): Snapshot {
  const n = rows.length;
  return {
    tick: toTick(tick),
    observer: toFactionId(1),
    channels: {
      [StructuresChannel.id]: {
        handles: Float64Array.from(rows.map((r) => r.handle)),
        kind: new Uint16Array(n),
        x: new Uint16Array(n),
        y: new Uint16Array(n),
        faction: Uint16Array.from(rows.map((r) => r.faction ?? 1)),
        state: Uint8Array.from(rows.map((r) => r.state)),
        progressBp: new Uint16Array(n),
        hpBp: new Uint16Array(n),
        paidCostBp: new Uint32Array(n),
      },
    },
    events: [],
    layers: {},
    changedLayers: [],
  };
}

function fakeClient(): { client: SimClient; submitted: { type: string; payload: unknown }[] } {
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
    snapshots: (): SnapshotPair => ({
      previous: null,
      latest: null,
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

describe('PausePlanStore (editable active-pause planning buffer)', () => {
  beforeEach(() => {
    resetClientState();
  });

  afterEach(() => {
    resetClientState();
  });

  it('adds, dedupes overlaps, removes drafts locally, and supports undo', () => {
    const store = usePausePlanStore.getState();
    const id1 = store.addPlacement({
      kindId: 'frontline_td:station',
      x: 10,
      y: 10,
      w: 2,
      h: 2,
      blueprint: false,
      activate: false,
      queuedAtTick: 5,
    });
    expect(id1).toBeGreaterThan(0);

    // Overlapping draft at (11,11) is rejected cleanly.
    const dup = store.addPlacement({
      kindId: 'frontline_td:turret',
      x: 11,
      y: 11,
      w: 1,
      h: 1,
      blueprint: true,
      activate: true,
      queuedAtTick: 5,
    });
    expect(dup).toBeNull();

    const id2 = store.addPlacement({
      kindId: 'frontline_td:turret',
      x: 14,
      y: 10,
      w: 1,
      h: 1,
      blueprint: true,
      activate: true,
      queuedAtTick: 5,
    });
    expect(id2).toBeGreaterThan(0);
    expect(usePausePlanStore.getState().placements).toHaveLength(2);

    // Undo reverts the second placement while leaving the first intact.
    expect(store.undo()).toBe(true);
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    expect(usePausePlanStore.getState().placements[0]?.x).toBe(10);

    // Right-click / demolish hit removes remaining draft immediately.
    expect(store.removePlacementAt(11.5, 11.5)).toBe(true);
    expect(usePausePlanStore.getState().placements).toHaveLength(0);
    expect(store.undo()).toBe(false);
  });

  it('keeps cancel/activate/deactivate mutually exclusive and reverts handle patches on undo', () => {
    const store = usePausePlanStore.getState();
    expect(store.toggleActivate(101)).toBe('added');
    expect(usePausePlanStore.getState().activates).toEqual([101]);

    // Switching same handle to cancel drops it from activates.
    expect(store.toggleCancel(101)).toBe('added');
    expect(usePausePlanStore.getState().cancels).toEqual([101]);
    expect(usePausePlanStore.getState().activates).toEqual([]);

    // Undo restores the previous activate list.
    expect(store.undo()).toBe(true);
    expect(usePausePlanStore.getState().cancels).toEqual([]);
    expect(usePausePlanStore.getState().activates).toEqual([101]);
  });

  it('freedHandlesForSnapshot includes pre-completion sites and operational buildings queued for cancel', () => {
    const snap = makeSnapshot(3, [
      { handle: 10, state: STATE_BLUEPRINT },
      { handle: 11, state: STATE_WAITING },
      { handle: 12, state: STATE_SITE },
      { handle: 13, state: STATE_OPERATIONAL },
      { handle: 14, state: STATE_BLUEPRINT, faction: 2 },
      { handle: 15, state: STATE_RUIN },
      { handle: 16, state: STATE_DEMOLISHING },
    ]);
    const freed = freedHandlesForSnapshot(snap, 1, [10, 11, 12, 13, 14, 15, 16]);
    expect(freed.has(10)).toBe(true);
    expect(freed.has(11)).toBe(true);
    expect(freed.has(12)).toBe(true);
    expect(freed.has(13)).toBe(true);
    expect(freed.has(14)).toBe(false);
    expect(freed.has(15)).toBe(false);
    expect(freed.has(16)).toBe(false);
  });

  it('gates togglePlacementMode back to direct placement on evaluatePlacement and allows blueprint over queued demolish', () => {
    const db = loadContent();
    const map = db.maps.list[0];
    const turret = db.structures.byId('frontline_td:turret');
    if (map === undefined || turret === undefined) {
      throw new Error('required content missing');
    }
    const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? 0;
    let gx = -1;
    let gy = -1;
    for (let y = 2; y < map.grid.height - 2 && gx === -1; y++) {
      for (let x = 2; x < map.grid.width - 2; x++) {
        const idx = y * map.grid.width + x;
        const surf = db.surfaces.byIndex(map.grid.surfaces[idx] ?? 0);
        if ((surf?.costs[groundCls] ?? -1) >= 0 && (map.grid.ramps[idx] ?? 0) === 0) {
          gx = x;
          gy = y;
          break;
        }
      }
    }
    expect(gx).toBeGreaterThanOrEqual(0);

    // Without service coverage, toggling a waiting blueprint twice must NOT emit blueprint: false.
    const uncoveredSnap = makeSnapshot(5, []);
    const store = usePausePlanStore.getState();
    const id = store.addPlacement({
      kindId: turret.id,
      x: gx,
      y: gy,
      w: turret.footprint.w,
      h: turret.footprint.h,
      blueprint: true,
      activate: true,
      queuedAtTick: 5,
    });
    expect(id).not.toBeNull();
    if (id === null) return;

    store.togglePlacementMode(id, { db, map, snapshot: uncoveredSnap });
    expect(usePausePlanStore.getState().placements[0]).toMatchObject({
      blueprint: true,
      activate: false,
    });
    store.togglePlacementMode(id, { db, map, snapshot: uncoveredSnap });
    expect(usePausePlanStore.getState().placements[0]).toMatchObject({
      blueprint: true,
      activate: true,
    });

    // With service coverage, toggling back from dormant blueprint promotes cleanly to direct placement.
    const serviceLayer = new Uint8Array(map.grid.width * map.grid.height);
    serviceLayer[gy * map.grid.width + gx] = 1;
    const coveredSnap: Snapshot = {
      ...uncoveredSnap,
      layers: { [`${SERVICE_LAYER_ID}#1`]: serviceLayer },
    };
    store.togglePlacementMode(id, { db, map, snapshot: coveredSnap });
    expect(usePausePlanStore.getState().placements[0]).toMatchObject({
      blueprint: true,
      activate: false,
    });
    store.togglePlacementMode(id, { db, map, snapshot: coveredSnap });
    expect(usePausePlanStore.getState().placements[0]).toMatchObject({
      blueprint: false,
      activate: false,
    });

    // Operational own structure queued for cancel allows blueprint placement over it, not direct placement.
    const blockedLayer = new Uint8Array(map.grid.width * map.grid.height);
    blockedLayer[gy * map.grid.width + gx] = 1;
    const opSnap: Snapshot = {
      ...coveredSnap,
      layers: {
        ...coveredSnap.layers,
        [TERRAIN_BLOCKED_LAYER_ID]: blockedLayer,
      },
      channels: {
        [StructuresChannel.id]: {
          handles: Float64Array.from([77]),
          kind: Uint16Array.from([turret.index]),
          x: Uint16Array.from([gx]),
          y: Uint16Array.from([gy]),
          faction: Uint16Array.from([1]),
          state: Uint8Array.from([STATE_OPERATIONAL]),
          progressBp: Uint16Array.from([10000]),
          hpBp: Uint16Array.from([10000]),
          paidCostBp: Uint32Array.from([0]),
        },
      },
    };
    const freed = freedHandlesForSnapshot(opSnap, 1, [77], db);
    expect(freed.has(77)).toBe(true);
    const bpEval = evaluatePlacement({
      db,
      map,
      snapshot: opSnap,
      observer: 1,
      kind: turret,
      x: gx,
      y: gy,
      blueprint: true,
      freedHandles: freed,
    });
    expect(bpEval.code).toBe('ok');
    const directEval = evaluatePlacement({
      db,
      map,
      snapshot: opSnap,
      observer: 1,
      kind: turret,
      x: gx,
      y: gy,
      blueprint: false,
      freedHandles: freed,
    });
    expect(directEval.code).toBe('occupied');
  });

  it('clears hovered/pinned paused_placement inspector state on undo and chunks unpaused cancels to <=256', () => {
    const store = usePausePlanStore.getState();
    const id = store.addPlacement({
      kindId: 'frontline_td:station',
      x: 10,
      y: 10,
      w: 2,
      h: 2,
      blueprint: false,
      activate: false,
      queuedAtTick: 5,
    });
    expect(id).not.toBeNull();
    if (id === null) return;
    useInspectorStore.getState().setHovered({ kind: 'paused_placement', draftId: id });
    expect(store.undo()).toBe(true);
    expect(useInspectorStore.getState().hovered).toBeNull();

    // Unpaused submitOrQueueCancel chunks >256 handles to protocol maxLength.
    useRuntimeStore.getState().reset();
    const { client, submitted } = fakeClient();
    const targets = Array.from({ length: 300 }, (_, i) => i + 1);
    submitOrQueueCancel(client, targets);
    expect(submitted).toHaveLength(2);
    expect((submitted[0]?.payload as { targets: number[] }).targets).toHaveLength(256);
    expect((submitted[1]?.payload as { targets: number[] }).targets).toHaveLength(44);
  });

  it('flushes deterministically in Cancel -> Place -> Activate -> Deactivate order and prunes on tick advance', () => {
    const store = usePausePlanStore.getState();
    store.addPlacement({
      kindId: 'frontline_td:station',
      x: 10,
      y: 10,
      w: 2,
      h: 2,
      blueprint: true,
      activate: true,
      queuedAtTick: 8,
    });
    store.queueCancels([50]);
    store.queueActivates([60]);
    store.queueDeactivates([70]);

    const { client, submitted } = fakeClient();
    store.flush(client);

    expect(submitted.map((c) => c.type)).toEqual([
      CancelCommand.type,
      PlaceCommand.type,
      ActivateCommand.type,
      DeactivateCommand.type,
    ]);
    expect(submitted[1]?.payload).toEqual({
      kind: 'frontline_td:station',
      x: 10,
      y: 10,
      blueprint: true,
      activate: true,
    });
    expect(usePausePlanStore.getState().hasUnflushed()).toBe(false);
    // Flushed placement markers remain visible through K + 1 (when QueuedController
    // pops the command) and prune once tick reaches flushTick + 2 (when it executes).
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    store.pruneExecuted(8);
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    store.pruneExecuted(9);
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    store.pruneExecuted(10);
    expect(usePausePlanStore.getState().placements).toHaveLength(0);
  });

  it('chunks large handle batches to <=256, tracks flushTick from latest snapshot, and resets on session reset', () => {
    const store = usePausePlanStore.getState();
    const many = Array.from({ length: 300 }, (_, i) => i + 1);
    store.queueCancels(many);
    store.addPlacement({
      kindId: 'frontline_td:station',
      x: 10,
      y: 10,
      w: 2,
      h: 2,
      blueprint: true,
      activate: false,
      queuedAtTick: 5,
    });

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
      snapshots: (): SnapshotPair => ({
        previous: null,
        // Simulate an in-flight tick advancing latest.tick from 5 -> 7 before unpause flush.
        latest: makeSnapshot(7, []),
        receivedAt: 0,
        intervalMs: 0,
      }),
      inspect: vi.fn(),
      inspection: () => null,
      eventsSince: () => ({ events: [], cursor: 0 }),
      subscribe: () => () => undefined,
    };

    store.flush(client);
    const cancels = submitted.filter((c) => c.type === CancelCommand.type);
    expect(cancels).toHaveLength(2);
    expect((cancels[0]?.payload as { targets: number[] }).targets).toHaveLength(256);
    expect((cancels[1]?.payload as { targets: number[] }).targets).toHaveLength(44);

    // Prune waits until flushTick(7) + 2 = 9, NOT queuedAtTick(5) + 2 = 7.
    store.pruneExecuted(7);
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    store.pruneExecuted(8);
    expect(usePausePlanStore.getState().placements).toHaveLength(1);
    store.pruneExecuted(9);
    expect(usePausePlanStore.getState().placements).toHaveLength(0);

    // Session reset clears populated store cleanly.
    store.queueActivates([1, 2]);
    resetClientState();
    expect(usePausePlanStore.getState().hasUnflushed()).toBe(false);
    expect(usePausePlanStore.getState().activates).toEqual([]);
  });
});
