// One interpolated position map per command layer. The overlay consumes
// it synchronously and never retains it across a subsequent update.
import { ChannelPositionInterpolator, interpAlpha } from '../../../client/interpolate';
import type { SnapshotPair } from '../../../client/sim-client';
import type { Snapshot } from '../../../core/index';
import { DenseUnitsChannel } from '../../units/protocol';

export function createCommandFrame() {
  const interpolation = new ChannelPositionInterpolator(DenseUnitsChannel);
  const positions = new Map<number, { x: number; y: number }>();
  let snapshot: Snapshot | null = null;
  let selection: ReadonlySet<number> | null = null;
  let heights: ArrayLike<number> | null = null;
  let inputKey: string | null = null;
  let lastAlpha = 0;
  let settled = true;

  function update(
    pair: SnapshotPair,
    now: number,
    selected: ReadonlySet<number>,
    terrain: ArrayLike<number>,
    inputs: string,
  ) {
    const { latest } = pair;
    if (latest === null) return null;
    const alpha = interpAlpha(now, pair.receivedAt, pair.intervalMs);
    const reuse = latest === snapshot && (settled || lastAlpha === alpha);
    // The selection store replaces its set on every edit. Identity is exact,
    // including equal-size selections made while the simulation is paused.
    if (reuse && selected === selection && heights === terrain && inputKey === inputs) return null;

    if (!reuse) {
      const dense = interpolation.update(pair);
      positions.clear();
      settled = true;
      if (dense !== null) {
        for (let i = 0; i < dense.handles.length; i++) {
          if (dense.faction[i] !== latest.observer) continue;
          const point = interpolation.interpolated(dense, i, alpha);
          positions.set(dense.handles[i] ?? 0, point);
          // Alpha advances monotonically until the next snapshot. A stationary
          // selection does not need another overlay build on each display frame.
          if (alpha < 1 && (point.x !== dense.x[i] || point.y !== dense.y[i])) settled = false;
        }
      }
      lastAlpha = alpha;
      snapshot = latest;
    }
    selection = selected;
    heights = terrain;
    inputKey = inputs;
    return positions;
  }

  return {
    update,
    invalidate() {
      inputKey = null;
    },
  };
}
