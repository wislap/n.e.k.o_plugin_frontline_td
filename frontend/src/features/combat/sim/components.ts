// Combat components: Health (milli hp, current max, immutable baseMax),
// Targetable (hit radius, spatial domain, flat milli armor), Weapon
// (orthogonal instant/homing/ballistic emitter; target stores the last
// acquired target handle, 0 = none, costCargo 0xFFFF = free), StatusTimers
// (expiration ticks for timed combat debuffs), plus re-exported FireRate.
import { defineComponent } from '../../../kernel/index';

// Re-export FireRate from combat/protocol for back-compat.
export { FireRate } from '../protocol';

// Entity health component storing current hp, effective max, base max in milli hp,
// and the last synced modifierEpoch + 1 (0 = force resync).
export const Health = defineComponent('frontline_td:combat.health', {
  hp: 'i32',
  max: 'i32',
  baseMax: 'i32',
  syncedEpoch: 'u32',
});

// Spawn-only hit shape, spatial domain (0 = ground, 1 = air), and flat milli armor.
export const Targetable = defineComponent('frontline_td:combat.targetable', {
  radius: 'f64',
  domain: 'u8',
  armor: 'i32',
});

// Sentinel costCargo value denoting a zero-cost weapon.
export const FREE_COST_CARGO = 0xffff;

// Weapon component for units and defensive structures (ADR 0011, ADR 0074).
export const Weapon = defineComponent('frontline_td:combat.weapon', {
  range: 'f64',
  minRange: 'f64',
  damage: 'i32',
  cooldown: 'u32',
  readyAt: 'u32',
  delivery: 'u8',
  projSpeed: 'f64',
  aoeRadius: 'f64',
  targetDomains: 'u8',
  armorPierceBp: 'u16',
  statusKind: 'u8',
  statusValueBp: 'i32',
  statusTicks: 'u32',
  energyDrainMilli: 'i32',
  costCargo: 'u16',
  costAmount: 'i32',
  // Acquired target entity handle; 0 = none.
  target: 'f64',
});

// Expiration tick bounds for active combat status effects (0 = inactive).
export const StatusTimers = defineComponent('frontline_td:combat.status_timers', {
  slowUntil: 'u32',
  shredUntil: 'u32',
});
