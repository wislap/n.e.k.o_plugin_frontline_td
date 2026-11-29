// Domain writers, SubjectTags interning, bucket caching, snapshot auto-publication,
// inspect merged attribution, and serialize/restore parity (ADR 0067).
import { describe, expect, it } from 'vitest';
import type { EntityHandle, EntityId } from '../core/index';
import {
  FactionModifiersChannel,
  FactionUnlocksChannel,
  NULL_HANDLE,
  isContentUnlocked,
  readChannel,
  snapshotFactionStat,
} from '../core/index';
import {
  Faction,
  InWorld,
  SubjectTags,
  createSimulation,
  defineModifier,
  defineStat,
  restoreSimulation,
} from './index';
import type { ModifierDomainWriter, SimModule, UnlockDomainWriter } from './index';
import { F1, F2, F3, baseConfig } from './testing/helpers';

const DamageStat = defineStat('frontline_td:test.dom.damage', {
  curve: { kind: 'hyperbolic', mode: 'mul', capBp: 10000, halfAtBp: 10000 },
});
const ArmorStat = defineStat('frontline_td:test.dom.armor');
const EntityDmgAdd = defineModifier('frontline_td:test.dom.entity_dmg_add', DamageStat, 'add');
const EntityDmgMult = defineModifier(
  'frontline_td:test.dom.entity_dmg_mult',
  DamageStat,
  'mult_bp',
);

