// Construction stats, milli-work BuildSpeed, paidCostBp anti-arbitrage lock,
// road-segment tag scoping, and requiresUnlock command gating (ADR 0067).
import { describe, expect, it } from 'vitest';
import type { ContentDb } from '../../../content/index';
import { loadContent } from '../../../content/index';
import type { EntityHandle, FactionModifierInput } from '../../../core/index';
import { MILLI, contentId, evaluateStat, floorDiv } from '../../../core/index';
import type { SimModule } from '../../../kernel/index';
import { CARGO_SLOTS, CargoStore, roadSegmentParts, sget } from '../../logistics/sim/index';
import {
  BuildCost,
  BuildSpeed,
  CancelCommand,
  PlaceCommand,
  SalvageRate,
  UpgradeLinksCommand,
} from '../protocol';
import { Construction, RoadSegment, Salvage, Structure } from './components';
import {
  BASE,
  CYCLE,
  DEPOT,
  F1,
  MATERIAL,
  STATION,
  makeWorld,
  run,
  structureInit,
} from './test-world';

const DB = loadContent();
const W = 60;
const H = 30;
const FLAT = Array.from({ length: H }, () => '.'.repeat(W));

function baseStart(stock = 200) {
  return {
    faction: F1,
    units: [],
    stock: new Map([[MATERIAL, stock]]),
    structures: [{ kind: BASE.index, x: 2, y: 2 }],
  };
}

function createDomainDriver(
  initialMods: readonly FactionModifierInput[] = [],
  initialUnlocks: readonly string[] = [],
) {
  let activeMods: readonly FactionModifierInput[] = initialMods;
  let activeUnlocks: readonly string[] = initialUnlocks;
  let dirty = true;

  const mod: SimModule = {
    id: 'frontline_td:test.construction_domains',
    install(builder) {
      const modDomain = builder.claimModifierDomain('frontline_td:test.construction_mods');
      const unlockDomain = builder.claimUnlockDomain('frontline_td:test.construction_unlocks');
      builder.onStart((ctx) => {
        ctx.setModifierDomain(modDomain, F1, activeMods);
        ctx.setUnlockDomain(unlockDomain, F1, activeUnlocks);
        dirty = false;
      });
      builder.system({
        id: 'frontline_td:test.construction_domains.sync',
        phase: 'command',
        run(ctx) {
          if (!dirty) {
            return;
          }
          dirty = false;
          ctx.setModifierDomain(modDomain, F1, activeMods);
          ctx.setUnlockDomain(unlockDomain, F1, activeUnlocks);
        },
      });
      builder.probe('frontline_td:test.site_progress_milli', (ctx) => {
        const cons = ctx.read(Construction);
        for (const id of ctx.query([Construction, Structure])) {
          return cons.progress[id] ?? 0;
        }
        return -1;
      });
      builder.probe('frontline_td:test.site_total_milli', (ctx) => {
        const cons = ctx.read(Construction);
        for (const id of ctx.query([Construction, Structure])) {
          return cons.total[id] ?? 0;
        }
        return -1;
      });
      builder.probe('frontline_td:test.salvage_milli', (ctx) => {
        const store = ctx.read(CargoStore);
        let sum = 0;
        for (const id of ctx.query([Salvage, CargoStore])) {
          for (let i = 0; i < CARGO_SLOTS; i++) {
            sum += sget(store, 'amt', i, id);
          }
        }
        return sum;
      });
      builder.probe('frontline_td:test.road_cap0', (ctx) => {
        const store = ctx.read(CargoStore);
        for (const id of ctx.query([RoadSegment, CargoStore])) {
          return sget(store, 'cap', 0, id);
        }
        return -1;
      });
      builder.probe('frontline_td:test.road_progress_milli', (ctx) => {
        const cons = ctx.read(Construction);
        for (const id of ctx.query([RoadSegment, Construction])) {
          return cons.progress[id] ?? 0;
        }
        return -1;
      });
    },
  };

  return {
    module: mod,
    setModifiers(next: readonly FactionModifierInput[]) {
      activeMods = next;
      dirty = true;
    },
    setUnlocks(next: readonly string[]) {
      activeUnlocks = next;
      dirty = true;
    },
  };
}

