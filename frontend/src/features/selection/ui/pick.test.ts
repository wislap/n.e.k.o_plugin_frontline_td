// Selection and subject picking priority (ADR 0048).
import { describe, expect, it } from 'vitest';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { loadContent } from '../../../content/index';
import { useCameraStore } from '../../../client/camera-store';
import type { CanvasInputEnv } from '../../../client/canvas-input';
import { useInspectorStore } from '../../../client/inspector-store';
import { useInteractionStore } from '../../../client/interaction-store';
import { useSelectionStore } from '../../../client/selection-store';
import type { SimClient } from '../../../client/sim-client';
import { useUiStore } from '../../../client/ui-store';
import { AIR_HOVER_Y, airHoverOffset } from '../../../client/world';
import {
  RoadWorksChannel,
  SalvageChannel,
  STATE_OPERATIONAL,
  STATE_RUIN,
  StructuresChannel,
  type ConstructionSalvage,
  type ConstructionStructures,
  type RoadWorks,
} from '../../construction/protocol';
import { DenseUnitsChannel, type DenseUnits } from '../../units/protocol';
import { VisionMemoryChannel, type VisionMemory } from '../../vision/protocol';
import { selectionCanvasIntents } from './canvas-intents';
import { pickAt, pickSubjectAt } from './pick';
import { pickSubjectByRay, resolveUnitKindMap } from './pick-ray';

const db = loadContent();
const DEPOT = db.structures.byId('frontline_td:supply_depot');
if (DEPOT === undefined) {
  throw new Error('structures missing');
}
const OBSERVER = 1;
const MAP_DIMS = { width: 64, height: 64 };

function snapshot(channels: Snapshot['channels']): Snapshot {
  return {
    tick: toTick(0),
    observer: toFactionId(OBSERVER),
    channels,
    events: [],
    layers: {},
    changedLayers: [],
  };
}

const ownDepot: ConstructionStructures = {
  handles: Float64Array.from([100]),
  kind: Uint16Array.from([DEPOT.index]),
  x: Uint16Array.from([10]),
  y: Uint16Array.from([10]),
  faction: Uint16Array.from([OBSERVER]),
  state: Uint8Array.from([STATE_OPERATIONAL]),
  progressBp: new Uint16Array(1).fill(10000),
  hpBp: new Uint16Array(1).fill(10000),
  paidCostBp: new Uint32Array(1).fill(10000),
};

describe('pickAt', () => {
  it('prefers an own unit inside the radius over a structure', () => {
    const units = new Map([[7, { x: 11, y: 11, faction: OBSERVER }]]);
    const pick = pickAt(
      db,
      snapshot({ [StructuresChannel.id]: ownDepot }),
      OBSERVER,
      units,
      11,
      11,
    );
    expect(pick).toBe(7);
  });

  it('falls back to the structure when no unit is near', () => {
    const units = new Map([[7, { x: 30, y: 30, faction: OBSERVER }]]);
    const pick = pickAt(
      db,
      snapshot({ [StructuresChannel.id]: ownDepot }),
      OBSERVER,
      units,
      11,
      11,
    );
    expect(pick).toBe(100);
  });

  it('ignores enemy units and enemy structures', () => {
    const enemy: ConstructionStructures = {
      ...ownDepot,
      faction: Uint16Array.from([2]),
    };
    const units = new Map([[7, { x: 11, y: 11, faction: 2 }]]);
    expect(
      pickAt(db, snapshot({ [StructuresChannel.id]: enemy }), OBSERVER, units, 11, 11),
    ).toBeNull();
  });

  it('picks nearby salvage when nothing else matches', () => {
    const salvage: ConstructionSalvage = {
      handles: Float64Array.from([55]),
      x: Float32Array.from([20.5]),
      y: Float32Array.from([20.5]),
    };
    const pick = pickAt(
      db,
      snapshot({ [SalvageChannel.id]: salvage }),
      OBSERVER,
      new Map(),
      20.6,
      20.6,
    );
    expect(pick).toBe(55);
  });
});

