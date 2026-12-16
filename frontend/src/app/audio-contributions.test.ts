// Assembled audio contributions test (ADR 0062, ADR 0085): verifies all
// feature and mode AudioContributionDefs map ContentDb audio profiles, events,
// and snapshot channels while respecting Fog-of-War visibility and rising edges.
import { describe, expect, it, vi } from 'vitest';
import { createAudioTickContext } from '../client/audio-contributions';
import { loadContent } from '../content/index';
import {
  MILLI,
  toFactionId,
  toTick,
  type EntityHandle,
  type Snapshot,
  type SnapshotEventEntry,
} from '../core/index';
import {
  CaptureCompleted,
  CapturePointsChannel,
  type CaptureCompletedPayload,
  type CapturePoints,
} from '../features/capture/protocol';
import {
  CombatDied,
  CombatImpacted,
  CombatShot,
  DELIVERY_BALLISTIC,
  DELIVERY_INSTANT,
  DOMAIN_AIR,
  DOMAIN_GROUND,
  DamageIntent,
  STATUS_SLOW,
  type DiedPayload,
  type ImpactPayload,
  type ShotPayload,
} from '../features/combat/protocol';
import { Health, Targetable, Weapon, createCombatModule } from '../features/combat/sim/index';
import {
  ConstructionCompleted,
  ROAD_SEGMENT_TAGS,
  RoadSegmentCompleted,
  STATE_BLUEPRINT,
  STATE_DEMOLISHING,
  STATE_OPERATIONAL,
  STATE_RUIN,
  STATE_SITE,
  STATE_WAITING,
  StructuresChannel,
  type ConstructionStructures,
} from '../features/construction/protocol';
import {
  LogisticsNetworkChannel,
  UNMET_NO_STOCK,
  type LogisticsNetwork,
} from '../features/logistics/protocol';
import { PowerOffline, createLogisticsModule } from '../features/logistics/sim/index';
import { Mover, Position } from '../features/movement/sim/index';
import { SquadsLaunched } from '../features/squads/protocol';
import { createTerrainModule } from '../features/terrain/sim/index';
import { DenseUnitsChannel, UnitsSpawned, type DenseUnits } from '../features/units/protocol';
import {
  Faction,
  InWorld,
  SubjectTags,
  UnderConstruction,
  createSimulation,
  type SimModule,
} from '../kernel/index';
import { AssaultEliminated, AssaultEnded } from '../modes/assault/protocol';
import { assembleAudioContributions } from './audio-contributions';

const db = loadContent();

function makeStructuresChannel(
  rows: readonly {
    readonly handle: number;
    readonly kind: number;
    readonly x?: number;
    readonly y?: number;
    readonly faction?: number;
    readonly state?: number;
    readonly hpBp?: number;
  }[],
): ConstructionStructures {
  const n = rows.length;
  return {
    handles: new Float64Array(rows.map((r) => r.handle)),
    kind: new Uint16Array(rows.map((r) => r.kind)),
    x: new Uint16Array(rows.map((r) => r.x ?? 0)),
    y: new Uint16Array(rows.map((r) => r.y ?? 0)),
    faction: new Uint16Array(rows.map((r) => r.faction ?? 1)),
    state: new Uint8Array(rows.map((r) => r.state ?? STATE_OPERATIONAL)),
    progressBp: new Uint16Array(n).fill(10000),
    hpBp: new Uint16Array(rows.map((r) => r.hpBp ?? 10000)),
    paidCostBp: new Uint32Array(n).fill(10000),
    waitingReason: new Uint8Array(n),
    flags: new Uint8Array(n),
  };
}

function makeDenseUnitsChannel(
  rows: readonly { readonly handle: number; readonly kind: number }[],
): DenseUnits {
  const n = rows.length;
  return {
    handles: new Float64Array(rows.map((r) => r.handle)),
    x: new Float32Array(n),
    y: new Float32Array(n),
    kind: new Uint16Array(rows.map((r) => r.kind)),
    faction: new Uint16Array(n).fill(1),
    moving: new Uint8Array(n),
    hpBp: new Uint16Array(n).fill(10000),
    energyBp: new Uint16Array(n).fill(10000),
  };
}

