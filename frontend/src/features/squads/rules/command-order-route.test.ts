import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { VISION_STATE_LAYER_ID } from '../../vision/protocol';
import { clusterHandlesSpatially } from './command-order-loose';
import { collectKnownSpiralSlots } from '../../pathing/rules/index';
import {
  createCommandRouteCache,
  getOrBuildKnownGrid,
  predictCached,
  previewLooseSlots,
} from './command-order-route';

describe('loose order grouping', () => {
  it('keeps breadth-first discovery order, including chains and the 11-cell boundary', () => {
    const points = new Map([
      [8, { x: 0, y: 0 }],
      [5, { x: 22, y: 0 }],
      [4, { x: 11, y: 0 }],
      [7, { x: 0, y: 1 }],
      [6, { x: 34, y: 0 }],
      [1, { x: 35, y: 0 }],
    ]);
    expect(clusterHandlesSpatially([8, 5, 4, 7, 6, 1], points)).toEqual([
      [6, 1],
      [8, 4, 7, 5],
    ]);
    expect(clusterHandlesSpatially([8, 8, 4, 9], points)).toEqual([[8, 4], [9]]);
    expect(clusterHandlesSpatially([], points)).toEqual([]);
  });
});

describe('temporary command predictions', () => {
  it('reuses routes across interpolation frames and visible-to-remembered changes only', () => {
    const db = loadContent();
    const map = db.maps.list[0];
    if (!map) throw new Error('missing map');
    const cache = createCommandRouteCache();
    const id = `${VISION_STATE_LAYER_ID}#1`;
    const make = (layer: Uint8Array): Snapshot => ({
      tick: toTick(15),
      observer: toFactionId(1),
      channels: {},
      events: [],
      layers: { [id]: layer },
      changedLayers: [id],
    });
    const get = (s: Snapshot, observer = 1) => getOrBuildKnownGrid(db, map, s, observer, [], cache);
    const route = (s: Snapshot) => predictCached(cache, get(s), 3, 3, 7, 7, 0, 1);
    const visible = new Uint8Array(map.grid.width * map.grid.height).fill(2);
    const snap = make(visible);
    const first = route(snap);
    expect(route(snap)).toBe(first);
    const remembered = make(visible.slice().fill(1));
    expect(route(remembered)).toBe(first);
    expect(get(remembered).fogLayer).toBe(remembered.layers[id]);
    const hidden = make(visible.slice().fill(0));
    expect(route(hidden)).not.toBe(first);
    expect(route(remembered)).not.toBe(first);
    expect(cache.blockerVersion).toBe(1);
    get(remembered, 2);
    expect(cache.routes.size).toBe(0);
    expect(cache.blockerVersion).toBe(2);
  });
});

it('reuses only the same ordered loose hover slots on the current observer blocker grid', () => {
  const db = loadContent();
  const map = db.maps.list[0];
  if (!map) throw new Error('missing map');
  const cache = createCommandRouteCache();
  const grid = getOrBuildKnownGrid(db, map, null, 1, [], cache);
  const members = [{ handle: 10 }, { handle: 364 }];
  const first = previewLooseSlots(cache, grid, 12.4, 14.2, 0, members);
  expect(first).toEqual(collectKnownSpiralSlots(grid, 12.4, 14.2, 0, [10, 364]));
  const visible = { ...grid, fogLayer: new Uint8Array(grid.width * grid.height).fill(2) };
  expect(previewLooseSlots(cache, visible, 12.7, 14.9, 0, [...members])).toBe(first);
  const reversed = previewLooseSlots(cache, grid, 12.4, 14.2, 0, [...members].reverse());
  expect(reversed.map((s) => s.handle)).toEqual([364, 10]);
  const changed = previewLooseSlots(cache, grid, 12.4, 14.2, 0, [{ handle: 14 }, { handle: 360 }]);
  expect(changed.map((s) => s.handle)).toEqual([14, 360]);
  const moved = previewLooseSlots(cache, grid, 13.4, 14.2, 0, members);
  expect(previewLooseSlots(cache, grid, 13.4, 14.2, 1, members)).not.toBe(moved);
  const current = previewLooseSlots(cache, grid, 13.4, 14.2, 0, members);
  const blocked = getOrBuildKnownGrid(
    db,
    map,
    null,
    1,
    [{ id: 1, x: 13, y: 14, w: 2, h: 2, flushed: false, blueprint: false }],
    cache,
  );
  const next = previewLooseSlots(cache, blocked, 13.4, 14.2, 0, members);
  expect(next).not.toBe(current);
  expect(next).toEqual(collectKnownSpiralSlots(blocked, 13.4, 14.2, 0, [10, 364]));
  const other = getOrBuildKnownGrid(db, map, null, 2, [], cache);
  expect(previewLooseSlots(cache, other, 13.4, 14.2, 0, members)).not.toBe(next);
});
