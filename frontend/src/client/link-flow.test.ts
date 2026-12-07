import { beforeEach, describe, expect, it } from 'vitest';
import { toFactionId, toTick, type Snapshot } from '../core/index';
import { linkFlow, type LinkFlowNetwork } from './link-flow';
import { resetClientState } from './session';

function makeSnapshot(tick: number): Snapshot {
  return {
    tick: toTick(tick),
    observer: toFactionId(1),
    channels: {},
    events: [],
    layers: {},
    changedLayers: [],
  };
}

function makeNetwork(
  handles: readonly number[],
  edges: readonly [number, number][],
  outBp: readonly number[],
  volOut: readonly number[],
): LinkFlowNetwork {
  return {
    nodes: { handles: Float64Array.from(handles) },
    links: {
      a: Uint16Array.from(edges.map(([a]) => a)),
      b: Uint16Array.from(edges.map(([, b]) => b)),
      pathCells: new Uint32Array(edges.length * 4),
      outBp: Uint16Array.from(outBp),
      inBp: new Uint16Array(edges.length),
      volOut: Int32Array.from(volOut),
      volIn: new Int32Array(edges.length),
    },
  };
}

describe('linkFlow', () => {
  beforeEach(() => {
    resetClientState();
  });

  it('populates bp and vol immediately on the very first snapshot (including tick 0)', () => {
    const net = makeNetwork(
      [10, 20, 30],
      [
        [0, 1],
        [1, 2],
      ],
      [4000, 8000],
      [500, 1200],
    );

    const result = linkFlow(makeSnapshot(0), net);
    expect(result.bp).toEqual([4000, 8000]);
    expect(result.vol).toEqual([500, 1200]);

    // Repeated call on the same tick returns the cached EMA without re-stepping.
    const sameTick = linkFlow(makeSnapshot(0), net);
    expect(sameTick.bp).toEqual([4000, 8000]);
    expect(sameTick.vol).toEqual([500, 1200]);
  });

  it('smooths subsequent ticks and re-seeds immediately on topology change even when array lengths match', () => {
    const netA = makeNetwork([10, 20], [[0, 1]], [10_000], [1000]);
    const seeded = linkFlow(makeSnapshot(10), netA);
    expect(seeded.bp).toEqual([10_000]);
    expect(seeded.vol).toEqual([1000]);

    // Next tick on same topology advances EMA smoothly (neither instant jump nor stale).
    const netANext = makeNetwork([10, 20], [[0, 1]], [0], [0]);
    const smoothed = linkFlow(makeSnapshot(11), netANext);
    expect(smoothed.bp[0]).toBeGreaterThan(0);
    expect(smoothed.bp[0]).toBeLessThan(10_000);
    expect(smoothed.vol[0]).toBeGreaterThan(0);
    expect(smoothed.vol[0]).toBeLessThan(1000);

    // Same lengths (2 nodes, 1 link, 4 pathCells), but different endpoint handle (20 -> 99):
    // must detect topology change and re-seed immediately on tick 12 instead of blending or returning [].
    const netB = makeNetwork([10, 99], [[0, 1]], [2500], [333]);
    const replaced = linkFlow(makeSnapshot(12), netB);
    expect(replaced.bp).toEqual([2500]);
    expect(replaced.vol).toEqual([333]);
  });

  it('resets cleanly when snapshot tick moves backward (save load / restart)', () => {
    const net = makeNetwork([10, 20], [[0, 1]], [9000], [900]);
    linkFlow(makeSnapshot(50), net);

    const netAfterLoad = makeNetwork([10, 20], [[0, 1]], [1000], [100]);
    const loaded = linkFlow(makeSnapshot(5), netAfterLoad);
    expect(loaded.bp).toEqual([1000]);
    expect(loaded.vol).toEqual([100]);
  });
});
