// Citadel Ridge map `frontline_td:citadel_03`: 96 x 64 (ADR 0077).
// Features a central 3-tier elevation citadel ridge (`height 0 -> 1 -> 2`),
// deep-water moats that funnel ground pushes while enemy air wings flank freely,
// and two neutral outpost ruins ready for early reclamation.
import { contentId } from '../../../core/index';
import type { MapContent } from '../../../features/terrain/content';

const WIDTH = 96;
const HEIGHT = 64;

function buildCitadelRows(): string[] {
  const grid: string[][] = Array.from({ length: HEIGHT }, () => new Array<string>(WIDTH).fill('.'));
  const fill = (x0: number, y0: number, w: number, h: number, ch: string): void => {
    for (let y = y0; y < y0 + h; y++) {
      const row = grid[y];
      if (row === undefined) continue;
      for (let x = x0; x < x0 + w; x++) {
        if (x >= 0 && x < WIDTH) row[x] = ch;
      }
    }
  };

  // Perimeter rock ridges framing north and south approaches.
  fill(24, 0, 48, 2, '#');
  fill(28, 62, 46, 2, '#');
  fill(8, 8, 4, 3, '#');
  fill(70, 56, 5, 3, '#');

  // SW player plateau (height 1) with ore patch and 4-wide north/east ramps.
  fill(3, 42, 23, 19, 'p');
  fill(5, 44, 3, 3, 'O');
  fill(11, 41, 4, 1, 'r');
  fill(26, 48, 1, 4, 'r');

  // Central high-ground citadel ridge (height 1 terrace -> height 2 summit).
  fill(34, 20, 27, 23, 'p');
  fill(33, 29, 1, 5, 'r');
  fill(61, 29, 1, 5, 'r');
  fill(40, 25, 15, 13, 'h');
  fill(39, 29, 1, 4, 'R');
  fill(55, 29, 1, 4, 'R');

  // Flanking deep-water moats isolating central flanks for air pressure.
  fill(36, 13, 18, 4, '~');
  fill(38, 46, 18, 4, '~');

  // Lowland ore veins and cover forests.
  fill(19, 14, 3, 3, 'o');
  fill(63, 53, 3, 3, 'o');
  fill(68, 17, 3, 3, 'o');
  fill(12, 24, 7, 6, 'f');
  fill(72, 36, 8, 5, 'f');
  fill(28, 53, 6, 4, 'f');

  return grid.map((row) => row.join(''));
}

export const citadel03: MapContent = {
  formatVersion: 1,
  id: contentId('frontline_td:citadel_03'),
  width: WIDTH,
  height: HEIGHT,
  legend: {
    '.': { surface: contentId('frontline_td:ground'), height: 0 },
    p: { surface: contentId('frontline_td:ground'), height: 1 },
    h: { surface: contentId('frontline_td:ground'), height: 2 },
    r: { surface: contentId('frontline_td:ground'), height: 0, ramp: true },
    R: { surface: contentId('frontline_td:ground'), height: 1, ramp: true },
    f: { surface: contentId('frontline_td:forest'), height: 0 },
    w: { surface: contentId('frontline_td:shallow_water'), height: 0 },
    '~': { surface: contentId('frontline_td:deep_water'), height: 0 },
    '#': { surface: contentId('frontline_td:rock'), height: 0 },
    o: { surface: contentId('frontline_td:ore_field'), height: 0 },
    O: { surface: contentId('frontline_td:ore_field'), height: 1 },
  },
  rows: buildCitadelRows(),
  points: {
    player_start: { x: 9, y: 49 },
    border_citadel_radar: { x: 18, y: 45 },
    enemy_north: { x: 84, y: 7 },
    enemy_east: { x: 86, y: 46 },
    enemy_rally: { x: 72, y: 28 },
    outpost_citadel: { x: 46, y: 29 },
    outpost_north_pass: { x: 48, y: 6 },
    ruin_west_overlook: { x: 24, y: 18 },
    ruin_south_depot: { x: 58, y: 52 },
  },
};
