// Assault director stat scaling tests: verifies DirectorWaveCap and
// DirectorBreather read from FactionModifiersChannel on the director's
// own faction, clamp safely, and persist breather timing across save/load.
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../content/index';
import {
  createRngState,
  FactionModifiersChannel,
  TICKS_PER_SECOND,
  toFactionId,
  toTick,
  validate,
  type AnySchema,
  type FactionModifierEntry,
  type FactionModifiersSnapshot,
  type Snapshot,
} from '../../core/index';
import { STATE_OPERATIONAL, StructuresChannel } from '../../features/construction/protocol';
import {
  SquadsAssign,
  SquadsChannel,
  SquadsCreate,
  SquadsGather,
  SquadsSetStrength,
  type SquadView,
} from '../../features/squads/protocol';
import { DenseUnitsChannel, type DenseUnits } from '../../features/units/protocol';
import { must } from '../../testing/index';
import { createDirectorController } from './director';
import { DirectorBreather, DirectorWaveCap } from './protocol';

const DB = loadContent();
const CRAWLER = must(DB.units.byId('frontline_td:crawler'), 'crawler');
const RAIDER = must(
  DB.units.list.find((u) => u.interceptor !== undefined),
  'raider unit',
);
const OUTPOST = must(DB.structures.byId('frontline_td:outpost'), 'outpost');
const HIVE = must(DB.structures.byId('frontline_td:hive'), 'hive');
const F1 = toFactionId(1);
const F2 = toFactionId(2);
const RNG = createRngState(1, 'test:director');

interface UnitStub {
  handle: number;
  x: number;
  y: number;
  kind: number;
}

interface StructureStub {
  handle: number;
  kind: number;
  x: number;
  y: number;
  faction: number;
  state: number;
}

function makeSnapshot(opts: {
  tick: number;
  squads?: SquadView[];
  modifiers?: Readonly<Record<number, readonly FactionModifierEntry[]>>;
  units?: readonly UnitStub[];
  structures?: readonly StructureStub[];
}): Snapshot {
  const unitList: readonly UnitStub[] = opts.units ?? [
    { handle: 101, x: 30, y: 10, kind: CRAWLER.index },
    { handle: 102, x: 31, y: 10, kind: CRAWLER.index },
  ];
  const dense: DenseUnits = {
    handles: new Float64Array(unitList.map((u) => u.handle)),
    x: new Float32Array(unitList.map((u) => u.x)),
    y: new Float32Array(unitList.map((u) => u.y)),
    kind: new Uint16Array(unitList.map((u) => u.kind)),
    faction: new Uint16Array(unitList.map(() => 2)),
    moving: new Uint8Array(unitList.map(() => 0)),
    hpBp: new Uint16Array(unitList.map(() => 10000)),
    energyBp: new Uint16Array(unitList.map(() => 0xffff)),
  };
  const stList = opts.structures ?? [];
  const modSnap: FactionModifiersSnapshot = {
    epoch: 1,
    byFaction: opts.modifiers ?? {},
  };
  return {
    tick: toTick(opts.tick),
    observer: F2,
    channels: {
      [DenseUnitsChannel.id]: dense,
      [StructuresChannel.id]: {
        handles: new Float64Array(stList.map((s) => s.handle)),
        kind: new Uint16Array(stList.map((s) => s.kind)),
        x: new Uint16Array(stList.map((s) => s.x)),
        y: new Uint16Array(stList.map((s) => s.y)),
        faction: new Uint16Array(stList.map((s) => s.faction)),
        state: new Uint8Array(stList.map((s) => s.state)),
        progressBp: new Uint16Array(stList.map(() => 10000)),
        hpBp: new Uint16Array(stList.map(() => 10000)),
      },
      [SquadsChannel.id]: { squads: opts.squads ?? [] },
      [FactionModifiersChannel.id]: modSnap,
    },
    events: [],
    layers: {},
    changedLayers: [],
  };
}

