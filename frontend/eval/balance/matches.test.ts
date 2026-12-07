import { describe, expect, it } from 'vitest';
import { resolveSetup } from '../../src/app/resolve-setup';
import { loadContent } from '../../src/content/index';
import { loadMetaCatalog } from '../../src/content/meta';
import {
  FactionUnlocksChannel,
  createRngState,
  toFactionId,
  toTick,
  type Snapshot,
} from '../../src/core/index';
import {
  PlaceCommand,
  STATE_OPERATIONAL,
  STATE_SITE,
  StructuresChannel,
  type ConstructionStructures,
} from '../../src/features/construction/protocol';
import { SERVICE_LAYER_ID } from '../../src/features/logistics/protocol';
import {
  SquadsChannel,
  SquadsOrder,
  type SquadsSnapshot,
} from '../../src/features/squads/protocol';
import { TERRAIN_BLOCKED_LAYER_ID } from '../../src/features/terrain/protocol';
import { DenseUnitsChannel, type DenseUnits } from '../../src/features/units/protocol';
import { defaultSetup } from '../../src/modes/assault/index';
import { createCombinedArmsBot } from '../bots/combined-arms';
import { canBuildStructure } from '../bots/common';
import { parseArgs, readPlayerStockSample, resolveProjectIdForScenario } from './matches';

describe('readPlayerStockSample', () => {
  it('reads whole-unit starting core reserves from real assault sim.probes()', () => {
    const resolved = resolveSetup(defaultSetup(1));
    if ('error' in resolved) {
      throw new Error(`resolveSetup failed: ${resolved.error}`);
    }
    const { sim } = resolved;
    sim.step();

    const probes = sim.probes();
    const sample = readPlayerStockSample(Number(sim.tick), probes, toFactionId(1));

    expect(sample.tick).toBe(1);
    expect(sample.material).toBeGreaterThan(0);
    expect(sample.energy).toBeGreaterThan(0);
    expect(sample.ammo).toBeGreaterThan(0);
    expect(sample.material).toBe(probes['frontline_td:assault.stock.f1.material']);
    expect(sample.ore).toBe(probes['frontline_td:assault.stock.f1.ore']);
    expect(sample.energy).toBe(probes['frontline_td:assault.stock.f1.energy']);
    expect(sample.ammo).toBe(probes['frontline_td:assault.stock.f1.ammo']);
    expect(Number.isInteger(sample.material)).toBe(true);
    expect(Number.isInteger(sample.energy)).toBe(true);
    expect(Number.isInteger(sample.ammo)).toBe(true);
  });
});

