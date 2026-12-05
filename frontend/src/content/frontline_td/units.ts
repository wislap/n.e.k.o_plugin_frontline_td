// Base-pack units (ADR 0022, ADR 0074, ADR 0075).
import { contentId } from '../../core/index';
import type { UnitContent } from '../../features/units/content';

export const units: readonly UnitContent[] = [
  {
    id: contentId('frontline_td:robot'),
    speed: 2.5,
    radius: 0.35,
    movementClass: contentId('frontline_td:ground'),
    hp: 50,
    vision: 7,
    // Lifeline battery: 60 energy, drains 0.05 units/s (upkeep).
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 60,
        class: 'lifeline',
        ratePerSecond: -0.05,
      },
    ],
    // Laser: 5-cell reach, 4 damage every 0.6 s, 0.2 energy per shot (engages air & ground).
    weapon: {
      range: 5,
      damage: 4,
      cooldown: 0.6,
      delivery: 'instant',
      targetDomains: 'both',
      cost: { cargo: contentId('frontline_td:energy'), amount: 0.2 },
    },
  },
  {
    id: contentId('frontline_td:interceptor_drone'),
    speed: 4.2,
    radius: 0.35,
    movementClass: contentId('frontline_td:air'),
    domain: 'air',
    hp: 45,
    vision: 9,
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 60,
        class: 'lifeline',
        ratePerSecond: -0.08,
      },
    ],
    weapon: {
      range: 6,
      damage: 5,
      cooldown: 0.5,
      delivery: 'instant',
      targetDomains: 'both',
      cost: { cargo: contentId('frontline_td:energy'), amount: 0.2 },
    },
    visual: { shape: 'cone', scale: 0.85 },
  },
  {
    id: contentId('frontline_td:vanguard_mech'),
    speed: 1.8,
    radius: 0.45,
    movementClass: contentId('frontline_td:ground'),
    domain: 'ground',
    hp: 160,
    armor: 4,
    vision: 7,
    stores: [
      {
        cargo: contentId('frontline_td:energy'),
        capacity: 90,
        class: 'lifeline',
        ratePerSecond: -0.06,
      },
    ],
    weapon: {
      range: 5.5,
      damage: 14,
      cooldown: 1.2,
      delivery: 'instant',
      targetDomains: 'ground',
      armorPierceBp: 5000,
      cost: { cargo: contentId('frontline_td:energy'), amount: 0.4 },
    },
    visual: { shape: 'box', scale: 1.25 },
  },
  {
    id: contentId('frontline_td:crawler'),
    speed: 3.0,
    radius: 0.35,
    movementClass: contentId('frontline_td:ground'),
    hp: 40,
    vision: 6,
    // Melee: free weapon, no battery (monster).
    weapon: { range: 0.6, damage: 6, cooldown: 1.0, delivery: 'instant', targetDomains: 'ground' },
    // Low box — the skittering mass.
    visual: { shape: 'box', scale: 0.55 },
  },
  {
    id: contentId('frontline_td:spitter'),
    speed: 2.2,
    radius: 0.3,
    movementClass: contentId('frontline_td:ground'),
    hp: 25,
    vision: 8,
    weapon: { range: 5, damage: 3, cooldown: 1.2, delivery: 'instant', targetDomains: 'both' },
    visual: { shape: 'cone', scale: 0.9 },
  },
  {
    id: contentId('frontline_td:raider'),
    speed: 3.5,
    radius: 0.3,
    movementClass: contentId('frontline_td:ground'),
    hp: 30,
    vision: 7,
    // Monster raider: free weapon, no battery. Keeps its published id
    // and the logistics interceptor role (ADR 0030).
    weapon: { range: 0.6, damage: 4, cooldown: 0.8, delivery: 'instant', targetDomains: 'ground' },
    interceptor: { strength: 5000 },
    // Small sphere — the fast infiltrator.
    visual: { shape: 'sphere', scale: 0.75 },
  },
  {
    id: contentId('frontline_td:wasp'),
    speed: 3.8,
    radius: 0.3,
    movementClass: contentId('frontline_td:air'),
    domain: 'air',
    hp: 30,
    vision: 8,
    weapon: { range: 4.5, damage: 4, cooldown: 0.9, delivery: 'instant', targetDomains: 'both' },
    visual: { shape: 'cone', scale: 0.75 },
  },
  {
    id: contentId('frontline_td:beetle'),
    speed: 1.6,
    radius: 0.45,
    movementClass: contentId('frontline_td:ground'),
    domain: 'ground',
    hp: 140,
    armor: 4,
    vision: 6,
    weapon: { range: 0.7, damage: 12, cooldown: 1.2, delivery: 'instant', targetDomains: 'ground' },
    visual: { shape: 'box', scale: 1.2 },
  },
];
