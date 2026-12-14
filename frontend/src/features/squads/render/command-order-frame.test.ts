import { describe, expect, it } from 'vitest';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { DenseUnitsChannel } from '../../units/protocol';
import { createCommandFrame } from './command-order-frame';

function snapshot(x: number, enemyX = 12): Snapshot {
  return {
    tick: toTick(65),
    observer: toFactionId(1),
    channels: {
      [DenseUnitsChannel.id]: {
        handles: [10, 364, 14, 360, 21],
        x: [x, 2, 3, 4, enemyX],
        y: [5, 6, 7, 8, 9],
        faction: [1, 1, 1, 1, 2],
      },
    },
    events: [],
    layers: {},
    changedLayers: [],
  };
}

describe('command overlay frames', () => {
  const heights = new Uint8Array(16);
  const selected = new Set([10, 364]);

  it('refreshes equal-size selections that collided in the paused overlay hash', () => {
    const frame = createCommandFrame();
    const pair = { previous: null, latest: snapshot(1), receivedAt: 0, intervalMs: 50 };
    expect(frame.update(pair, 100, selected, heights, 'a')?.size).toBe(4);
    expect(frame.update(pair, 110, selected, heights, 'a')).toBeNull();
    const different = new Set([14, 360]);
    expect(frame.update(pair, 120, different, heights, 'a')).not.toBeNull();
    expect(frame.update(pair, 130, different, heights, 'a')).toBeNull();
    frame.invalidate();
    expect(frame.update(pair, 140, different, heights, 'a')).not.toBeNull();
  });

  it('ignores changes in alpha for stationary allies but refreshes other inputs and replacement snapshots', () => {
    const frame = createCommandFrame();
    const pair = { previous: snapshot(1, 5), latest: snapshot(1), receivedAt: 10, intervalMs: 50 };
    expect(frame.update(pair, 10, selected, heights, 'a')).not.toBeNull();
    expect(frame.update(pair, 16, selected, heights, 'a')).toBeNull();
    expect(frame.update(pair, 22, selected, heights, 'b')).not.toBeNull();
    const replacement = heights.slice();
    expect(frame.update(pair, 28, selected, replacement, 'b')).not.toBeNull();
    expect(
      frame.update({ ...pair, latest: snapshot(1) }, 34, selected, replacement, 'b'),
    ).not.toBeNull();
  });

  it('tracks interpolated movement through arrival and hides unowned positions', () => {
    const frame = createCommandFrame();
    const pair = { previous: snapshot(1), latest: snapshot(5), receivedAt: 10, intervalMs: 50 };
    const run = (t: number) => frame.update(pair, t, selected, heights, 'a');
    expect(run(10)?.get(10)?.x).toBe(1);
    expect(run(35)?.get(10)?.x).toBe(3);
    const end = run(60);
    expect(end?.get(10)?.x).toBe(5);
    expect(end?.has(21)).toBe(false);
    expect(run(70)).toBeNull();
  });
});
