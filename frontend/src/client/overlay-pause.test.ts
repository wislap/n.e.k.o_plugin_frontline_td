// Hub compatibility tests for overlayStore standalone settings and the
// overlay pause bridge's isMatchActive gate (ADR 0070).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toTick } from '../core/index';
import { createPanTracker } from '../input/pan';
import { installOverlayPauseBridge } from './overlay-pause';
import { useOverlayStore } from './overlay-store';
import { useRuntimeStore } from './runtime-store';
import { resetClientState } from './session';
import type { SimClient } from './sim-client';

function makeFakeClient(): SimClient & { speeds: number[]; toggles: number } {
  const speeds: number[] = [];
  const client: SimClient & { speeds: number[]; toggles: number } = {
    speeds,
    toggles: 0,
    start: vi.fn(),
    restart: vi.fn(),
    stop: vi.fn(),
    isRunning: () => true,
    submit: vi.fn(),
    setSpeedIndex: (index: number) => {
      speeds.push(index);
      const prev = useRuntimeStore.getState().stats;
      if (prev !== null) {
        useRuntimeStore.getState().setStats({
          ...prev,
          speedIndex: index,
          paused: index === 0,
        });
      }
    },
    togglePause: () => {
      client.toggles += 1;
    },
    snapshots: () => ({ previous: null, latest: null, receivedAt: 0, intervalMs: 0 }),
    inspect: vi.fn(),
    inspection: () => null,
    eventsSince: () => ({ events: [], cursor: 0 }),
    subscribe: () => () => undefined,
  };
  return client;
}

describe('overlayStore standalone settings', () => {
  beforeEach(() => {
    resetClientState();
  });

  it('opens settings without pushing pause underneath when standalone is true', () => {
    const store = useOverlayStore.getState();
    store.openSettings('graphics', { standalone: true });
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual(['settings']);
    expect(useOverlayStore.getState().activeTab).toBe('graphics');

    // Re-opening standalone settings replaces cleanly without adding pause.
    store.openSettings('controls', { standalone: true });
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual(['settings']);
    expect(useOverlayStore.getState().activeTab).toBe('controls');

    // Esc closes straight back to empty stack (Hub).
    expect(store.consumeEscape()).toBe(true);
    expect(useOverlayStore.getState().stack).toEqual([]);
  });

  it('strips pause if openSettings standalone is called while pause was present', () => {
    const store = useOverlayStore.getState();
    store.openPause();
    store.openSettings('general', { standalone: true });
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual(['settings']);
    expect(store.consumeEscape()).toBe(true);
    expect(useOverlayStore.getState().stack).toEqual([]);
  });
});

describe('installOverlayPauseBridge isMatchActive', () => {
  beforeEach(() => {
    resetClientState();
  });

  it('does not call client.setSpeedIndex on open or close when isMatchActive() is false', () => {
    useRuntimeStore.getState().setStats({
      tick: toTick(10),
      speedIndex: 2,
      paused: false,
      tickRate: 40,
      entityCount: 1,
      systems: [],
      probes: {},
    });
    const client = makeFakeClient();
    const panTracker = createPanTracker();
    const bridge = installOverlayPauseBridge({
      client,
      panTracker,
      isMatchActive: () => false,
    });

    useOverlayStore.getState().openSettings('general', { standalone: true });
    expect(client.speeds).toEqual([]);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(false);

    useOverlayStore.getState().closeAll();
    expect(client.speeds).toEqual([]);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(false);
    bridge.dispose();
  });

  it('skips speed restore on close if match becomes inactive while overlay is open', () => {
    let active = true;
    useRuntimeStore.getState().setStats({
      tick: toTick(20),
      speedIndex: 2,
      paused: false,
      tickRate: 40,
      entityCount: 4,
      systems: [],
      probes: {},
    });
    const client = makeFakeClient();
    const panTracker = createPanTracker();
    const bridge = installOverlayPauseBridge({
      client,
      panTracker,
      isMatchActive: () => active,
    });

    useOverlayStore.getState().openPause();
    expect(client.speeds).toEqual([0]);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(true);

    active = false;
    useOverlayStore.getState().closeAll();
    expect(client.speeds).toEqual([0]);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(false);
    bridge.dispose();
  });

  it('onRestart keeps live pauseLock/blocked synced while Pause stays on stack', () => {
    useRuntimeStore.getState().setStats({
      tick: toTick(30),
      speedIndex: 2,
      paused: false,
      tickRate: 40,
      entityCount: 4,
      systems: [],
      probes: {},
    });
    const onInputBlocked = vi.fn();
    const client = makeFakeClient();
    const panTracker = createPanTracker();
    const bridge = installOverlayPauseBridge({
      client,
      panTracker,
      onInputBlocked,
    });

    // Open Pause -> blocks input and pauses sim (saving speed 2).
    useOverlayStore.getState().openPause();
    expect(client.speeds).toEqual([0]);
    expect(onInputBlocked).toHaveBeenCalledTimes(1);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(true);

    // Call onRestart() BEFORE Pause is popped from stack (e.g. AppRoot restartMatch ordering).
    bridge.onRestart();
    expect(useOverlayStore.getState().willResumeOnClose).toBe(false);

    // Any intermediate overlay transition while Pause is still stacked must NOT treat
    // blocked/pauseLock as newly entered and re-pause or re-fire onInputBlocked.
    useOverlayStore.getState().openSettings('controls');
    expect(client.speeds).toEqual([0]);
    expect(onInputBlocked).toHaveBeenCalledTimes(1);

    // Closing overlays afterwards must NOT restore the cancelled pre-restart speed.
    useOverlayStore.getState().closeAll(true);
    expect(client.speeds).toEqual([0]);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(false);

    // Opening Pause on the newly restarted running match pauses and restores normally.
    useRuntimeStore.getState().setStats({
      tick: toTick(1),
      speedIndex: 2,
      paused: false,
      tickRate: 40,
      entityCount: 4,
      systems: [],
      probes: {},
    });
    useOverlayStore.getState().openPause();
    expect(client.speeds).toEqual([0, 0]);
    expect(useOverlayStore.getState().willResumeOnClose).toBe(true);

    useOverlayStore.getState().closeAll(true);
    expect(client.speeds).toEqual([0, 0, 2]);
    bridge.dispose();
  });
});
