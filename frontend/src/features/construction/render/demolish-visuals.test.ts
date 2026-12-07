import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { STATE_DEMOLISHING, STATE_OPERATIONAL, type ConstructionStructures } from '../protocol';
import {
  DEMOLISH_BURST_MS,
  DemolishBurstTracker,
  demolishDimFactor,
  demolishFootprintScale,
  demolishHeightScale,
  demolishTintMix,
} from './demolish-visuals';

function makeChannel(
  rows: readonly { handle: number; kind: number; x: number; y: number; state: number }[],
): ConstructionStructures {
  const n = rows.length;
  return {
    handles: Float64Array.from(rows.map((r) => r.handle)),
    kind: Uint16Array.from(rows.map((r) => r.kind)),
    x: Uint16Array.from(rows.map((r) => r.x)),
    y: Uint16Array.from(rows.map((r) => r.y)),
    faction: new Uint16Array(n).fill(1),
    state: Uint8Array.from(rows.map((r) => r.state)),
    progressBp: new Uint16Array(n).fill(5000),
    hpBp: new Uint16Array(n).fill(10000),
    paidCostBp: new Uint32Array(n).fill(10000),
  };
}

describe('demolish visuals', () => {
  it('computes monotonic teardown scale, footprint tighten, dim, and danger tint curves', () => {
    expect(demolishHeightScale(0)).toBeCloseTo(1);
    expect(demolishHeightScale(0.5)).toBeCloseTo(0.56);
    expect(demolishHeightScale(1)).toBeCloseTo(0.12);

    expect(demolishFootprintScale(0)).toBeCloseTo(0.92);
    expect(demolishFootprintScale(1)).toBeLessThan(demolishFootprintScale(0));

    expect(demolishDimFactor(0)).toBeGreaterThan(demolishDimFactor(1));
    expect(demolishTintMix(0)).toBeLessThan(demolishTintMix(1));
  });

  it('triggers and expires completion burst only when a STATE_DEMOLISHING structure disappears', () => {
    const db = loadContent();
    const turret = db.structures.byId('frontline_td:turret');
    if (turret === undefined) throw new Error('turret missing');
    const heights = new Float32Array(16 * 16).fill(0);
    const tracker = new DemolishBurstTracker();

    // Non-demolishing structure vanishing must NOT trigger a demolition burst.
    expect(
      tracker.sync(
        makeChannel([{ handle: 1, kind: turret.index, x: 4, y: 4, state: STATE_OPERATIONAL }]),
        heights,
        16,
        16,
        db,
        100,
      ),
    ).toHaveLength(0);
    expect(tracker.sync(makeChannel([]), heights, 16, 16, db, 120)).toHaveLength(0);

    // Demolishing structure tracked -> vanishes -> burst appears and fades out after DEMOLISH_BURST_MS.
    expect(
      tracker.sync(
        makeChannel([{ handle: 2, kind: turret.index, x: 6, y: 6, state: STATE_DEMOLISHING }]),
        heights,
        16,
        16,
        db,
        200,
      ),
    ).toHaveLength(0);

    const active = tracker.sync(makeChannel([]), heights, 16, 16, db, 250);
    expect(active).toHaveLength(1);
    expect(active[0]?.cx).toBeCloseTo(6.5);
    expect(active[0]?.cy).toBeCloseTo(6.5);

    const expired = tracker.sync(makeChannel([]), heights, 16, 16, db, 250 + DEMOLISH_BURST_MS + 1);
    expect(expired).toHaveLength(0);
  });

  it('suppresses false bursts on match reset (undefined channel), hostile fog exit, and combat deaths', () => {
    const db = loadContent();
    const turret = db.structures.byId('frontline_td:turret');
    if (turret === undefined) throw new Error('turret missing');
    const heights = new Float32Array(16 * 16).fill(0);
    const tracker = new DemolishBurstTracker();

    // 1. Match reset (undefined channel) clears tracked demolitions without emitting bursts.
    tracker.sync(
      makeChannel([{ handle: 10, kind: turret.index, x: 4, y: 4, state: STATE_DEMOLISHING }]),
      heights,
      16,
      16,
      db,
      100,
      { observer: 1 },
    );
    expect(tracker.sync(undefined, heights, 16, 16, db, 150, { observer: 1 })).toHaveLength(0);

    // 2. Hostile demolishing structure leaving fog (faction !== observer) never triggers a burst.
    const hostileChan = makeChannel([
      { handle: 11, kind: turret.index, x: 5, y: 5, state: STATE_DEMOLISHING },
    ]);
    hostileChan.faction[0] = 2;
    tracker.sync(hostileChan, heights, 16, 16, db, 200, { observer: 1 });
    expect(tracker.sync(makeChannel([]), heights, 16, 16, db, 250, { observer: 1 })).toHaveLength(
      0,
    );

    // 3. Own demolishing structure destroyed in combat (in diedHandles) never triggers a burst.
    tracker.sync(
      makeChannel([{ handle: 12, kind: turret.index, x: 6, y: 6, state: STATE_DEMOLISHING }]),
      heights,
      16,
      16,
      db,
      300,
      { observer: 1 },
    );
    expect(
      tracker.sync(makeChannel([]), heights, 16, 16, db, 350, {
        observer: 1,
        diedHandles: new Set([12]),
      }),
    ).toHaveLength(0);
  });
});
