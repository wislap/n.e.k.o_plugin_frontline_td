import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMOLISH_CONFIRM_MS, targetKeyForHandles, useInteractionStore } from './interaction-store';
import { useSelectionStore } from './selection-store';

describe('interaction store', () => {
  beforeEach(() => {
    useInteractionStore.getState().reset();
    useSelectionStore.getState().reset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts in command mode with no tool active', () => {
    const state = useInteractionStore.getState();
    expect(state.mode).toBe('command');
    expect(state.tool).toEqual({ kind: 'none' });
    expect(state.ghost).toBeNull();
    expect(state.demolishConfirm).toBeNull();
    expect(state.demolishHover).toBeNull();
  });

  it('enters place tool, clears ghost only when structure kind changes, and exits tool cleanly', () => {
    const store = useInteractionStore.getState();
    store.enterPlace('frontline_td:turret');
    expect(useInteractionStore.getState().mode).toBe('build');
    expect(useInteractionStore.getState().tool).toEqual({
      kind: 'place',
      structureKindId: 'frontline_td:turret',
    });

    store.setGhost({ x: 3, y: 4, code: 'ok' });
    store.enterPlace('frontline_td:turret');
    expect(useInteractionStore.getState().ghost).toEqual({ x: 3, y: 4, code: 'ok' });

    store.enterPlace('frontline_td:depot');
    expect(useInteractionStore.getState().ghost).toBeNull();

    store.setGhost({ x: 5, y: 6, code: 'occupied' });
    store.exitTool();
    expect(useInteractionStore.getState().mode).toBe('build');
    expect(useInteractionStore.getState().tool).toEqual({ kind: 'none' });
    expect(useInteractionStore.getState().ghost).toBeNull();
  });

  it('switches between demolish, road, and primary modes while clearing transient tool state', () => {
    const store = useInteractionStore.getState();
    store.enterPlace('frontline_td:turret');
    store.setGhost({ x: 1, y: 2, code: 'ok' });
    store.enterDemolish();
    expect(useInteractionStore.getState().mode).toBe('build');
    expect(useInteractionStore.getState().tool).toEqual({ kind: 'demolish' });
    expect(useInteractionStore.getState().ghost).toBeNull();

    store.setDemolishHover({ handle: 10, refunds: [{ cargo: 0, milli: 500 }] });
    store.enterRoad();
    expect(useInteractionStore.getState().mode).toBe('logistics');
    expect(useInteractionStore.getState().tool).toEqual({ kind: 'road' });
    expect(useInteractionStore.getState().demolishHover).toBeNull();

    store.setMode('command');
    const after = useInteractionStore.getState();
    expect(after.mode).toBe('command');
    expect(after.tool).toEqual({ kind: 'none' });
  });

  it('arms and clears demolish confirmation with normalized targetKey', () => {
    expect(targetKeyForHandles([9, 3, 9, 5])).toBe('3,5,9');
    useInteractionStore.getState().armDemolishConfirm([9, 3, 9, 5], 1000);
    expect(useInteractionStore.getState().demolishConfirm).toEqual({
      targetKey: '3,5,9',
      targets: [3, 5, 9],
      expiresAt: 1000 + DEMOLISH_CONFIRM_MS,
    });
    useInteractionStore.getState().clearDemolishConfirm();
    expect(useInteractionStore.getState().demolishConfirm).toBeNull();
  });

  it('auto-expires demolishConfirm after DEMOLISH_CONFIRM_MS', () => {
    vi.useFakeTimers();
    useInteractionStore.getState().armDemolishConfirm([12], 1000);
    expect(useInteractionStore.getState().demolishConfirm).not.toBeNull();

    vi.advanceTimersByTime(DEMOLISH_CONFIRM_MS - 1);
    expect(useInteractionStore.getState().demolishConfirm).not.toBeNull();

    vi.advanceTimersByTime(1);
    expect(useInteractionStore.getState().demolishConfirm).toBeNull();

    // Re-arming cancels the previous timer so it never clears the newer confirmation.
    useInteractionStore.getState().armDemolishConfirm([12], 2000);
    vi.advanceTimersByTime(1000);
    useInteractionStore.getState().armDemolishConfirm([13], 3000);
    vi.advanceTimersByTime(DEMOLISH_CONFIRM_MS - 1000);
    expect(useInteractionStore.getState().demolishConfirm?.targetKey).toBe('13');
    vi.advanceTimersByTime(1000);
    expect(useInteractionStore.getState().demolishConfirm).toBeNull();
  });

  it('clears demolishConfirm when selection changes', () => {
    useSelectionStore.getState().setSelection(new Set([20]), false);
    useInteractionStore.getState().armDemolishConfirm([20], 1000);
    expect(useInteractionStore.getState().demolishConfirm).not.toBeNull();

    // Non-selection updates on selectionStore (moveMarker) keep demolishConfirm intact.
    useSelectionStore.getState().markMoveTarget(4, 5, 1100);
    expect(useInteractionStore.getState().demolishConfirm).not.toBeNull();

    // Selecting a different entity or clearing selection drops demolishConfirm.
    useSelectionStore.getState().setSelection(new Set([30]), false);
    expect(useInteractionStore.getState().demolishConfirm).toBeNull();

    useInteractionStore.getState().armDemolishConfirm([30], 2000);
    useSelectionStore.getState().clear();
    expect(useInteractionStore.getState().demolishConfirm).toBeNull();
  });

  it('subscribes to selectionStore on demand while armed and unsubscribes immediately on clear/expiry/reset', () => {
    vi.useFakeTimers();
    const unsubSpies: ReturnType<typeof vi.fn>[] = [];
    const origSubscribe = useSelectionStore.subscribe.bind(useSelectionStore);
    const subSpy = vi.spyOn(useSelectionStore, 'subscribe').mockImplementation((listener) => {
      const realUnsub = origSubscribe(listener);
      const wrapped = vi.fn(() => {
        realUnsub();
      });
      unsubSpies.push(wrapped);
      return wrapped;
    });

    try {
      // Idle selection changes register zero subscriptions.
      useSelectionStore.getState().setSelection(new Set([1]), false);
      expect(subSpy).toHaveBeenCalledTimes(0);

      // Arming subscribes once; clearing unsubscribes immediately.
      useInteractionStore.getState().armDemolishConfirm([1], 1000);
      expect(subSpy).toHaveBeenCalledTimes(1);
      useInteractionStore.getState().clearDemolishConfirm();
      expect(unsubSpies[0]).toHaveBeenCalledTimes(1);

      // Arming then letting timer expire also unsubscribes immediately.
      useInteractionStore.getState().armDemolishConfirm([1], 2000);
      expect(subSpy).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(DEMOLISH_CONFIRM_MS);
      expect(unsubSpies[1]).toHaveBeenCalledTimes(1);

      // Arming then resetting unsubscribes immediately.
      useInteractionStore.getState().armDemolishConfirm([1], 5000);
      expect(subSpy).toHaveBeenCalledTimes(3);
      useInteractionStore.getState().reset();
      expect(unsubSpies[2]).toHaveBeenCalledTimes(1);
    } finally {
      subSpy.mockRestore();
    }
  });
});