describe('pickSubjectAt', () => {
  it('returns null subject when coordinates are out of bounds', () => {
    expect(pickSubjectAt(db, MAP_DIMS, null, OBSERVER, new Map(), -0.1, 5)).toEqual({
      ownHandle: null,
      subject: null,
    });
    expect(pickSubjectAt(db, MAP_DIMS, null, OBSERVER, new Map(), 64, 5)).toEqual({
      ownHandle: null,
      subject: null,
    });
  });

  it('prefers own unit over hostile unit on exact distance tie', () => {
    const units = new Map([
      [11, { x: 10.2, y: 10.0, faction: 2 }],
      [12, { x: 10.2, y: 10.0, faction: OBSERVER }],
    ]);
    expect(pickSubjectAt(db, MAP_DIMS, null, OBSERVER, units, 10.2, 10.0)).toEqual({
      ownHandle: 12,
      subject: { kind: 'own_unit', handle: 12 },
    });
  });

  it('returns hostile_unit with null ownHandle when nearest unit is hostile', () => {
    const units = new Map([[11, { x: 10.2, y: 10.0, faction: 2 }]]);
    expect(
      pickSubjectAt(
        db,
        MAP_DIMS,
        snapshot({ [StructuresChannel.id]: ownDepot }),
        OBSERVER,
        units,
        10.2,
        10.0,
      ),
    ).toEqual({
      ownHandle: null,
      subject: { kind: 'hostile_unit', handle: 11 },
    });
  });

  it('distinguishes own_structure, hostile_structure, and ruin', () => {
    const mixed: ConstructionStructures = {
      handles: Float64Array.from([100, 101, 102]),
      kind: Uint16Array.from([DEPOT.index, DEPOT.index, DEPOT.index]),
      x: Uint16Array.from([10, 20, 30]),
      y: Uint16Array.from([10, 10, 10]),
      faction: Uint16Array.from([OBSERVER, 2, 0]),
      state: Uint8Array.from([STATE_OPERATIONAL, STATE_OPERATIONAL, STATE_RUIN]),
      progressBp: Uint16Array.from([10000, 10000, 0]),
      hpBp: Uint16Array.from([10000, 10000, 0]),
      paidCostBp: Uint32Array.from([10000, 10000, 0]),
    };
    const snap = snapshot({ [StructuresChannel.id]: mixed });
    expect(pickSubjectAt(db, MAP_DIMS, snap, OBSERVER, new Map(), 10.5, 10.5)).toEqual({
      ownHandle: 100,
      subject: { kind: 'own_structure', handle: 100 },
    });
    expect(pickSubjectAt(db, MAP_DIMS, snap, OBSERVER, new Map(), 20.5, 10.5)).toEqual({
      ownHandle: null,
      subject: { kind: 'hostile_structure', handle: 101 },
    });
    expect(pickSubjectAt(db, MAP_DIMS, snap, OBSERVER, new Map(), 30.5, 10.5)).toEqual({
      ownHandle: null,
      subject: { kind: 'ruin', handle: 102 },
    });
  });

  it('picks road_segment (own) and salvage (non-own) within radius', () => {
    const roadWorks: RoadWorks = {
      segments: {
        handles: Float64Array.from([201]),
        x: Float32Array.from([15]),
        y: Float32Array.from([15]),
        progressBp: Uint16Array.from([5000]),
        hpBp: Uint16Array.from([10000]),
      },
      projects: {
        offsets: Uint32Array.from([0]),
        cells: Uint32Array.from([]),
        built: Uint16Array.from([]),
        level: Uint8Array.from([]),
      },
    };
    const salvage: ConstructionSalvage = {
      handles: Float64Array.from([202]),
      x: Float32Array.from([25]),
      y: Float32Array.from([25]),
    };
    const snap = snapshot({
      [RoadWorksChannel.id]: roadWorks,
      [SalvageChannel.id]: salvage,
    });
    expect(pickSubjectAt(db, MAP_DIMS, snap, OBSERVER, new Map(), 15.2, 15.2)).toEqual({
      ownHandle: 201,
      subject: { kind: 'road_segment', handle: 201 },
    });
    expect(pickSubjectAt(db, MAP_DIMS, snap, OBSERVER, new Map(), 25.2, 25.2)).toEqual({
      ownHandle: null,
      subject: { kind: 'salvage', handle: 202 },
    });
  });

  it('picks fog memory structures and falls back to terrain cell', () => {
    const memory: VisionMemory = {
      handles: Float64Array.from([301]),
      kind: Uint16Array.from([DEPOT.index]),
      x: Uint16Array.from([40]),
      y: Uint16Array.from([40]),
      faction: Uint16Array.from([2]),
      state: Uint8Array.from([STATE_OPERATIONAL]),
    };
    const snap = snapshot({ [VisionMemoryChannel.id]: memory });
    expect(pickSubjectAt(db, MAP_DIMS, snap, OBSERVER, new Map(), 40.4, 40.4)).toEqual({
      ownHandle: null,
      subject: {
        kind: 'memory',
        handle: 301,
        kindIndex: DEPOT.index,
        x: 40,
        y: 40,
        faction: 2,
        state: STATE_OPERATIONAL,
      },
    });
    expect(pickSubjectAt(db, MAP_DIMS, snap, OBSERVER, new Map(), 5.7, 8.9)).toEqual({
      ownHandle: null,
      subject: { kind: 'cell', x: 5, y: 8 },
    });
  });
});

