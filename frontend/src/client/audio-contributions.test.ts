// Fog-of-War gating unit tests for createAudioTickContext (ADR 0085).
import { describe, expect, it, vi } from 'vitest';
import { toFactionId, toTick, type Snapshot } from '../core/index';
import { createAudioTickContext } from './audio-contributions';

function makeEmptySnapshot(): Snapshot {
  return {
    tick: toTick(30),
    observer: toFactionId(1),
    channels: {},
    events: [],
    layers: {},
    changedLayers: [],
  };
}

describe('createAudioTickContext', () => {
  it('enforces Fog-of-War visibility on world SFX and loops while allowing ownFaction bypass', () => {
    const playWorldSfx = vi.fn(() => true);
    const playGlobalSfx = vi.fn(() => true);
    const setWorldLoop = vi.fn();
    const ctx = createAudioTickContext({
      snapshot: makeEmptySnapshot(),
      events: [],
      observer: toFactionId(1),
      listenerX: 10,
      listenerY: 10,
      isHostile: (a, b) => a !== b,
      isPointVisible: (x, y) => x < 20 && y < 20,
      director: { playWorldSfx, playGlobalSfx, setWorldLoop },
    });

    ctx.emitWorld('weapon.kinetic.fire', 5, 5);
    expect(playWorldSfx).toHaveBeenCalledWith('weapon.kinetic.fire', 5, 5);

    ctx.emitWorld('weapon.kinetic.fire', 25, 25);
    expect(playWorldSfx).toHaveBeenCalledTimes(1);

    ctx.emitWorld('entity.unit_destroy', 25, 25, { ownFaction: true });
    expect(playWorldSfx).toHaveBeenLastCalledWith('entity.unit_destroy', 25, 25);

    ctx.emitGlobal('alert.wave_launch');
    expect(playGlobalSfx).toHaveBeenCalledWith('alert.wave_launch');

    ctx.setWorldLoop('loop.capture_contested', 1, 8, 8);
    expect(setWorldLoop).toHaveBeenLastCalledWith('loop.capture_contested', 1, 8, 8);

    ctx.setWorldLoop('loop.capture_contested', 1, 30, 30);
    expect(setWorldLoop).toHaveBeenLastCalledWith('loop.capture_contested', 0, 30, 30);

    ctx.setWorldLoop('loop.capture_contested', 0, 8, 8, { ownFaction: true });
    expect(setWorldLoop).toHaveBeenLastCalledWith('loop.capture_contested', 0, 8, 8);
  });
});
