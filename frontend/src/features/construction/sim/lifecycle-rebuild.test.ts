// Lifecycle, destruction rebuild blueprints, bidirectional activation,
// demolishing-slot replacement, and 3-tier vision placement tests (ADR 0069).
import { describe, expect, it } from 'vitest';
import type { EntityHandle } from '../../../core/index';
import { COMMAND_REJECTED, toTick } from '../../../core/index';
import type { SimModule } from '../../../kernel/index';
import { createSimulation, Faction, InWorld, restoreSimulation } from '../../../kernel/index';
import { CombatDied, DamageIntent } from '../../combat/protocol';
import { createCombatModule, structureParts as combatStructureParts } from '../../combat/sim/index';
import { captureRuinParts } from '../../capture/sim/index';
import { structureParts as productionStructureParts } from '../../production/sim/index';
import { createVisionModule, structureVisionParts, unitVisionParts } from '../../vision/sim/index';
import { Position } from '../../movement/sim/index';
import {
  ActivateCommand,
  CancelCommand,
  CONSTRUCTION_INSPECTOR_ID,
  DeactivateCommand,
  PlaceCommand,
  STATE_BLUEPRINT,
  STATE_DEMOLISHING,
  STATE_OPERATIONAL,
  STATE_RUIN,
  STATE_SITE,
  STATE_WAITING,
  STRUCT_FLAG_REBUILD,
  StructuresChannel,
  WAITING_NO_VISION,
  type ConstructionInspection,
} from '../protocol';
import { createConstructionModule } from './module';
import {
  createLogisticsModule,
  structureParts as logisticsStructureParts,
} from '../../logistics/sim/index';
import {
  LOGISTICS_INSPECTOR_ID,
  SupplyUpkeep,
  type LogisticsInspection,
} from '../../logistics/protocol';
import { createTerrainModule } from '../../terrain/sim/index';
import { createPathingModule } from '../../pathing/sim/index';
import { createMovementModule } from '../../movement/sim/index';
import { makeGrid, must } from '../../../testing/index';
import { loadContent } from '../../../content/index';
import { buildWorld, CYCLE, F1, MATERIAL, moverInit, run, STATION } from './test-world';

const DB = loadContent();
const TURRET = must(DB.structures.byId('frontline_td:turret'), 'turret');
const BASE = must(DB.structures.byId('frontline_td:main_base'), 'main_base');
const MINER = must(DB.structures.byId('frontline_td:miner'), 'miner');
const OUTPOST = must(DB.structures.byId('frontline_td:outpost'), 'outpost');

function killerAtTick(targetTick: number, getTarget: () => number): SimModule {
  return {
    id: 'frontline_td:test.kill_structure',
    install(builder) {
      builder.system({
        id: 'frontline_td:test.kill_structure.emit',
        phase: 'combat_intent',
        emits: [DamageIntent],
        run(ctx) {
          if (ctx.tick === targetTick) {
            const target = getTarget();
            if (target > 0) {
              ctx.emit(DamageIntent, { target, source: target, amount: 1_000_000 });
            }
          }
        },
      });
    },
  };
}

