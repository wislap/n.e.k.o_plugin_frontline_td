// M1 tests: domain-filtered squad target acquisition (ground-only squads never
// lock onto air units) and mixed air+ground squad resupply / blocked-route
// retargeting independent of which member leads activeIds.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import type { ResolvedStructure, ResolvedUnit } from '../../../content/index';
import { toFactionId, toTick } from '../../../core/index';
import type { CommandEnvelope, EntityHandle, Serializable } from '../../../core/index';
import { Faction, InWorld, createSimulation } from '../../../kernel/index';
import type { SimConfig, SimModule, SpawnInit } from '../../../kernel/index';
import { must } from '../../../testing/index';
import { DOMAIN_MASK_GROUND } from '../../combat/protocol';
import {
  Health,
  Weapon,
  createCombatModule,
  structureParts as combatStructureParts,
  unitParts as combatUnitParts,
} from '../../combat/sim/index';
import type { VisibilityQuery } from '../../../kernel/index';
import { Structure, createConstructionModule } from '../../construction/sim/index';
import {
  CargoStore,
  createLogisticsModule,
  structureParts as logisticsStructureParts,
  unitParts as logisticsUnitParts,
} from '../../logistics/sim/index';
import {
  FormationGuide,
  MoveTarget,
  Position,
  createMovementModule,
  moverComponents,
} from '../../movement/sim/index';
import { createPathingModule } from '../../pathing/sim/index';
import {
  createProductionModule,
  structureParts as productionStructureParts,
} from '../../production/sim/index';
import { createTerrainModule } from '../../terrain/sim/index';
import type { FactionStart } from '../../units/sim/index';
import { SquadsChannel, type SquadsSnapshot } from '../protocol';
import { createSquadsModule } from './module';
import { createSquadsEnv, loadSquads, saveSquads } from './state';

const DB = loadContent();
const F1 = toFactionId(1);
const F2 = toFactionId(2);
const ENERGY = must(DB.cargos.byId('frontline_td:energy'), 'energy').index;
const GROUND_SURF = must(DB.surfaces.byId('frontline_td:ground'), 'ground').index;
const ROCK_SURF = must(DB.surfaces.byId('frontline_td:rock'), 'rock').index;
const BASE = must(DB.structures.byId('frontline_td:main_base'), 'main_base');
const DEPOT = must(DB.structures.byId('frontline_td:supply_depot'), 'supply_depot');
const ROBOT = must(DB.units.byId('frontline_td:robot'), 'robot');
const MECH = must(DB.units.byId('frontline_td:vanguard_mech'), 'vanguard_mech');
const CRAWLER = must(DB.units.byId('frontline_td:crawler'), 'crawler');
const DRONE = must(DB.units.byId('frontline_td:interceptor_drone'), 'interceptor_drone');
const WASP = must(DB.units.byId('frontline_td:wasp'), 'wasp');

type Patch = (comp: unknown, init: Record<string, number>) => Record<string, number>;

function unitSpawn(unit: ResolvedUnit, x: number, y: number, patch?: Patch): SpawnInit {
  const parts: SpawnInit = [
    ...moverComponents(x + 0.5, y + 0.5, unit.cellsPerTick, unit.radius, unit.movementClass),
    ...logisticsUnitParts(unit),
    ...combatUnitParts(unit),
  ];
  if (patch === undefined) {
    return parts;
  }
  return parts.map(([comp, init]) => [
    comp,
    patch(comp, { ...(init ?? {}) } as Record<string, number>),
  ]);
}

function structSpawn(kind: ResolvedStructure, x: number, y: number): SpawnInit {
  return [
    [Structure, { kind: kind.index, x, y }],
    ...logisticsStructureParts(kind, x, y, 'complete', 0),
    ...productionStructureParts(kind),
    ...combatStructureParts(kind),
  ];
}

