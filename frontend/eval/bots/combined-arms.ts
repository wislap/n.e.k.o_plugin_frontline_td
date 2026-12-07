// Combined-arms bot (ADR 0078): builds economy (power + miners/station + ammo),
// layers unlocked Foundry defenses (AA battery, cryo tower, heavy bay, drone hangar,
// mortar battery) before robot factory, guards the approach, and launches combined pushes.
import type { Serializable } from '../../src/core/index';
import type { Controller } from '../../src/kernel/index';
import {
  STATE_BLUEPRINT,
  STATE_DEMOLISHING,
  STATE_OPERATIONAL,
  STATE_SITE,
  STATE_WAITING,
} from '../../src/features/construction/protocol';
import {
  canBuildStructure,
  DECIDE_PERIOD,
  formSquad,
  hasStructure,
  nearest,
  orderSquad,
  ownSquads,
  structures,
  tryBuild,
  unsquadded,
  type BotOptions,
  type Issue,
} from './common';

const POWER = 'frontline_td:power_plant';
const STATION = 'frontline_td:station';
const MINER = 'frontline_td:miner';
const AMMO = 'frontline_td:ammo_factory';
const AA_BATTERY = 'frontline_td:aa_battery';
const CRYO_TOWER = 'frontline_td:cryo_tower';
const HEAVY_BAY = 'frontline_td:heavy_bay';
const DRONE_HANGAR = 'frontline_td:drone_hangar';
const MORTAR_BATTERY = 'frontline_td:mortar_battery';
const FACTORY = 'frontline_td:robot_factory';
const ORE = 'frontline_td:ore';

const GUARD_SIZE = 8;
const SQUAD_SIZE = 8;
const MINERS_WANTED = 2;
const PUSH_ARMY = 20;
const PUSH_DEADLINE = 8 * 60 * 20;