describe('eval bots unlock helpers', () => {
  it('gates requiresUnlock structures behind unlockedIds', () => {
    const db = loadContent();
    expect(canBuildStructure(db, 'frontline_td:power_plant')).toBe(true);
    expect(canBuildStructure(db, 'frontline_td:aa_battery')).toBe(false);
    expect(
      canBuildStructure(db, 'frontline_td:aa_battery', new Set(['frontline_td:unlock.aa_battery'])),
    ).toBe(true);
  });

  it('round-trips combined_arms bot state across save/load', () => {
    const db = loadContent();
    const map = db.maps.byId('frontline_td:proto_01');
    if (map === undefined) {
      throw new Error('proto_01 missing');
    }
    const bot = createCombinedArmsBot({
      faction: toFactionId(1),
      db,
      map,
      hostile: new Set([2]),
      unlockedIds: new Set(['frontline_td:unlock.aa_battery']),
    });
    const saved = bot.save?.();
    expect(saved).toEqual({ squadSeq: 0, pushed: false });
    bot.load?.({ squadSeq: 3, pushed: true });
    expect(bot.save?.()).toEqual({ squadSeq: 3, pushed: true });
  });

  it('continues tech chain when earlier tryBuild fails and requires operational miners', () => {
    const db = loadContent();
    const map = db.maps.byId('frontline_td:proto_01');
    if (map === undefined) {
      throw new Error('proto_01 missing');
    }
    const powerDef = db.structures.byId('frontline_td:power_plant');
    const minerDef = db.structures.byId('frontline_td:miner');
    if (powerDef === undefined || minerDef === undefined) {
      throw new Error('required base structures missing');
    }

    const resolved = resolveSetup(defaultSetup(1));
    if ('error' in resolved) {
      throw new Error(`resolveSetup failed: ${resolved.error}`);
    }
    const initialStructures = resolved.sim.snapshot(toFactionId(1)).channels[
      StructuresChannel.id
    ] as ConstructionStructures | undefined;
    if (initialStructures === undefined || initialStructures.handles.length === 0) {
      throw new Error('initial structures missing');
    }
    const coreDef = db.structures.byIndex(initialStructures.kind[0] ?? 0);
    if (coreDef === undefined) {
      throw new Error('initial core structure definition missing');
    }
    const baseX = initialStructures.x[0] ?? 0;
    const baseY = initialStructures.y[0] ?? 0;
    const baseCenterX = baseX + coreDef.footprint.w / 2;
    const baseCenterY = baseY + coreDef.footprint.h / 2;

    const { width, height } = map.grid;
    const service = new Uint8Array(width * height).fill(1);
    const blocked = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (Math.max(Math.abs(x - baseCenterX), Math.abs(y - baseCenterY)) <= 11) {
          blocked[y * width + x] = 1;
        }
      }
    }

    const makeSnapshot = (minerState: number): Snapshot => {
      const rows = [
        {
          handle: 1,
          kind: coreDef.index,
          x: baseX,
          y: baseY,
          faction: 1,
          state: STATE_OPERATIONAL,
        },
        {
          handle: 2,
          kind: powerDef.index,
          x: baseX,
          y: baseY,
          faction: 1,
          state: STATE_OPERATIONAL,
        },
        { handle: 3, kind: minerDef.index, x: baseX, y: baseY, faction: 1, state: minerState },
        { handle: 4, kind: minerDef.index, x: baseX, y: baseY, faction: 1, state: minerState },
        {
          handle: 5,
          kind: coreDef.index,
          x: Math.floor(width / 2),
          y: Math.floor(height / 2),
          faction: 2,
          state: STATE_OPERATIONAL,
        },
      ];
      const structures: ConstructionStructures = {
        handles: Float64Array.from(rows.map((r) => r.handle)),
        kind: Uint16Array.from(rows.map((r) => r.kind)),
        x: Uint16Array.from(rows.map((r) => r.x)),
        y: Uint16Array.from(rows.map((r) => r.y)),
        faction: Uint16Array.from(rows.map((r) => r.faction)),
        state: Uint8Array.from(rows.map((r) => r.state)),
        progressBp: new Uint16Array(rows.length).fill(10000),
        hpBp: new Uint16Array(rows.length).fill(10000),
        paidCostBp: new Uint32Array(rows.length),
      };
      return {
        tick: toTick(0),
        observer: toFactionId(1),
        channels: { [StructuresChannel.id]: structures },
        events: [],
        layers: {
          [`${SERVICE_LAYER_ID}#1`]: service,
          [TERRAIN_BLOCKED_LAYER_ID]: blocked,
        },
        changedLayers: [],
      };
    };

    const runDecide = (unlockedIds: ReadonlySet<string>, minerState: number): string[] => {
      const bot = createCombinedArmsBot({
        faction: toFactionId(1),
        db,
        map,
        hostile: new Set([2]),
        unlockedIds,
      });
      const placed: string[] = [];
      bot.decide({
        tick: toTick(0),
        snapshot: makeSnapshot(minerState),
        rng: createRngState(1, 'combined_arms_test'),
        issue(type, payload) {
          if (type === PlaceCommand.type && typeof payload === 'object' && payload !== null) {
            const kind = (payload as { kind?: unknown }).kind;
            if (typeof kind === 'string') {
              placed.push(kind);
            }
          }
        },
      });
      return placed;
    };

    const bothUnlocks = new Set([
      'frontline_td:unlock.aa_battery',
      'frontline_td:unlock.cryo_tower',
    ]);
    const cryoOnly = new Set(['frontline_td:unlock.cryo_tower']);

    // Unfinished miners (STATE_SITE) do not satisfy operational miner count AND
    // must NOT spam additional miners or stations while 2 miners are already building.
    expect(runDecide(bothUnlocks, STATE_SITE)).toEqual([]);

    // Blocked ammo_factory near base does not stall earlyTechChain (falls through to aa_battery).
    expect(runDecide(bothUnlocks, STATE_OPERATIONAL)).toEqual(['frontline_td:aa_battery']);

    // Blocked earlyTechChain and 2nd power_plant near base do not stall lateTechChain.
    expect(runDecide(cryoOnly, STATE_OPERATIONAL)).toEqual(['frontline_td:cryo_tower']);
  });

  it('reads FactionUnlocksChannel from snapshot, avoids unit-occupied footprints, and re-tasks guard attack squads on push (P2-07)', () => {
    const db = loadContent();
    const map = db.maps.byId('frontline_td:proto_01');
    if (map === undefined) throw new Error('proto_01 missing');
    const baseDef = db.structures.byId('frontline_td:main_base');
    const powerDef = db.structures.byId('frontline_td:power_plant');
    const minerDef = db.structures.byId('frontline_td:miner');
    if (!baseDef || !powerDef || !minerDef) throw new Error('base defs missing');

    // Snapshot-driven unlock check without static unlockedIds.
    const snapWithUnlock: Snapshot = {
      tick: toTick(0),
      observer: toFactionId(1),
      channels: {
        [FactionUnlocksChannel.id]: {
          epoch: 1,
          unlocks: ['frontline_td:unlock.aa_battery'],
        },
      },
      events: [],
      layers: {},
      changedLayers: [],
    };
    expect(canBuildStructure(db, 'frontline_td:aa_battery', undefined, snapWithUnlock)).toBe(true);

    // Combined-arms bot with pushed=true must re-task guarding attack squads to 'advance',
    // and tryBuild must skip footprints occupied by units.
    const bot = createCombinedArmsBot({
      faction: toFactionId(1),
      db,
      map,
      hostile: new Set([2]),
    });
    bot.load?.({ squadSeq: 2, pushed: true });

    const { width, height } = map.grid;
    const service = new Uint8Array(width * height).fill(1);
    const blocked = new Uint8Array(width * height);
    const basePt = map.points['player_start'] ?? { x: 8, y: 8 };
    const hivePt = map.points['enemy_north'] ?? { x: 40, y: 12 };
    const rows = [
      {
        handle: 1,
        kind: baseDef.index,
        x: basePt.x,
        y: basePt.y,
        faction: 1,
        state: STATE_OPERATIONAL,
      },
      {
        handle: 2,
        kind: powerDef.index,
        x: basePt.x + 5,
        y: basePt.y,
        faction: 1,
        state: STATE_OPERATIONAL,
      },
      {
        handle: 3,
        kind: minerDef.index,
        x: basePt.x,
        y: basePt.y + 5,
        faction: 1,
        state: STATE_OPERATIONAL,
      },
      {
        handle: 4,
        kind: minerDef.index,
        x: basePt.x + 3,
        y: basePt.y + 5,
        faction: 1,
        state: STATE_OPERATIONAL,
      },
      {
        handle: 5,
        kind: baseDef.index,
        x: hivePt.x,
        y: hivePt.y,
        faction: 2,
        state: STATE_OPERATIONAL,
      },
    ];
    const structures: ConstructionStructures = {
      handles: Float64Array.from(rows.map((r) => r.handle)),
      kind: Uint16Array.from(rows.map((r) => r.kind)),
      x: Uint16Array.from(rows.map((r) => r.x)),
      y: Uint16Array.from(rows.map((r) => r.y)),
      faction: Uint16Array.from(rows.map((r) => r.faction)),
      state: Uint8Array.from(rows.map((r) => r.state)),
      progressBp: new Uint16Array(rows.length).fill(10000),
      hpBp: new Uint16Array(rows.length).fill(10000),
      paidCostBp: new Uint32Array(rows.length),
    };
    const squads: SquadsSnapshot = {
      squads: [
        {
          id: 1,
          faction: 1,
          tag: 'ca_guard',
          strength: 8,
          memberCount: 8,
          members: [101],
          centroid: { x: basePt.x + 4, y: basePt.y },
          order: { kind: 'guard', x: basePt.x + 4, y: basePt.y, radius: 6 },
          phase: 'guarding',
        },
        {
          id: 2,
          faction: 1,
          tag: 'ca:0',
          strength: 8,
          memberCount: 8,
          members: [102],
          centroid: { x: basePt.x + 4, y: basePt.y },
          order: { kind: 'guard', x: basePt.x + 4, y: basePt.y, radius: 6 },
          phase: 'guarding',
        },
        {
          id: 3,
          faction: 1,
          tag: 'ca:1',
          strength: 8,
          memberCount: 8,
          members: [103],
          centroid: { x: basePt.x + 4, y: basePt.y },
          order: { kind: 'guard', x: basePt.x + 4, y: basePt.y, radius: 6 },
          phase: 'guarding',
        },
      ],
    };
    // Place a unit directly at the base's immediate placement center to verify unit avoidance.
    const unitX = basePt.x + 2;
    const unitY = basePt.y + 2;
    const denseUnits: DenseUnits = {
      handles: Float64Array.from([201]),
      kind: Uint16Array.from([0]),
      faction: Uint16Array.from([1]),
      x: Float32Array.from([unitX + 0.5]),
      y: Float32Array.from([unitY + 0.5]),
      moving: Uint8Array.from([0]),
      hpBp: Uint16Array.from([10000]),
      energyBp: Uint16Array.from([10000]),
    };

    const orders: { squad: number; kind: string }[] = [];
    const placements: { kind: string; x: number; y: number }[] = [];
    bot.decide({
      tick: toTick(0),
      snapshot: {
        tick: toTick(0),
        observer: toFactionId(1),
        channels: {
          [StructuresChannel.id]: structures,
          [SquadsChannel.id]: squads,
          [DenseUnitsChannel.id]: denseUnits,
          [FactionUnlocksChannel.id]: { epoch: 1, unlocks: [] },
        },
        events: [],
        layers: {
          [`${SERVICE_LAYER_ID}#1`]: service,
          [TERRAIN_BLOCKED_LAYER_ID]: blocked,
        },
        changedLayers: [],
      },
      rng: createRngState(1, 'combined_arms_push_test'),
      issue(type, payload) {
        if (type === SquadsOrder.type && typeof payload === 'object' && payload !== null) {
          const p = payload as { squad: number; kind: string };
          orders.push({ squad: p.squad, kind: p.kind });
        }
        if (type === PlaceCommand.type && typeof payload === 'object' && payload !== null) {
          const p = payload as { kind: string; x: number; y: number };
          placements.push(p);
        }
      },
    });

    // Attack squads ca:0 (id=2) and ca:1 (id=3) leave guard -> advance; ca_guard (id=1) stays guarding.
    expect(orders).toEqual([
      { squad: 2, kind: 'advance' },
      { squad: 3, kind: 'advance' },
    ]);
    // Any placed building must not overlap unit at (unitX + 0.5, unitY + 0.5).
    for (const pl of placements) {
      const def = db.structures.byId(pl.kind);
      const w = def?.footprint.w ?? 1;
      const h = def?.footprint.h ?? 1;
      const overlaps =
        unitX + 0.5 >= pl.x &&
        unitX + 0.5 < pl.x + w &&
        unitY + 0.5 >= pl.y &&
        unitY + 0.5 < pl.y + h;
      expect(overlaps).toBe(false);
    }
  });

  it('validates parseArgs numeric inputs and resolves explicit/default projects dynamically (P2-07)', () => {
    expect(() => parseArgs(['seeds=abc'])).toThrow(/invalid seeds/);
    expect(() => parseArgs(['seeds=0'])).toThrow(/invalid seeds/);
    expect(() => parseArgs(['--limit=NaN'])).toThrow(/invalid --limit/);
    expect(() => parseArgs(['--limit=-5'])).toThrow(/invalid --limit/);

    const parsed = parseArgs(['seeds=3', '--limit=15', '--project=project_red_ridge']);
    expect(parsed.seeds).toBe(3);
    expect(parsed.limitTicks).toBe(15 * 60 * 20);
    expect(parsed.projectId).toBe('project_red_ridge');

    const db = loadContent();
    const meta = loadMetaCatalog(db);
    expect(
      resolveProjectIdForScenario(meta, 'frontline_td:sector_proto_01', 'project_red_ridge'),
    ).toBe('frontline_td:project_red_ridge');
    expect(resolveProjectIdForScenario(meta, 'frontline_td:sector_proto_01')).toBe(
      'frontline_td:project_sector_recon',
    );
    expect(resolveProjectIdForScenario(meta, 'frontline_td:sector_archipelago_04')).toBe(
      'frontline_td:project_star_belt',
    );
  });
});