function buildMixedWorld(opts: {
  rows: readonly string[];
  entities: readonly { parts: SpawnInit; faction: number }[];
  starts?: readonly FactionStart[];
  factions?: readonly number[];
  visible?: VisibilityQuery;
}) {
  const height = opts.rows.length;
  const width = opts.rows[0]?.length ?? 0;
  const surfaces = new Uint16Array(width * height);
  for (let y = 0; y < height; y++) {
    const row = opts.rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      surfaces[y * width + x] = row[x] === '#' ? ROCK_SURF : GROUND_SURF;
    }
  }
  const grid = {
    width,
    height,
    heights: new Uint8Array(width * height),
    surfaces,
    ramps: new Uint8Array(width * height),
  };
  const terrain = createTerrainModule(grid, DB.surfaces.list, DB.movementClasses.list);
  const pathing = createPathingModule(terrain.api, DB.movementClasses.list.length);
  terrain.api.onBlockedChange((cells) => {
    pathing.api.invalidateCells(cells);
  });
  const movement = createMovementModule(terrain.api, pathing.api);
  const logistics = createLogisticsModule(DB, terrain.api, {
    starts: opts.starts ?? [],
    hasWeapon: (ctx, id) => ctx.has(Weapon, id),
  });
  terrain.api.onBlockedChange((cells, blocked) => {
    logistics.blockersChanged(cells, blocked);
  });
  const construction = createConstructionModule(DB, terrain.api, logistics, {
    structureParts: [logisticsStructureParts, productionStructureParts, combatStructureParts],
    starts: opts.starts ?? [],
  });
  const production = createProductionModule(DB);
  const combat = createCombatModule();
  const squads = createSquadsModule({
    db: DB,
    terrain: terrain.api,
    pathing: pathing.api,
    logistics,
    combat,
    energyCargo: ENERGY,
    ...(opts.visible !== undefined ? { visible: opts.visible } : {}),
  });

  const handles: EntityHandle[] = [];
  const spawner: SimModule = {
    id: 'frontline_td:test.mixed_spawn',
    install(builder) {
      builder.onStart((ctx) => {
        for (const e of opts.entities) {
          handles.push(ctx.spawn([[Faction, { id: e.faction }], [InWorld], ...e.parts]));
        }
      });
      opts.entities.forEach((_, i) => {
        builder.probe(`frontline_td:test.mx${i}`, (ctx) => {
          const id = ctx.resolve(handles[i] ?? (0 as EntityHandle));
          return id === null ? -1 : (ctx.read(Position).x[id] ?? -1);
        });
        builder.probe(`frontline_td:test.my${i}`, (ctx) => {
          const id = ctx.resolve(handles[i] ?? (0 as EntityHandle));
          return id === null ? -1 : (ctx.read(Position).y[id] ?? -1);
        });
        builder.probe(`frontline_td:test.mact${i}`, (ctx) => {
          const id = ctx.resolve(handles[i] ?? (0 as EntityHandle));
          return id === null ? -1 : (ctx.read(MoveTarget).active[id] ?? -1);
        });
        builder.probe(`frontline_td:test.mguide${i}`, (ctx) => {
          const id = ctx.resolve(handles[i] ?? (0 as EntityHandle));
          return id === null ? -1 : (ctx.read(FormationGuide).active[id] ?? -1);
        });
      });
      builder.probe('frontline_td:test.struct0_hp', (ctx) => {
        const list = ctx.query([Structure, InWorld, Health]).sort((a, b) => a - b);
        const id = list[0];
        return id === undefined ? -1 : (ctx.read(Health).hp[id] ?? -1);
      });
    },
  };

  const factions = (opts.factions ?? [1, 2]).map((f) => ({ id: toFactionId(f) }));
  const relations =
    factions.length >= 2
      ? [{ a: factions[0]?.id ?? F1, b: factions[1]?.id ?? F2, relation: 'hostile' as const }]
      : [];
  const config: SimConfig = {
    seed: 23,
    factions,
    relations,
    grid: { width, height },
    rngStreams: [],
    controllers: [],
  };
  const sim = createSimulation(config, [
    terrain.module,
    pathing.module,
    movement,
    logistics,
    construction,
    production,
    combat,
    squads,
    spawner,
  ]);

  const issue = (type: string, payload: Serializable, issuer = F1) => {
    const env: CommandEnvelope = { tick: toTick(sim.tick + 1), issuer, type, payload };
    sim.submit(env);
  };
  const step = (n: number) => {
    for (let i = 0; i < n; i++) {
      sim.step();
    }
  };
  const squad = (id = 1) =>
    (sim.snapshot(F1).channels[SquadsChannel.id] as SquadsSnapshot).squads.find((s) => s.id === id);

  return { sim, terrain: terrain.api, combat, handles, issue, step, squad };
}

