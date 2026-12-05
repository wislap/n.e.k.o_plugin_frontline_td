// Squads minimap mark test (ADR 0062 step 4a): re-homed from
// client/minimap-model.test.ts — hostile threat routes and pulsing
// gather diamonds; allied and guard squads filtered out.
import { beforeEach, describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { MoveOrdersChannel } from '../../movement/protocol';
import { DenseUnitsChannel } from '../../units/protocol';
import { SquadsChannel, type SquadsSnapshot } from '../protocol';
import { squadsMinimapMarks } from './minimap';
import { usePauseCommandStore } from './pause-command-plan';

const db = loadContent();
const map = db.maps.list[0];
if (map === undefined) {
  throw new Error('required content missing');
}

const OBSERVER = 1;
const ENEMY = 2;
const ALLY = 3;
const isHostile = (observer: number, faction: number): boolean =>
  faction === ENEMY && faction !== observer;

function makeSnapshot(channels: Snapshot['channels'] = {}): Snapshot {
  return {
    tick: toTick(10),
    observer: toFactionId(OBSERVER),
    channels,
    events: [],
    layers: {},
    changedLayers: [],
  };
}

describe('squads minimap threats', () => {
  it('emits dashed route then pulsing diamond for hostile gather/advance only', () => {
    const squads: SquadsSnapshot = {
      squads: [
        {
          id: 1,
          faction: ENEMY,
          memberCount: 4,
          strength: 4,
          order: { kind: 'gather', x: 25, y: 26, radius: 2, targetX: 4, targetY: 4 },
          phase: 'gather',
          centroid: { x: 25, y: 26 },
          route: [25.5, 26.5, 14.5, 14.5, 4.5, 4.5],
        },
        {
          id: 2,
          faction: ENEMY,
          memberCount: 3,
          strength: 3,
          order: { kind: 'advance', x: 4, y: 4, radius: 2 },
          phase: 'advance',
          centroid: { x: 18, y: 18 },
        },
        {
          id: 3,
          faction: ENEMY,
          memberCount: 2,
          strength: 2,
          order: { kind: 'guard', x: 22, y: 22, radius: 3 },
          phase: 'guard',
          centroid: { x: 22, y: 22 },
        },
        {
          id: 4,
          faction: ALLY,
          memberCount: 2,
          strength: 2,
          order: { kind: 'advance', x: 10, y: 10, radius: 2 },
          phase: 'advance',
          centroid: { x: 9, y: 9 },
        },
      ],
    };
    const snap = makeSnapshot({ [SquadsChannel.id]: squads });
    // nowMs = 0 → pulse = 0.5 → radiusPx 4, '#ffc14d'.
    const marks = squadsMinimapMarks[0]?.collect({
      db,
      map,
      snapshot: snap,
      isHostile,
      selected: new Set(),
      nowMs: 0,
    });
    expect(marks).toEqual([
      {
        kind: 'path',
        points: [25.5, 26.5, 14.5, 14.5, 4.5, 4.5],
        color: '#ff5c5c',
        lineWidth: 1.25,
        dash: [4, 3],
      },
      {
        kind: 'diamond',
        x: 25,
        y: 26,
        radiusPx: 4,
        color: '#ffc14d',
        lineWidth: 1.5,
      },
    ]);
  });

  it('reports isAnimating true only when a hostile squad has a gather order', () => {
    const def = squadsMinimapMarks[0];
    expect(def?.isAnimating?.({ snapshot: null, isHostile })).toBe(false);

    const gatherSquads: SquadsSnapshot = {
      squads: [
        {
          id: 1,
          faction: ENEMY,
          memberCount: 2,
          strength: 2,
          order: { kind: 'gather', x: 10, y: 10, radius: 2, targetX: 4, targetY: 4 },
          phase: 'gather',
          centroid: { x: 10, y: 10 },
        },
      ],
    };
    expect(
      def?.isAnimating?.({
        snapshot: makeSnapshot({ [SquadsChannel.id]: gatherSquads }),
        isHostile,
      }),
    ).toBe(true);

    const nonGatherSquads: SquadsSnapshot = {
      squads: [
        {
          id: 2,
          faction: ENEMY,
          memberCount: 2,
          strength: 2,
          order: { kind: 'advance', x: 4, y: 4, radius: 2 },
          phase: 'advance',
          centroid: { x: 12, y: 12 },
        },
        {
          id: 3,
          faction: ENEMY,
          memberCount: 2,
          strength: 2,
          order: { kind: 'guard', x: 6, y: 6, radius: 2 },
          phase: 'guard',
          centroid: { x: 6, y: 6 },
        },
        {
          id: 4,
          faction: ALLY,
          memberCount: 2,
          strength: 2,
          order: { kind: 'gather', x: 8, y: 8, radius: 2, targetX: 4, targetY: 4 },
          phase: 'gather',
          centroid: { x: 8, y: 8 },
        },
      ],
    };
    expect(
      def?.isAnimating?.({
        snapshot: makeSnapshot({ [SquadsChannel.id]: nonGatherSquads }),
        isHostile,
      }),
    ).toBe(false);
  });
});

describe('squads minimap own_orders', () => {
  beforeEach(() => {
    usePauseCommandStore.getState().reset();
  });

  it('draws multi-waypoint paths and endpoint dots for selected own squads and paused drafts', () => {
    const squads: SquadsSnapshot = {
      squads: [
        {
          id: 5,
          faction: OBSERVER,
          members: [101, 102],
          memberCount: 2,
          strength: 2,
          order: { kind: 'advance', x: 10, y: 12, radius: 0 },
          phase: 'moving',
          centroid: { x: 4, y: 4 },
          waypoints: [{ kind: 'guard', x: 18, y: 16, radius: 6 }],
        },
        {
          id: 6,
          faction: OBSERVER,
          members: [201],
          memberCount: 1,
          strength: 1,
          order: { kind: 'advance', x: 30, y: 30, radius: 0 },
          phase: 'moving',
          centroid: { x: 20, y: 20 },
        },
      ],
    };
    const snap = makeSnapshot({ [SquadsChannel.id]: squads });
    const ownOrders = squadsMinimapMarks[1];
    expect(ownOrders).toBeDefined();
    if (ownOrders === undefined) {
      return;
    }

    // Selected squad 5 emits its full polyline; unselected squad 6 is omitted.
    const marks = ownOrders.collect({
      db,
      map,
      snapshot: snap,
      isHostile,
      selected: new Set([101]),
      nowMs: 0,
    });
    expect(marks).toEqual([
      {
        kind: 'path',
        points: [4, 4, 10, 12, 18, 16],
        color: '#5ee3ff',
        lineWidth: 1.4,
      },
      {
        kind: 'dot',
        x: 18,
        y: 16,
        sizePx: 3,
        color: '#5ee3ff',
      },
    ]);

    // Paused draft on squad 6 draws dashed path even if not selected.
    usePauseCommandStore.getState().queueOrders({
      snapshot: snap,
      squads: [6],
      plainUnits: [],
      x: 24,
      y: 25,
      guard: false,
      append: false,
      tick: 10,
    });
    const draftMarks = ownOrders.collect({
      db,
      map,
      snapshot: snap,
      isHostile,
      selected: new Set(),
      nowMs: 0,
    });
    expect(draftMarks).toEqual([
      {
        kind: 'path',
        points: [20, 20, 24.5, 25.5],
        color: '#5ee3ff',
        lineWidth: 1.4,
        dash: [4, 3],
      },
      {
        kind: 'dot',
        x: 24.5,
        y: 25.5,
        sizePx: 3,
        color: '#5ee3ff',
      },
    ]);
  });

  it('deduplicates co-ordered loose units sharing a goalId into 1 minimap path', () => {
    const snap = makeSnapshot({
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([71, 72, 73]),
        x: new Float32Array([5, 6, 7]),
        y: new Float32Array([10, 10, 10]),
        kind: new Uint16Array([0, 0, 0]),
        faction: new Uint16Array([OBSERVER, OBSERVER, OBSERVER]),
        moving: new Uint8Array([1, 1, 1]),
        hpBp: new Uint16Array([10000, 10000, 10000]),
        energyBp: new Uint16Array([10000, 10000, 10000]),
      },
      [MoveOrdersChannel.id]: {
        orders: [
          { handle: 71, goalId: 99, targetX: 20, targetY: 12, waypoints: [] },
          { handle: 72, goalId: 99, targetX: 21, targetY: 12, waypoints: [] },
          { handle: 73, goalId: 99, targetX: 22, targetY: 12, waypoints: [] },
        ],
      },
    });
    const ownOrders = squadsMinimapMarks[1];
    expect(ownOrders).toBeDefined();
    if (ownOrders === undefined) return;
    const marks = ownOrders.collect({
      db,
      map,
      snapshot: snap,
      isHostile,
      selected: new Set([71, 72, 73]),
      nowMs: 0,
    });
    expect(marks.filter((m) => m.kind === 'path')).toHaveLength(1);
  });
});
