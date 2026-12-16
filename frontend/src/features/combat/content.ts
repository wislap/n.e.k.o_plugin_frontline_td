// Combat content schema (ADR 0011, ADR 0074): supports orthogonal
// delivery ('instant' | 'homing' | 'ballistic'), minRange, AoE splash,
// spatial targetDomains ('ground' | 'air' | 'both'), armorPierceBp,
// optional timed status effects, and optional target energy drain.
// range/minRange/aoeRadius in cells, damage in units (converted to milli
// by the loader), cooldown/duration in seconds (converted to ticks),
// projectileSpeed in cells/s (converted to cells/tick), cost/drain in units.
import { s } from '../../core/index';

const weaponStatusSchema = s.object({
  kind: s.enumOf(['slow', 'armor_shred'] as const),
  duration: s.number({ min: 0.1, max: 60 }),
  valueBp: s.int({ min: 1, max: 10000 }),
});

const WEAPON_FIRE_SOUNDS = [
  'kinetic',
  'heavy',
  'drone',
  'bio',
  'cryo',
  'missile',
  'mortar',
] as const;
// Weapon fire sound identifier consumed by combat UI audio.
export type WeaponFireSound = (typeof WEAPON_FIRE_SOUNDS)[number];

// Content schema for unit and structure weapons (ADR 0011, ADR 0074, ADR 0085).
export const weaponSchema = s.object({
  range: s.number({ min: 0.5, max: 64 }),
  minRange: s.optional(s.number({ min: 0, max: 64 })),
  damage: s.int({ min: 1, max: 2_000_000 }),
  cooldown: s.number({ min: 0.05, max: 60 }),
  delivery: s.enumOf(['instant', 'homing', 'ballistic'] as const),
  projectileSpeed: s.optional(s.number({ min: 0.5, max: 120 })),
  aoeRadius: s.optional(s.number({ min: 0.1, max: 16 })),
  targetDomains: s.optional(s.enumOf(['ground', 'air', 'both'] as const)),
  armorPierceBp: s.optional(s.int({ min: 0, max: 10000 })),
  status: s.optional(weaponStatusSchema),
  energyDrain: s.optional(s.number({ min: 0.01, max: 1000 })),
  cost: s.optional(
    s.object({
      cargo: s.contentId(),
      amount: s.number({ min: 0, max: 2_000_000 }),
    }),
  ),
  // Client-only audio fire hint; sim never reads it.
  audio: s.optional(
    s.object({
      fire: s.optional(s.enumOf(WEAPON_FIRE_SOUNDS)),
    }),
  ),
});
