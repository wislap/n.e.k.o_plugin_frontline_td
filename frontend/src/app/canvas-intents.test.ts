// Canvas intent coverage (ADR 0062): every kind the old monolithic
// input-dispatch handled must now be handled — by the shell (camera.*)
// or by a registered feature handler. Adding a canvas intent kind
// without a handler fails this test.
import { OrthographicCamera } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { cursorState } from '../client/cursor';
import { useInteractionStore } from '../client/interaction-store';
import { resetClientState } from '../client/session';
import { createSimClient } from '../client/sim-client';
import { loadContent } from '../content/index';
import { createCanvasInput } from '../render/input-dispatch';
import { CANVAS_INTENTS } from './canvas-intents';

const SHELL_CANVAS_KINDS = ['camera.zoom', 'camera.pan_start', 'camera.pan_px'] as const;

const FEATURE_CANVAS_KINDS = [
  'cursor.move',
  'cursor.leave',
  'select.click',
  'select.box',
  'road.click',
  'build.place',
  'demolish.click',
  'command.move_to',
  'command.move_drag_update',
  'command.move_drag_cancel',
] as const;

describe('canvas intent registry', () => {
  it('registers a handler for every feature-owned canvas intent', () => {
    for (const kind of FEATURE_CANVAS_KINDS) {
      expect(CANVAS_INTENTS.get(kind), `missing canvas intent handler for ${kind}`).toBeDefined();
    }
  });

  it('registers exactly the expected kinds — camera.* stays shell-owned', () => {
    expect([...CANVAS_INTENTS.keys()].sort()).toEqual([...FEATURE_CANVAS_KINDS].sort());
    for (const kind of SHELL_CANVAS_KINDS) {
      expect(CANVAS_INTENTS.has(kind)).toBe(false);
    }
  });
});

it('reprojects the live cursor after camera movement, projection changes and resize before placing', () => {
  resetClientState();
  const db = loadContent();
  const map = db.maps.byId('frontline_td:proto_01');
  if (!map) throw new Error('missing proto_01');
  const client = createSimClient(() => {
    throw new Error('unexpected worker start');
  });
  const submit = vi.spyOn(client, 'submit').mockImplementation(() => undefined);
  const camera = new OrthographicCamera(-10, 10, 10, -10, 0.1, 100);
  camera.up.set(0, 0, -1);
  camera.position.set(20, 60, 30);
  camera.lookAt(20, 0, 30);
  camera.updateMatrixWorld();
  let size = { width: 200, height: 200, left: 0, top: 0 };
  const rect = vi.fn(() => size);
  const input = createCanvasInput(
    {
      client,
      db,
      map,
      heights: new Uint8Array(map.grid.width * map.grid.height),
      camera,
      size: () => size,
      rect,
    },
    CANVAS_INTENTS,
  );
  const point = { x: 140, y: 100 };
  try {
    useInteractionStore.getState().enterPlace('frontline_td:turret');
    input.dispatch({ kind: 'cursor.move', ...point });
    expect(cursorState.ground().x).toBeCloseTo(24);
    rect.mockClear();
    input.syncCursor(point);
    expect(rect).not.toHaveBeenCalled();
    camera.position.x = -20;
    camera.updateMatrixWorld();
    input.syncCursor(point);
    expect(cursorState.ground().valid).toBe(false);
    camera.position.x = 27;
    camera.updateMatrixWorld();
    input.syncCursor(point);
    expect(cursorState.ground().valid).toBe(true);
    expect(cursorState.ground().x).toBeCloseTo(31);
    camera.zoom = 2;
    camera.updateProjectionMatrix();
    input.syncCursor(point);
    expect(cursorState.ground().x).toBeCloseTo(29);
    size = { ...size, width: 280 };
    input.syncCursor(point);
    expect(cursorState.ground().x).toBeCloseTo(27);
    const drag = { x: 196, y: 100 };
    input.syncCursor(drag);
    expect(cursorState.ground().x).toBeCloseTo(29);
    input.dispatch({ kind: 'build.place', ...drag, blueprint: false });
    expect(submit.mock.calls[0]?.[0].payload).toMatchObject({ x: 28, y: 29 });
    input.syncCursor(null);
    camera.position.x++;
    camera.updateMatrixWorld();
    input.syncCursor(null);
    expect(cursorState.ground().valid).toBe(false);
  } finally {
    submit.mockRestore();
    resetClientState();
  }
});
