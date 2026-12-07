import { beforeEach, describe, expect, it, vi } from 'vitest';
import { squadsMinimapMarks } from './minimap';
import { usePauseCommandStore } from './pause-command-plan';

describe('squads minimap subscription', () => {
  beforeEach(() => {
    usePauseCommandStore.getState().reset();
  });

  it('notifies minimap subscribers on paused command queue and Ctrl+Z undo, and unsubscribes cleanly', () => {
    const ownOrders = squadsMinimapMarks.find((m) => m.id === 'squads.own_orders');
    const onChange = vi.fn();
    const unsub = ownOrders?.subscribe?.(onChange);
    expect(unsub).toBeDefined();

    usePauseCommandStore.getState().queueOrders({
      snapshot: null,
      squads: [1],
      plainUnits: [],
      x: 12,
      y: 12,
      guard: false,
      append: false,
      tick: 5,
    });
    expect(onChange).toHaveBeenCalledTimes(1);

    expect(usePauseCommandStore.getState().undo()).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(2);

    unsub?.();
    usePauseCommandStore.getState().queueOrders({
      snapshot: null,
      squads: [1],
      plainUnits: [],
      x: 14,
      y: 14,
      guard: false,
      append: false,
      tick: 5,
    });
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
