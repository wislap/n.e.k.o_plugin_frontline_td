// Base-pack campaign / assault scenarios (Contract B).
import { contentId, toFactionId } from '../../core/index';
import type { ScenarioDef } from '../meta-schema';

export const scenarios: readonly ScenarioDef[] = [
  {
    id: contentId('frontline_td:sector_proto_01'),
    mapId: contentId('frontline_td:proto_01'),
    mode: contentId('frontline_td:assault'),
    titleKey: 'hub.sector.proto_01.title',
    descKey: 'hub.sector.proto_01.desc',
    difficulty: 'standard',
    factions: [
      {
        id: toFactionId(1),
        controller: 'local',
        structures: [{ structure: contentId('frontline_td:main_base'), point: 'player_start' }],
        units: [{ unit: contentId('frontline_td:robot'), point: 'player_start', count: 24 }],
        stock: {
          'frontline_td:material': 200,
          'frontline_td:ore': 100,
          'frontline_td:energy': 100,
          'frontline_td:ammo': 50,
        },
      },
      {
        id: toFactionId(2),
        controller: 'director',
        vision: 'omniscient',
        structures: [
          { structure: contentId('frontline_td:hive'), point: 'enemy_north' },
          { structure: contentId('frontline_td:outpost'), point: 'outpost_south' },
          { structure: contentId('frontline_td:outpost'), point: 'outpost_west' },
          { structure: contentId('frontline_td:outpost'), point: 'outpost_east' },
        ],
        units: [
          { unit: contentId('frontline_td:crawler'), point: 'enemy_north', count: 12 },
          { unit: contentId('frontline_td:spitter'), point: 'enemy_north', count: 4 },
          { unit: contentId('frontline_td:raider'), point: 'enemy_east', count: 6 },
          { unit: contentId('frontline_td:crawler'), point: 'outpost_south', count: 3 },
          { unit: contentId('frontline_td:spitter'), point: 'outpost_south', count: 1 },
          { unit: contentId('frontline_td:crawler'), point: 'outpost_west', count: 4 },
          { unit: contentId('frontline_td:spitter'), point: 'outpost_west', count: 2 },
          { unit: contentId('frontline_td:crawler'), point: 'outpost_east', count: 4 },
          { unit: contentId('frontline_td:spitter'), point: 'outpost_east', count: 2 },
        ],
      },
    ],
    relations: [{ a: toFactionId(1), b: toFactionId(2), relation: 'hostile' }],
  },
  {
    id: contentId('frontline_td:sector_canyon_02'),
    mapId: contentId('frontline_td:canyon_02'),
    mode: contentId('frontline_td:assault'),
    titleKey: 'hub.sector.canyon_02.title',
    descKey: 'hub.sector.canyon_02.desc',
    difficulty: 'elevated',
    factions: [
      {
        id: toFactionId(1),
        controller: 'local',
        structures: [{ structure: contentId('frontline_td:main_base'), point: 'player_start' }],
        units: [{ unit: contentId('frontline_td:robot'), point: 'player_start', count: 24 }],
        stock: {
          'frontline_td:material': 220,
          'frontline_td:ore': 100,
          'frontline_td:energy': 100,
          'frontline_td:ammo': 60,
        },
      },
      {
        id: toFactionId(2),
        controller: 'director',
        vision: 'omniscient',
        structures: [
          { structure: contentId('frontline_td:spire_hive'), point: 'enemy_north' },
          { structure: contentId('frontline_td:outpost'), point: 'outpost_north' },
          { structure: contentId('frontline_td:outpost'), point: 'outpost_south' },
          { structure: contentId('frontline_td:outpost'), point: 'outpost_center' },
        ],
        units: [
          { unit: contentId('frontline_td:crawler'), point: 'enemy_north', count: 12 },
          { unit: contentId('frontline_td:spitter'), point: 'enemy_north', count: 5 },
          { unit: contentId('frontline_td:wasp'), point: 'enemy_north', count: 2 },
          { unit: contentId('frontline_td:beetle'), point: 'enemy_north', count: 2 },
          { unit: contentId('frontline_td:raider'), point: 'enemy_east', count: 8 },
          { unit: contentId('frontline_td:crawler'), point: 'outpost_north', count: 4 },
          { unit: contentId('frontline_td:spitter'), point: 'outpost_north', count: 2 },
          { unit: contentId('frontline_td:crawler'), point: 'outpost_south', count: 4 },
          { unit: contentId('frontline_td:spitter'), point: 'outpost_south', count: 2 },
          { unit: contentId('frontline_td:crawler'), point: 'outpost_center', count: 4 },
          { unit: contentId('frontline_td:spitter'), point: 'outpost_center', count: 2 },
        ],
      },
    ],
    relations: [{ a: toFactionId(1), b: toFactionId(2), relation: 'hostile' }],
  },
];