function stepDirector(
  director: ReturnType<typeof createDirectorController>,
  tick: number,
  opts: {
    squads?: SquadView[];
    modifiers?: Readonly<Record<number, readonly FactionModifierEntry[]>>;
    units?: readonly UnitStub[];
    structures?: readonly StructureStub[];
  } = {},
) {
  const issued: { type: string; payload: unknown }[] = [];
  director.decide({
    tick: toTick(tick),
    snapshot: makeSnapshot({ tick, ...opts }),
    rng: RNG,
    issue(type, payload) {
      issued.push({ type, payload });
    },
  });
  return issued;
}

function makeMod(
  stat: string,
  op: 'add' | 'rate_bp' | 'mult_bp',
  value: number,
  source = 'test:director',
): FactionModifierEntry {
  return { domain: 'test', stat, op, value, source, tags: [], visibility: 'all' };
}

function waveSquad(tag: string, orderKind: 'idle' | 'advance' = 'idle'): SquadView {
  return {
    id: 1,
    faction: 2,
    tag,
    members: [101],
    memberCount: 1,
    strength: 8,
    order: { kind: orderKind, x: 20, y: 10, radius: 4 },
    phase: 'hold',
    centroid: { x: 30, y: 10 },
  };
}

describe('assault director stats', () => {
  it('scales wave squad strength via DirectorWaveCap on the director faction only', () => {
    const director = createDirectorController({
      faction: F2,
      db: DB,
      rally: { x: 20, y: 10 },
      hostile: new Set([Number(F1)]),
    });
    const modifiers = {
      // Hostile faction 1 modifier must not leak to director faction 2.
      [Number(F1)]: [makeMod(DirectorWaveCap.id, 'add', 20, 'test:enemy')],
      // +50% on baseline cap 8 => 12.
      [Number(F2)]: [makeMod(DirectorWaveCap.id, 'rate_bp', 5000)],
    };
    // Tick 20: init -> creates hive_guard and enters gather.
    stepDirector(director, 20, { modifiers });
    // Tick 1800 (90s = FIRST_GATHER_TICK): creates wave:1 with scaled cap 12.
    const issued = stepDirector(director, 90 * TICKS_PER_SECOND, { modifiers });
    const create = issued.find((c) => c.type === SquadsCreate.type);
    expect(create).toBeDefined();
    expect((create?.payload as { tag: string; strength: number }).tag).toBe('wave:1');
    expect((create?.payload as { strength: number }).strength).toBe(12);
  });

  it('clamps DirectorWaveCap to min 1 on strong negative modifiers', () => {
    const director = createDirectorController({
      faction: F2,
      db: DB,
      rally: { x: 20, y: 10 },
      hostile: new Set([Number(F1)]),
    });
    const modifiers = {
      [Number(F2)]: [makeMod(DirectorWaveCap.id, 'add', -100)],
    };
    stepDirector(director, 20, { modifiers });
    const issued = stepDirector(director, 90 * TICKS_PER_SECOND, { modifiers });
    const create = issued.find((c) => c.type === SquadsCreate.type);
    expect((create?.payload as { strength: number }).strength).toBe(1);
  });

  it('scales breather duration hyperbolically via DirectorBreather and persists across save/load', () => {
    const director = createDirectorController({
      faction: F2,
      db: DB,
      rally: { x: 20, y: 10 },
      hostile: new Set([Number(F1)]),
    });
    // Baseline BREATHER_TICKS = 900. Hyperbolic(capBp: 20000, halfAtBp: 10000):
    // +10000 rate_bp => mulBp = 10000 + 20000*10000/20000 = 20000 => 1800 ticks.
    const modifiers = {
      [Number(F2)]: [makeMod(DirectorBreather.id, 'rate_bp', 10000)],
    };
    const firstGather = 90 * TICKS_PER_SECOND;
    stepDirector(director, 20, { modifiers });
    stepDirector(director, firstGather, { modifiers });
    const gatherIssued = stepDirector(director, firstGather + 20, {
      squads: [waveSquad('wave:1', 'idle')],
      modifiers,
    });
    expect(gatherIssued.some((c) => c.type === SquadsGather.type)).toBe(true);

    // Wave squad wiped at tick 2000 -> breather = 1800 ticks -> next gather at 3800.
    stepDirector(director, 2000, { squads: [], modifiers });

    // Save and restore into a fresh director instance mid-breather.
    const saved = director.save?.();
    expect(saved).toBeDefined();
    const restored = createDirectorController({
      faction: F2,
      db: DB,
      rally: { x: 20, y: 10 },
      hostile: new Set([Number(F1)]),
    });
    restored.load?.(saved as never);

    // At tick 3780 (still in breather): switches to gather only once >= 3800.
    const before = stepDirector(restored, 3780, { squads: [], modifiers });
    expect(before.some((c) => c.type === SquadsCreate.type)).toBe(false);

    // Tick 3800 transitions breather -> gather; tick 3820 creates wave:2.
    const atBoundary = stepDirector(restored, 3800, { squads: [], modifiers });
    expect(atBoundary.some((c) => c.type === SquadsCreate.type)).toBe(false);
    const wave2 = stepDirector(restored, 3820, { squads: [], modifiers });
    const create2 = wave2.find((c) => c.type === SquadsCreate.type);
    expect((create2?.payload as { tag: string }).tag).toBe('wave:2');
  });

  it('applies DirectorBreather on wave timeout and enforces min 20 ticks', () => {
    const director = createDirectorController({
      faction: F2,
      db: DB,
      rally: { x: 20, y: 10 },
      hostile: new Set([Number(F1)]),
    });
    // Extreme negative add clamps breather to min 20 ticks.
    const modifiers = {
      [Number(F2)]: [makeMod(DirectorBreather.id, 'add', -5000)],
    };
    const firstGather = 90 * TICKS_PER_SECOND;
    stepDirector(director, 20, { modifiers });
    stepDirector(director, firstGather, { modifiers });
    stepDirector(director, firstGather + 20, {
      squads: [waveSquad('wave:1', 'idle')],
      modifiers,
    });
    // Launch tick = firstGather + 1200 = 3000; wave timeout = 3000 + 3000 = 6000.
    stepDirector(director, 6000, {
      squads: [waveSquad('wave:1', 'advance')],
      modifiers,
    });
    // Breather is 20 ticks (6000 -> 6020); tick 6020 leaves breather -> gather; tick 6040 creates wave:2.
    stepDirector(director, 6020, { squads: [], modifiers });
    const wave2 = stepDirector(director, 6040, { squads: [], modifiers });
    const create2 = wave2.find((c) => c.type === SquadsCreate.type);
    expect((create2?.payload as { tag: string }).tag).toBe('wave:2');
  });

  it('slices wave, garrison, and init squads to schema max 64 and waveCap when pool > 64', () => {
    const director = createDirectorController({
      faction: F2,
      db: DB,
      rally: { x: 20, y: 10 },
      hostile: new Set([Number(F1)]),
    });
    const monsters: UnitStub[] = Array.from({ length: 80 }, (_, idx) => ({
      handle: 1000 + idx,
      x: 30,
      y: 10,
      kind: CRAWLER.index,
    }));
    const raiders: UnitStub[] = Array.from({ length: 70 }, (_, idx) => ({
      handle: 2000 + idx,
      x: 32,
      y: 10,
      kind: RAIDER.index,
    }));
    const initUnits = [...monsters, ...raiders];
    // Init with > 64 monsters and > 64 raiders: both SquadsCreate payloads stay <= 64 and schema-valid.
    const initIssued = stepDirector(director, 20, { units: initUnits });
    const guardCreate = initIssued.find(
      (c) => c.type === SquadsCreate.type && (c.payload as { tag?: string }).tag === 'hive_guard',
    );
    const raidCreate = initIssued.find(
      (c) => c.type === SquadsCreate.type && (c.payload as { tag?: string }).tag === 'raid',
    );
    expect(guardCreate).toBeDefined();
    expect(raidCreate).toBeDefined();
    const schema = SquadsCreate.payloadSchema as AnySchema;
    expect(validate(schema, guardCreate?.payload).ok).toBe(true);
    expect(validate(schema, raidCreate?.payload).ok).toBe(true);
    expect((guardCreate?.payload as { units: number[]; strength: number }).units.length).toBe(64);
    expect((guardCreate?.payload as { units: number[]; strength: number }).strength).toBe(64);
    expect((raidCreate?.payload as { units: number[]; strength: number }).units.length).toBe(64);
    expect((raidCreate?.payload as { units: number[]; strength: number }).strength).toBe(64);

    // At gather with 80 unassigned monsters and boosted DirectorWaveCap (+100 -> clamped to 64):
    // waveCap is 64 and waveUnits.length === 64 <= waveCap, valid under SquadsCreate schema.
    const boostedMods = {
      [Number(F2)]: [makeMod(DirectorWaveCap.id, 'add', 100)],
    };
    const waveIssued = stepDirector(director, 90 * TICKS_PER_SECOND, {
      units: monsters,
      modifiers: boostedMods,
    });
    const waveCreate = waveIssued.find(
      (c) => c.type === SquadsCreate.type && (c.payload as { tag?: string }).tag === 'wave:1',
    );
    expect(waveCreate).toBeDefined();
    expect(validate(schema, waveCreate?.payload).ok).toBe(true);
    const wavePayload = waveCreate?.payload as { units: number[]; strength: number };
    expect(wavePayload.strength).toBe(64);
    expect(wavePayload.units.length).toBe(64);
    expect(wavePayload.units.length).toBeLessThanOrEqual(wavePayload.strength);

    // Unboosted waveCap (8) also slices pool.slice(0, waveCap) cleanly when pool.length > waveCap.
    const cappedDirector = createDirectorController({
      faction: F2,
      db: DB,
      rally: { x: 20, y: 10 },
      hostile: new Set([Number(F1)]),
    });
    stepDirector(cappedDirector, 20, { units: monsters });
    const outposts: StructureStub[] = [
      { handle: 9001, kind: OUTPOST.index, x: 5, y: 5, faction: 2, state: STATE_OPERATIONAL },
      { handle: 9002, kind: OUTPOST.index, x: 15, y: 5, faction: 2, state: STATE_OPERATIONAL },
    ];
    const cappedIssued = stepDirector(cappedDirector, 90 * TICKS_PER_SECOND, {
      units: monsters,
      structures: outposts,
    });
    const garrisons = cappedIssued.filter(
      (c) =>
        c.type === SquadsCreate.type &&
        ((c.payload as { tag?: string }).tag ?? '').startsWith('garrison:'),
    );
    expect(garrisons).toHaveLength(2);
    const g0 = garrisons[0]?.payload as { units: number[]; strength: number };
    const g1 = garrisons[1]?.payload as { units: number[]; strength: number };
    expect(g0.units).toHaveLength(6);
    expect(g1.units).toHaveLength(6);
    expect(new Set([...g0.units, ...g1.units]).size).toBe(12);

    const cappedWave = cappedIssued.find(
      (c) => c.type === SquadsCreate.type && (c.payload as { tag?: string }).tag === 'wave:1',
    );
    expect(validate(schema, cappedWave?.payload).ok).toBe(true);
    const cappedPayload = cappedWave?.payload as { units: number[]; strength: number };
    expect(cappedPayload.strength).toBe(8);
    expect(cappedPayload.units).toHaveLength(8);
  });

  it('recreates missing raid and hive_guard squads after wipeout or rejected init', () => {
    const director = createDirectorController({
      faction: F2,
      db: DB,
      rally: { x: 20, y: 10 },
      hostile: new Set([Number(F1)]),
    });
    const hive: StructureStub = {
      handle: 8001,
      kind: HIVE.index,
      x: 30,
      y: 10,
      faction: 2,
      state: STATE_OPERATIONAL,
    };
    const initialUnits: UnitStub[] = [
      { handle: 101, x: 30, y: 10, kind: CRAWLER.index },
      { handle: 201, x: 31, y: 10, kind: RAIDER.index },
    ];
    // Tick 20: init creates hive_guard and raid.
    const initIssued = stepDirector(director, 20, { units: initialUnits, structures: [hive] });
    expect(
      initIssued.some(
        (c) => c.type === SquadsCreate.type && (c.payload as { tag?: string }).tag === 'hive_guard',
      ),
    ).toBe(true);
    expect(
      initIssued.some(
        (c) => c.type === SquadsCreate.type && (c.payload as { tag?: string }).tag === 'raid',
      ),
    ).toBe(true);

    // Tick 40: both squads wiped out (or init SquadsCreate rejected) -> squads: [] with new spawns.
    const replacements: UnitStub[] = [
      { handle: 102, x: 30, y: 10, kind: CRAWLER.index },
      { handle: 103, x: 30, y: 11, kind: CRAWLER.index },
      { handle: 202, x: 31, y: 10, kind: RAIDER.index },
      { handle: 203, x: 31, y: 11, kind: RAIDER.index },
    ];
    const recreated = stepDirector(director, 40, {
      units: replacements,
      squads: [],
      structures: [hive],
    });
    const guardCreate = recreated.find(
      (c) => c.type === SquadsCreate.type && (c.payload as { tag?: string }).tag === 'hive_guard',
    );
    const raidCreate = recreated.find(
      (c) => c.type === SquadsCreate.type && (c.payload as { tag?: string }).tag === 'raid',
    );
    expect(guardCreate).toBeDefined();
    expect(raidCreate).toBeDefined();
    expect((guardCreate?.payload as { units: number[]; strength: number }).units).toEqual([
      102, 103,
    ]);
    expect((raidCreate?.payload as { units: number[]; strength: number }).units).toEqual([
      202, 203,
    ]);
    expect((raidCreate?.payload as { strength: number }).strength).toBe(2);
  });

  it('clamps delayed wave launchTick to at least input.tick + MIN_GATHER_TICKS', () => {
    const director = createDirectorController({
      faction: F2,
      db: DB,
      rally: { x: 20, y: 10 },
      hostile: new Set([Number(F1)]),
    });
    // Tick 20: init -> enters gather with gatherStart = 1800, normal launchTick = 3000.
    stepDirector(director, 20);
    // Pool empty past gatherStart + window (tick 3500 > 3000): no wave created.
    expect(stepDirector(director, 3500, { units: [] })).toEqual([]);
    // Monsters arrive at tick 3600 -> creates wave:1.
    const created = stepDirector(director, 3600);
    expect(
      created.some(
        (c) => c.type === SquadsCreate.type && (c.payload as { tag?: string }).tag === 'wave:1',
      ),
    ).toBe(true);
    // Tick 3620: wave:1 is idle -> SquadsGather launchTick must be clamped >= 3620 + 200 = 3820
    // (never stale 3000 in the past).
    const gathered = stepDirector(director, 3620, { squads: [waveSquad('wave:1', 'idle')] });
    const gatherCmd = gathered.find((c) => c.type === SquadsGather.type);
    expect(gatherCmd).toBeDefined();
    const launchTick = (gatherCmd?.payload as { launchTick: number }).launchTick;
    expect(launchTick).toBeGreaterThanOrEqual(3620 + 10 * TICKS_PER_SECOND);
  });

  it('recovers stray raiders from hive_guard, garrison, and wave squads into raid (create & assign)', () => {
    const director = createDirectorController({
      faction: F2,
      db: DB,
      rally: { x: 20, y: 10 },
      hostile: new Set([Number(F1)]),
    });
    const hive: StructureStub = {
      handle: 8001,
      kind: HIVE.index,
      x: 30,
      y: 10,
      faction: 2,
      state: STATE_OPERATIONAL,
    };
    const outpost: StructureStub = {
      handle: 8002,
      kind: OUTPOST.index,
      x: 10,
      y: 10,
      faction: 2,
      state: STATE_OPERATIONAL,
    };
    // Tick 20: init with crawlers only so phase transitions to gather and no raid squad exists yet.
    stepDirector(director, 20, {
      units: [
        { handle: 101, x: 30, y: 10, kind: CRAWLER.index },
        { handle: 102, x: 10, y: 10, kind: CRAWLER.index },
      ],
      structures: [hive, outpost],
    });

    // Case 1: raid squad missing; stray raiders were pulled by generic reinforcement into
    // hive_guard (201) and garrison:10,10 (202), plus a wave squad (203).
    const allUnits: UnitStub[] = [
      { handle: 101, x: 30, y: 10, kind: CRAWLER.index },
      { handle: 102, x: 10, y: 10, kind: CRAWLER.index },
      { handle: 201, x: 30, y: 11, kind: RAIDER.index },
      { handle: 202, x: 11, y: 10, kind: RAIDER.index },
      { handle: 203, x: 20, y: 10, kind: RAIDER.index },
    ];
    const mkSquad = (id: number, tag: string, members: number[]): SquadView => ({
      id,
      faction: 2,
      tag,
      members,
      memberCount: members.length,
      strength: 6,
      order: { kind: 'guard', x: 20, y: 10, radius: 6 },
      phase: 'hold',
      centroid: { x: 20, y: 10 },
    });
    const createIssued = stepDirector(director, 40, {
      units: allUnits,
      squads: [
        mkSquad(1, 'hive_guard', [101, 201]),
        mkSquad(2, 'garrison:10,10', [102, 202]),
        mkSquad(3, 'wave:1', [203]),
      ],
      structures: [hive, outpost],
    });
    const raidCreate = createIssued.find(
      (c) => c.type === SquadsCreate.type && (c.payload as { tag?: string }).tag === 'raid',
    );
    expect(raidCreate).toBeDefined();
    expect((raidCreate?.payload as { units: number[] }).units).toEqual([201, 202, 203]);

    // Case 2: raid squad already exists (id 4 with handle 201); new stray raiders end up in
    // hive_guard (204) and garrison:10,10 (205) -> both are reassigned into raid and strength bumped.
    const assignUnits: UnitStub[] = [
      ...allUnits.slice(0, 3),
      { handle: 204, x: 30, y: 12, kind: RAIDER.index },
      { handle: 205, x: 11, y: 11, kind: RAIDER.index },
    ];
    const assignIssued = stepDirector(director, 60, {
      units: assignUnits,
      squads: [
        mkSquad(1, 'hive_guard', [101, 204]),
        mkSquad(2, 'garrison:10,10', [102, 205]),
        mkSquad(4, 'raid', [201]),
      ],
      structures: [hive, outpost],
    });
    const raidAssign = assignIssued.find(
      (c) => c.type === SquadsAssign.type && (c.payload as { squad?: number }).squad === 4,
    );
    expect(raidAssign).toBeDefined();
    expect((raidAssign?.payload as { units: number[] }).units).toEqual([204, 205]);
    const raidStrength = assignIssued.find(
      (c) => c.type === SquadsSetStrength.type && (c.payload as { squad?: number }).squad === 4,
    );
    expect((raidStrength?.payload as { strength: number }).strength).toBe(3);
  });
});