describe('kernel modifier & unlock domains, SubjectTags, and snapshots', () => {
  it('enforces single-writer and kernel-reserved domains and snapshot channels', () => {
    const m1: SimModule = {
      id: 'frontline_td:test.dom.m1',
      install(builder) {
        builder.claimModifierDomain('frontline_td:test.dom.mod_a');
        builder.claimUnlockDomain('frontline_td:test.dom.unlock_a');
      },
    };
    const m2: SimModule = {
      id: 'frontline_td:test.dom.m2',
      install(builder) {
        builder.claimModifierDomain('frontline_td:test.dom.mod_a');
      },
    };
    const m3: SimModule = {
      id: 'frontline_td:test.dom.m3',
      install(builder) {
        builder.claimUnlockDomain('frontline_td:test.dom.unlock_a');
      },
    };
    expect(() => createSimulation(baseConfig({ rngStreams: [] }), [m1, m2])).toThrow(
      /already has writer/,
    );
    expect(() => createSimulation(baseConfig({ rngStreams: [] }), [m1, m3])).toThrow(
      /already has writer/,
    );

    const claimCarryMod: SimModule = {
      id: 'frontline_td:test.dom.carry_m',
      install(builder) {
        builder.claimModifierDomain('frontline_td:kernel.carry_in');
      },
    };
    const claimCarryUnlock: SimModule = {
      id: 'frontline_td:test.dom.carry_u',
      install(builder) {
        builder.claimUnlockDomain('frontline_td:kernel.carry_in');
      },
    };
    const claimModChan: SimModule = {
      id: 'frontline_td:test.dom.mod_ch',
      install(builder) {
        builder.snapshotChannel(FactionModifiersChannel, () => ({ epoch: 1, byFaction: {} }));
      },
    };
    const claimUnlockChan: SimModule = {
      id: 'frontline_td:test.dom.unlock_ch',
      install(builder) {
        builder.snapshotChannel(FactionUnlocksChannel, () => ({ epoch: 1, unlocks: [] }));
      },
    };

    expect(() => createSimulation(baseConfig({ rngStreams: [] }), [claimCarryMod])).toThrow(
      /kernel-reserved/,
    );
    expect(() => createSimulation(baseConfig({ rngStreams: [] }), [claimCarryUnlock])).toThrow(
      /kernel-reserved/,
    );
    expect(() => createSimulation(baseConfig({ rngStreams: [] }), [claimModChan])).toThrow(
      /kernel-reserved/,
    );
    expect(() => createSimulation(baseConfig({ rngStreams: [] }), [claimUnlockChan])).toThrow(
      /kernel-reserved/,
    );

    const badWriter: SimModule = {
      id: 'frontline_td:test.dom.unissued',
      install(builder) {
        builder.system({
          id: 'frontline_td:test.dom.unissued.sys',
          phase: 'orders',
          run(ctx) {
            const forged: ModifierDomainWriter = {
              id: 'frontline_td:test.dom.forged',
              ownerId: 'frontline_td:test.dom.unissued',
            };
            ctx.setModifierDomain(forged, F1, []);
          },
        });
      },
    };
    const sim = createSimulation(baseConfig({ rngStreams: [] }), [badWriter]);
    expect(() => {
      sim.step();
    }).toThrow(/was not issued/);
  });

  it('interns SubjectTags canonically, filters faction modifiers, and updates modifierEpoch', () => {
    let tankHandle: EntityHandle = NULL_HANDLE;
    let wallHandle: EntityHandle = NULL_HANDLE;
    let neutralHandle: EntityHandle = NULL_HANDLE;
    let tagIdA = -1;
    let tagIdB = -1;
    let epochAfterTick0 = 0;
    let epochAfterTick1 = 0;

    const modId = 'frontline_td:test.dom.tags';
    const mod: SimModule = {
      id: modId,
      install(builder) {
        const domain = builder.claimModifierDomain('frontline_td:test.dom.tech');
        const unlockDomain = builder.claimUnlockDomain('frontline_td:test.dom.tech_unlock');

        builder.onStart((ctx) => {
          tagIdA = ctx.internTags([
            'frontline_td:role.combat',
            'frontline_td:kind.unit',
            'frontline_td:role.combat',
          ]);
          tagIdB = ctx.internTags(['frontline_td:kind.unit', 'frontline_td:role.combat']);
          const wallTag = ctx.internTags(['frontline_td:kind.structure', 'frontline_td:role.wall']);

          expect(ctx.internTags([])).toBe(0);
          expect(tagIdA).toBeGreaterThan(0);
          expect(tagIdA).toBe(tagIdB);

          tankHandle = ctx.spawn([
            [Faction, { id: F1 }],
            [InWorld],
            [SubjectTags, { id: tagIdA }],
            [EntityDmgAdd, { value: 10 }],
            [EntityDmgMult, { value: -5000 }],
          ]);
          wallHandle = ctx.spawn([
            [Faction, { id: F1 }],
            [InWorld],
            [SubjectTags, { id: wallTag }],
          ]);
          neutralHandle = ctx.spawn([[InWorld]]);

          ctx.setModifierDomain(domain, F1, [
            {
              stat: DamageStat.id,
              op: 'add',
              value: 40,
              source: 'frontline_td:tech.global_dmg',
            },
            {
              stat: DamageStat.id,
              op: 'rate_bp',
              value: 10000,
              source: 'frontline_td:tech.unit_combat_rate',
              tags: ['frontline_td:role.combat', 'frontline_td:kind.unit'],
            },
            {
              stat: ArmorStat.id,
              op: 'add',
              value: 25,
              source: 'frontline_td:tech.wall_armor',
              tags: ['frontline_td:role.wall'],
            },
          ]);
          ctx.setUnlockDomain(unlockDomain, F1, [
            'frontline_td:unit.heavy_tank',
            'frontline_td:unit.heavy_tank',
          ]);
        });

        builder.system({
          id: 'frontline_td:test.dom.tags.sys',
          phase: 'resolve',
          run(ctx) {
            if (ctx.tick === 0) {
              epochAfterTick0 = ctx.modifierEpoch();
            }
            if (ctx.tick === 1) {
              ctx.clearModifierDomain(domain, F1);
              epochAfterTick1 = ctx.modifierEpoch();
            }
          },
        });

        builder.probe('frontline_td:test.dom.tank_dmg', (ctx) => {
          const id = ctx.resolve(tankHandle);
          return id === null ? -1 : ctx.stat(DamageStat, id, 50);
        });
        builder.probe('frontline_td:test.dom.wall_armor', (ctx) => {
          const id = ctx.resolve(wallHandle);
          return id === null ? -1 : ctx.stat(ArmorStat, id, 10);
        });
        builder.probe('frontline_td:test.dom.neutral_dmg', (ctx) => {
          const id = ctx.resolve(neutralHandle);
          return id === null ? -1 : ctx.stat(DamageStat, id, 50);
        });
        builder.probe('frontline_td:test.dom.faction_dmg', (ctx) =>
          ctx.factionStat(F1, DamageStat, 50, [
            'frontline_td:kind.unit',
            'frontline_td:role.combat',
          ]),
        );
        builder.probe('frontline_td:test.dom.unlock_heavy', (ctx) =>
          ctx.isUnlocked(F1, 'frontline_td:unit.heavy_tank') ? 1 : 0,
        );
        builder.probe('frontline_td:test.dom.unlock_undef', (ctx) =>
          ctx.isUnlocked(F1, undefined) ? 1 : 0,
        );
        builder.probe('frontline_td:test.dom.unlock_missing', (ctx) =>
          ctx.isUnlocked(F1, 'frontline_td:unit.railgun') ? 1 : 0,
        );
        builder.probe('frontline_td:test.dom.tank_tag_count', (ctx) => {
          const id = ctx.resolve(tankHandle);
          return id === null ? -1 : ctx.tagsOf(id).length;
        });
        builder.probe('frontline_td:test.dom.neutral_tag_count', (ctx) => {
          const id = ctx.resolve(neutralHandle);
          return id === null ? -1 : ctx.tagsOf(id).length;
        });

        builder.inspector('frontline_td:test.dom.evil', (ctx) => {
          expect(() => {
            ctx.internTags(['frontline_td:x.y']);
          }).toThrow(/inspector/);
          expect(() => {
            ctx.setModifierDomain(domain, F1, []);
          }).toThrow(/inspector/);
          expect(() => {
            ctx.clearModifierDomain(domain);
          }).toThrow(/inspector/);
          expect(() => {
            ctx.setUnlockDomain(unlockDomain, F1, []);
          }).toThrow(/inspector/);
          return { ok: true };
        });
      },
    };

    const sim = createSimulation(baseConfig({ rngStreams: [] }), [mod]);
    sim.step();

    const probes0 = sim.probes();
    expect(epochAfterTick0).toBe(2);
    // Tank: base=50 + entityAdd(10) + factionAdd(40) = 100
    // hyperbolic(cap=10000, halfAt=10000, rate=10000) -> 1.5x -> 150
    // entity mult_bp -5000 -> * 0.5 -> 75
    expect(probes0['frontline_td:test.dom.tank_dmg']).toBe(75);
    expect(probes0['frontline_td:test.dom.wall_armor']).toBe(35);
    expect(probes0['frontline_td:test.dom.neutral_dmg']).toBe(50);
    // Faction stat for unit+combat (no entity modifiers): (50 + 40) * 1.5 = 135
    expect(probes0['frontline_td:test.dom.faction_dmg']).toBe(135);
    expect(probes0['frontline_td:test.dom.unlock_heavy']).toBe(1);
    expect(probes0['frontline_td:test.dom.unlock_undef']).toBe(1);
    expect(probes0['frontline_td:test.dom.unlock_missing']).toBe(0);
    expect(probes0['frontline_td:test.dom.tank_tag_count']).toBe(2);
    expect(probes0['frontline_td:test.dom.neutral_tag_count']).toBe(0);

    // Simulation.inspect merges faction (filtered by SubjectTags) and entity modifiers
    const inspection = sim.inspect(F1, tankHandle);
    expect(inspection?.modifiers).toEqual([
      {
        stat: DamageStat.id,
        source: 'frontline_td:tech.global_dmg',
        op: 'add',
        value: 40,
        scope: 'faction',
      },
      {
        stat: DamageStat.id,
        source: 'frontline_td:tech.unit_combat_rate',
        op: 'rate_bp',
        value: 10000,
        scope: 'faction',
      },
      {
        stat: DamageStat.id,
        source: EntityDmgAdd.id,
        op: 'add',
        value: 10,
        scope: 'entity',
      },
      {
        stat: DamageStat.id,
        source: EntityDmgMult.id,
        op: 'mult_bp',
        value: -5000,
        scope: 'entity',
      },
    ]);

    // Step tick 1: clearModifierDomain increments epoch and invalidates bucket cache
    sim.step();
    const probes1 = sim.probes();
    expect(epochAfterTick1).toBe(3);
    // Tank now only has entity modifiers: (50 + 10) * 0.5 = 30
    expect(probes1['frontline_td:test.dom.tank_dmg']).toBe(30);
    expect(probes1['frontline_td:test.dom.wall_armor']).toBe(10);

    // Manifest lists SubjectTags on kernel and domain lists per module
    const manifest = sim.describe();
    expect(manifest.components.find((c) => c.id === SubjectTags.id)).toMatchObject({
      owner: 'kernel',
      writer: 'kernel',
    });
    const modManifest = manifest.modules.find((m) => m.id === modId);
    expect(modManifest?.modifierDomains).toEqual(['frontline_td:test.dom.tech']);
    expect(modManifest?.unlockDomains).toEqual(['frontline_td:test.dom.tech_unlock']);
    const kernelId = 'kernel';
    const kernelManifest = manifest.modules.find((m) => m.id === kernelId);
    expect(kernelManifest?.modifierDomains).toEqual(['frontline_td:kernel.carry_in']);
    expect(kernelManifest?.unlockDomains).toEqual(['frontline_td:kernel.carry_in']);
  });

  it('publishes observer-scoped FactionModifiersChannel & FactionUnlocksChannel and supports carryIn', () => {
    const config = baseConfig({
      rngStreams: [],
      factions: [
        {
          id: F1,
          vision: 'fog',
          unlocks: ['frontline_td:unit.laser_tank'],
          modifiers: [
            {
              stat: DamageStat.id,
              op: 'add',
              value: 15,
              source: 'frontline_td:carry.f1_public',
              visibility: 'all',
            },
            {
              stat: ArmorStat.id,
              op: 'add',
              value: 8,
              source: 'frontline_td:carry.f1_secret',
              visibility: 'faction',
            },
          ],
        },
        {
          id: F2,
          vision: 'fog',
          unlocks: ['frontline_td:unit.stealth_drone'],
          modifiers: [
            {
              stat: DamageStat.id,
              op: 'add',
              value: 20,
              source: 'frontline_td:carry.f2_public',
              visibility: 'all',
            },
            {
              stat: ArmorStat.id,
              op: 'add',
              value: 50,
              source: 'frontline_td:carry.f2_secret',
              visibility: 'faction',
            },
          ],
        },
        {
          id: F3,
          vision: 'omniscient',
        },
      ],
    });

    const sim = createSimulation(config, []);
    const snapF1Tick0 = sim.snapshot(F1);
    const snapF2Tick0 = sim.snapshot(F2);
    const snapF3Tick0 = sim.snapshot(F3);

    const modF1 = readChannel(snapF1Tick0, FactionModifiersChannel);
    const modF2 = readChannel(snapF2Tick0, FactionModifiersChannel);
    const modF3 = readChannel(snapF3Tick0, FactionModifiersChannel);
    if (modF1 === null || modF2 === null || modF3 === null) {
      throw new Error('expected FactionModifiersChannel on all snapshots');
    }

    // F1 sees own public + secret, and only F2's public (sorted by domain, stat, source)
    expect(modF1.epoch).toBe(1);
    expect(modF1.byFaction[F1]?.map((e) => e.source)).toEqual([
      'frontline_td:carry.f1_secret',
      'frontline_td:carry.f1_public',
    ]);
    expect(modF1.byFaction[F2]?.map((e) => e.source)).toEqual(['frontline_td:carry.f2_public']);

    // F2 sees own public + secret, and only F1's public
    expect(modF2.byFaction[F1]?.map((e) => e.source)).toEqual(['frontline_td:carry.f1_public']);
    expect(modF2.byFaction[F2]?.map((e) => e.source)).toEqual([
      'frontline_td:carry.f2_secret',
      'frontline_td:carry.f2_public',
    ]);

    // F3 (omniscient) sees everyone's faction-scoped modifiers too
    expect(modF3.byFaction[F1]?.map((e) => e.source)).toEqual([
      'frontline_td:carry.f1_secret',
      'frontline_td:carry.f1_public',
    ]);
    expect(modF3.byFaction[F2]?.map((e) => e.source)).toEqual([
      'frontline_td:carry.f2_secret',
      'frontline_td:carry.f2_public',
    ]);

    // Isomorphic evaluation on snapshot matches kernel
    expect(snapshotFactionStat(snapF1Tick0, F1, DamageStat, 100)).toBe(115);
    expect(snapshotFactionStat(snapF1Tick0, F2, ArmorStat, 10)).toBe(10);
    expect(snapshotFactionStat(snapF3Tick0, F2, ArmorStat, 10)).toBe(60);

    // FactionUnlocksChannel is observer-scoped
    expect(readChannel(snapF1Tick0, FactionUnlocksChannel)).toEqual({
      epoch: 1,
      unlocks: ['frontline_td:unit.laser_tank'],
    });
    expect(isContentUnlocked(snapF1Tick0, 'frontline_td:unit.laser_tank')).toBe(true);
    expect(isContentUnlocked(snapF1Tick0, 'frontline_td:unit.stealth_drone')).toBe(false);
    expect(isContentUnlocked(snapF1Tick0, undefined)).toBe(true);

    // Epoch cache reuses identical snapshot channel object when epochs are unchanged
    sim.step();
    const snapF1Tick1 = sim.snapshot(F1);
    expect(readChannel(snapF1Tick1, FactionModifiersChannel)).toBe(modF1);
    expect(readChannel(snapF1Tick1, FactionUnlocksChannel)).toBe(
      readChannel(snapF1Tick0, FactionUnlocksChannel),
    );
  });

  it('round-trips tagSets, modifierDomains, unlockDomains, and epochs with identical hash', () => {
    const buildModules = (): SimModule[] => {
      let writer!: ModifierDomainWriter;
      let unlockWriter!: UnlockDomainWriter;
      return [
        {
          id: 'frontline_td:test.dom.save',
          install(builder) {
            writer = builder.claimModifierDomain('frontline_td:test.dom.save_mod');
            unlockWriter = builder.claimUnlockDomain('frontline_td:test.dom.save_unlock');
            builder.onStart((ctx) => {
              const tagsId = ctx.internTags(['frontline_td:kind.unit', 'frontline_td:role.combat']);
              ctx.spawn([
                [Faction, { id: F1 }],
                [InWorld],
                [SubjectTags, { id: tagsId }],
                [EntityDmgAdd, { value: 5 }],
              ]);
              ctx.setModifierDomain(writer, F1, [
                {
                  stat: DamageStat.id,
                  op: 'rate_bp',
                  value: 5000,
                  source: 'frontline_td:tech.tier1',
                  tags: ['frontline_td:role.combat'],
                  visibility: 'faction',
                },
              ]);
              ctx.setUnlockDomain(unlockWriter, F1, ['frontline_td:unit.tier2']);
            });
            builder.system({
              id: 'frontline_td:test.dom.save.sys',
              phase: 'orders',
              run(ctx) {
                if (ctx.tick === 2) {
                  ctx.setModifierDomain(writer, F1, [
                    {
                      stat: DamageStat.id,
                      op: 'rate_bp',
                      value: 10000,
                      source: 'frontline_td:tech.tier2',
                      tags: ['frontline_td:role.combat'],
                    },
                  ]);
                  ctx.setUnlockDomain(unlockWriter, F1, [
                    'frontline_td:unit.tier2',
                    'frontline_td:unit.tier3',
                  ]);
                }
              },
            });
            builder.probe('frontline_td:test.dom.save.dmg', (ctx) => {
              const id = ctx.query([Faction, InWorld])[0] as EntityId | undefined;
              return id === undefined ? -1 : ctx.stat(DamageStat, id, 95);
            });
            builder.probe('frontline_td:test.dom.save.epoch', (ctx) => ctx.modifierEpoch());
            builder.probe('frontline_td:test.dom.save.tags', (ctx) => {
              const id = ctx.query([Faction, InWorld])[0] as EntityId | undefined;
              return id === undefined ? -1 : ctx.tagsOf(id).length;
            });
          },
        },
      ];
    };

    const config = baseConfig({
      rngStreams: [],
      factions: [{ id: F1, unlocks: ['frontline_td:unit.tier1'] }, { id: F2 }],
    });
    const simA = createSimulation(config, buildModules());
    simA.step();
    const saved = simA.serialize();
    const simB = restoreSimulation(config, buildModules(), saved);

    expect(simB.hash()).toBe(simA.hash());
    expect(simB.probes()).toEqual(simA.probes());
    expect(simB.snapshot(F1).channels).toEqual(simA.snapshot(F1).channels);

    // Advance past tick 2 mutation and verify ongoing determinism
    simA.step();
    simB.step();
    simA.step();
    simB.step();
    expect(simB.hash()).toBe(simA.hash());
    expect(simB.probes()).toEqual(simA.probes());
    expect(readChannel(simB.snapshot(F1), FactionUnlocksChannel)).toEqual({
      epoch: 3,
      unlocks: ['frontline_td:unit.tier1', 'frontline_td:unit.tier2', 'frontline_td:unit.tier3'],
    });
  });
});