describe('M1: domain-filtered targeting and mixed air+ground squads', () => {
  it('ground-only squads (vanguard_mech / crawler) ignore air hostiles and never get kited', () => {
    const flat = Array.from({ length: 16 }, () => '.'.repeat(30));
    const w = buildMixedWorld({
      rows: flat,
      entities: [
        { faction: 1, parts: unitSpawn(MECH, 4, 8) },
        { faction: 1, parts: unitSpawn(CRAWLER, 4, 9) },
        // Hostile air wasp right beside the ground squad (distance 3 < ENGAGE_RADIUS 8).
        { faction: 2, parts: unitSpawn(WASP, 7, 8) },
      ],
    });
    w.issue('frontline_td:squads.create', {
      units: [Number(w.handles[0]), Number(w.handles[1])],
    });
    w.issue('frontline_td:squads.order', { squad: 1, kind: 'advance', x: 22, y: 8 });

    let everEngaged = false;
    for (let t = 0; t < 260; t++) {
      w.sim.step();
      if (w.squad()?.phase === 'engaging') {
        everEngaged = true;
      }
    }
    expect(everEngaged).toBe(false);
    // Squad advanced cleanly past the air wasp and arrived at (22, 8).
    expect(w.squad()?.order.kind).toBe('guard');
    expect(w.sim.probes()['frontline_td:test.mx0']).toBeGreaterThan(19);
  });

  it('ground-only squad skips closer air hostile and locks onto farther ground hostile', () => {
    const flat = Array.from({ length: 16 }, () => '.'.repeat(30));
    const w = buildMixedWorld({
      rows: flat,
      entities: [
        { faction: 1, parts: unitSpawn(MECH, 5, 8) },
        // Closer air wasp (dist 2) vs farther ground crawler (dist 6) — both inside guard radius 8.
        { faction: 2, parts: unitSpawn(WASP, 7, 8) },
        { faction: 2, parts: unitSpawn(CRAWLER, 11, 8) },
      ],
    });
    w.issue('frontline_td:squads.create', { units: [Number(w.handles[0])] });
    w.issue('frontline_td:squads.order', { squad: 1, kind: 'guard', x: 5, y: 8, radius: 8 });
    w.step(80);
    // Ground crawler was engaged & damaged/killed; air wasp was never targeted by mech.
    const crawlerInsp = w.sim.inspect(F2, must(w.handles[2], 'crawler'));
    const crawlerHp = (crawlerInsp?.sections['frontline_td:combat'] as { hp?: number } | undefined)
      ?.hp;
    expect(crawlerHp === undefined || crawlerHp < CRAWLER.hp * 1000).toBe(true);
    const waspInsp = w.sim.inspect(F2, must(w.handles[1], 'wasp'));
    const waspHp = (waspInsp?.sections['frontline_td:combat'] as { hp?: number } | undefined)?.hp;
    expect(waspHp).toBe(WASP.hp * 1000);
  });

  it('mixed air+ground squad (air leading activeIds) resupplies to a ground-passable reachable cell', () => {
    // Rock wall at x=16 splits the map: west has main_base at (1, 1) (center 3,3; service 12),
    // east has a depot at (18, 13) (unreachable by ground!). Low-battery mixed squad
    // (drone first, robot second) sits outside main_base coverage at (14, 13) on the west side.
    const rows = Array.from({ length: 18 }, () => '.'.repeat(16) + '#' + '.'.repeat(13));
    const lowBattery: Patch = (c, init) =>
      c === CargoStore && (init['cap0'] ?? 0) > 0
        ? { ...init, amt0: Math.floor((init['cap0'] ?? 0) / 5), since0: 1 }
        : init;

    const w = buildMixedWorld({
      rows,
      factions: [1],
      starts: [{ faction: F1, units: [], stock: new Map([[ENERGY, 500]]) }],
      entities: [
        { faction: 1, parts: structSpawn(BASE, 1, 1) },
        { faction: 1, parts: structSpawn(DEPOT, 18, 13) },
        // Air drone spawned BEFORE ground robot so drone has the lower handle/id (activeIds[0] is air!).
        { faction: 1, parts: unitSpawn(DRONE, 14, 13, lowBattery) },
        { faction: 1, parts: unitSpawn(ROBOT, 14, 14, lowBattery) },
      ],
    });
    w.issue('frontline_td:squads.create', {
      units: [Number(w.handles[2]), Number(w.handles[3])],
    });
    w.issue('frontline_td:squads.order', { squad: 1, kind: 'advance', x: 14, y: 2 });

    let target: { x: number; y: number } | undefined;
    for (let t = 0; t < 40; t++) {
      w.sim.step();
      const sq = w.squad();
      if (sq?.phase === 'resupplying' && sq.resupplyTarget !== undefined) {
        target = sq.resupplyTarget;
        break;
      }
    }
    expect(target).toBeDefined();
    if (target !== undefined) {
      const gx = Math.floor(target.x);
      const gy = Math.floor(target.y);
      // Must be passable for BOTH air and ground (never a rock or building footprint cell)
      // and on the ground-reachable west side of the rock wall (x < 16).
      expect(w.terrain.passable(gx, gy, ROBOT.movementClass)).toBe(true);
      expect(w.terrain.passable(gx, gy, DRONE.movementClass)).toBe(true);
      expect(gx).toBeLessThan(16);
    }
  });

  it('mixed air+ground squad (air leading activeIds) detects blocked ground route, destroys wall, and advances', () => {
    // Rock column at x=15 with a 2-cell gap at y=9..10 sealed by an enemy 2x2 depot.
    const corridor = Array.from({ length: 20 }, (_, y) => {
      const row = '.'.repeat(30).split('');
      if (y !== 9 && y !== 10) {
        row[15] = '#';
      }
      return row.join('');
    });
    const w = buildMixedWorld({
      rows: corridor,
      factions: [1, 2],
      starts: [{ faction: F2, units: [], structures: [{ kind: DEPOT.index, x: 15, y: 9 }] }],
      entities: [
        // Air drone first so activeIds[0] is air!
        { faction: 1, parts: unitSpawn(DRONE, 4, 9) },
        { faction: 1, parts: unitSpawn(ROBOT, 4, 10) },
      ],
    });
    w.issue('frontline_td:squads.create', {
      units: [Number(w.handles[0]), Number(w.handles[1])],
    });
    w.issue('frontline_td:squads.order', { squad: 1, kind: 'advance', x: 22, y: 10 });
    w.step(1400);

    // Even though air led activeIds, the squad detected the ground member's blocked route,
    // retargeted and destroyed the sealing enemy depot, and both units completed the advance.
    expect(w.sim.probes()['frontline_td:test.struct0_hp']).toBe(-1);
    expect(w.squad()?.order.kind).toBe('guard');
    expect(w.sim.probes()['frontline_td:test.mx0']).toBeGreaterThan(19);
    expect(w.sim.probes()['frontline_td:test.mx1']).toBeGreaterThan(19);
  });

  it('combat.nearestHostile respects optional targetDomainsMask while defaulting to both', () => {
    const flat = Array.from({ length: 12 }, () => '.'.repeat(20));
    let groundOnlyHit: number | null = -1;
    let defaultHit: number | null = -1;
    const w = buildMixedWorld({
      rows: flat,
      entities: [
        { faction: 2, parts: unitSpawn(WASP, 6, 5) }, // closer air
        { faction: 2, parts: unitSpawn(CRAWLER, 10, 5) }, // farther ground
      ],
    });
    const queryMod: SimModule = {
      id: 'frontline_td:test.domain_mask_query',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.domain_mask_query.sys',
          phase: 'orders',
          run(ctx) {
            if (ctx.tick === 1) {
              const defId = w.combat.nearestHostile(ctx, F1, 4.5, 5.5, 12);
              const gndId = w.combat.nearestHostile(
                ctx,
                F1,
                4.5,
                5.5,
                12,
                undefined,
                DOMAIN_MASK_GROUND,
              );
              defaultHit = defId === null ? null : Number(ctx.handleOf(defId));
              groundOnlyHit = gndId === null ? null : Number(ctx.handleOf(gndId));
            }
          },
        });
      },
    };
    const sim2 = createSimulation(
      {
        seed: 23,
        factions: [{ id: F1 }, { id: F2 }],
        relations: [{ a: F1, b: F2, relation: 'hostile' }],
        grid: { width: 20, height: 12 },
        rngStreams: [],
        controllers: [],
      },
      [
        w.combat,
        {
          id: 'frontline_td:test.domain_mask_spawn',
          install(builder) {
            builder.onStart((ctx) => {
              ctx.spawn([[Faction, { id: 2 }], [InWorld], ...unitSpawn(WASP, 6, 5)]);
              ctx.spawn([[Faction, { id: 2 }], [InWorld], ...unitSpawn(CRAWLER, 10, 5)]);
            });
          },
        },
        queryMod,
      ],
    );
    sim2.step();
    sim2.step();
    expect(defaultHit).not.toBeNull();
    expect(groundOnlyHit).not.toBeNull();
    expect(defaultHit).not.toBe(groundOnlyHit);
  });

  it('SquadsGather snaps a blocked structure target so enemy squad.route is preserved', () => {
    const flat = Array.from({ length: 16 }, () => '.'.repeat(28));
    const w = buildMixedWorld({
      rows: flat,
      factions: [1, 2],
      // Player main_base at (2, 6), 4x4 footprint covers x=2..5, y=6..9 (center 4, 8 is blocked).
      starts: [{ faction: F1, units: [], structures: [{ kind: BASE.index, x: 2, y: 6 }] }],
      entities: [
        { faction: 2, parts: unitSpawn(DRONE, 24, 8) },
        { faction: 2, parts: unitSpawn(CRAWLER, 24, 9) },
      ],
    });
    w.issue(
      'frontline_td:squads.create',
      { units: [Number(w.handles[0]), Number(w.handles[1])] },
      F2,
    );
    w.issue(
      'frontline_td:squads.gather',
      { squad: 1, x: 24.5, y: 8.5, targetX: 4, targetY: 8, launchTick: 100 },
      F2,
    );
    w.step(5);
    const enemySq = (w.sim.snapshot(F2).channels[SquadsChannel.id] as SquadsSnapshot).squads.find(
      (s) => s.id === 1,
    );
    expect(enemySq?.route).toBeDefined();
    expect((enemySq?.route?.length ?? 0) >= 4).toBe(true);
  });

  it('engage split stops ground-only members instead of chasing an air hostile in a mixed squad', () => {
    const flat = Array.from({ length: 16 }, () => '.'.repeat(28));
    const w = buildMixedWorld({
      rows: flat,
      entities: [
        // Mixed squad: ground-only MECH + air-capable DRONE at (5, 8)
        { faction: 1, parts: unitSpawn(MECH, 5, 8) },
        { faction: 1, parts: unitSpawn(DRONE, 5, 9) },
        // Hostile air WASP at (12, 8) — inside ENGAGE_RADIUS (8) but outside weapon range
        { faction: 2, parts: unitSpawn(WASP, 12, 8) },
      ],
    });
    w.issue('frontline_td:squads.create', { units: [Number(w.handles[0]), Number(w.handles[1])] });
    w.issue('frontline_td:squads.order', { squad: 1, kind: 'guard', x: 5, y: 8, radius: 8 });
    w.step(35);
    // Air-capable drone advanced into range and damaged the wasp; ground-only mech stayed put near x=5.5.
    expect(w.sim.probes()['frontline_td:test.mx1']).toBeGreaterThan(6.1);
    expect(Math.abs((w.sim.probes()['frontline_td:test.mx0'] ?? 0) - 5.5)).toBeLessThan(0.3);
    const waspInsp = w.sim.inspect(F2, must(w.handles[2], 'wasp'));
    const waspHp = (waspInsp?.sections['frontline_td:combat'] as { hp?: number } | undefined)?.hp;
    expect(waspHp === undefined || waspHp < WASP.hp * 1000).toBe(true);
  });

  it('engage honors VisibilityQuery FoW gate on acquisition and guard retention', () => {
    const flat = Array.from({ length: 16 }, () => '.'.repeat(24));
    let canSeeHostile = false;
    const w = buildMixedWorld({
      rows: flat,
      visible: (_ctx, _obs, x) => (x < 10 ? true : canSeeHostile),
      entities: [
        { faction: 1, parts: unitSpawn(ROBOT, 6, 8) },
        { faction: 2, parts: unitSpawn(CRAWLER, 12, 8) },
      ],
    });
    w.issue('frontline_td:squads.create', { units: [Number(w.handles[0])] });
    w.issue('frontline_td:squads.order', { squad: 1, kind: 'guard', x: 6, y: 8, radius: 8 });
    w.step(30);
    // Hostile at x=12 is hidden in fog -> must NOT engage.
    expect(w.squad()?.phase).toBe('holding');

    // Reveal hostile -> engages; re-fog hostile -> drops engage and returns.
    canSeeHostile = true;
    w.step(15);
    expect(w.squad()?.phase).toBe('engaging');
    canSeeHostile = false;
    w.step(20);
    expect(w.squad()?.phase).not.toBe('engaging');
  });

  it('partially-blocked mixed squad arrives cleanly with reachable air units and avoids RETARGET_PERIOD wedge', () => {
    // Solid impassable rock wall at x=12 with NO enemy structures to break through.
    const rows = Array.from({ length: 14 }, () => '.'.repeat(12) + '#' + '.'.repeat(13));
    const w = buildMixedWorld({
      rows,
      entities: [
        { faction: 1, parts: unitSpawn(DRONE, 4, 7) },
        { faction: 1, parts: unitSpawn(ROBOT, 4, 8) },
      ],
    });
    w.issue('frontline_td:squads.create', { units: [Number(w.handles[0]), Number(w.handles[1])] });
    w.issue('frontline_td:squads.order', { squad: 1, kind: 'advance', x: 20, y: 7 });
    w.step(300);
    // Air drone reaches (20, 7) and squad transitions cleanly to guard holding without centroid deadlock.
    expect(w.sim.probes()['frontline_td:test.mx0']).toBeGreaterThan(18);
    expect(w.squad()?.order.kind).toBe('guard');
    expect(w.squad()?.phase).toBe('holding');
  });

  it('stops blocked ground units and clears their FormationGuide when mixed squad advances across a wall', () => {
    const rows = Array.from({ length: 14 }, () => '.'.repeat(14) + '#' + '.'.repeat(11));
    const slowRobot = { ...ROBOT, cellsPerTick: 0.06 };
    const fastRobot = { ...ROBOT, cellsPerTick: 0.22 };
    const w = buildMixedWorld({
      rows,
      entities: [
        { faction: 1, parts: unitSpawn(DRONE, 3, 7) },
        { faction: 1, parts: unitSpawn(slowRobot, 3, 6) },
        { faction: 1, parts: unitSpawn(fastRobot, 4, 8) },
      ],
    });
    w.issue('frontline_td:squads.create', {
      units: [Number(w.handles[0]), Number(w.handles[1]), Number(w.handles[2])],
    });
    // First march within the west half so both ground units are actively moving with FormationGuide active.
    w.issue('frontline_td:squads.order', { squad: 1, kind: 'advance', x: 11, y: 7 });
    w.step(20);
    expect(w.sim.probes()['frontline_td:test.mact1']).toBe(1);
    expect(w.sim.probes()['frontline_td:test.mact2']).toBe(1);
    expect(w.sim.probes()['frontline_td:test.mguide2']).toBe(1);

    // Re-order across the solid wall: air is reachable, ground group is blocked.
    w.issue('frontline_td:squads.order', { squad: 1, kind: 'advance', x: 22, y: 7 });
    w.step(12);
    // Blocked ground units must receive StopIntent (active=0) and cleared FormationGuide (active=0).
    expect(w.sim.probes()['frontline_td:test.mact1']).toBe(0);
    expect(w.sim.probes()['frontline_td:test.mact2']).toBe(0);
    expect(w.sim.probes()['frontline_td:test.mguide1']).toBe(0);
    expect(w.sim.probes()['frontline_td:test.mguide2']).toBe(0);
    // Air drone continues across the wall.
    expect(w.sim.probes()['frontline_td:test.mact0']).toBe(1);
  });

  it('serializes and restores cruiseSpeed, resupplyTarget, and blocked in SquadsState (ADR 0036)', () => {
    const env = createSquadsEnv();
    env.next = 3;
    env.squads.set(2, {
      id: 2,
      faction: 1,
      members: [10, 11],
      strength: 2,
      order: { kind: 'advance', x: 12, y: 8, radius: 0 },
      phase: 'moving',
      cruiseSpeed: 0.14,
      resupplyTarget: { x: 4.5, y: 6.5 },
      blocked: true,
    });
    const saved = saveSquads(env);
    const restored = createSquadsEnv();
    loadSquads(restored, saved);
    const sq = restored.squads.get(2);
    expect(sq?.cruiseSpeed).toBe(0.14);
    expect(sq?.resupplyTarget).toEqual({ x: 4.5, y: 6.5 });
    expect(sq?.blocked).toBe(true);
  });
});
