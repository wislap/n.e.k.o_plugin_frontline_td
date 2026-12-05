import { describe, expect, it } from 'vitest';
import { resolveSetup } from '../../src/app/resolve-setup';
import { loadContent } from '../../src/content/index';
import { toFactionId } from '../../src/core/index';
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
});
