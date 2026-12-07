// End-to-end economic flow-rate tests across full assault setups:
// verifies no phantom negative rates during match-start depot fill or
// construction delivery, smooth long-cycle producer reporting, and
// accurate weapon burst tracking.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../content/index';
import { loadMetaCatalog } from '../content/meta';
import { contentId, readChannel, toFactionId } from '../core/index';
import {
  PlaceCommand,
  STATE_OPERATIONAL,
  STATE_SITE,
  StructuresChannel,
} from '../features/construction/protocol';
import { DenseUnitsChannel, type DenseUnits } from '../features/units/protocol';
import {
  checkFootprint,
  checkRange,
  makePlacementView,
  type PlacementRule,
} from '../features/construction/rules/index';
import { LogisticsNetworkChannel } from '../features/logistics/protocol';
import type { LogisticsNetwork } from '../features/logistics/protocol';
import { composeMatchSetup, createDefaultProfile, startCampaign } from '../meta/index';
import { must } from '../testing/index';
import { resolveSetup } from './resolve-setup';

const PLAYER = toFactionId(1);

function openSector(scenarioId: string, withBorderBonuses: boolean) {
  const db = loadContent();
  const meta = loadMetaCatalog(db);
  const scenario = must(meta.scenarios.byId(scenarioId), `missing ${scenarioId}`);
  const profile = createDefaultProfile({ seed: 1 });
  let enriched = profile;
  if (withBorderBonuses) {
    const started = startCampaign(profile, meta, {
      projectId: contentId('frontline_td:project_star_belt'),
      campaignId: 'test_border_bonuses',
      seed: 1,
      startedAt: '2026-12-06T00:00:00Z',
    });
    if (started.activeCampaign === null) {
      throw new Error('failed to start project_star_belt campaign');
    }
    enriched = {
      ...started,
      activeCampaign: {
        ...started.activeCampaign,
        conqueredSectors: [contentId('frontline_td:sector_canyon_02')],
      },
    };
  }
  const setup = composeMatchSetup(db, meta, scenario, enriched, { seed: 77 });
  const resolved = resolveSetup(setup);
  if ('error' in resolved) {
    throw new Error(resolved.error);
  }
  const localQueue = resolved.localQueue;
  if (localQueue === null) {
    throw new Error('localQueue missing');
  }
  const ore = must(db.cargos.byId('frontline_td:ore'), 'ore').index;
  const material = must(db.cargos.byId('frontline_td:material'), 'material').index;
  const energy = must(db.cargos.byId('frontline_td:energy'), 'energy').index;
  const ammo = must(db.cargos.byId('frontline_td:ammo'), 'ammo').index;
  const net = (): LogisticsNetwork => {
    const ch = readChannel(resolved.sim.snapshot(PLAYER), LogisticsNetworkChannel);
    if (ch === null) {
      throw new Error('logistics missing');
    }
    return ch;
  };
  return {
    sim: resolved.sim,
    localQueue,
    db,
    map: must(db.maps.byId(scenario.mapId), 'map'),
    ore,
    material,
    energy,
    ammo,
    net,
  };
}

function hasUnitInFootprint(
  dense: DenseUnits | null,
  x: number,
  y: number,
  w: number,
  h: number,
): boolean {
  if (dense === null) {
    return false;
  }
  for (let i = 0; i < dense.handles.length; i++) {
    const ux = dense.x[i] ?? -999;
    const uy = dense.y[i] ?? -999;
    if (ux >= x - 0.5 && ux <= x + w + 0.5 && uy >= y - 0.5 && uy <= y + h + 0.5) {
      return true;
    }
  }
  return false;
}

