// Shared buildable structure catalog, sorting, and live stat/cost projection
// used by BuildMenu, BuildPreviewPanel, and construction inspector subjects.
import { localName, type ContentDb, type ResolvedStructure } from '../../../content/index';
import {
  FactionModifiersChannel,
  MILLI,
  TICKS_PER_SECOND,
  floorDiv,
  isContentUnlocked,
  readChannel,
  snapshotFactionStat,
  type Snapshot,
} from '../../../core/index';
import { MaxHealth } from '../../combat/protocol';
import { LogisticsNetworkChannel } from '../../logistics/protocol';
import { BUILD_CATEGORIES, type BuildCategory } from '../content';
import { BuildCost, BuildSpeed } from '../protocol';

export type BuildCategoryFilter = 'all' | BuildCategory;

interface BuildCostEntry {
  readonly cargo: number;
  readonly cargoKey: string;
  readonly milli: number;
  readonly formatted: string;
  readonly stockMilli: number | null;
  readonly affordable: boolean;
}

interface StructureProducerProfile {
  readonly inputs: readonly { readonly cargoKey: string; readonly formatted: string }[];
  readonly outputs: readonly { readonly cargoKey: string; readonly formatted: string }[];
  readonly unitOutputs: readonly string[];
  readonly cycleSec: string;
}

interface StructureNodeProfile {
  readonly connectCells: number;
  readonly service: number;
  readonly vehicles: number;
  readonly warehouse: boolean;
}

interface StructureWeaponProfile {
  readonly range: number;
  readonly damage: string;
  readonly cooldownSec: string;
  readonly dps: string;
  readonly costCargoKey: string | null;
  readonly costFormatted: string | null;
}

export interface StructureBuildProfile {
  readonly costs: readonly BuildCostEntry[];
  readonly allAffordable: boolean;
  readonly buildSecondsText: string | null;
  readonly maxHp: number;
  readonly vision: number;
  readonly requiresDepositKey: string | null;
  readonly producer: StructureProducerProfile | null;
  readonly node: StructureNodeProfile | null;
  readonly weapon: StructureWeaponProfile | null;
  readonly upkeep: readonly { readonly cargoKey: string; readonly ratePerSec: string }[];
  readonly reserves: readonly { readonly cargoKey: string; readonly capacity: string }[];
}

function formatBuildSeconds(ticks: number): string {
  const sec = ticks / TICKS_PER_SECOND;
  return Number.isInteger(sec) ? String(sec) : sec.toFixed(1);
}

function formatCargoUnits(milli: number): string {
  return milli % MILLI === 0 ? String(milli / MILLI) : String(Number((milli / MILLI).toFixed(2)));
}

