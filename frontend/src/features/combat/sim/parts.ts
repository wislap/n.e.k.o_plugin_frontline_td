// Spawn-part factories injected into units' and construction's spawn
// sites: units and completed structures start at full max HP, build
// sites start at SITE_START_HP_BP (10%) and scale up with build progress.
import type { ResolvedStructure, ResolvedUnit, ResolvedWeapon } from '../../../content/index';
import { floorDiv, MILLI } from '../../../core/index';
import type { ComponentRef, SpawnInit } from '../../../kernel/index';
import {
  DOMAIN_GROUND,
  SITE_START_HP_BP,
  deliveryCodeOf,
  domainCodeOf,
  domainMaskOf,
  statusCodeOf,
} from '../protocol';
import { FREE_COST_CARGO, Health, Targetable, Weapon } from './components';

type Part = readonly [ComponentRef, Record<string, number>?];

function weaponInit(weapon: ResolvedWeapon): Record<string, number> {
  return {
    range: weapon.range,
    minRange: weapon.minRange,
    damage: weapon.damageMilli,
    cooldown: weapon.cooldownTicks,
    readyAt: 0,
    delivery: deliveryCodeOf(weapon.delivery),
    projSpeed: weapon.projectileCellsPerTick,
    aoeRadius: weapon.aoeRadius,
    targetDomains: domainMaskOf(weapon.targetDomains),
    armorPierceBp: weapon.armorPierceBp,
    statusKind: statusCodeOf(weapon.status?.kind),
    statusValueBp: weapon.status?.valueBp ?? 0,
    statusTicks: weapon.status?.durationTicks ?? 0,
    energyDrainMilli: weapon.energyDrainMilli,
    costCargo: weapon.costCargo < 0 ? FREE_COST_CARGO : weapon.costCargo,
    costAmount: weapon.costMilli,
    target: 0,
  };
}

// Combat spawn-part factory for units (Health, Targetable, optional Weapon).
export function unitParts(unit: ResolvedUnit): SpawnInit {
  const hp = unit.hp * MILLI;
  const init: Part[] = [
    [Health, { hp, max: hp, baseMax: hp }],
    [
      Targetable,
      {
        radius: unit.radius,
        domain: domainCodeOf(unit.domain),
        armor: unit.armorMilli,
      },
    ],
  ];
  if (unit.weapon !== undefined) {
    init.push([Weapon, weaponInit(unit.weapon)]);
  }
  return init;
}

// Road-segment parts (E1): flat segment hp and a 0.5-cell hit radius.
// Structural param type — the full desc lives in construction's
// protocol (no cross-feature type import).
export function roadSegmentParts(desc: { hp: number }): SpawnInit {
  const hp = desc.hp * MILLI;
  return [
    [Health, { hp, max: hp, baseMax: hp }],
    [Targetable, { radius: 0.5, domain: DOMAIN_GROUND, armor: 0 }],
  ];
}

// Combat spawn-part factory for structures (optional Health, Targetable, optional Weapon).
export function structureParts(
  kind: ResolvedStructure,
  _x?: number,
  _y?: number,
  phase: 'site' | 'complete' = 'complete',
  _tick?: number,
  _costScaleBp?: number,
  startHpBp = SITE_START_HP_BP,
): SpawnInit {
  const init: Part[] = [];
  if (kind.hp !== undefined) {
    const max = kind.hp * MILLI;
    const clampedBp = Math.max(1, Math.min(10000, Math.trunc(startHpBp)));
    const hp = phase === 'site' ? Math.max(1, floorDiv(max * clampedBp, 10000)) : max;
    init.push([Health, { hp, max, baseMax: max }]);
  }
  init.push([
    Targetable,
    {
      radius: Math.max(kind.footprint.w, kind.footprint.h) / 2,
      domain: DOMAIN_GROUND,
      armor: kind.armorMilli,
    },
  ]);
  if (kind.weapon !== undefined) {
    init.push([Weapon, weaponInit(kind.weapon)]);
  }
  return init;
}