describe('3D ray-volume picking', () => {
  it('picks elevated units and tall structures from shallow-pitch rays even when groundBehind misses', () => {
    const heights = new Uint8Array(MAP_DIMS.width * MAP_DIMS.height);
    const snap = snapshot({ [StructuresChannel.id]: ownDepot });
    // Depot sits at [10..12, 0..1.0, 10..12]; aim ray through y = 0.7 at x=11, z=11
    // from pitch ~28°, hitting the flat floor behind the depot at (11, 9.68).
    const ray = {
      origin: { x: 11, y: 3.36, z: 16 },
      dir: { x: 0, y: -2.66, z: -5 },
    };
    const pickedStruct = pickSubjectByRay(
      db,
      MAP_DIMS,
      heights,
      0.5,
      ray,
      { x: 11, y: 9.68 },
      snap,
      OBSERVER,
      new Map(),
    );
    expect(pickedStruct).toEqual({
      ownHandle: 100,
      subject: { kind: 'own_structure', handle: 100 },
    });

    // Same ray clipped by a closer cliff groundHit in front (z = 13) ignores the depot behind it.
    const occluded = pickSubjectByRay(
      db,
      MAP_DIMS,
      heights,
      0.5,
      ray,
      { x: 11, y: 13 },
      snap,
      OBSERVER,
      new Map(),
    );
    expect(occluded).toEqual({ ownHandle: null, subject: { kind: 'cell', x: 11, y: 13 } });

    // Unit cylinder pick works when cursor ray grazes the top of a unit.
    const units = new Map([[77, { x: 20, y: 20, faction: OBSERVER }]]);
    const unitRay = {
      origin: { x: 20, y: 3, z: 25 },
      dir: { x: 0, y: -2.5, z: -5 },
    };
    expect(
      pickSubjectByRay(
        db,
        MAP_DIMS,
        heights,
        0.5,
        unitRay,
        { x: 20, y: 19 },
        null,
        OBSERVER,
        units,
      ),
    ).toEqual({ ownHandle: 77, subject: { kind: 'own_unit', handle: 77 } });
  });

  it('picks unflushed paused placements via ground pick and 3D ray, ignoring flushed drafts', () => {
    const heights = new Uint8Array(MAP_DIMS.width * MAP_DIMS.height);
    const placements = [
      {
        id: 5,
        kindId: DEPOT.id,
        x: 10,
        y: 10,
        w: DEPOT.footprint.w,
        h: DEPOT.footprint.h,
        blueprint: false,
        activate: false,
        queuedAtTick: 1,
        flushedAtTick: null,
        flushed: false,
      },
      {
        id: 6,
        kindId: DEPOT.id,
        x: 20,
        y: 20,
        w: DEPOT.footprint.w,
        h: DEPOT.footprint.h,
        blueprint: false,
        activate: false,
        queuedAtTick: 1,
        flushedAtTick: 2,
        flushed: true,
      },
    ];

    expect(
      pickSubjectAt(db, MAP_DIMS, null, OBSERVER, new Map(), 10.5, 10.5, 0.6, placements),
    ).toEqual({
      ownHandle: null,
      subject: { kind: 'paused_placement', draftId: 5 },
    });

    expect(
      pickSubjectAt(db, MAP_DIMS, null, OBSERVER, new Map(), 20.5, 20.5, 0.6, placements),
    ).toEqual({
      ownHandle: null,
      subject: { kind: 'cell', x: 20, y: 20 },
    });

    const ray = {
      origin: { x: 11, y: 3.36, z: 16 },
      dir: { x: 0, y: -2.66, z: -5 },
    };
    expect(
      pickSubjectByRay(
        db,
        MAP_DIMS,
        heights,
        0.5,
        ray,
        { x: 11, y: 9.68 },
        null,
        OBSERVER,
        new Map(),
        0.6,
        placements,
      ),
    ).toEqual({
      ownHandle: null,
      subject: { kind: 'paused_placement', draftId: 5 },
    });
  });

  it('picks the closer later-indexed structure without applying the 0.15 unit bias between structures', () => {
    const heights = new Uint8Array(MAP_DIMS.width * MAP_DIMS.height);
    // Two depots along the ray: handle 201 is slightly closer (z = 11.1 vs 11.0 => 0.1 ahead along -Z ray)
    // than handle 200, which is listed earlier in the channel.
    const structures: ConstructionStructures = {
      handles: Float64Array.from([200, 201]),
      kind: Uint16Array.from([DEPOT.index, DEPOT.index]),
      x: Uint16Array.from([10, 10]),
      y: Uint16Array.from([10, 12]),
      faction: Uint16Array.from([OBSERVER, OBSERVER]),
      state: Uint8Array.from([STATE_OPERATIONAL, STATE_OPERATIONAL]),
      progressBp: Uint16Array.from([10000, 10000]),
      hpBp: Uint16Array.from([10000, 10000]),
      paidCostBp: Uint32Array.from([10000, 10000]),
    };
    const snap = snapshot({ [StructuresChannel.id]: structures });
    // Ray from z=20 straight along -Z at y=0.5 hits handle 201 at t=6 and handle 200 at t=8,
    // and also verify a tiny 0.05 gap using a paused placement 0.05 closer than a structure.
    const ray = { origin: { x: 11, y: 0.5, z: 20 }, dir: { x: 0, y: 0, z: -1 } };
    expect(
      pickSubjectByRay(db, MAP_DIMS, heights, 0.5, ray, null, snap, OBSERVER, new Map()),
    ).toEqual({
      ownHandle: 201,
      subject: { kind: 'own_structure', handle: 201 },
    });

    // Specifically test a <0.15 gap (t2 - t1 ≈ 0.042 < 0.15): handle 200 sits at z=[10..12]
    // and paused placement sits immediately in front at z=[12..14] with the same height.
    const depotHeight = DEPOT.visual.height;
    const placements = [
      {
        id: 9,
        kindId: DEPOT.id,
        x: 10,
        y: 12,
        w: DEPOT.footprint.w,
        h: DEPOT.footprint.h,
        blueprint: false,
        activate: false,
        queuedAtTick: 1,
        flushed: false,
        flushedAtTick: null,
      },
    ];
    const seamSnap = snapshot({
      [StructuresChannel.id]: {
        handles: Float64Array.from([200]),
        kind: Uint16Array.from([DEPOT.index]),
        x: Uint16Array.from([10]),
        y: Uint16Array.from([10]),
        faction: Uint16Array.from([OBSERVER]),
        state: Uint8Array.from([STATE_OPERATIONAL]),
        progressBp: Uint16Array.from([10000]),
        hpBp: Uint16Array.from([10000]),
        paidCostBp: Uint32Array.from([10000]),
      },
    });
    const seamRay = {
      origin: { x: 11, y: depotHeight + 0.02, z: 12.05 },
      dir: { x: 0, y: -1, z: -1 },
    };
    const picked = pickSubjectByRay(
      db,
      MAP_DIMS,
      heights,
      0.5,
      seamRay,
      null,
      seamSnap,
      OBSERVER,
      new Map(),
      0.6,
      placements,
    );
    expect(picked).toEqual({
      ownHandle: null,
      subject: { kind: 'paused_placement', draftId: 9 },
    });
  });

  it('picks hovering air units at airHoverOffset altitude in 3D and compresses altitude in 2D', () => {
    const heights = new Uint8Array(MAP_DIMS.width * MAP_DIMS.height);
    const drone = db.units.byId('frontline_td:interceptor_drone');
    const wasp = db.units.byId('frontline_td:wasp');
    if (drone === undefined || wasp === undefined) {
      throw new Error('air units missing');
    }
    const denseUnits: DenseUnits = {
      handles: Float64Array.from([301, 302]),
      x: Float32Array.from([20, 26]),
      y: Float32Array.from([20, 20]),
      kind: Uint16Array.from([drone.index, wasp.index]),
      faction: Uint16Array.from([OBSERVER, 2]),
      moving: Uint8Array.from([0, 0]),
      hpBp: Uint16Array.from([10000, 10000]),
      energyBp: Uint16Array.from([10000, 10000]),
    };
    const snap = snapshot({ [DenseUnitsChannel.id]: denseUnits });
    const units = new Map([
      [301, { x: 20, y: 20, faction: OBSERVER }],
      [302, { x: 26, y: 20, faction: 2 }],
    ]);

    // 3D ray aimed at hovering drone hull (y = AIR_HOVER_Y + 0.3 = 2.9 at z = 20),
    // hitting flat ground far behind at z = 14.2 (outside 0.6 ground fallback radius).
    const airRay = {
      origin: { x: 20, y: AIR_HOVER_Y + 2.8, z: 25 },
      dir: { x: 0, y: -2.5, z: -5 },
    };
    expect(
      pickSubjectByRay(
        db,
        MAP_DIMS,
        heights,
        0.5,
        airRay,
        { x: 20, y: 14.2 },
        snap,
        OBSERVER,
        units,
        0.6,
        undefined,
        undefined,
        0,
      ),
    ).toEqual({ ownHandle: 301, subject: { kind: 'own_unit', handle: 301 } });

    // Hostile wasp hovering at x=26 is also picked by its elevated 3D cylinder.
    const waspRay = {
      origin: { x: 26, y: AIR_HOVER_Y + 2.8, z: 25 },
      dir: { x: 0, y: -2.5, z: -5 },
    };
    expect(
      pickSubjectByRay(
        db,
        MAP_DIMS,
        heights,
        0.5,
        waspRay,
        { x: 26, y: 14.2 },
        snap,
        OBSERVER,
        units,
        0.6,
        undefined,
        undefined,
        0,
      ),
    ).toEqual({ ownHandle: null, subject: { kind: 'hostile_unit', handle: 302 } });

    // Same 3D high ray misses when info2d = 1 compresses hover altitude toward the ground.
    expect(
      pickSubjectByRay(
        db,
        MAP_DIMS,
        heights,
        0.5,
        airRay,
        { x: 20, y: 14.2 },
        snap,
        OBSERVER,
        units,
        0.6,
        undefined,
        undefined,
        1,
      ),
    ).toEqual({ ownHandle: null, subject: { kind: 'cell', x: 20, y: 14 } });

    // A ray aimed at the compressed info2d=1 altitude hits the drone.
    const compressedRay = {
      origin: { x: 20, y: airHoverOffset(1) + 2.8, z: 25 },
      dir: { x: 0, y: -2.5, z: -5 },
    };
    expect(
      pickSubjectByRay(
        db,
        MAP_DIMS,
        heights,
        0.5,
        compressedRay,
        { x: 20, y: 18.6 },
        snap,
        OBSERVER,
        units,
        0.6,
        undefined,
        undefined,
        1,
      ),
    ).toEqual({ ownHandle: 301, subject: { kind: 'own_unit', handle: 301 } });
  });

  it('marquee select.box elevates air unit projection by airHoverOffset in 3D and compresses in 2D', () => {
    const drone = db.units.byId('frontline_td:interceptor_drone');
    const robot = db.units.byId('frontline_td:robot');
    if (drone === undefined || robot === undefined) {
      throw new Error('units missing');
    }
    const denseUnits: DenseUnits = {
      handles: Float64Array.from([401, 402]),
      x: Float32Array.from([10, 12]),
      y: Float32Array.from([10, 10]),
      kind: Uint16Array.from([drone.index, robot.index]),
      faction: Uint16Array.from([OBSERVER, OBSERVER]),
      moving: Uint8Array.from([0, 0]),
      hpBp: Uint16Array.from([10000, 10000]),
      energyBp: Uint16Array.from([10000, 10000]),
    };
    const snap = snapshot({ [DenseUnitsChannel.id]: denseUnits });
    const selectBoxHandler = selectionCanvasIntents.find((h) => h.kind === 'select.box');
    if (selectBoxHandler === undefined) {
      throw new Error('select.box handler missing');
    }

    const projectedOffsets: { x: number; elevOffset: number }[] = [];
    const env: CanvasInputEnv = {
      client: {
        snapshots: () => ({ latest: snap, previous: null, receivedAt: 0, intervalMs: 50 }),
      } as unknown as SimClient,
      db,
      map: {
        grid: {
          width: MAP_DIMS.width,
          height: MAP_DIMS.height,
          heights: new Uint8Array(MAP_DIMS.width * MAP_DIMS.height),
          surfaces: new Uint16Array(MAP_DIMS.width * MAP_DIMS.height),
          ramps: new Uint8Array(MAP_DIMS.width * MAP_DIMS.height),
        },
      } as unknown as CanvasInputEnv['map'],
      heights: new Uint8Array(MAP_DIMS.width * MAP_DIMS.height),
      rayAt: () => ({ origin: { x: 0, y: 10, z: 0 }, dir: { x: 0, y: -1, z: 0 } }),
      groundAt: () => null,
      // Simulate pitched 3D projection: higher elevation shifts screen Y upward (-20px per unit).
      project: (x, y, elevOffset = 0) => {
        projectedOffsets.push({ x, elevOffset });
        return { x: x * 10, y: y * 10 - elevOffset * 20, inFront: true };
      },
    };

    useSelectionStore.getState().clear();
    useInspectorStore.getState().unpin();
    useInteractionStore.getState().setMode('command');
    useCameraStore.getState().reset();
    useUiStore.getState().setInfo2d(true);

    // Drag marquee over elevated drone screen Y (~42), excluding ground Y (~94).
    selectBoxHandler.handle(
      { kind: 'select.box', x0: 90, y0: 30, x1: 130, y1: 60, additive: false },
      env,
      100,
    );
    expect([...useSelectionStore.getState().selected]).toEqual([401]);
    expect(projectedOffsets).toEqual([
      { x: 10, elevOffset: 0.3 + airHoverOffset(0) },
      { x: 12, elevOffset: 0.3 },
    ]);

    // In tactical 2D with info2d enabled, air unit projection uses compressed airHoverOffset(1).
    projectedOffsets.length = 0;
    useCameraStore.getState().setMode('tactical', false);
    selectBoxHandler.handle(
      { kind: 'select.box', x0: 90, y0: 80, x1: 130, y1: 100, additive: false },
      env,
      100,
    );
    expect([...useSelectionStore.getState().selected]).toEqual([401, 402]);
    expect(projectedOffsets).toEqual([
      { x: 10, elevOffset: 0.3 + airHoverOffset(1) },
      { x: 12, elevOffset: 0.3 },
    ]);

    useCameraStore.getState().reset();
    useSelectionStore.getState().clear();
  });

  it('picks air units above tall structure roofs in 2D tactical view (info2d = 1)', () => {
    const baseKind = db.structures.byId('frontline_td:main_base');
    const droneKind = db.units.byId('frontline_td:interceptor_drone');
    if (baseKind === undefined || droneKind === undefined) {
      throw new Error('missing content');
    }
    const heights = new Uint8Array(MAP_DIMS.width * MAP_DIMS.height);
    const snap = snapshot({
      [StructuresChannel.id]: {
        handles: Float64Array.from([700]),
        kind: Uint16Array.from([baseKind.index]),
        x: Uint16Array.from([10]),
        y: Uint16Array.from([10]),
        faction: Uint16Array.from([OBSERVER]),
        state: Uint8Array.from([STATE_OPERATIONAL]),
        progressBp: Uint16Array.from([10000]),
        hpBp: Uint16Array.from([10000]),
        paidCostBp: Uint32Array.from([10000]),
      },
      [DenseUnitsChannel.id]: {
        handles: Float64Array.from([701]),
        x: Float32Array.from([12]),
        y: Float32Array.from([12]),
        kind: Uint16Array.from([droneKind.index]),
        faction: Uint16Array.from([OBSERVER]),
        moving: Uint8Array.from([0]),
        hpBp: Uint16Array.from([10000]),
        energyBp: Uint16Array.from([10000]),
      },
    });
    const units = new Map([[701, { x: 12, y: 12, faction: OBSERVER }]]);
    // Top-down orthographic ray straight through the drone hovering over main_base (height 1.9 > airHoverOffset(1)=0.39).
    const orthoRay = {
      origin: { x: 12, y: 40, z: 12 },
      dir: { x: 0, y: -1, z: 0 },
    };
    const picked = pickSubjectByRay(
      db,
      MAP_DIMS,
      heights,
      0.5,
      orthoRay,
      { x: 12, y: 12 },
      snap,
      OBSERVER,
      units,
      0.6,
      undefined,
      undefined,
      1,
    );
    expect(picked).toEqual({
      ownHandle: 701,
      subject: { kind: 'own_unit', handle: 701 },
    });
  });

  it('does not ghost-pick hovering air units from their ground shadow in 3D mode', () => {
    const drone = db.units.byId('frontline_td:interceptor_drone');
    if (drone === undefined) {
      throw new Error('air unit missing');
    }
    const heights = new Uint8Array(MAP_DIMS.width * MAP_DIMS.height);
    const snap = snapshot({
      [DenseUnitsChannel.id]: {
        handles: Float64Array.from([801]),
        x: Float32Array.from([20]),
        y: Float32Array.from([20]),
        kind: Uint16Array.from([drone.index]),
        faction: Uint16Array.from([OBSERVER]),
        moving: Uint8Array.from([0]),
        hpBp: Uint16Array.from([10000]),
        energyBp: Uint16Array.from([10000]),
      },
    });
    const units = new Map([[801, { x: 20, y: 20, faction: OBSERVER }]]);
    // Pitched 3D ray passes under the hovering drone (at z=20, y=0.0 << AIR_HOVER_Y=2.6)
    // and hits the ground shadow directly at (20, 20).
    const shadowRay = {
      origin: { x: 20, y: 2.0, z: 24 },
      dir: { x: 0, y: -2.0, z: -4 },
    };
    expect(
      pickSubjectByRay(
        db,
        MAP_DIMS,
        heights,
        0.5,
        shadowRay,
        { x: 20, y: 20 },
        snap,
        OBSERVER,
        units,
        0.6,
        undefined,
        undefined,
        0,
      ),
    ).toEqual({ ownHandle: null, subject: { kind: 'cell', x: 20, y: 20 } });

    // Reuses the same unit kind Map instance across repeated calls on the same snapshot.
    const kindMap1 = resolveUnitKindMap(snap);
    const kindMap2 = resolveUnitKindMap(snap);
    expect(kindMap2).toBe(kindMap1);
    expect(kindMap1.get(801)).toBe(drone.index);
  });

  it('uses continuous env.info2d() during 3D<->2D camera transitions for select.box', () => {
    const drone = db.units.byId('frontline_td:interceptor_drone');
    if (drone === undefined) {
      throw new Error('air unit missing');
    }
    const snap = snapshot({
      [DenseUnitsChannel.id]: {
        handles: Float64Array.from([901]),
        x: Float32Array.from([10]),
        y: Float32Array.from([10]),
        kind: Uint16Array.from([drone.index]),
        faction: Uint16Array.from([OBSERVER]),
        moving: Uint8Array.from([0]),
        hpBp: Uint16Array.from([10000]),
        energyBp: Uint16Array.from([10000]),
      },
    });
    const selectBoxHandler = selectionCanvasIntents.find((h) => h.kind === 'select.box');
    if (selectBoxHandler === undefined) {
      throw new Error('select.box handler missing');
    }
    const projectedElevs: number[] = [];
    const env: CanvasInputEnv = {
      client: {
        snapshots: () => ({ latest: snap, previous: null, receivedAt: 0, intervalMs: 50 }),
      } as unknown as SimClient,
      db,
      map: {
        grid: {
          width: MAP_DIMS.width,
          height: MAP_DIMS.height,
          heights: new Uint8Array(MAP_DIMS.width * MAP_DIMS.height),
          surfaces: new Uint16Array(MAP_DIMS.width * MAP_DIMS.height),
          ramps: new Uint8Array(MAP_DIMS.width * MAP_DIMS.height),
        },
      } as unknown as CanvasInputEnv['map'],
      heights: new Uint8Array(MAP_DIMS.width * MAP_DIMS.height),
      rayAt: () => ({ origin: { x: 0, y: 10, z: 0 }, dir: { x: 0, y: -1, z: 0 } }),
      groundAt: () => null,
      info2d: () => 0.45,
      project: (x, y, elevOffset = 0) => {
        projectedElevs.push(elevOffset);
        return { x: x * 10, y: y * 10, inFront: true };
      },
    };
    useInteractionStore.getState().setMode('command');
    useUiStore.getState().setInfo2d(true);
    useCameraStore.getState().reset();
    selectBoxHandler.handle(
      { kind: 'select.box', x0: 0, y0: 0, x1: 200, y1: 200, additive: false },
      env,
      100,
    );
    expect(projectedElevs).toEqual([0.3 + airHoverOffset(0.45)]);
    useSelectionStore.getState().clear();
  });
});
