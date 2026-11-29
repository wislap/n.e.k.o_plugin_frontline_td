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
  type FactionModifierEntry,
  type FactionModifiersSnapshot,
  type Snapshot,
} from '../../core/index';
import { StructuresChannel } from '../../features/construction/protocol';
import {
  SquadsChannel,
  SquadsCreate,
  SquadsGather,
  type SquadView,
} from '../../features/squads/protocol';
import { DenseUnitsChannel, type DenseUnits } from '../../features/units/protocol';
import { must } from '../../testing/index';
import { createDirectorController } from './director';
import { DirectorBreather, DirectorWaveCap } from './protocol';

const DB = loadContent();
const CRAWLER = must(DB.units.byId('frontline_td:crawler'), 'crawler');
const F1 = toFactionId(1);
const F2 = toFactionId(2);
const RNG = createRngState(1, 'test:director');

function makeSnapshot(opts: {
  tick: number;
  squads?: SquadView[];
  modifiers?: Readonly<Record<number, readonly FactionModifierEntry[]>>;
}): Snapshot {
  const dense: DenseUnits = {
    handles: new Float64Array([101, 102]),
    x: new Float32Array([30, 31]),
    y: new Float32Array([10, 10]),
    kind: new Uint16Array([CRAWLER.index, CRAWLER.index]),
    faction: new Uint16Array([2, 2]),
    moving: new Uint8Array([0, 0]),
    hpBp: new Uint16Array([10000, 10000]),
    energyBp: new Uint16Array([0xffff, 0xffff]),
  };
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
        handles: new Float64Array([]),
        kind: new Uint16Array([]),
        x: new Uint16Array([]),
        y: new Uint16Array([]),
        faction: new Uint16Array([]),
        state: new Uint8Array([]),
        progressBp: new Uint16Array([]),
        hpBp: new Uint16Array([]),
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
});