function placeNearStart(
  ctx: ReturnType<typeof openSector>,
  kindId: string,
  nearX: number,
  nearY: number,
): boolean {
  const kind = must(ctx.db.structures.byId(kindId), `missing ${kindId}`);
  const rule: PlacementRule = {
    w: kind.footprint.w,
    h: kind.footprint.h,
    node: kind.node !== undefined,
    connect: kind.node?.connect ?? 0,
    requiresDeposit: kind.requiresDeposit ?? -1,
  };
  const snap = ctx.sim.snapshot(PLAYER);
  const view = makePlacementView(ctx.db, ctx.map, snap, Number(PLAYER));
  const dense = readChannel(snap, DenseUnitsChannel);
  const before = readChannel(snap, StructuresChannel)?.handles.length ?? 0;
  for (let r = 1; r <= 12; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) {
          continue;
        }
        const x = Math.floor(nearX - rule.w / 2) + dx;
        const y = Math.floor(nearY - rule.h / 2) + dy;
        if (
          !hasUnitInFootprint(dense, x, y, rule.w, rule.h) &&
          checkFootprint(rule, x, y, view) === 'ok' &&
          checkRange(rule, x, y, view) === 'ok'
        ) {
          ctx.localQueue.push({
            type: PlaceCommand.type,
            payload: { kind: kindId, x, y, blueprint: false },
          });
          ctx.sim.step();
          ctx.sim.step();
          const structs = readChannel(ctx.sim.snapshot(PLAYER), StructuresChannel);
          const after = structs?.handles.length ?? 0;
          return after > before && structs?.state[after - 1] === STATE_SITE;
        }
      }
    }
  }
  return false;
}