function formatRateUnits(milliPerSec: number): string {
  const rounded = Math.round((milliPerSec / MILLI) * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function cargoKeyByIndex(db: ContentDb, cargoIndex: number): string {
  const cargoId = db.cargos.byIndex(cargoIndex)?.id ?? String(cargoIndex);
  return localName(cargoId);
}

function hasCombatStatModifiers(snapshot: Snapshot | null): boolean {
  return readChannel(snapshot, FactionModifiersChannel) !== null;
}

export function listBuildMenuStructures(
  db: ContentDb,
  snapshot: Snapshot | null,
  category: BuildCategoryFilter,
): readonly ResolvedStructure[] {
  const filtered = db.structures.list.filter(
    (s) =>
      s.build !== undefined &&
      isContentUnlocked(snapshot, s.requiresUnlock) &&
      (category === 'all' || s.build.category === category),
  );

  return filtered.slice().sort((a, b) => {
    const catA = BUILD_CATEGORIES.indexOf(a.build?.category ?? 'production');
    const catB = BUILD_CATEGORIES.indexOf(b.build?.category ?? 'production');
    if (catA !== catB) {
      return catA - catB;
    }
    const costA = a.build?.cost[0]?.milli ?? 0;
    const costB = b.build?.cost[0]?.milli ?? 0;
    if (costA !== costB) {
      return costA - costB;
    }
    return a.id.localeCompare(b.id);
  });
}

export function computeStructureBuildProfile(
  db: ContentDb,
  snapshot: Snapshot | null,
  observer: number,
  structure: ResolvedStructure,
): StructureBuildProfile {
  const network = readChannel(snapshot, LogisticsNetworkChannel);
  const stock = network?.stock ?? null;

  const costBp = snapshotFactionStat(snapshot, observer, BuildCost, 10000, structure.tags);
  const costs: BuildCostEntry[] = (structure.build?.cost ?? []).map((c) => {
    const scaledMilli = floorDiv(c.milli * costBp, 10000);
    const stockMilli = stock !== null ? (stock[c.cargo] ?? 0) : null;
    return {
      cargo: c.cargo,
      cargoKey: cargoKeyByIndex(db, c.cargo),
      milli: scaledMilli,
      formatted: formatCargoUnits(scaledMilli),
      stockMilli,
      affordable: stockMilli === null || stockMilli >= scaledMilli,
    };
  });

  const speedMilli = snapshotFactionStat(snapshot, observer, BuildSpeed, MILLI, structure.tags);
  const buildSecondsText =
    structure.build === undefined || speedMilli <= 0
      ? null
      : formatBuildSeconds(
          Math.max(1, Math.ceil((structure.build.timeTicks * MILLI) / speedMilli)),
        );

  const maxHp =
    structure.hp !== undefined
      ? hasCombatStatModifiers(snapshot)
        ? Math.max(
            1,
            floorDiv(
              snapshotFactionStat(
                snapshot,
                observer,
                MaxHealth,
                structure.hp * MILLI,
                structure.tags,
              ),
              MILLI,
            ),
          )
        : structure.hp
      : 0;

  const requiresDepositKey =
    structure.requiresDeposit !== undefined && structure.requiresDeposit >= 0
      ? cargoKeyByIndex(db, structure.requiresDeposit)
      : null;

  const producer: StructureProducerProfile | null =
    structure.producer !== undefined
      ? {
          inputs: structure.producer.inputs.map((entry) => ({
            cargoKey: cargoKeyByIndex(db, entry.cargo),
            formatted: formatCargoUnits(entry.milli),
          })),
          outputs: structure.producer.outputs.map((entry) => ({
            cargoKey: cargoKeyByIndex(db, entry.cargo),
            formatted: formatCargoUnits(entry.milli),
          })),
          unitOutputs: (structure.producer.unitOutput ?? []).map((id) => localName(id)),
          cycleSec: formatBuildSeconds(structure.producer.timeTicks),
        }
      : null;

  const node: StructureNodeProfile | null =
    structure.node !== undefined
      ? {
          connectCells: Math.round(structure.node.connect / 10),
          service: structure.node.service,
          vehicles: structure.node.vehicles,
          warehouse: structure.node.warehouse,
        }
      : null;

  const weapon: StructureWeaponProfile | null =
    structure.weapon !== undefined
      ? (() => {
          const cooldownTicks = Math.max(1, structure.weapon.cooldownTicks);
          const damageVal = structure.weapon.damageMilli / MILLI;
          const cooldownSecVal = cooldownTicks / TICKS_PER_SECOND;
          const dpsVal = Math.round((damageVal / cooldownSecVal) * 10) / 10;
          return {
            range: structure.weapon.range,
            damage: formatCargoUnits(structure.weapon.damageMilli),
            cooldownSec: formatBuildSeconds(cooldownTicks),
            dps: Number.isInteger(dpsVal) ? String(dpsVal) : dpsVal.toFixed(1),
            costCargoKey:
              structure.weapon.costCargo >= 0
                ? cargoKeyByIndex(db, structure.weapon.costCargo)
                : null,
            costFormatted:
              structure.weapon.costCargo >= 0 ? formatCargoUnits(structure.weapon.costMilli) : null,
          };
        })()
      : null;

  const cycleSec = Math.max(1, db.logistics.cycleTicks) / TICKS_PER_SECOND;
  const upkeep = (structure.stores ?? [])
    .filter((s) => s.rateMilliPerCycle < 0)
    .map((s) => ({
      cargoKey: cargoKeyByIndex(db, s.cargo),
      ratePerSec: formatRateUnits(Math.abs(s.rateMilliPerCycle) / cycleSec),
    }));

  const reserves =
    node !== null && producer === null
      ? (structure.stores ?? [])
          .filter((s) => s.capacityMilli > 0 && s.rateMilliPerCycle >= 0)
          .map((s) => ({
            cargoKey: cargoKeyByIndex(db, s.cargo),
            capacity: formatCargoUnits(s.capacityMilli),
          }))
      : [];

  return {
    costs,
    allAffordable: costs.every((c) => c.affordable),
    buildSecondsText,
    maxHp,
    vision: structure.vision,
    requiresDepositKey,
    producer,
    node,
    weapon,
    upkeep,
    reserves,
  };
}