describe('destruction rebuild blueprints and bidirectional activation (ADR 0069)', () => {
  it('spawns a dormant rebuild blueprint on operational death and unblocks cells, while active demolish leaves none', () => {
    const rows = Array.from({ length: 18 }, () => '.'.repeat(18));
    let targetHandle = 0;
    const w = buildWorld({
      rows,
      factions: [1, 2],
      starts: [
        {
          faction: F1,
          units: [],
          structures: [
            { kind: BASE.index, x: 2, y: 2 },
            { kind: TURRET.index, x: 8, y: 2 },
            { kind: TURRET.index, x: 10, y: 2 },
          ],
          stock: new Map([[MATERIAL, 200]]),
        },
      ],
      structureParts: [productionStructureParts, combatStructureParts],
      extraModules: [createCombatModule(), killerAtTick(4, () => targetHandle)],
    });
    w.open();
    run(w, 1);

    const before = w.structures(F1);
    const turretA = [...before.handles].find((_, i) => before.x[i] === 8) ?? 0;
    const turretB = [...before.handles].find((_, i) => before.x[i] === 10) ?? 0;
    targetHandle = turretA;
    expect(w.terrain.blocked(8, 2)).toBe(true);

    // Turret A dies in combat at tick 4 -> unblocks and becomes dormant rebuild blueprint.
    run(w, 6);
    expect(w.terrain.blocked(8, 2)).toBe(false);
    const afterDeath = w.structures(F1);
    const rebuildIdx = [...afterDeath.handles].findIndex(
      (_, i) => afterDeath.x[i] === 8 && afterDeath.y[i] === 2,
    );
    expect(rebuildIdx).toBeGreaterThanOrEqual(0);
    expect(afterDeath.state[rebuildIdx]).toBe(STATE_BLUEPRINT);
    expect((afterDeath.flags?.[rebuildIdx] ?? 0) & STRUCT_FLAG_REBUILD).toBe(STRUCT_FLAG_REBUILD);

    // Activating the rebuild blueprint starts reconstruction into a site.
    const rebuildHandle = afterDeath.handles[rebuildIdx] ?? 0;
    w.issue(ActivateCommand.type, { blueprints: [rebuildHandle] }, F1);
    run(w, CYCLE + 2);
    const rebuilt = w.structures(F1);
    const siteIdx = [...rebuilt.handles].findIndex(
      (_, i) => rebuilt.x[i] === 8 && rebuilt.y[i] === 2,
    );
    expect(rebuilt.state[siteIdx]).toBe(STATE_SITE);

    // Active demolition of turret B leaves NO rebuild blueprint.
    w.issue(CancelCommand.type, { targets: [turretB] }, F1);
    run(w, 80);
    const afterDemolish = w.structures(F1);
    const foundB = [...afterDemolish.handles].some(
      (_, i) => afterDemolish.x[i] === 10 && afterDemolish.y[i] === 2,
    );
    expect(foundB).toBe(false);
  });

  it('never leaves a rebuild blueprint when core, capture, or demolishing buildings die, while STATE_SITE death leaves one', () => {
    const rows = Array.from({ length: 24 }, () => '.'.repeat(24));
    let targetHandle = 0;
    let killTick = 4;
    const dynamicKiller: SimModule = {
      id: 'frontline_td:test.dynamic_kill',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.dynamic_kill.emit',
          phase: 'combat_intent',
          emits: [DamageIntent],
          run(ctx) {
            if (ctx.tick === killTick && targetHandle > 0) {
              ctx.emit(DamageIntent, {
                target: targetHandle,
                source: targetHandle,
                amount: 1_000_000,
              });
            }
          },
        });
      },
    };
    const w = buildWorld({
      rows,
      factions: [1],
      starts: [
        {
          faction: F1,
          units: [],
          structures: [
            { kind: BASE.index, x: 2, y: 2 },
            { kind: TURRET.index, x: 10, y: 2 },
            { kind: OUTPOST.index, x: 14, y: 2 },
          ],
          stock: new Map([[MATERIAL, 100]]),
        },
      ],
      structureParts: [productionStructureParts, combatStructureParts],
      ruinParts: [captureRuinParts],
      extraModules: [createCombatModule(), dynamicKiller],
    });
    w.open();
    run(w, 1);

    const ch = w.structures(F1);
    const baseH = [...ch.handles].find((_, i) => ch.kind[i] === BASE.index) ?? 0;
    const turretH = [...ch.handles].find((_, i) => ch.kind[i] === TURRET.index) ?? 0;
    const outpostH = [...ch.handles].find((_, i) => ch.kind[i] === OUTPOST.index) ?? 0;

    // Kill capture structure (outpost) -> collapses to neutral STATE_RUIN, never a rebuild blueprint.
    killTick = w.sim.tick + 1;
    targetHandle = outpostH;
    run(w, 3);
    const afterOutpost = w.structures(F1);
    const outpostRow = [...afterOutpost.handles].findIndex(
      (_, i) => afterOutpost.kind[i] === OUTPOST.index,
    );
    expect(outpostRow).toBeGreaterThanOrEqual(0);
    expect(afterOutpost.state[outpostRow]).toBe(STATE_RUIN);
    expect(afterOutpost.flags?.[outpostRow] ?? 0).toBe(0);

    // Place a STATE_SITE turret at (8,2) and kill it -> spawns dormant rebuild blueprint.
    w.issue(PlaceCommand.type, { kind: TURRET.id, x: 8, y: 2, blueprint: false }, F1);
    run(w, 2);
    const siteCh = w.structures(F1);
    const siteIdx = [...siteCh.handles].findIndex((_, i) => siteCh.x[i] === 8 && siteCh.y[i] === 2);
    expect(siteCh.state[siteIdx]).toBe(STATE_SITE);
    killTick = w.sim.tick + 1;
    targetHandle = siteCh.handles[siteIdx] ?? 0;
    run(w, 3);
    const afterSiteDeath = w.structures(F1);
    const siteRebuildIdx = [...afterSiteDeath.handles].findIndex(
      (_, i) => afterSiteDeath.x[i] === 8 && afterSiteDeath.y[i] === 2,
    );
    expect(siteRebuildIdx).toBeGreaterThanOrEqual(0);
    expect(afterSiteDeath.state[siteRebuildIdx]).toBe(STATE_BLUEPRINT);
    expect((afterSiteDeath.flags?.[siteRebuildIdx] ?? 0) & STRUCT_FLAG_REBUILD).toBe(
      STRUCT_FLAG_REBUILD,
    );

    // Start demolishing turret, then kill it mid-demolish -> NO rebuild blueprint.
    w.issue(CancelCommand.type, { targets: [turretH] }, F1);
    run(w, 2);
    expect(w.structures(F1).state.some((s) => s === STATE_DEMOLISHING)).toBe(true);
    killTick = w.sim.tick + 1;
    targetHandle = turretH;
    run(w, 3);
    const turretRows = [...w.structures(F1).handles].filter(
      (_, i) => w.structures(F1).x[i] === 10 && w.structures(F1).y[i] === 2,
    );
    expect(turretRows).toHaveLength(0);

    // Same-tick demolish command + lethal damage also leaves NO rebuild blueprint (pendingDemolish).
    w.issue(PlaceCommand.type, { kind: TURRET.id, x: 10, y: 2, blueprint: false }, F1);
    run(w, Math.max(TURRET.build?.timeTicks ?? 100, 120) + CYCLE * 3);
    const rebuiltOpH =
      [...w.structures(F1).handles].find(
        (_, i) =>
          w.structures(F1).x[i] === 10 &&
          w.structures(F1).y[i] === 2 &&
          w.structures(F1).state[i] === STATE_OPERATIONAL,
      ) ?? 0;
    expect(rebuiltOpH).toBeGreaterThan(0);
    targetHandle = rebuiltOpH;
    killTick = w.sim.tick + 1;
    w.issue(CancelCommand.type, { targets: [rebuiltOpH] }, F1);
    run(w, 3);
    expect(
      [...w.structures(F1).handles].some(
        (_, i) => w.structures(F1).x[i] === 10 && w.structures(F1).y[i] === 2,
      ),
    ).toBe(false);

    // Core structure death leaves no rebuild blueprint.
    killTick = w.sim.tick + 1;
    targetHandle = baseH;
    run(w, 3);
    expect(
      [...w.structures(F1).handles].some((_, i) => w.structures(F1).kind[i] === BASE.index),
    ).toBe(false);
  });

  it('supports same-tick Cancel + Place over operational building, DeactivateCommand, and rebuild serialization round-trip', () => {
    const rows = Array.from({ length: 20 }, () => '.'.repeat(20));
    let targetHandle = 0;
    let killTick = -1;
    const dynamicKiller: SimModule = {
      id: 'frontline_td:test.kill_for_save',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.kill_for_save.emit',
          phase: 'combat_intent',
          emits: [DamageIntent],
          run(ctx) {
            if (ctx.tick === killTick && targetHandle > 0) {
              ctx.emit(DamageIntent, {
                target: targetHandle,
                source: targetHandle,
                amount: 1_000_000,
              });
            }
          },
        });
      },
    };
    const worldOpts = {
      rows,
      starts: [
        {
          faction: F1,
          units: [],
          structures: [
            { kind: BASE.index, x: 2, y: 2 },
            { kind: TURRET.index, x: 8, y: 2 },
            { kind: TURRET.index, x: 10, y: 2 },
          ],
          stock: new Map([[MATERIAL, 100]]),
        },
      ],
      structureParts: [productionStructureParts, combatStructureParts],
      extraModules: [createCombatModule(), dynamicKiller],
    };
    const w = buildWorld(worldOpts);
    w.open();
    run(w, 1);

    // Place blueprint pre-activated out of connect/covered area -> enters STATE_WAITING immediately,
    // then DeactivateCommand returns it to dormant STATE_BLUEPRINT.
    w.issue(PlaceCommand.type, {
      kind: STATION.id,
      x: 16,
      y: 16,
      blueprint: true,
      activate: true,
    });
    run(w, 2);
    let ch = w.structures(F1);
    const bpIdx = [...ch.handles].findIndex((_, i) => ch.x[i] === 16);
    expect(ch.state[bpIdx]).toBe(STATE_WAITING);
    const bpHandle = ch.handles[bpIdx] ?? 0;

    w.issue(DeactivateCommand.type, { blueprints: [bpHandle] });
    run(w, 2);
    ch = w.structures(F1);
    const dormantIdx = [...ch.handles].findIndex((h) => h === bpHandle);
    expect(ch.state[dormantIdx]).toBe(STATE_BLUEPRINT);

    // Same-tick Cancel (operational turret) + Place (replacement blueprint) succeeds via env.pendingDemolish!
    const turretH = [...ch.handles].find((_, i) => ch.x[i] === 8) ?? 0;
    w.issue(CancelCommand.type, { targets: [turretH] });
    w.issue(PlaceCommand.type, {
      kind: TURRET.id,
      x: 8,
      y: 2,
      blueprint: true,
      activate: true,
    });
    run(w, 2);
    expect(w.rejections(F1)).toEqual([]);

    // Once demolition finishes, the waiting blueprint starts building on (8,2) as STATE_SITE.
    run(w, 100);
    ch = w.structures(F1);
    const replacedIdx = [...ch.handles].findIndex((_, i) => ch.x[i] === 8 && ch.y[i] === 2);
    expect(ch.state[replacedIdx]).toBe(STATE_SITE);

    // Kill turret at (10,2) so an ORIGIN_REBUILD blueprint exists, then serialize & restore.
    const turret2H = [...ch.handles].find((_, i) => ch.x[i] === 10 && ch.y[i] === 2) ?? 0;
    targetHandle = turret2H;
    killTick = w.sim.tick + 1;
    run(w, 3);
    const saved = w.sim.serialize();
    const w2 = buildWorld(worldOpts);
    const restored = restoreSimulation(w2.config, w2.modules, saved);
    w2.attach(restored);
    const restoredCh = w2.structures(F1);
    const restoredRebuild = [...restoredCh.handles].findIndex(
      (_, i) => restoredCh.x[i] === 10 && restoredCh.y[i] === 2,
    );
    expect(restoredCh.state[restoredRebuild]).toBe(STATE_BLUEPRINT);
    expect((restoredCh.flags?.[restoredRebuild] ?? 0) & STRUCT_FLAG_REBUILD).toBe(
      STRUCT_FLAG_REBUILD,
    );
    const restoredWaitingIdx = [...restoredCh.handles].findIndex((_, i) => restoredCh.x[i] === 16);
    expect(restoredCh.state[restoredWaitingIdx]).toBe(STATE_BLUEPRINT);
    run(w, 40);
    run(w2, 40);
    expect(w2.sim.hash()).toBe(w.sim.hash());
  });

  it('auto-queues direct placement over units_in_way and starts once the unit moves away', () => {
    const rows = Array.from({ length: 20 }, () => '.'.repeat(20));
    let clearUnitAtTick = -1;
    let unitHandle: EntityHandle | null = null;
    const moveAwayModule: SimModule = {
      id: 'frontline_td:test.unit_leave',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.unit_leave.step',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === clearUnitAtTick && unitHandle !== null) {
              ctx.despawn(unitHandle);
              unitHandle = null;
            }
          },
        });
      },
    };
    const w = buildWorld({
      rows,
      entities: [{ parts: moverInit(8, 2) }],
      starts: [
        {
          faction: F1,
          units: [],
          structures: [{ kind: BASE.index, x: 2, y: 2 }],
          stock: new Map([[MATERIAL, 100]]),
        },
      ],
      extraModules: [moveAwayModule],
    });
    w.open();
    unitHandle = w.handles[0] ?? null;
    run(w, 1);

    w.issue(PlaceCommand.type, { kind: TURRET.id, x: 8, y: 2, blueprint: false });
    run(w, 2);
    expect(w.rejections(F1)).toEqual([]);
    let ch = w.structures(F1);
    const waitingIdx = [...ch.handles].findIndex((_, i) => ch.x[i] === 8 && ch.y[i] === 2);
    expect(ch.state[waitingIdx]).toBe(STATE_WAITING);
    expect(w.inspect(ch.handles[waitingIdx] ?? 0)?.waiting).toBe('units_in_way');

    // Clear unit out of the footprint -> next activation cycle converts to STATE_SITE.
    clearUnitAtTick = w.sim.tick + 1;
    run(w, CYCLE + 3);
    ch = w.structures(F1);
    const startedIdx = [...ch.handles].findIndex((_, i) => ch.x[i] === 8 && ch.y[i] === 2);
    expect(ch.state[startedIdx]).toBe(STATE_SITE);
  });
});

