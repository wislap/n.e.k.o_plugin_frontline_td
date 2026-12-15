// Combat protocol (ADR 0011, ADR 0074): damage intents are emitted by the
// fire system and scheduled impacts and read back by combat.resolve; events
// feed the client (shot tracers) and cleanup-phase death readers.
import { defineEvent, defineIntent, defineStat } from '../../core/index';

export const DOMAIN_GROUND = 0;
export const DOMAIN_AIR = 1;

export const DOMAIN_MASK_GROUND = 1 << DOMAIN_GROUND;
const DOMAIN_MASK_AIR = 1 << DOMAIN_AIR;
export const DOMAIN_MASK_BOTH = DOMAIN_MASK_GROUND | DOMAIN_MASK_AIR;

export const DELIVERY_INSTANT = 0;
export const DELIVERY_HOMING = 1;
export const DELIVERY_BALLISTIC = 2;

const STATUS_NONE = 0;
export const STATUS_SLOW = 1;
export const STATUS_ARMOR_SHRED = 2;

export function domainCodeOf(domain: 'ground' | 'air'): number {
  return domain === 'air' ? DOMAIN_AIR : DOMAIN_GROUND;
}

export function domainMaskOf(targetDomains: 'ground' | 'air' | 'both'): number {
  if (targetDomains === 'air') return DOMAIN_MASK_AIR;
  if (targetDomains === 'both') return DOMAIN_MASK_BOTH;
  return DOMAIN_MASK_GROUND;
}

export function deliveryCodeOf(delivery: 'instant' | 'homing' | 'ballistic'): number {
  if (delivery === 'homing') return DELIVERY_HOMING;
  if (delivery === 'ballistic') return DELIVERY_BALLISTIC;
  return DELIVERY_INSTANT;
}

export function statusCodeOf(kind: 'slow' | 'armor_shred' | undefined): number {
  if (kind === 'slow') return STATUS_SLOW;
  if (kind === 'armor_shred') return STATUS_ARMOR_SHRED;
  return STATUS_NONE;
}

// Weapon fire rate in basis points (10000 = 1.0x; linear response, floor-quantized, min 0, max 1_000_000).
export const FireRate = defineStat('frontline_td:combat.fire_rate', {
  curve: { kind: 'linear' },
  min: 0,
  max: 1_000_000,
  quantize: 'floor',
  displayUnit: 'bp',
});

// Outgoing shot damage in milli hp (linear response, floor-quantized, min 0, max 2e9).
export const AttackDamage = defineStat('frontline_td:combat.attack_damage', {
  curve: { kind: 'linear' },
  min: 0,
  max: 2_000_000_000,
  quantize: 'floor',
  displayUnit: 'milli',
});

// Incoming damage multiplier in milli hp (hyperbolic diminishing returns, floor-quantized, min 0, max 2e9).
export const DamageTaken = defineStat('frontline_td:combat.damage_taken', {
  curve: { kind: 'hyperbolic', capBp: 20000, halfAtBp: 10000 },
  min: 0,
  max: 2_000_000_000,
  quantize: 'floor',
  lowerIsBetter: true,
  displayUnit: 'milli',
});

// Ammo/energy cost per shot in milli units (hyperbolic curve, floor-quantized, min 0, max 2e9).
export const WeaponShotCost = defineStat('frontline_td:combat.weapon_shot_cost', {
  curve: { kind: 'hyperbolic', capBp: 20000, halfAtBp: 10000 },
  min: 0,
  max: 2_000_000_000,
  quantize: 'floor',
  lowerIsBetter: true,
  displayUnit: 'milli',
});

// Effective weapon range in cells (logarithmic scaling, min 0.5, max 256).
export const WeaponRange = defineStat('frontline_td:combat.weapon_range', {
  curve: { kind: 'log', scaleBp: 5000, pivotBp: 10000 },
  min: 0.5,
  max: 256,
  displayUnit: 'raw',
});

// Entity maximum health in milli hp (linear response, floor-quantized, min 1, max 2e9).
export const MaxHealth = defineStat('frontline_td:combat.max_health', {
  curve: { kind: 'linear' },
  min: 1,
  max: 2_000_000_000,
  quantize: 'floor',
  displayUnit: 'milli',
});

// target = entity handle, amount = milli damage; optional armor pierce,
// status application, and target energy drain (ADR 0074).
export type DamagePayload = {
  target: number;
  amount: number;
  pierceBp?: number;
  statusKind?: number;
  statusValueBp?: number;
  statusTicks?: number;
  energyDrainMilli?: number;
};
// Damage intent emitted by fire systems and resolved in combat.resolve.
export const DamageIntent = defineIntent<DamagePayload>('frontline_td:combat.damage');

// Fraction of max HP a construction site starts with before build progress heals the rest.
export const SITE_START_HP_BP = 1000;

// Heal/progress-hp gain intent emitted by construction and resolved in combat.heal.
export type HealPayload = { target: number; fromBp: number; toBp: number };
// Bounded proportional HP gain over [fromBp, toBp] (preserves prior combat damage).
export const HealIntent = defineIntent<HealPayload>('frontline_td:combat.heal');

// Shot tracer endpoints, entity handles, and optional delivery metadata.
export type ShotPayload = {
  from: number;
  to: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  delivery?: number;
  flightTicks?: number;
  aoeRadius?: number;
  statusKind?: number;
  srcAir?: boolean;
  dstAir?: boolean;
};
// Event emitted when a weapon fires (visible to all observers).
export const CombatShot = defineEvent<ShotPayload>('frontline_td:combat.shot', 'all');

// Resolved projectile impact payload emitted when a scheduled homing/ballistic impact fires.
export type ImpactPayload = {
  x: number;
  y: number;
  delivery: number;
  aoeRadius?: number;
  statusKind?: number;
  dstAir?: boolean;
};
// Event emitted when a scheduled projectile impact resolves (visible to all observers).
export const CombatImpacted = defineEvent<ImpactPayload>('frontline_td:combat.impacted', 'all');

// Emitted once per entity when its hp drops to 0; cleanup-phase readers
// (movement, construction) release per-entity resources before combat's
// own despawn runs.
export type DiedPayload = {
  handle: number;
  faction: number;
  x: number;
  y: number;
  domain: number;
  maxHp: number;
  isStructure: boolean;
};
// Event emitted once when an entity's hp reaches <= 0 (visible to all observers).
export const CombatDied = defineEvent<DiedPayload>('frontline_td:combat.died', 'all');

// Inspector section id for combat entities.
export const COMBAT_INSPECTOR_ID = 'frontline_td:combat';

// Inspector section payload emitted by frontline_td:combat.
export type CombatInspection = {
  hp: number;
  max: number;
  readyIn?: number;
  target?: number;
  costCargo?: number;
  costStock?: number;
};
