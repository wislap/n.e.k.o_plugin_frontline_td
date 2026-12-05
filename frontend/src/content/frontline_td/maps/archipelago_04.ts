// Shattered Archipelago map `frontline_td:archipelago_04`: 96 x 64 (ADR 0077).
// Five deep-water islands joined by narrow causeways and shallow-water fords:
// air units cut across open sea while ground logistics & raiders fight for bridgeheads
// and two reclaimable neutral ruins.
import { contentId } from '../../../core/index';
import type { MapContent } from '../../../features/terrain/content';

const WIDTH = 96;
const HEIGHT = 64;

function buildArchipelagoRows(): string[] {
  const grid: string[][] = Array.from({ length: HEIGHT }, () => new Array<string>(WIDTH).fill('~'));
  const fill = (x0: number, y0: number, w: number, h: number, ch: string): void => {
    for (let y = y0; y < y0 + h; y++) {
      const row = grid[y];
      if (row === undefined) continue;
      for (let x = x0; x < x0 + w; x++) {
        if (x >= 0 && x < WIDTH) row[x] = ch;
      }
    }
  };

  // SW Home Island with raised core plateau + ramps.
  fill(2, 38, 27, 24, '.');
  fill(4, 42, 21, 17, 'p');
  fill(6, 44, 3, 3, 'O');
  fill(11, 41, 4, 1, 'r');
  fill(25, 48, 1, 4, 'r');

  // NW Resource Island & Northern Reef Island.
  fill(8, 6, 24, 19, '.');
  fill(11, 9, 3, 3, 'o');
  fill(24, 16, 5, 5, 'f');
  fill(42, 6, 20, 14, '.');

  // Central Bastion Island (height 1 center with west/east ramps).
  fill(39, 24, 24, 18, '.');
  fill(45, 27, 13, 12, 'p');
  fill(44, 31, 1, 4, 'r');
  fill(58, 31, 1, 4, 'r');

  // SE Ruin Island.
  fill(42, 48, 26, 13, '.');
  fill(45, 55, 3, 3, 'o');
  fill(60, 50, 5, 4, 'f');

  // NE / East Enemy Mainland.
  fill(73, 4, 20, 56, '.');
  fill(77, 20, 3, 3, 'o');
  fill(83, 28, 6, 6, 'f');

  // Inter-island causeways and shallow fords.
  fill(14, 24, 5, 15, '.');
  fill(14, 30, 5, 3, 'w');
  fill(31, 11, 12, 4, '.');
  fill(61, 10, 13, 4, '.');
  fill(28, 38, 12, 4, '.');
  fill(48, 41, 4, 8, '.');
  fill(28, 52, 15, 4, '.');
  fill(33, 52, 3, 4, 'w');
  fill(62, 30, 12, 4, '.');
  fill(67, 52, 7, 4, '.');

  return grid.map((row) => row.join(''));
}

export const archipelago04: MapContent = {
  formatVersion: 1,
  id: contentId('frontline_td:archipelago_04'),
  width: WIDTH,
  height: HEIGHT,
  legend: {
    '.': { surface: contentId('frontline_td:ground'), height: 0 },
    p: { surface: contentId('frontline_td:ground'), height: 1 },
    r: { surface: contentId('frontline_td:ground'), height: 0, ramp: true },
    f: { surface: contentId('frontline_td:forest'), height: 0 },
    w: { surface: contentId('frontline_td:shallow_water'), height: 0 },
    '~': { surface: contentId('frontline_td:deep_water'), height: 0 },
    o: { surface: contentId('frontline_td:ore_field'), height: 0 },
    O: { surface: contentId('frontline_td:ore_field'), height: 1 },
  },
  rows: buildArchipelagoRows(),
  points: {
    player_start: { x: 10, y: 48 },
    border_archipelago_supply: { x: 18, y: 52 },
    enemy_north: { x: 84, y: 8 },
    enemy_east: { x: 86, y: 52 },
    enemy_rally: { x: 75, y: 30 },
    outpost_north_reef: { x: 49, y: 11 },
    outpost_center_atoll: { x: 50, y: 31 },
    outpost_east_port: { x: 80, y: 44 },
    ruin_north_atoll: { x: 17, y: 11 },
    ruin_south_atoll: { x: 52, y: 52 },
  },
};