describe('construction stats and milli-work', () => {
  it('BuildSpeed accelerates mid-build progress and preserves earned milli-work when buff expires', () => {
    const driver = createDomainDriver();
    const w = makeWorld({
      rows: FLAT,
      starts: [baseStart(200)],
      extraModules: [driver.module],
    });
    w.issue(PlaceCommand.type, { kind: STATION.id, x: 10, y: 10, blueprint: false });
    // Let deliveries finish completely (20 units takes a few cycles).
    run(w, CYCLE * 4);
    const totalMilli = w.sim.probes()['frontline_td:test.site_total_milli'] ?? 0;
    expect(totalMilli).toBe((STATION.build?.timeTicks ?? 120) * MILLI);

    const beforeBuff = w.sim.probes()['frontline_td:test.site_progress_milli'] ?? 0;
    expect(beforeBuff).toBeGreaterThan(0);

    // Apply +100% BuildSpeed for 10 ticks -> 2000 milli-work per tick.
    driver.setModifiers([
      {
        stat: BuildSpeed.id,
        op: 'rate_bp',
        value: 10000,
        source: 'frontline_td:test.overdrive',
        tags: ['frontline_td:kind.structure'],
      },
    ]);
    run(w, 10);
    const afterBuff = w.sim.probes()['frontline_td:test.site_progress_milli'] ?? 0;
    expect(afterBuff - beforeBuff).toBe(10 * 2 * MILLI);

    // Expire buff: progress must NOT regress and resumes at baseline 1000/tick.
    driver.setModifiers([]);
    run(w, 1);
    const afterExpire1 = w.sim.probes()['frontline_td:test.site_progress_milli'] ?? 0;
    expect(afterExpire1 - afterBuff).toBe(MILLI);
  });

  it('BuildCost scales site demand and paidCostBp caps SalvageRate refund against arbitrage', () => {
    const driver = createDomainDriver([
      {
        stat: BuildCost.id,
        op: 'rate_bp',
        value: -5000,
        source: 'frontline_td:test.discount',
      },
    ]);
    const w = makeWorld({
      rows: FLAT,
      starts: [baseStart(200)],
      extraModules: [driver.module],
    });

    const expectedCostBp = evaluateStat(BuildCost, 10000, 0, -5000, []);
    const origMaterialMilli = STATION.build?.cost[0]?.milli ?? 20000;
    const expectedPaidMilli = floorDiv(origMaterialMilli * expectedCostBp, 10000);

    w.issue(PlaceCommand.type, { kind: STATION.id, x: 10, y: 10, blueprint: false });
    run(w, 2);
    const siteHandle = Number(w.structures().handles[1]);
    const siteInsp = w.inspect(siteHandle);
    expect(siteInsp?.slots?.[0]?.required).toBe(expectedPaidMilli);

    // Finish building the discounted station.
    run(w, CYCLE * 6 + (STATION.build?.timeTicks ?? 120));
    expect(w.inspect(siteHandle)?.state).toBe('operational');

    // Grant massive +200% SalvageRate AFTER building: refund must stay <= what was actually paid.
    driver.setModifiers([
      {
        stat: SalvageRate.id,
        op: 'rate_bp',
        value: 20000,
        source: 'frontline_td:test.salvage_mastery',
      },
    ]);
    w.issue(CancelCommand.type, { targets: [siteHandle] });
    run(w, (STATION.build?.demolishTicks ?? 60) + 3);

    const salvageMilli = w.sim.probes()['frontline_td:test.salvage_milli'] ?? 0;
    expect(salvageMilli).toBe(expectedPaidMilli);
    expect(salvageMilli).toBeLessThan(origMaterialMilli);
  });

  it('SalvageRate scales refund normally when below the paidCostBp ceiling', () => {
    const driver = createDomainDriver([
      {
        stat: SalvageRate.id,
        op: 'rate_bp',
        value: 10000,
        source: 'frontline_td:test.salvage_bonus',
      },
    ]);
    const w = makeWorld({
      rows: FLAT,
      entities: [{ parts: structureInit(DEPOT, 10, 10) }],
      starts: [baseStart(200)],
      extraModules: [driver.module],
    });
    const depot = Number(w.structures().handles[1]);
    const baseRefund = floorDiv(
      (DEPOT.build?.cost[0]?.milli ?? 0) * (DEPOT.build?.salvageBp ?? 0),
      10000,
    );
    const expectedScaled = evaluateStat(SalvageRate, baseRefund, 0, 10000, []);
    const origCost = DEPOT.build?.cost[0]?.milli ?? 0;
    expect(expectedScaled).toBeGreaterThan(baseRefund);
    expect(expectedScaled).toBeLessThan(origCost);

    w.issue(CancelCommand.type, { targets: [depot] });
    run(w, (DEPOT.build?.demolishTicks ?? 60) + 3);
    expect(w.sim.probes()['frontline_td:test.salvage_milli']).toBe(expectedScaled);
  });

  it('road segments tag SubjectTags and scale cost + speed via BuildCost and BuildSpeed', () => {
    const driver = createDomainDriver([
      {
        stat: BuildCost.id,
        op: 'rate_bp',
        value: -5000,
        source: 'frontline_td:test.road_discount',
        tags: ['frontline_td:kind.road_segment'],
      },
      {
        stat: BuildSpeed.id,
        op: 'rate_bp',
        value: 10000,
        source: 'frontline_td:test.road_fast',
        tags: ['frontline_td:kind.road_segment'],
      },
    ]);
    const w = makeWorld({
      rows: Array.from({ length: 8 }, () => '.'.repeat(40)),
      entities: [{ parts: structureInit(BASE, 2, 2) }, { parts: structureInit(STATION, 24, 2) }],
      starts: [{ faction: F1, units: [], stock: new Map([[MATERIAL, 500]]) }],
      segmentParts: [roadSegmentParts],
      extraModules: [driver.module],
    });
    w.issue(UpgradeLinksCommand.type, {
      links: [{ a: Number(w.handles[0]), b: Number(w.handles[1]) }],
      level: 1,
    });
    // Wait for the first segment to appear.
    let segHandle = 0;
    for (let t = 0; t < CYCLE * 2 && segHandle === 0; t++) {
      w.sim.step();
      segHandle = w.roadworks().segments.handles[0] ?? 0;
    }
    expect(segHandle).toBeGreaterThan(0);
    const lvl = DB.logistics.roadLevels[1];
    const segCells = DB.logistics.segmentCells;
    const baseSegCost = (lvl?.cost?.[0]?.milli ?? 0) * segCells;
    const expectedSegCost = evaluateStat(BuildCost, baseSegCost, 0, -5000, []);
    // Road segment inspection modifiers include the road_segment-scoped modifiers.
    const insp = w.sim.inspect(F1, segHandle as unknown as EntityHandle);
    expect(insp?.modifiers.some((m) => m.stat === BuildCost.id)).toBe(true);
    expect(insp?.modifiers.some((m) => m.stat === BuildSpeed.id)).toBe(true);
    expect(expectedSegCost).toBeLessThan(baseSegCost);
    expect(w.sim.probes()['frontline_td:test.road_cap0']).toBe(expectedSegCost);

    // Wait for deliveries to begin progress, then verify 2000 milli-work/tick rate and completion.
    for (
      let t = 0;
      t < CYCLE * 6 && (w.sim.probes()['frontline_td:test.road_progress_milli'] ?? 0) === 0;
      t++
    ) {
      w.sim.step();
    }
    const p0 = w.sim.probes()['frontline_td:test.road_progress_milli'] ?? 0;
    expect(p0).toBeGreaterThan(0);
    w.sim.step();
    const p1 = w.sim.probes()['frontline_td:test.road_progress_milli'] ?? 0;
    expect(p1 - p0).toBe(2 * MILLI);

    for (let t = 0; t < CYCLE * 8 && (w.roadworks().projects.built[0] ?? 0) === 0; t++) {
      w.sim.step();
    }
    expect(w.roadworks().projects.built[0] ?? 0).toBeGreaterThan(0);
  });

  it('PlaceCommand rejects locked structures and allows placement once unlocked', () => {
    const turret = DB.structures.byId('frontline_td:turret');
    if (turret === undefined) {
      throw new Error('turret missing');
    }
    const gatedTurret = {
      ...turret,
      requiresUnlock: contentId('frontline_td:unlock.turret'),
    };
    const gatedDb: ContentDb = {
      ...DB,
      structures: {
        list: DB.structures.list.map((s) => (s.id === turret.id ? gatedTurret : s)),
        byId: (id) => (id === turret.id ? gatedTurret : DB.structures.byId(id)),
        byIndex: (idx) => (idx === turret.index ? gatedTurret : DB.structures.byIndex(idx)),
      },
    };
    const driver = createDomainDriver([], []);
    const w = makeWorld({
      db: gatedDb,
      rows: FLAT,
      starts: [baseStart(200)],
      extraModules: [driver.module],
    });

    w.issue(PlaceCommand.type, { kind: turret.id, x: 10, y: 10, blueprint: false });
    w.issue(PlaceCommand.type, { kind: turret.id, x: 14, y: 10, blueprint: true });
    run(w, 2);
    expect(w.rejections()).toEqual(['locked', 'locked']);
    expect(w.structures().handles.length).toBe(1);

    driver.setUnlocks(['frontline_td:unlock.turret']);
    run(w, 1);
    w.issue(PlaceCommand.type, { kind: turret.id, x: 10, y: 10, blueprint: false });
    run(w, 2);
    expect(w.rejections()).toEqual([]);
    expect(w.structures().handles.length).toBe(2);
  });
});