function makeLogisticsNetwork(overrides: Partial<LogisticsNetwork> = {}): LogisticsNetwork {
  return {
    stock: [0, 0, 0, 0],
    prodRate: [0, 0, 0, 0],
    consRate: [0, 0, 0, 0],
    netRate: [0, 0, 0, 0],
    nodes: { handles: new Float64Array(), x: new Float32Array(), y: new Float32Array() },
    links: {
      a: new Uint16Array(),
      b: new Uint16Array(),
      outBp: new Uint16Array(),
      inBp: new Uint16Array(),
      outSat: new Uint8Array(),
      inSat: new Uint8Array(),
      pathOffsets: new Uint32Array(),
      pathCells: new Uint32Array(),
      m: new Uint32Array(),
      quotaOut: new Int32Array(),
      quotaIn: new Int32Array(),
      volOut: new Int32Array(),
      volIn: new Int32Array(),
      intercept: new Uint16Array(),
    },
    unmet: [0, 0, 0, 0, 0, 0],
    unmetExport: [0, 0, 0, 0, 0, 0],
    priorities: ['lifeline', 'construction', 'production', 'reserve', 'surplus'],
    powerOfflineCount: 0,
    ...overrides,
  };
}

function runTick(
  contributions: ReturnType<typeof assembleAudioContributions>,
  {
    tick = 30,
    channels = {},
    events = [],
    visibleFn = () => true,
  }: {
    readonly tick?: number;
    readonly channels?: Snapshot['channels'];
    readonly events?: readonly SnapshotEventEntry[];
    readonly visibleFn?: (x: number, y: number) => boolean;
  },
) {
  const playWorldSfx = vi.fn(() => true);
  const playGlobalSfx = vi.fn(() => true);
  const setWorldLoop = vi.fn();
  const snapshot: Snapshot = {
    tick: toTick(tick),
    observer: toFactionId(1),
    channels,
    events: [...events],
    layers: {},
    changedLayers: [],
  };
  const ctx = createAudioTickContext({
    snapshot,
    events,
    observer: toFactionId(1),
    listenerX: 10,
    listenerY: 10,
    isHostile: (a, b) => b !== 0 && a !== b,
    isPointVisible: visibleFn,
    director: { playWorldSfx, playGlobalSfx, setWorldLoop },
  });
  for (const contribution of contributions) {
    contribution.onTick(ctx);
  }
  return { playWorldSfx, playGlobalSfx, setWorldLoop };
}

