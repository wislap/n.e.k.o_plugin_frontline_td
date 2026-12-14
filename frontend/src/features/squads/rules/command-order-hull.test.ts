import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { beginCommandOverlayFrame, pruneStaleCommitted } from './command-order-commit';
import { pushS1DestinationHologram, type DestinationHullTier } from './command-order-hull';
import { createCommandRouteCache, getOrBuildKnownGrid } from './command-order-route';
import type { CommandHoloFillMesh, CommandRibbonPolyline } from './command-order-types';

const db = loadContent();
const map = db.maps.byId('frontline_td:canyon_02');
if (!map) throw new Error('missing map');
const grid = getOrBuildKnownGrid(db, map, null, 1, [], createCommandRouteCache());
const placement = {
  cls: 0,
  centerX: 24.5,
  centerY: 10.5,
  hx: 1,
  hy: 0,
  slots: [
    { x: 24.5, y: 9.5 },
    { x: 24.5, y: 10.5 },
    { x: 23.5, y: 9.5 },
  ],
};

function draw(
  cache: ReturnType<typeof createCommandRouteCache>,
  {
    terrain = grid,
    shape = placement,
    tier = 'committed',
    lock = 1,
  }: {
    terrain?: typeof grid;
    shape?: typeof placement;
    tier?: DestinationHullTier;
    lock?: number;
  } = {},
) {
  const ribbons: CommandRibbonPolyline[] = [];
  const fills: CommandHoloFillMesh[] = [];
  beginCommandOverlayFrame(cache);
  const label = pushS1DestinationHologram(
    { cache, grid: terrain, ribbons, fills },
    'one',
    shape,
    tier,
    lock,
  );
  pruneStaleCommitted(cache);
  return { ribbons, fills, label };
}

describe('command destination geometry', () => {
  it('keeps a settled footprint across interpolation and vision updates and retires inactive groups', () => {
    const cache = createCommandRouteCache();
    const a = draw(cache);
    const b = draw(cache, {
      terrain: { ...grid, fogLayer: new Uint8Array(grid.width * grid.height).fill(2) },
      shape: { ...placement, slots: placement.slots.map((s) => ({ ...s })) },
    });
    expect(b).toEqual(a);
    expect(a.fills.length).toBeGreaterThan(0);
    expect(b.fills[0]).toBe(a.fills[0]);
    expect(b.ribbons[0]).toBe(a.ribbons[0]);
    beginCommandOverlayFrame(cache);
    pruneStaleCommitted(cache);
    expect(draw(cache).ribbons[0]).not.toBe(a.ribbons[0]);
  });

  it('rebuilds on changes to the ordered slots, heading, target, blockers, movement class, tier or lock animation', () => {
    const blocked = grid.blocked.slice();
    blocked[10 * grid.width + 24] = 1;
    const edits: Parameters<typeof draw>[1][] = [
      { shape: { ...placement, slots: [...placement.slots].reverse() } },
      { shape: { ...placement, slots: [{ x: 24.6, y: 9.5 }, ...placement.slots.slice(1)] } },
      { shape: { ...placement, hx: 0, hy: 1 } },
      { shape: { ...placement, centerY: 9.5 } },
      { terrain: { ...grid, blocked } },
      { shape: { ...placement, cls: 1 } },
      { tier: 'preview' },
      { tier: 'ambient' },
      { lock: 0.5 },
    ];
    for (const edit of edits) {
      const cache = createCommandRouteCache();
      const a = draw(cache);
      const b = draw(cache, edit);
      expect(b.ribbons[0]).not.toBe(a.ribbons[0]);
      expect(b).toEqual(draw(createCommandRouteCache(), edit));
    }
  });
});