describe('3-tier vision placement validation & fog-sanitized waitingReason (ADR 0069)', () => {
  it('enforces unexplored / explored-blueprint / visible-site and prevents gray-fog & partial-fog probing', () => {
    const W = 40;
    const rows = Array.from({ length: W }, () => '.'.repeat(W));
    const grid = makeGrid(rows);
    const groundId = DB.surfaces.byId('frontline_td:ground')?.index ?? 0;
    grid.surfaces.fill(groundId);

    const terrain = createTerrainModule(grid, DB.surfaces.list);
    const pathing = createPathingModule(terrain.api, DB.movementClasses.list.length);
    terrain.api.onBlockedChange((c) => {
      pathing.api.invalidateCells(c);
    });
    const movement = createMovementModule(terrain.api, pathing.api);
    const F2 = 2 as typeof F1;
    // F1 base is 4x4 at (2,2). F2 base is 4x4 at (24,2), out of F1 scout sight.
    const starts = [
      {
        faction: F1,
        units: [],
        structures: [{ kind: BASE.index, x: 2, y: 2 }],
        stock: new Map<number, number>(),
      },
      {
        faction: F2,
        units: [],
        structures: [
          { kind: BASE.index, x: 24, y: 2 },
          { kind: OUTPOST.index, x: 26, y: 26 },
        ],
        stock: new Map([[MATERIAL, 100]]),
      },
    ];
    const logistics = createLogisticsModule(DB, terrain.api, { starts });
    terrain.api.onBlockedChange((c, b) => {
      logistics.blockersChanged(c, b);
    });
    const vision = createVisionModule(DB, grid);
    const construction = createConstructionModule(DB, terrain.api, logistics, {
      structureParts: [logisticsStructureParts, structureVisionParts],
      starts,
      visible: vision.api.visible,
      explored: vision.api.explored,
      rememberedOccupied: vision.api.rememberedOccupied,
    });

    // Scout at (19,4) with vision 2 grants temporary explored memory of empty (21,4), then leaves at tick 4.
    const scoutModule: SimModule = {
      id: 'frontline_td:test.scout',
      install(builder) {
        let scoutHandle: EntityHandle | null = null;
        builder.onStart((ctx) => {
          scoutHandle = ctx.spawn([
            [Faction, { id: F1 }],
            [InWorld],
            [Position, { x: 19, y: 4 }],
            ...unitVisionParts({ vision: 2 } as never),
          ]);
        });
        builder.system({
          id: 'frontline_td:test.scout.retreat',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === 4 && scoutHandle !== null) {
              ctx.despawn(scoutHandle);
              scoutHandle = null;
            }
          },
        });
      },
    };

    const sim = createSimulation(
      {
        seed: 1,
        factions: [
          { id: F1, vision: 'fog', unlocks: [] },
          { id: F2, vision: 'fog', unlocks: [] },
        ],
        relations: [{ a: F1, b: F2, relation: 'hostile' }],
        grid: { width: W, height: W },
        rngStreams: [],
        controllers: [],
      },
      [
        terrain.module,
        pathing.module,
        movement,
        logistics,
        construction,
        scoutModule,
        vision.module,
      ],
    );
    const rejections = (): string[] =>
      sim
        .snapshot(F1)
        .events.filter((e) => e.type === COMMAND_REJECTED.type)
        .map((e) => (e.payload as { reason: string }).reason);

    // Tick 0 stamps main_base + scout.
    sim.step();

    // (20,25) is completely unexplored (vision=0): both direct & blueprint reject 'unexplored'.
    sim.submit({
      tick: toTick(sim.tick + 1),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: MINER.id, x: 20, y: 25, blueprint: false },
    });
    sim.submit({
      tick: toTick(sim.tick + 1),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: TURRET.id, x: 20, y: 25, blueprint: true },
    });
    sim.step();
    sim.step();
    expect(rejections()).toEqual(['unexplored', 'unexplored']);

    // Run until tick 7 so the scout despawned (tick 4) and (21,4) downgraded to explored fog (1).
    for (let t = sim.tick; t < 7; t++) {
      sim.step();
    }

    // Now F2 secretly places a turret at (21,4) inside F1's explored fog (never seen by F1).
    sim.submit({
      tick: toTick(sim.tick + 1),
      issuer: F2,
      type: PlaceCommand.type,
      payload: { kind: TURRET.id, x: 21, y: 4, blueprint: false },
    });
    sim.step();
    sim.step();

    // Direct placement over F2's hidden turret at (21,4) in explored fog MUST reject 'no_vision' (NOT 'occupied'!).
    sim.submit({
      tick: toTick(sim.tick + 1),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: TURRET.id, x: 21, y: 4, blueprint: false },
    });
    sim.step();
    sim.step();
    expect(rejections()).toEqual(['no_vision']);

    // Blueprint placement over F2's unseen turret at (21,4) in explored fog succeeds without leaking 'occupied',
    // and activated waitingReason is sanitized to WAITING_NO_VISION (never 'occupied'!).
    sim.submit({
      tick: toTick(sim.tick + 1),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: TURRET.id, x: 21, y: 4, blueprint: true, activate: true },
    });
    sim.step();
    sim.step();
    expect(rejections()).toEqual([]);

    // Step past an activation cycle so buildBlocker writes cached waitingReason; must still sanitize to no_vision.
    for (let t = 0; t < CYCLE + 2; t++) {
      sim.step();
    }
    const rowsSnap = sim.snapshot(F1).channels[StructuresChannel.id] as {
      handles: Float64Array;
      x: Uint16Array;
      y: Uint16Array;
      state: Uint8Array;
      waitingReason?: Uint8Array;
    };
    const bpIdx = [...rowsSnap.handles].findIndex(
      (_, i) => rowsSnap.x[i] === 21 && rowsSnap.y[i] === 4,
    );
    expect(rowsSnap.state[bpIdx]).toBe(STATE_WAITING);
    expect(rowsSnap.waitingReason?.[bpIdx]).toBe(WAITING_NO_VISION);
    const bpH = rowsSnap.handles[bpIdx] as EntityHandle;
    const bpInsp = sim.inspect(F1, bpH)?.sections[CONSTRUCTION_INSPECTOR_ID] as
      ConstructionInspection | undefined;
    expect(bpInsp?.waiting).toBe('no_vision');

    // Direct placement on visible covered cell near main_base succeeds.
    sim.submit({
      tick: toTick(sim.tick + 1),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: STATION.id, x: 8, y: 4, blueprint: false },
    });
    sim.step();
    sim.step();
    expect(rejections()).toEqual([]);

    // Same-tick Cancel(site) + Place(blueprint) under gray fog (site provides no vision):
    // cancelSite records pendingDespawn so ownStructureAt does not see the dying site.
    const siteRows = sim.snapshot(F1).channels[StructuresChannel.id] as {
      handles: Float64Array;
      x: Uint16Array;
      y: Uint16Array;
      state: Uint8Array;
    };
    const siteIdx = [...siteRows.handles].findIndex(
      (_, i) => siteRows.x[i] === 8 && siteRows.y[i] === 4 && siteRows.state[i] === STATE_SITE,
    );
    expect(siteIdx).toBeGreaterThanOrEqual(0);
    const siteHandle = siteRows.handles[siteIdx] as EntityHandle;
    const replaceTick = toTick(sim.tick + 1);
    sim.submit({
      tick: replaceTick,
      issuer: F1,
      type: CancelCommand.type,
      payload: { targets: [siteHandle] },
    });
    sim.submit({
      tick: replaceTick,
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: TURRET.id, x: 8, y: 4, blueprint: true },
    });
    sim.step();
    sim.step();
    expect(rejections()).toEqual([]);
  });

  it('prevents gray-fog demolition leaks on direct PlaceCommand over remembered enemy structures', () => {
    const PLANT = must(DB.structures.byId('frontline_td:power_plant'), 'power_plant');
    function runGrayFogDirectCheck(demolishSecretly: boolean): string[] {
      const W = 40;
      const grid = makeGrid(Array.from({ length: W }, () => '.'.repeat(W)));
      const groundId = DB.surfaces.byId('frontline_td:ground')?.index ?? 0;
      grid.surfaces.fill(groundId);
      const terrain = createTerrainModule(grid, DB.surfaces.list);
      const pathing = createPathingModule(terrain.api, DB.movementClasses.list.length);
      terrain.api.onBlockedChange((c) => {
        pathing.api.invalidateCells(c);
      });
      const movement = createMovementModule(terrain.api, pathing.api);
      const F2 = 2 as typeof F1;
      const starts = [
        {
          faction: F1,
          units: [],
          structures: [{ kind: BASE.index, x: 2, y: 2 }],
          stock: new Map<number, number>(),
        },
        {
          faction: F2,
          units: [],
          structures: [{ kind: PLANT.index, x: 22, y: 4 }],
          stock: new Map<number, number>(),
        },
      ];
      const logistics = createLogisticsModule(DB, terrain.api, { starts });
      terrain.api.onBlockedChange((c, b) => {
        logistics.blockersChanged(c, b);
      });
      const vision = createVisionModule(DB, grid);
      const construction = createConstructionModule(DB, terrain.api, logistics, {
        structureParts: [logisticsStructureParts, structureVisionParts],
        starts,
        visible: vision.api.visible,
        explored: vision.api.explored,
        rememberedOccupied: vision.api.rememberedOccupied,
      });
      let scoutHandle: EntityHandle | null = null;
      const testScoutMod: SimModule = {
        id: 'frontline_td:test.fog_scout',
        install(builder) {
          builder.onStart((ctx) => {
            scoutHandle = ctx.spawn([
              [Faction, { id: F1 }],
              [InWorld],
              [Position, { x: 22, y: 4 }],
              ...unitVisionParts({ vision: 2 } as never),
            ]);
          });
          builder.system({
            id: 'frontline_td:test.fog_scout.despawn',
            phase: 'command',
            run(ctx) {
              if (ctx.tick === 4 && scoutHandle !== null) {
                ctx.despawn(scoutHandle);
                scoutHandle = null;
              }
            },
          });
        },
      };
      const sim = createSimulation(
        {
          seed: 1,
          factions: [
            { id: F1, vision: 'fog', unlocks: [] },
            { id: F2, vision: 'fog', unlocks: [] },
          ],
          relations: [{ a: F1, b: F2, relation: 'hostile' }],
          grid: { width: W, height: W },
          rngStreams: [],
          controllers: [],
        },
        [
          terrain.module,
          pathing.module,
          movement,
          logistics,
          construction,
          testScoutMod,
          vision.module,
        ],
      );
      for (let t = 0; t < 8; t++) {
        sim.step();
      }
      if (demolishSecretly) {
        const enemyRows = sim.snapshot(F2).channels[StructuresChannel.id] as {
          handles: Float64Array;
          faction: Uint8Array;
        };
        const enemyIdx = [...enemyRows.faction].findIndex((f) => f === 2);
        const enemyH = enemyRows.handles[enemyIdx] as EntityHandle;
        sim.submit({
          tick: toTick(sim.tick + 1),
          issuer: F2,
          type: CancelCommand.type,
          payload: { targets: [enemyH] },
        });
        for (let t = 0; t < 40; t++) {
          sim.step();
        }
      }
      sim.submit({
        tick: toTick(sim.tick + 1),
        issuer: F1,
        type: PlaceCommand.type,
        payload: { kind: TURRET.id, x: 22, y: 4, blueprint: false },
      });
      sim.step();
      sim.step();
      return sim
        .snapshot(F1)
        .events.filter((e) => e.type === COMMAND_REJECTED.type)
        .map((e) => (e.payload as { reason: string }).reason);
    }

    // Both cases must reject identically without leaking whether the remembered enemy building was demolished.
    expect(runGrayFogDirectCheck(false)).toEqual(['occupied']);
    expect(runGrayFogDirectCheck(true)).toEqual(['occupied']);
  });

  it('stops slot rates, exports, and SupplyUpkeep attribution while a structure is demolishing, while salvage piles still export', () => {
    const PLANT = must(DB.structures.byId('frontline_td:power_plant'), 'power_plant');
    const rows = Array.from({ length: 18 }, () => '.'.repeat(18));
    const upkeepBuff: SimModule = {
      id: 'frontline_td:test.upkeep_mod',
      install(builder) {
        const dom = builder.claimModifierDomain('frontline_td:test.upkeep_dom');
        builder.onStart((ctx) => {
          ctx.setModifierDomain(dom, F1, [
            {
              stat: SupplyUpkeep.id,
              op: 'rate_bp',
              value: 2000,
              source: 'frontline_td:test.upkeep',
            },
          ]);
        });
      },
    };
    const w = buildWorld({
      rows,
      factions: [1],
      starts: [
        {
          faction: F1,
          units: [],
          structures: [
            { kind: BASE.index, x: 2, y: 2 },
            { kind: PLANT.index, x: 7, y: 2 },
            { kind: TURRET.index, x: 10, y: 2 },
          ],
          stock: new Map([[MATERIAL, 200]]),
        },
      ],
      structureParts: [productionStructureParts, combatStructureParts],
      extraModules: [upkeepBuff],
    });
    const sim = w.open();
    const findStructure = (kindIdx: number, stateFilter?: number) => {
      const st = w.structures(F1);
      for (let i = 0; i < st.handles.length; i++) {
        if (st.kind[i] === kindIdx && (stateFilter === undefined || st.state[i] === stateFilter)) {
          return st.handles[i] as EntityHandle;
        }
      }
      return undefined;
    };
    const baseHandle = findStructure(BASE.index);
    const plantHandle = findStructure(PLANT.index);
    const turretHandle = findStructure(TURRET.index);
    expect(baseHandle).toBeDefined();
    expect(plantHandle).toBeDefined();
    expect(turretHandle).toBeDefined();
    if (baseHandle === undefined || plantHandle === undefined || turretHandle === undefined) {
      return;
    }

    const slotAmount = (h: EntityHandle) => {
      const logi = sim.inspect(F1, h)?.sections[LOGISTICS_INSPECTOR_ID] as
        LogisticsInspection | undefined;
      return logi?.slots[0]?.amount ?? 0;
    };

    // Verify operational turret carries SupplyUpkeep before demolition.
    const inspBefore = sim.inspect(F1, turretHandle);
    expect(inspBefore?.modifiers.some((m) => m.stat === SupplyUpkeep.id)).toBe(true);

    // Cancel (demolish) both the operational power plant and turret.
    w.issue(CancelCommand.type, { targets: [plantHandle, turretHandle] });
    run(w, 2);

    // SupplyUpkeep attribution drops immediately once UnderConstruction is attached.
    const inspDemolishing = sim.inspect(F1, turretHandle);
    expect(inspDemolishing?.modifiers.some((m) => m.stat === SupplyUpkeep.id)).toBe(false);

    // Record plant export slot amt and turret energy amt on entering demolition, then run a cycle.
    const plantAmtBefore = slotAmount(plantHandle);
    const turretAmtBefore = slotAmount(turretHandle);
    run(w, CYCLE);
    expect(slotAmount(plantHandle)).toBe(plantAmtBefore);
    expect(slotAmount(turretHandle)).toBe(turretAmtBefore);

    // Also place and cancel a site to verify Salvage piles (no UnderConstruction) still export to base.
    w.issue(PlaceCommand.type, { kind: TURRET.id, x: 7, y: 7, blueprint: false });
    run(w, CYCLE + 2);
    const siteHandle = findStructure(TURRET.index, STATE_SITE);
    expect(siteHandle).toBeDefined();
    if (siteHandle !== undefined) {
      const baseStockBefore = slotAmount(baseHandle);
      w.issue(CancelCommand.type, { targets: [siteHandle] });
      run(w, CYCLE * 3);
      expect(slotAmount(baseHandle)).toBeGreaterThanOrEqual(baseStockBefore);
    }
  });

  it('rejects fog-edge multi-cell overlap with no_vision and masks unseen hostile_zone (P1-01, P1-07)', () => {
    const W = 36;
    const H = 20;
    const rows = Array.from({ length: H }, () => '.'.repeat(W));
    const grid = makeGrid(rows);
    const groundId = DB.surfaces.byId('frontline_td:ground')?.index ?? 0;
    grid.surfaces.fill(groundId);

    const terrain = createTerrainModule(grid, DB.surfaces.list);
    const pathing = createPathingModule(terrain.api, DB.movementClasses.list.length);
    terrain.api.onBlockedChange((c) => {
      pathing.api.invalidateCells(c);
    });
    const movement = createMovementModule(terrain.api, pathing.api);
    const F2 = 2 as typeof F1;
    // F1 base is 4x4 at (2,8) -> centre (4,10), vision 12 -> sees up to x=16 at y=10 (x=17 is fog!).
    // F2 turret at (17,10) sits just outside F1 vision (x=17, dx=13 > 12).
    // F2 outpost at (26,10) sits deep in fog (exclusion 12 reaches x=16 at y=10!).
    const starts = [
      {
        faction: F1,
        units: [],
        structures: [{ kind: BASE.index, x: 2, y: 8 }],
        stock: new Map([[MATERIAL, 200]]),
      },
      {
        faction: F2,
        units: [],
        structures: [
          { kind: TURRET.index, x: 17, y: 10 },
          { kind: OUTPOST.index, x: 26, y: 10 },
        ],
        stock: new Map([[MATERIAL, 200]]),
      },
    ];
    const logistics = createLogisticsModule(DB, terrain.api, { starts });
    terrain.api.onBlockedChange((c, b) => {
      logistics.blockersChanged(c, b);
    });
    const vision = createVisionModule(DB, grid);
    // Temporary F1 scout at (17,10) explores (17,10)-(17,11) at tick 0 then despawns at tick 1
    // BEFORE F2's turret spawns at tick 7, so (17,10) is explored fog with an unseen enemy turret!
    const scoutModule: SimModule = {
      id: 'frontline_td:test.fog_edge_scout',
      install(builder) {
        let scout: EntityHandle | null = null;
        builder.onStart((ctx) => {
          scout = ctx.spawn([
            [Faction, { id: F1 }],
            [InWorld],
            [Position, { x: 17, y: 10 }],
            ...unitVisionParts({ vision: 3 } as never),
          ]);
        });
        builder.system({
          id: 'frontline_td:test.fog_edge_scout.step',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === 1 && scout !== null) {
              ctx.despawn(scout);
              scout = null;
            }
          },
        });
      },
    };
    const startsNoTurret = [
      {
        faction: F1,
        units: [],
        structures: [{ kind: BASE.index, x: 2, y: 8 }],
        stock: new Map([[MATERIAL, 200]]),
      },
      {
        faction: F2,
        units: [],
        structures: [{ kind: OUTPOST.index, x: 26, y: 10 }],
        stock: new Map([[MATERIAL, 200]]),
      },
    ];
    const construction = createConstructionModule(DB, terrain.api, logistics, {
      structureParts: [logisticsStructureParts, structureVisionParts],
      starts: startsNoTurret,
      visible: vision.api.visible,
      explored: vision.api.explored,
      rememberedOccupied: vision.api.rememberedOccupied,
    });
    const sim = createSimulation(
      {
        seed: 2,
        factions: [
          { id: F1, vision: 'fog', unlocks: [] },
          { id: F2, vision: 'fog', unlocks: [] },
        ],
        relations: [{ a: F1, b: F2, relation: 'hostile' }],
        grid: { width: W, height: H },
        rngStreams: [],
        controllers: [],
      },
      [
        terrain.module,
        pathing.module,
        movement,
        logistics,
        construction,
        vision.module,
        scoutModule,
      ],
    );
    // Run to tick 7: scout despawned, vision recomputed at tick 5 -> (16,10) visible (2), (17,10) explored fog (1).
    for (let t = 0; t < 7; t++) {
      sim.step();
    }
    const rejections = () =>
      sim
        .snapshot(F1)
        .events.filter((e) => e.type === COMMAND_REJECTED.type)
        .map((e) => (e.payload as { reason: string }).reason);

    // 1) Unseen hostile exclusion (P1-07 / H-EB-11(3)): F2 operational outpost at (26,10) is in F1 fog
    //    (centre 27.5,11.5; distance to (16,10) is ~11.1 <= 12). Direct placement at (16,10) must reject
    //    'no_vision' instead of leaking 'hostile_zone'!
    sim.submit({
      tick: toTick(sim.tick + 1),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: STATION.id, x: 15, y: 10, blueprint: false },
    });
    sim.step();
    sim.step();
    expect(rejections()).toEqual(['no_vision']);

    // 2) Fog-edge multi-cell overlap (P1-01 / H-EB-01): put F2 turret directly at (17,10) (in F1 explored fog)
    //    outside any outpost exclusion by testing on a second minimal sim without the outpost.
    const terrain2 = createTerrainModule(grid, DB.surfaces.list);
    const pathing2 = createPathingModule(terrain2.api, DB.movementClasses.list.length);
    terrain2.api.onBlockedChange((c) => {
      pathing2.api.invalidateCells(c);
    });
    const movement2 = createMovementModule(terrain2.api, pathing2.api);
    const starts2 = [
      {
        faction: F1,
        units: [],
        structures: [{ kind: BASE.index, x: 2, y: 8 }],
        stock: new Map([[MATERIAL, 200]]),
      },
      {
        faction: F2,
        units: [],
        structures: [{ kind: BASE.index, x: 20, y: 8 }],
        stock: new Map([[MATERIAL, 200]]),
      },
    ];
    const logistics2 = createLogisticsModule(DB, terrain2.api, { starts: starts2 });
    terrain2.api.onBlockedChange((c, b) => {
      logistics2.blockersChanged(c, b);
    });
    const vision2 = createVisionModule(DB, grid);
    const scout2: SimModule = {
      id: 'frontline_td:test.fog_edge_scout2',
      install(builder) {
        let scout: EntityHandle | null = null;
        builder.onStart((ctx) => {
          scout = ctx.spawn([
            [Faction, { id: F1 }],
            [InWorld],
            [Position, { x: 17, y: 10 }],
            ...unitVisionParts({ vision: 3 } as never),
          ]);
        });
        builder.system({
          id: 'frontline_td:test.fog_edge_scout2.step',
          phase: 'command',
          run(ctx) {
            if (ctx.tick === 1 && scout !== null) {
              ctx.despawn(scout);
              scout = null;
            }
          },
        });
      },
    };
    const construction2 = createConstructionModule(DB, terrain2.api, logistics2, {
      structureParts: [logisticsStructureParts, structureVisionParts],
      starts: starts2,
      visible: vision2.api.visible,
      explored: vision2.api.explored,
      rememberedOccupied: vision2.api.rememberedOccupied,
    });
    const sim2 = createSimulation(
      {
        seed: 3,
        factions: [
          { id: F1, vision: 'fog', unlocks: [] },
          { id: F2, vision: 'fog', unlocks: [] },
        ],
        relations: [{ a: F1, b: F2, relation: 'hostile' }],
        grid: { width: W, height: H },
        rngStreams: [],
        controllers: [],
      },
      [
        terrain2.module,
        pathing2.module,
        movement2,
        logistics2,
        construction2,
        vision2.module,
        scout2,
      ],
    );
    for (let t = 0; t < 7; t++) {
      sim2.step();
    }
    // F2 secretly places turret at (17,10) inside F1 explored fog (vis=1), while (16,10) is visible (vis=2).
    sim2.submit({
      tick: toTick(sim2.tick + 1),
      issuer: F2,
      type: PlaceCommand.type,
      payload: { kind: TURRET.id, x: 17, y: 10, blueprint: false },
    });
    sim2.step();
    sim2.step();
    expect(terrain2.api.blocked(17, 10)).toBe(true);
    // F1 tries to place 2x2 station at (16,10) straddling visible (16,10) and fogged (17,10):
    // must reject 'no_vision' and NOT spawn overlapping F2's unseen turret!
    sim2.submit({
      tick: toTick(sim2.tick + 1),
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: STATION.id, x: 16, y: 10, blueprint: false },
    });
    sim2.step();
    sim2.step();
    const rej2 = sim2
      .snapshot(F1)
      .events.filter((e) => e.type === COMMAND_REJECTED.type)
      .map((e) => (e.payload as { reason: string }).reason);
    expect(rej2).toEqual(['no_vision']);
    expect(terrain2.api.blocked(16, 10)).toBe(false);
  });

  it('skips pending-despawn entities in construction.free_dead and construction.progress (P1-02)', () => {
    const rows = Array.from({ length: 16 }, () => '.'.repeat(24));
    let killTarget: EntityHandle | null = null;
    let killAtTick = -1;
    const combatKiller: SimModule = {
      id: 'frontline_td:test.combat_killer_p1_02',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.combat_killer_p1_02.resolve',
          phase: 'resolve',
          emits: [CombatDied],
          run(ctx) {
            if (killTarget !== null && ctx.tick === killAtTick) {
              ctx.emit(CombatDied, {
                handle: Number(killTarget),
                faction: 1,
                x: 0,
                y: 0,
                domain: 0,
                maxHp: 1000,
                isStructure: true,
              });
            }
          },
        });
        builder.system({
          id: 'frontline_td:test.combat_killer_p1_02.despawn',
          phase: 'cleanup',
          run(ctx) {
            if (killTarget !== null && ctx.tick === killAtTick) {
              const target = killTarget;
              killTarget = null;
              killAtTick = -1;
              if (ctx.isValid(target)) {
                ctx.despawn(target);
              }
            }
          },
        });
      },
    };
    const w = buildWorld({
      rows,
      factions: [1],
      starts: [
        {
          faction: F1,
          units: [],
          structures: [
            { kind: BASE.index, x: 2, y: 2 },
            { kind: TURRET.index, x: 10, y: 2 },
          ],
          stock: new Map([[MATERIAL, 200]]),
        },
      ],
      extraModules: [combatKiller],
    });
    w.open();

    // Case 1: Same-tick Cancel(site) + Place(replacement site) + CombatDied on old site.
    w.issue(PlaceCommand.type, { kind: TURRET.id, x: 8, y: 8, blueprint: false });
    run(w, 2);
    const st1 = w.structures(F1);
    const oldSiteIdx = [...st1.handles].findIndex(
      (_, i) => st1.x[i] === 8 && st1.y[i] === 8 && st1.state[i] === STATE_SITE,
    );
    expect(oldSiteIdx).toBeGreaterThanOrEqual(0);
    const oldSiteHandle = st1.handles[oldSiteIdx] as EntityHandle;

    const sameTick = toTick(w.sim.tick + 1);
    w.sim.submit({
      tick: sameTick,
      issuer: F1,
      type: CancelCommand.type,
      payload: { targets: [oldSiteHandle] },
    });
    w.sim.submit({
      tick: sameTick,
      issuer: F1,
      type: PlaceCommand.type,
      payload: { kind: TURRET.id, x: 8, y: 8, blueprint: false },
    });
    // Trigger CombatDied for the cancelled old site on that exact tick!
    killTarget = oldSiteHandle;
    killAtTick = Number(sameTick);
    run(w, 2);
    // Replacement site must remain blocked and NO phantom rebuild blueprint may exist at (8,8).
    expect(w.terrain.blocked(8, 8)).toBe(true);
    const stAfter = w.structures(F1);
    const rebuildAt88 = [...stAfter.handles].filter(
      (_, i) =>
        stAfter.x[i] === 8 &&
        stAfter.y[i] === 8 &&
        (stAfter.flags?.[i] ?? 0) === STRUCT_FLAG_REBUILD,
    );
    expect(rebuildAt88).toHaveLength(0);

    // Case 2: Killing a demolishing turret on its final tick must NOT award free salvage.
    const turretIdx = [...stAfter.handles].findIndex(
      (_, i) => stAfter.x[i] === 10 && stAfter.y[i] === 2 && stAfter.state[i] === STATE_OPERATIONAL,
    );
    expect(turretIdx).toBeGreaterThanOrEqual(0);
    const turretHandle = stAfter.handles[turretIdx] as EntityHandle;
    const demolishTicks = TURRET.build?.demolishTicks ?? 60;
    w.issue(CancelCommand.type, { targets: [turretHandle] });
    // Advance until 1 tick before demolition completes, then kill it in combat on its final tick.
    run(w, demolishTicks);
    const salvageBefore = w.salvage(F1).handles.length;
    killTarget = turretHandle;
    killAtTick = Number(w.sim.tick);
    run(w, 2);
    expect(w.salvage(F1).handles.length).toBe(salvageBefore);
  });
});