describe('assembleAudioContributions', () => {
  it('orders all 7 feature/mode audio contributions deterministically', () => {
    const contributions = assembleAudioContributions(db);
    expect(contributions.map((c) => c.id)).toEqual([
      'frontline_td:combat.audio',
      'frontline_td:construction.audio',
      'frontline_td:units.audio',
      'frontline_td:capture.audio',
      'frontline_td:squads.audio',
      'frontline_td:logistics.audio',
      'frontline_td:assault.audio',
    ]);
  });

  it('routes combat shots (including monster fire profiles, same-tick shooter death, and fogged incoming instant impact), impacts, and deaths', () => {
    const mortar = db.structures.byId('frontline_td:mortar_battery');
    const cryo = db.structures.byId('frontline_td:cryo_tower');
    const drone = db.units.byId('frontline_td:interceptor_drone');
    const crawler = db.units.byId('frontline_td:crawler');
    const raider = db.units.byId('frontline_td:raider');
    const beetle = db.units.byId('frontline_td:beetle');
    const vanguard = db.units.byId('frontline_td:vanguard_mech');
    if (
      mortar === undefined ||
      cryo === undefined ||
      drone === undefined ||
      crawler === undefined ||
      raider === undefined ||
      beetle === undefined ||
      vanguard === undefined
    ) {
      throw new Error('required content missing');
    }
    expect(crawler.weapon?.audio.fire).toBe('bio');
    expect(raider.weapon?.audio.fire).toBe('bio');
    expect(beetle.weapon?.audio.fire).toBe('heavy');

    const contributions = assembleAudioContributions(db);

    // Seed vanguard_mech (handle 299) on tick 29 so we can verify same-tick death on tick 30.
    runTick(contributions, {
      tick: 29,
      channels: {
        [DenseUnitsChannel.id]: makeDenseUnitsChannel([{ handle: 299, kind: vanguard.index }]),
      },
    });

    const shots: readonly ShotPayload[] = [
      { from: 101, to: 1, x0: 4, y0: 4, x1: 9, y1: 9, delivery: DELIVERY_BALLISTIC },
      {
        from: 102,
        to: 1,
        x0: 6,
        y0: 6,
        x1: 9,
        y1: 9,
        delivery: DELIVERY_INSTANT,
        statusKind: STATUS_SLOW,
      },
      { from: 201, to: 1, x0: 8, y0: 8, x1: 9, y1: 9, delivery: DELIVERY_INSTANT },
      { from: 202, to: 1, x0: 10, y0: 10, x1: 9, y1: 9 },
      { from: 203, to: 1, x0: 12, y0: 10, x1: 9, y1: 9 },
      // Handle 299 died and despawned on tick 30 (absent from tick-30 DenseUnitsChannel).
      { from: 299, to: 1, x0: 14, y0: 10, x1: 9, y1: 9 },
      // Fogged instant shooter (30, 30) hitting visible friendly target (9, 9):
      // fire origin stays silent while target hears 'impact.kinetic' at (9, 9).
      { from: 999, to: 1, x0: 30, y0: 30, x1: 9, y1: 9 },
      // Fogged shooter hitting fogged target stays completely silent.
      { from: 999, to: 2, x0: 30, y0: 30, x1: 35, y1: 35 },
    ];
    const impacts: readonly ImpactPayload[] = [
      { x: 12, y: 12, delivery: DELIVERY_BALLISTIC, aoeRadius: 2.5 },
      { x: 40, y: 40, delivery: DELIVERY_INSTANT },
    ];
    const deaths: readonly DiedPayload[] = [
      {
        handle: 1,
        faction: 2,
        x: 11,
        y: 11,
        domain: DOMAIN_AIR,
        maxHp: 50 * MILLI,
        isStructure: false,
      },
      {
        handle: 2,
        faction: 1,
        x: 45,
        y: 45,
        domain: DOMAIN_GROUND,
        maxHp: 200 * MILLI,
        isStructure: true,
      },
    ];

    const res = runTick(contributions, {
      tick: 30,
      channels: {
        [StructuresChannel.id]: makeStructuresChannel([
          { handle: 101, kind: mortar.index },
          { handle: 102, kind: cryo.index },
        ]),
        [DenseUnitsChannel.id]: makeDenseUnitsChannel([
          { handle: 201, kind: drone.index },
          { handle: 202, kind: crawler.index },
          { handle: 203, kind: beetle.index },
        ]),
      },
      events: [
        ...shots.map((payload) => ({ type: CombatShot.type, payload })),
        ...impacts.map((payload) => ({ type: CombatImpacted.type, payload })),
        ...deaths.map((payload) => ({ type: CombatDied.type, payload })),
      ],
      visibleFn: (x, y) => x < 20 && y < 20,
    });

    expect(res.playWorldSfx.mock.calls).toEqual([
      ['weapon.mortar.fire', 4, 4],
      ['weapon.cryo.fire', 6, 6],
      ['weapon.drone.fire', 8, 8],
      ['weapon.bio.fire', 10, 10],
      ['weapon.heavy.fire', 12, 10],
      ['weapon.heavy.fire', 14, 10],
      ['impact.kinetic', 9, 9],
      ['impact.explosive', 12, 12],
      ['entity.heavy_destroy', 11, 11],
      ['entity.structure_collapse', 45, 45],
    ]);
  });

  it('routes construction, footprint-centre capture FoW, squads, powerOfflineCount rising edge, and assault victory/defeat/draw', () => {
    const outpost = db.structures.byId('frontline_td:outpost');
    if (outpost === undefined) {
      throw new Error('outpost structure missing');
    }
    expect(outpost.footprint).toEqual({ w: 3, h: 3 });

    const unmet = [0, 0, 0, 0, 0, 0];
    unmet[UNMET_NO_STOCK] = 4;
    const contributions = assembleAudioContributions(db);

    // Non-energy UNMET_NO_STOCK with empty warehouse energy but 0 powerOfflineCount
    // must NOT trigger a false blackout alarm; warmup ticks <= cycleTicks also stay silent.
    const warmup = runTick(contributions, {
      tick: db.logistics.cycleTicks,
      channels: {
        [LogisticsNetworkChannel.id]: makeLogisticsNetwork({
          unmet,
          powerOfflineCount: 2,
        }),
      },
    });
    expect(warmup.playGlobalSfx).not.toHaveBeenCalled();

    const nonEnergyShortage = runTick(contributions, {
      tick: db.logistics.cycleTicks + 1,
      channels: {
        [LogisticsNetworkChannel.id]: makeLogisticsNetwork({
          unmet,
          powerOfflineCount: 0,
        }),
      },
    });
    expect(nonEnergyShortage.playGlobalSfx).not.toHaveBeenCalled();

    const capturePoints: CapturePoints = {
      handles: new Float64Array([1, 2]),
      x: new Float32Array([35, 12]),
      y: new Float32Array([35, 14]),
      radius: new Float32Array([3, 3]),
      owner: new Uint16Array([0, 0]),
      progressBp: new Uint16Array([5000, 5000]),
      leader: new Uint16Array([0, 0]),
      contested: new Uint8Array([1, 1]),
    };

    // Visible region: [10, 20) x [10, 20).
    // - Own capture at top-left (42, 42) -> centre (43.5, 43.5) plays via ownFaction bypass.
    // - Hostile capture at top-left (19, 19): top-left (19, 19) IS visible, but 3x3 centre
    //   (20.5, 20.5) is fogged (>= 20) -> MUST be blocked (no corner FoW leak).
    // - Hostile capture at top-left (9, 9): top-left (9, 9) is fogged (< 10), but 3x3 centre
    //   (10.5, 10.5) IS visible -> MUST play at (10.5, 10.5).
    const captureEvents: readonly CaptureCompletedPayload[] = [
      { ruin: 9, faction: 1, kind: outpost.index, x: 42, y: 42 },
      { ruin: 10, faction: 2, kind: outpost.index, x: 19, y: 19 },
      { ruin: 11, faction: 2, kind: outpost.index, x: 9, y: 9 },
    ];

    const tick30 = runTick(contributions, {
      tick: 30,
      channels: {
        [CapturePointsChannel.id]: capturePoints,
        [LogisticsNetworkChannel.id]: makeLogisticsNetwork({ powerOfflineCount: 2 }),
      },
      events: [
        {
          type: ConstructionCompleted.type,
          payload: { handle: 5, kind: 0, issuer: 1, x: 40, y: 40 },
        },
        {
          type: RoadSegmentCompleted.type,
          payload: { issuer: 1, level: 1, cells: 3 },
        },
        ...captureEvents.map((payload) => ({ type: CaptureCompleted.type, payload })),
        {
          type: SquadsLaunched.type,
          payload: { faction: 2 },
        },
        {
          type: SquadsLaunched.type,
          payload: { faction: 1 },
        },
        {
          type: AssaultEnded.type,
          payload: { winner: 1, tick: 30 },
        },
      ],
      visibleFn: (x, y) => x >= 10 && x < 20 && y >= 10 && y < 20,
    });

    expect(tick30.playWorldSfx.mock.calls).toEqual([
      ['structure.complete', 40, 40],
      ['capture.complete', 43.5, 43.5],
      ['capture.complete', 10.5, 10.5],
    ]);
    expect(tick30.playGlobalSfx.mock.calls).toEqual([
      ['road.complete'],
      ['alert.wave_launch'],
      ['alert.squad_sortie'],
      ['alert.power_out'],
      ['match.victory'],
    ]);
    // Contested loop tracks only visible capture point (12, 14), ignoring fogged (35, 35).
    expect(tick30.setWorldLoop).toHaveBeenCalledWith('loop.capture_contested', 1, 12, 14);

    // Repeating blackout tick does not re-trigger power_out; winner: 2 emits match.defeat.
    const tick31 = runTick(contributions, {
      tick: 31,
      channels: {
        [LogisticsNetworkChannel.id]: makeLogisticsNetwork({ powerOfflineCount: 1 }),
      },
      events: [{ type: AssaultEnded.type, payload: { winner: 2, tick: 31 } }],
    });
    expect(tick31.playGlobalSfx.mock.calls).toEqual([['match.defeat']]);
    expect(tick31.setWorldLoop).toHaveBeenCalledWith('loop.capture_contested', 0, 0, 0);

    // Draw outcome (winner: -1) emits match.draw; power recovery clears blackout state.
    const tick32 = runTick(contributions, {
      tick: 32,
      channels: {
        [LogisticsNetworkChannel.id]: makeLogisticsNetwork({ powerOfflineCount: 0 }),
      },
      events: [{ type: AssaultEnded.type, payload: { winner: -1, tick: 32 } }],
    });
    expect(tick32.playGlobalSfx.mock.calls).toEqual([['match.draw']]);

    // Rising edge triggers alert.power_out again, and reset() also clears sticky state.
    const tick33 = runTick(contributions, {
      tick: 33,
      channels: {
        [LogisticsNetworkChannel.id]: makeLogisticsNetwork({ powerOfflineCount: 3 }),
      },
    });
    expect(tick33.playGlobalSfx.mock.calls).toEqual([['alert.power_out']]);

    for (const c of contributions) c.reset?.();
    const tick34 = runTick(contributions, {
      tick: 34,
      channels: {
        [LogisticsNetworkChannel.id]: makeLogisticsNetwork({ powerOfflineCount: 1 }),
      },
    });
    expect(tick34.playGlobalSfx.mock.calls).toEqual([['alert.power_out']]);
  });

  it('routes own-faction unit fabrication rollouts spatially with global fallback and blocks match-start, unattributed, and hostile spawns', () => {
    const outpost = db.structures.byId('frontline_td:outpost');
    if (outpost === undefined) {
      throw new Error('outpost structure missing');
    }
    expect(outpost.footprint).toEqual({ w: 3, h: 3 });

    const contributions = assembleAudioContributions(db);
    const structures = makeStructuresChannel([
      { handle: 501, kind: outpost.index, x: 40, y: 44, faction: 1 },
      { handle: 502, kind: outpost.index, x: 10, y: 10, faction: 2 },
    ]);

    // Match-start spawns (tick === 0) stay completely silent even when attributed to an own structure.
    const tick0 = runTick(contributions, {
      tick: 0,
      channels: { [StructuresChannel.id]: structures },
      events: [
        {
          type: UnitsSpawned.type,
          payload: { handle: 1, faction: 1, kind: 'frontline_td:vanguard_mech', source: 501 },
        },
      ],
    });
    expect(tick0.playWorldSfx).not.toHaveBeenCalled();
    expect(tick0.playGlobalSfx).not.toHaveBeenCalled();

    // Runtime tick > 0:
    // - source === 0 (unattributed spawn) -> ignored
    // - faction !== observer (hostile spawn, even from visible structure 502) -> ignored (no FoW leak)
    // - own spawn from structure 501 at fogged (40, 44) -> spatial footprint centre (41.5, 45.5) via ownFaction
    // - own spawn from destroyed/absent structure 999 -> global fallback 'unit.produced'
    const tick15 = runTick(contributions, {
      tick: 15,
      channels: { [StructuresChannel.id]: structures },
      events: [
        {
          type: UnitsSpawned.type,
          payload: { handle: 2, faction: 1, kind: 'frontline_td:vanguard_mech', source: 0 },
        },
        {
          type: UnitsSpawned.type,
          payload: { handle: 3, faction: 2, kind: 'frontline_td:crawler', source: 502 },
        },
        {
          type: UnitsSpawned.type,
          payload: { handle: 4, faction: 1, kind: 'frontline_td:vanguard_mech', source: 501 },
        },
        {
          type: UnitsSpawned.type,
          payload: { handle: 5, faction: 1, kind: 'frontline_td:interceptor_drone', source: 999 },
        },
      ],
      visibleFn: (x, y) => x < 20 && y < 20,
    });

    expect(tick15.playWorldSfx.mock.calls).toEqual([['unit.produced', 41.5, 45.5]]);
    expect(tick15.playGlobalSfx.mock.calls).toEqual([['unit.produced']]);
  });

  it('emits alert.under_attack once per tick on own operational structure hpBp drops while ignoring non-operational states, hostile drops, and reset()', () => {
    const turret = db.structures.byId('frontline_td:turret');
    if (turret === undefined) {
      throw new Error('turret structure missing');
    }
    const contributions = assembleAudioContributions(db);

    // Tick 10: baseline observation of own operational structures (including pre-damaged 8500),
    // non-operational own rows, and a hostile operational row -> no alert.
    const tick10 = runTick(contributions, {
      tick: 10,
      channels: {
        [StructuresChannel.id]: makeStructuresChannel([
          { handle: 10, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 10000 },
          { handle: 11, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 8500 },
          { handle: 12, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 10000 },
          { handle: 13, kind: turret.index, faction: 1, state: STATE_SITE, hpBp: 9000 },
          { handle: 14, kind: turret.index, faction: 1, state: STATE_BLUEPRINT, hpBp: 10000 },
          { handle: 15, kind: turret.index, faction: 1, state: STATE_WAITING, hpBp: 10000 },
          { handle: 16, kind: turret.index, faction: 1, state: STATE_RUIN, hpBp: 10000 },
          { handle: 20, kind: turret.index, faction: 2, state: STATE_OPERATIONAL, hpBp: 10000 },
        ]),
      },
    });
    expect(tick10.playGlobalSfx).not.toHaveBeenCalled();

    // Tick 11: self-demolishing handle 10 (STATE_OPERATIONAL -> STATE_DEMOLISHING with hpBp drop),
    // non-operational hpBp drops, and hostile operational hpBp drop must NOT trigger false alarms.
    const tick11 = runTick(contributions, {
      tick: 11,
      channels: {
        [StructuresChannel.id]: makeStructuresChannel([
          { handle: 10, kind: turret.index, faction: 1, state: STATE_DEMOLISHING, hpBp: 5000 },
          { handle: 11, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 8500 },
          { handle: 12, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 10000 },
          { handle: 13, kind: turret.index, faction: 1, state: STATE_SITE, hpBp: 4000 },
          { handle: 14, kind: turret.index, faction: 1, state: STATE_BLUEPRINT, hpBp: 4000 },
          { handle: 15, kind: turret.index, faction: 1, state: STATE_WAITING, hpBp: 4000 },
          { handle: 16, kind: turret.index, faction: 1, state: STATE_RUIN, hpBp: 4000 },
          { handle: 20, kind: turret.index, faction: 2, state: STATE_OPERATIONAL, hpBp: 3000 },
        ]),
      },
    });
    expect(tick11.playGlobalSfx).not.toHaveBeenCalled();

    // Tick 12: handles 11 and 12 BOTH lose hpBp while operational -> emits 'alert.under_attack' ONCE;
    // recycled handle 10 re-entering STATE_OPERATIONAL at 7000 (< pre-demolition 10000) was pruned cleanly.
    const tick12 = runTick(contributions, {
      tick: 12,
      channels: {
        [StructuresChannel.id]: makeStructuresChannel([
          { handle: 10, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 7000 },
          { handle: 11, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 8000 },
          { handle: 12, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 9200 },
        ]),
      },
    });
    expect(tick12.playGlobalSfx.mock.calls).toEqual([['alert.under_attack']]);

    // Tick 13: steady/healed hpBp -> silent.
    const tick13 = runTick(contributions, {
      tick: 13,
      channels: {
        [StructuresChannel.id]: makeStructuresChannel([
          { handle: 10, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 7000 },
          { handle: 11, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 8500 },
          { handle: 12, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 9200 },
        ]),
      },
    });
    expect(tick13.playGlobalSfx).not.toHaveBeenCalled();

    // reset() clears prevHpByHandle so lower initial hpBp in a new match does not false-alarm,
    // while a subsequent drop from that new baseline alerts normally.
    for (const c of contributions) c.reset?.();
    const afterResetBaseline = runTick(contributions, {
      tick: 1,
      channels: {
        [StructuresChannel.id]: makeStructuresChannel([
          { handle: 10, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 4000 },
        ]),
      },
    });
    expect(afterResetBaseline.playGlobalSfx).not.toHaveBeenCalled();

    const afterResetDrop = runTick(contributions, {
      tick: 2,
      channels: {
        [StructuresChannel.id]: makeStructuresChannel([
          { handle: 10, kind: turret.index, faction: 1, state: STATE_OPERATIONAL, hpBp: 3500 },
        ]),
      },
    });
    expect(afterResetDrop.playGlobalSfx.mock.calls).toEqual([['alert.under_attack']]);
  });

  it('emits alert.core_eliminated on standalone AssaultEliminated and suppresses it when AssaultEnded fires on the same tick', () => {
    const contributions = assembleAudioContributions(db);

    const standalone = runTick(contributions, {
      tick: 40,
      events: [{ type: AssaultEliminated.type, payload: { faction: 2 } }],
    });
    expect(standalone.playGlobalSfx.mock.calls).toEqual([['alert.core_eliminated']]);

    // Even when AssaultEliminated precedes AssaultEnded in ctx.events, only the match outcome fanfare plays.
    const simultaneousVictory = runTick(contributions, {
      tick: 41,
      events: [
        { type: AssaultEliminated.type, payload: { faction: 2 } },
        { type: AssaultEnded.type, payload: { winner: 1, tick: 41 } },
      ],
    });
    expect(simultaneousVictory.playGlobalSfx.mock.calls).toEqual([['match.victory']]);

    const simultaneousDefeat = runTick(contributions, {
      tick: 42,
      events: [
        { type: AssaultEliminated.type, payload: { faction: 1 } },
        { type: AssaultEnded.type, payload: { winner: 2, tick: 42 } },
      ],
    });
    expect(simultaneousDefeat.playGlobalSfx.mock.calls).toEqual([['match.defeat']]);
  });

  it('verifies sim-side powerOfflineCount, 0-AoE ballistic hit-only CombatImpacted, and RoadSegment non-structure death', () => {
    const map = db.maps.list[0];
    const turret = db.structures.byId('frontline_td:turret');
    if (map === undefined || turret === undefined) {
      throw new Error('required map or turret missing');
    }
    const f1 = toFactionId(1);
    const f2 = toFactionId(2);
    const terrain = createTerrainModule(map.grid, db.surfaces.list, db.movementClasses.list);
    const logistics = createLogisticsModule(db, terrain.api);
    const combat = createCombatModule();

    let roadSegHandle: EntityHandle | null = null;
    let turretHandle: EntityHandle | null = null;
    let dodgerHandle: EntityHandle | null = null;

    const harness: SimModule = {
      id: 'frontline_td:test.audio_sim_harness',
      install(builder) {
        const posW = builder.claimWriter(Position);
        builder.ownComponent(Mover);
        const ucW = builder.claimWriter(UnderConstruction);
        builder.onStart((ctx) => {
          // F1 operational offline entity -> counted for F1.
          ctx.spawn([[Faction, { id: f1 }], [InWorld], [PowerOffline]]);
          // F1 under-construction/demolishing offline entity -> excluded by OPERATIONAL_EXCLUDE.
          const siteH = ctx.spawn([[Faction, { id: f1 }], [InWorld], [PowerOffline]]);
          ctx.addComponent(ucW, siteH);
          // F2 operational offline entity -> must not leak into F1's powerOfflineCount.
          ctx.spawn([[Faction, { id: f2 }], [InWorld], [PowerOffline]]);

          // Zero-AoE ballistic shooter (F1) firing at F2 dodger at (6, 4) -> flightTicks = 2.
          ctx.spawn([
            [Faction, { id: f1 }],
            [InWorld],
            [Position, { x: 2, y: 4 }],
            [
              Weapon,
              {
                range: 10,
                minRange: 0,
                damage: 50 * MILLI,
                cooldown: 20,
                readyAt: 0,
                delivery: DELIVERY_BALLISTIC,
                projSpeed: 2,
                aoeRadius: 0,
                targetDomains: 1,
                armorPierceBp: 0,
                statusKind: 0,
                statusValueBp: 0,
                statusTicks: 0,
                energyDrainMilli: 0,
                costCargo: 0xffff,
                costAmount: 0,
                target: 0,
              },
            ],
          ]);
          dodgerHandle = ctx.spawn([
            [Faction, { id: f2 }],
            [InWorld],
            [Mover],
            [Position, { x: 6, y: 4 }],
            [Health, { hp: 200 * MILLI, max: 200 * MILLI, baseMax: 200 * MILLI }],
            [Targetable, { radius: 0.3, domain: DOMAIN_GROUND, armor: 0 }],
          ]);

          // RoadSegment (1x1, ROAD_SEGMENT_TAGS, no Mover) vs 1x1 turret Structure (no Mover).
          roadSegHandle = ctx.spawn([
            [Faction, { id: f1 }],
            [InWorld],
            [Position, { x: 3, y: 3 }],
            [SubjectTags, { id: ctx.internTags(ROAD_SEGMENT_TAGS) }],
            [Health, { hp: 10 * MILLI, max: 100 * MILLI, baseMax: 100 * MILLI }],
            [Targetable, { radius: 0.5, domain: DOMAIN_GROUND, armor: 0 }],
          ]);
          turretHandle = ctx.spawn([
            [Faction, { id: f1 }],
            [InWorld],
            [Position, { x: 5, y: 5 }],
            [SubjectTags, { id: ctx.internTags(turret.tags) }],
            [Health, { hp: 10 * MILLI, max: 150 * MILLI, baseMax: 150 * MILLI }],
            [Targetable, { radius: 0.5, domain: DOMAIN_GROUND, armor: 0 }],
          ]);
        });

        builder.system({
          id: 'frontline_td:test.audio_sim_driver',
          phase: 'orders',
          emits: [DamageIntent],
          run(ctx) {
            if (ctx.tick === 1 && dodgerHandle !== null) {
              const id = ctx.resolve(dodgerHandle);
              if (id !== null) {
                // Move target away from (6, 4) before the tick-2 0-AoE ballistic impact lands.
                ctx.write(posW).x[id] = 12;
              }
            }
            if (ctx.tick === 2 && roadSegHandle !== null && turretHandle !== null) {
              ctx.emit(DamageIntent, { target: Number(roadSegHandle), amount: 50 * MILLI });
              ctx.emit(DamageIntent, { target: Number(turretHandle), amount: 50 * MILLI });
            }
          },
        });
      },
    };

    const sim = createSimulation(
      {
        seed: 1,
        grid: { width: map.width, height: map.height },
        factions: [{ id: f1 }, { id: f2 }],
        relations: [{ a: f1, b: f2, relation: 'hostile' }],
        rngStreams: [],
        controllers: [],
      },
      [terrain.module, logistics, combat, harness],
    );

    // Tick 0: 0-AoE ballistic shot scheduled for tick 2; F1 powerOfflineCount === 1.
    sim.step();
    const net0 = sim.snapshot(f1).channels[LogisticsNetworkChannel.id] as LogisticsNetwork;
    expect(net0.powerOfflineCount).toBe(1);

    // Tick 1: dodger steps out of (6, 4).
    sim.step();

    // Tick 2: missed 0-AoE ballistic shell emits ZERO CombatImpacted;
    // RoadSegment dies with isStructure: false while 1x1 turret dies with isStructure: true.
    sim.step();
    const events2 = sim.tickEvents(f1);
    expect(events2.filter((e) => e.type === CombatImpacted.type)).toHaveLength(0);
    const died2 = events2
      .filter((e) => e.type === CombatDied.type)
      .map((e) => e.payload as DiedPayload);
    expect(died2).toEqual([
      expect.objectContaining({ handle: Number(roadSegHandle), isStructure: false }),
      expect.objectContaining({ handle: Number(turretHandle), isStructure: true }),
    ]);
  });
});