export function createCombinedArmsBot(options: BotOptions): Controller {
  const { faction, db, map, hostile, unlockedIds } = options;
  const ore = db.cargos.byId(ORE)?.index ?? -1;
  const minerKind = db.structures.byId(MINER)?.index ?? -1;
  const powerKind = db.structures.byId(POWER)?.index ?? -1;
  const stationKind = db.structures.byId(STATION)?.index ?? -1;

  const deposits: { x: number; y: number }[] = [];
  const { width, height, surfaces } = map.grid;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((db.surfaces.byIndex(surfaces[y * width + x] ?? 0)?.deposit ?? -1) === ore) {
        deposits.push({ x, y });
      }
    }
  }

  let squadSeq = 0;
  let pushed = false;

  return {
    faction,

    save(): Serializable {
      return { squadSeq, pushed };
    },

    load(data: Serializable): void {
      const s = data as { squadSeq: number; pushed: boolean };
      squadSeq = s.squadSeq;
      pushed = s.pushed;
    },

    decide(input) {
      if (input.tick % DECIDE_PERIOD !== 0) {
        return;
      }
      const issue: Issue = (type, payload) => {
        input.issue(type, payload);
      };
      const snapshot = input.snapshot;
      const own = structures(snapshot, db, (f) => f === Number(faction));
      const base = own.find((s) => s.state === STATE_OPERATIONAL) ?? own[0];
      if (base === undefined) {
        return;
      }
      const hostileAll = structures(snapshot, db, (f) => hostile.has(f));
      const hive = nearest(base, hostileAll);
      const d = hive !== null ? Math.max(1, Math.hypot(hive.x - base.x, hive.y - base.y)) : 1;
      const guardPoint =
        hive !== null
          ? { x: base.x + ((hive.x - base.x) / d) * 7, y: base.y + ((hive.y - base.y) / d) * 7 }
          : base;

      const operationalMiners = own.filter(
        (s) => s.kind === minerKind && s.state === STATE_OPERATIONAL,
      ).length;
      const activeMiners = own.filter(
        (s) => s.kind === minerKind && s.state !== STATE_BLUEPRINT && s.state !== STATE_DEMOLISHING,
      ).length;
      const powerPlants = own.filter(
        (s) => s.kind === powerKind && s.state !== STATE_BLUEPRINT,
      ).length;
      const stations = own.filter(
        (s) =>
          s.kind === stationKind && s.state !== STATE_BLUEPRINT && s.state !== STATE_DEMOLISHING,
      ).length;
      const hasStationInFlight = own.some(
        (s) => s.kind === stationKind && (s.state === STATE_SITE || s.state === STATE_WAITING),
      );
      const deposit = deposits.reduce<{ x: number; y: number } | null>((best, cell) => {
        if (best === null) {
          return cell;
        }
        const d0 = (cell.x - base.x) ** 2 + (cell.y - base.y) ** 2;
        const d1 = (best.x - base.x) ** 2 + (best.y - base.y) ** 2;
        return d0 < d1 ? cell : best;
      }, null);

      const earlyTechChain: readonly {
        id: string;
        anchor: { x: number; y: number };
        radius: number;
      }[] = [
        { id: AMMO, anchor: base, radius: 10 },
        { id: AA_BATTERY, anchor: guardPoint, radius: 10 },
        { id: DRONE_HANGAR, anchor: base, radius: 12 },
      ];
      const lateTechChain: readonly {
        id: string;
        anchor: { x: number; y: number };
        radius: number;
      }[] = [
        { id: CRYO_TOWER, anchor: guardPoint, radius: 10 },
        { id: HEAVY_BAY, anchor: base, radius: 12 },
        { id: MORTAR_BATTERY, anchor: guardPoint, radius: 10 },
        { id: FACTORY, anchor: base, radius: 12 },
      ];

      if (powerPlants < 1) {
        tryBuild(issue, db, map, snapshot, faction, POWER, base, 10);
      } else if (deposit !== null && operationalMiners < MINERS_WANTED) {
        // Wait for in-flight miner sites instead of over-building past MINERS_WANTED,
        // and deduplicate relay stations so construction doesn't spam stations every 20 ticks.
        if (activeMiners < MINERS_WANTED) {
          if (
            !tryBuild(issue, db, map, snapshot, faction, MINER, deposit, 4) &&
            !hasStationInFlight &&
            stations < 2
          ) {
            const mid = { x: (base.x + deposit.x) / 2, y: (base.y + deposit.y) / 2 };
            tryBuild(issue, db, map, snapshot, faction, STATION, mid, 8);
          }
        }
      } else {
        const tryBuildChain = (
          chain: readonly { id: string; anchor: { x: number; y: number }; radius: number }[],
        ): boolean => {
          for (const step of chain) {
            if (
              canBuildStructure(db, step.id, unlockedIds, snapshot) &&
              !hasStructure(snapshot, db, faction, step.id) &&
              tryBuild(issue, db, map, snapshot, faction, step.id, step.anchor, step.radius)
            ) {
              return true;
            }
          }
          return false;
        };
        let issuedBuild = tryBuildChain(earlyTechChain);
        if (!issuedBuild && powerPlants < 2) {
          issuedBuild = tryBuild(issue, db, map, snapshot, faction, POWER, base, 10);
        }
        if (!issuedBuild) {
          tryBuildChain(lateTechChain);
        }
      }

      const squads = ownSquads(snapshot, faction);
      const free = unsquadded(snapshot, faction, squads);
      if (squads.length === 0 && free.length >= GUARD_SIZE) {
        formSquad(issue, free, GUARD_SIZE, 'ca_guard');
      } else if (squads.length > 0 && free.length >= SQUAD_SIZE) {
        formSquad(issue, free, SQUAD_SIZE, `ca:${squadSeq}`);
        squadSeq += 1;
      }
      const army = squads.reduce((a, s) => a + s.memberCount, 0);
      const attackReady = squads.filter((s) => s.tag !== 'ca_guard').length >= 2;
      if (
        !pushed &&
        (input.tick >= PUSH_DEADLINE ||
          (operationalMiners >= MINERS_WANTED && army >= PUSH_ARMY && attackReady))
      ) {
        pushed = true;
      }
      const launchGroup = attackReady;
      for (const squad of squads) {
        if (squad.order.kind === 'idle') {
          if (squad.tag === 'ca_guard' || !pushed || !launchGroup) {
            orderSquad(issue, squad, 'guard', guardPoint.x, guardPoint.y);
          } else {
            const target = nearest(squad.centroid, hostileAll);
            if (target !== null) {
              orderSquad(issue, squad, 'advance', target.x, target.y);
            }
          }
        } else if (
          squad.order.kind === 'guard' &&
          pushed &&
          launchGroup &&
          squad.tag !== 'ca_guard'
        ) {
          // Guard orders never revert to idle on their own (and advance settles
          // into guard upon clearing a waypoint), so re-task attack squads here.
          const target = nearest(squad.centroid, hostileAll);
          if (target !== null) {
            orderSquad(issue, squad, 'advance', target.x, target.y);
          }
        }
      }
    },
  };
}
