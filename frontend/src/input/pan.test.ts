import { describe, expect, it } from 'vitest';
import { createPanTracker, installPanTracking } from './pan';

describe('pan tracker', () => {
  it('returns a normalized vector from held keys', () => {
    const t = createPanTracker();
    expect(t.panVector()).toEqual({ x: 0, y: 0 });
    t.handleKeyDown('KeyW');
    expect(t.panVector()).toEqual({ x: 0, y: -1 });
    t.handleKeyDown('KeyD');
    const v = t.panVector();
    expect(v.x).toBeCloseTo(Math.SQRT1_2, 6);
    expect(v.y).toBeCloseTo(-Math.SQRT1_2, 6);
    t.handleKeyUp('KeyW');
    expect(t.panVector()).toEqual({ x: 1, y: 0 });
    t.handleKeyUp('KeyD');
    expect(t.panVector()).toEqual({ x: 0, y: 0 });
  });

  it('ignores non-pan keys and clears on reset', () => {
    const t = createPanTracker();
    t.handleKeyDown('Space');
    t.handleKeyDown('ArrowLeft');
    expect(t.panVector()).toEqual({ x: -1, y: 0 });
    expect(t.yawDelta()).toBe(0);
    t.reset();
    expect(t.panVector()).toEqual({ x: 0, y: 0 });
  });

  it('tracks Q and E rotation keys independently of WASD pan', () => {
    const t = createPanTracker();
    t.handleKeyDown('KeyQ');
    expect(t.yawDelta()).toBe(-1);
    expect(t.panVector()).toEqual({ x: 0, y: 0 });
    t.handleKeyDown('KeyE');
    expect(t.yawDelta()).toBe(0);
    t.handleKeyUp('KeyQ');
    expect(t.yawDelta()).toBe(1);
    t.handleKeyUp('KeyE');
    expect(t.yawDelta()).toBe(0);
  });

  it('clamps yawDelta to [-1, 1] when multiple rotate keys in the same direction are held', () => {
    const t = createPanTracker(() => ({
      pan: {},
      rotate: { KeyE: 1, KeyR: 1, KeyQ: -1, KeyT: -1 },
    }));
    t.handleKeyDown('KeyE');
    t.handleKeyDown('KeyR');
    expect(t.yawDelta()).toBe(1);
    t.reset();
    t.handleKeyDown('KeyQ');
    t.handleKeyDown('KeyT');
    expect(t.yawDelta()).toBe(-1);
  });

  it('resets held keys on unprevented contextmenu and keeps them when prevented', () => {
    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const mockTarget = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        listeners.get(type)?.delete(fn);
      },
    } as unknown as HTMLElement;

    const emit = (type: string, extra: Record<string, unknown>) => {
      const ev = { type, ...extra } as unknown as Event;
      for (const fn of listeners.get(type) ?? []) {
        fn(ev);
      }
    };

    const tracker = createPanTracker();
    const detach = installPanTracking(mockTarget, tracker);

    emit('keydown', { code: 'KeyW', ctrlKey: false, metaKey: false, altKey: false, target: null });
    expect(tracker.panVector()).toEqual({ x: 0, y: -1 });

    // Prevented contextmenu preserves held WASD movement (orbit drag while walking).
    emit('contextmenu', { defaultPrevented: true });
    expect(tracker.panVector()).toEqual({ x: 0, y: -1 });

    // Unprevented native contextmenu clears held keys so WASD never sticks.
    emit('contextmenu', { defaultPrevented: false });
    expect(tracker.panVector()).toEqual({ x: 0, y: 0 });

    detach();
  });
});
