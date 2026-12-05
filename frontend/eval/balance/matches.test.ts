import { describe, expect, it } from 'vitest';
import { resolveSetup } from '../../src/app/resolve-setup';
import { loadContent } from '../../src/content/index';
import { createRngState, toFactionId, toTick, type Snapshot } from '../../src/core/index';
import {
  PlaceCommand,
  STATE_OPERATIONAL,
  STATE_SITE,
  StructuresChannel,
  type ConstructionStructures,
} from '../../src/features/construction/protocol';
import { SERVICE_LAYER_ID } from '../../src/features/logistics/protocol';
import { TERRAIN_BLOCKED_LAYER_ID } from '../../src/features/terrain/protocol';
import { defaultSetup } from '../../src/modes/assault/index';
import { createCombinedArmsBot } from '../bots/combined-arms';
import { canBuildStructure } from '../bots/common';
import { readPlayerStockSample } from './matches';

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

    // Unfinished miners (STATE_SITE) do not satisfy the operational miner count.
    expect(runDecide(bothUnlocks, STATE_SITE)).not.toContain('frontline_td:aa_battery');

    // Blocked ammo_factory near base does not stall earlyTechChain (falls through to aa_battery).
    expect(runDecide(bothUnlocks, STATE_OPERATIONAL)).toEqual(['frontline_td:aa_battery']);

    // Blocked earlyTechChain and 2nd power_plant near base do not stall lateTechChain.
    expect(runDecide(cryoOnly, STATE_OPERATIONAL)).toEqual(['frontline_td:cryo_tower']);
  });
});