describe('sim-side economic flow rates (full assault match)', () => {
  it('shows zero ammo loss and positive net energy during opening supply_depot transfer', () => {
    // citadel_03 with border bonuses spawns a supply_depot (100 ammo + 100 energy slots)
    // alongside main_base and 24 robots; early cycles drain warehouse balances into depot reserves.
    const { sim, db, ore, material, energy, ammo, net } = openSector(
      contentId('frontline_td:sector_citadel_03'),
      true,
    );
    const depotKind = must(db.structures.byId('frontline_td:supply_depot'), 'supply_depot').index;

    const checkpoints = [1, 10, 20, 40, 80];
    let curTick = 0;
    for (const target of checkpoints) {
      while (curTick < target) {
        sim.step();
        curTick += 1;
      }
      if (target === 1) {
        const structs = readChannel(sim.snapshot(PLAYER), StructuresChannel);
        const hasOperationalDepot = [...(structs?.kind ?? [])].some(
          (k, i) => k === depotKind && structs?.state[i] === STATE_OPERATIONAL,
        );
        expect(hasOperationalDepot).toBe(true);
      }
      const n = net();
      // Internal warehouse -> supply_depot transfers must never make ammo appear negative.
      expect(n.prodRate[ammo]).toBe(0);
      expect(n.consRate[ammo]).toBe(0);
      expect(n.netRate[ammo]).toBe(0);

      // Energy: main_base (+2000/s) minus 24 robots (24 * 50 = 1200/s) = +800/s net.
      expect(n.prodRate[energy]).toBe(2000);
      expect(n.consRate[energy]).toBe(1200);
      expect(n.netRate[energy]).toBe(800);

      // main_base refines 1 ore -> 1 material per 1s while starting ore lasts.
      expect(n.netRate[material]).toBe(1000);
      expect(n.netRate[ore]).toBe(-1000);
    }
  });

  it('ignores one-off construction deliveries and turret magazine fills', () => {
    const ctx = openSector(contentId('frontline_td:sector_proto_01'), false);
    const { sim, db, map, material, ammo, energy, net } = ctx;
    const startPt = must(map.points['player_start'], 'player_start');
    const turretKind = must(db.structures.byId('frontline_td:turret'), 'turret').index;

    // Step tick 0 so logistics ServiceLayer hydrates before placing.
    sim.step();
    expect(placeNearStart(ctx, 'frontline_td:turret', startPt.x, startPt.y)).toBe(true);

    let turretDone = false;
    for (let t = 0; t < 1000 && !turretDone; t++) {
      sim.step();
      const n = net();
      // Neither site material delivery nor magazine fill reports phantom negative consumption.
      expect(n.consRate[material]).toBe(0);
      expect(n.netRate[material]).toBeGreaterThanOrEqual(0);
      expect(n.consRate[ammo]).toBe(0);
      expect(n.netRate[ammo]).toBe(0);
      const structs = readChannel(sim.snapshot(PLAYER), StructuresChannel);
      turretDone = [...(structs?.kind ?? [])].some(
        (k, i) => k === turretKind && structs?.state[i] === STATE_OPERATIONAL,
      );
    }

    expect(turretDone).toBe(true);
    // Completed turret adds -100/s energy upkeep cleanly.
    const afterTurret = net();
    expect(afterTurret.consRate[energy]).toBe(1300);
    expect(afterTurret.netRate[energy]).toBe(700);
  });

  it('reports smooth steady-state consumption across long-cycle robot_factory crafting', () => {
    const ctx = openSector(contentId('frontline_td:sector_proto_01'), false);
    const { sim, db, map, material, energy, net } = ctx;
    const startPt = must(map.points['player_start'], 'player_start');
    const factoryKind = must(
      db.structures.byId('frontline_td:robot_factory'),
      'robot_factory',
    ).index;

    // Step tick 0 so logistics ServiceLayer hydrates before placing.
    sim.step();
    expect(placeNearStart(ctx, 'frontline_td:robot_factory', startPt.x, startPt.y)).toBe(true);

    // Advance until factory finishes building.
    let factoryDone = false;
    for (let t = 0; t < 1000 && !factoryDone; t++) {
      sim.step();
      const structs = readChannel(sim.snapshot(PLAYER), StructuresChannel);
      factoryDone = [...(structs?.kind ?? [])].some(
        (k, i) => k === factoryKind && structs?.state[i] === STATE_OPERATIONAL,
      );
    }
    expect(factoryDone).toBe(true);

    // While crafting a robot (10 material + 10 energy over 12s -> 833 milli/s), rate stays steady
    // every tick rather than spiking -10/s on tick 1 and 0/s on ticks 2..239.
    const samples: number[] = [];
    let maxEnergyCons = 0;
    for (let t = 0; t < 400; t++) {
      sim.step();
      const n = net();
      samples.push(n.consRate[material] ?? 0);
      maxEnergyCons = Math.max(maxEnergyCons, n.consRate[energy] ?? 0);
    }
    expect(samples.some((s) => s === 833)).toBe(true);
    for (const s of samples) {
      expect(s === 0 || s === 833).toBe(true);
    }
    expect(maxEnergyCons).toBeGreaterThanOrEqual(2000); // 1200 robots + 833 factory = 2033
  });

  it('counts an operational material refinery toward material production and ore/energy consumption', () => {
    const ctx = openSector(contentId('frontline_td:sector_proto_01'), false);
    const { sim, db, map, ore, material, energy, net } = ctx;
    const startPt = must(map.points['player_start'], 'player_start');
    const refineryKind = must(db.structures.byId('frontline_td:refinery'), 'refinery').index;

    sim.step();
    expect(placeNearStart(ctx, 'frontline_td:refinery', startPt.x, startPt.y)).toBe(true);

    let refineryDone = false;
    for (let t = 0; t < 1000 && !refineryDone; t++) {
      sim.step();
      const structs = readChannel(sim.snapshot(PLAYER), StructuresChannel);
      refineryDone = [...(structs?.kind ?? [])].some(
        (k, i) => k === refineryKind && structs?.state[i] === STATE_OPERATIONAL,
      );
    }
    expect(refineryDone).toBe(true);

    let sawRefining = false;
    for (let t = 0; t < 120; t++) {
      sim.step();
      const n = net();
      if ((n.prodRate[material] ?? 0) === 1500) {
        sawRefining = true;
        expect(n.consRate[ore]).toBe(1500); // main_base (1000) + refinery (500)
        expect(n.consRate[energy]).toBe(1450); // 24 robots (1200) + refinery (250)
        break;
      }
    }
    expect(sawRefining).toBe(true);
  });
});
