import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { MoveOrdersChannel } from '../../movement/protocol';
import {
  buildKnownBlockerGrid,
  collectKnownSpiralSlots,
  predictCorridorRoute,
} from '../../pathing/rules/index';
import { DenseUnitsChannel } from '../../units/protocol';
import { VISION_STATE_LAYER_ID } from '../../vision/protocol';
import { SquadsChannel } from '../protocol';
import {
  collectCommandOverlay,
  createCommandRouteCache,
  type CommandOverlayOutput,
} from './command-order-geometry';
import { selectionKey } from './command-order-route';
import { ENGAGE_COLOR, MOVE_COLOR, PREVIEW_COLOR } from './command-order-types';

const db = loadContent();
const map = db.maps.byId('frontline_td:canyon_02') ?? db.maps.list[0];
if (map === undefined) {
  throw new Error('required map content missing');
}

function makeSnapshot(
  tick: number,
  channels: Snapshot['channels'],
  layers: Snapshot['layers'] = {},
  changedLayers: string[] = [],
): Snapshot {
  return {
    tick: toTick(tick),
    observer: toFactionId(1),
    channels,
    events: [],
    layers,
    changedLayers,
  };
}

function findPrimarySpine(out: CommandOverlayOutput) {
  return out.ribbons.find((r) => r.dashMode === 0 && r.color === '#5ee3ff' && !isClosedLoop(r));
}

function isClosedLoop(r: CommandOverlayOutput['ribbons'][number]): boolean {
  const first = r.points[0];
  const last = r.points[r.points.length - 1];
  if (first === undefined || last === undefined || r.points.length < 3) {
    return false;
  }
  return Math.abs(first.x - last.x) < 1e-4 && Math.abs(first.y - last.y) < 1e-4;
}

describe('committed trajectory invariance', () => {
  it('freezes squad future vertices, heading feather cone, hologram hull, orderSig, and shader arc phase across marching ticks and minor lateral drift', () => {
    const cache = createCommandRouteCache();
    const mkSquadSnap = (
      tick: number,
      cx: number,
      cy: number,
      memberPositions: readonly { x: number; y: number }[],
    ) =>
      makeSnapshot(tick, {
        [SquadsChannel.id]: {
          squads: [
            {
              id: 1,
              faction: 1,
              members: [10, 11, 12, 13],
              memberCount: 4,
              strength: 4,
              order: { kind: 'advance', x: 24.5, y: 10.5, radius: 0 },
              phase: 'moving',
              centroid: { x: cx, y: cy },
              heading: { hx: 1, hy: 0 },
              slots: [
                { handle: 10, x: 24.5, y: 9.5 },
                { handle: 11, x: 24.5, y: 10.5 },
                { handle: 12, x: 23.5, y: 9.5 },
                { handle: 13, x: 23.5, y: 10.5 },
              ],
            },
          ],
        },
        [DenseUnitsChannel.id]: {
          handles: new Float64Array([10, 11, 12, 13]),
          x: new Float32Array(memberPositions.map((p) => p.x)),
          y: new Float32Array(memberPositions.map((p) => p.y)),
          kind: new Uint16Array([0, 0, 0, 0]),
          faction: new Uint16Array([1, 1, 1, 1]),
          moving: new Uint8Array([1, 1, 1, 1]),
          hpBp: new Uint16Array([10000, 10000, 10000, 10000]),
          energyBp: new Uint16Array([10000, 10000, 10000, 10000]),
        },
      });

    const out0 = collectCommandOverlay({
      db,
      map,
      snapshot: mkSquadSnap(10, 6.5, 10.5, [
        { x: 6.2, y: 10.0 },
        { x: 6.8, y: 10.0 },
        { x: 6.2, y: 11.0 },
        { x: 6.8, y: 11.0 },
      ]),
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([10]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache,
    });

    // Advance forward ~5 cells with +/- 0.9 cell lateral wobble.
    const out1 = collectCommandOverlay({
      db,
      map,
      snapshot: mkSquadSnap(30, 11.5, 11.4, [
        { x: 11.2, y: 10.9 },
        { x: 11.8, y: 10.9 },
        { x: 11.2, y: 11.9 },
        { x: 11.8, y: 11.9 },
      ]),
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([10]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache,
    });

    expect(out1.orderSig).toBe(out0.orderSig);
    expect(out1.fills).toEqual(out0.fills);

    const spine0 = findPrimarySpine(out0);
    const spine1 = findPrimarySpine(out1);
    expect(spine0).toBeDefined();
    expect(spine1).toBeDefined();
    if (spine0 !== undefined && spine1 !== undefined) {
      const tail0 = spine0.points[spine0.points.length - 1];
      const tail1 = spine1.points[spine1.points.length - 1];
      expect(tail0).toBeDefined();
      expect(tail1).toBeDefined();
      if (tail0 !== undefined && tail1 !== undefined) {
        expect(tail1.x).toBeCloseTo(tail0.x, 4);
        expect(tail1.y).toBeCloseTo(tail0.y, 4);
        // World-anchored arc ensures shader pulse & chevron phase stay fixed in world space.
        expect(tail1.arc).toBeCloseTo(tail0.arc, 2);
      }
    }
  });

  it('preserves loose goalId=0 footprint, pips, and orderSig as front units finish arriving sequentially', () => {
    const cache = createCommandRouteCache();
    const allHandles = [61, 62, 63, 64, 65, 66];
    const targetSlots = allHandles.map((h, i) => ({
      handle: h,
      x: 20.5 + (i % 3) * 1.2,
      y: 10.5 + Math.floor(i / 3) * 1.2,
    }));

    const runStep = (tick: number, arrivedCount: number, movingX: number): CommandOverlayOutput => {
      const unitXs = targetSlots.map((s, idx) => (idx < arrivedCount ? s.x : movingX + idx * 0.25));
      const unitYs = targetSlots.map((s, idx) =>
        idx < arrivedCount ? s.y : 10.5 + Math.floor(idx / 3) * 0.8,
      );
      const activeOrders = targetSlots.slice(arrivedCount).map((s) => ({
        handle: s.handle,
        goalId: 0,
        targetX: s.x,
        targetY: s.y,
        waypoints: [],
      }));
      return collectCommandOverlay({
        db,
        map,
        snapshot: makeSnapshot(tick, {
          [DenseUnitsChannel.id]: {
            handles: new Float64Array(allHandles),
            x: new Float32Array(unitXs),
            y: new Float32Array(unitYs),
            kind: new Uint16Array(allHandles.length).fill(0),
            faction: new Uint16Array(allHandles.length).fill(1),
            moving: new Uint8Array(allHandles.map((_, idx) => (idx < arrivedCount ? 0 : 1))),
            hpBp: new Uint16Array(allHandles.length).fill(10000),
            energyBp: new Uint16Array(allHandles.length).fill(10000),
          },
          [MoveOrdersChannel.id]: {
            orders: activeOrders,
          },
        }),
        unitPositions: new Map(),
        observer: 1,
        mode: 'command',
        selected: new Set(allHandles),
        hovered: null,
        pausedSquadPlans: [],
        pausedUnitPlans: [],
        pausedBuildPlacements: [],
        shiftHeld: false,
        cursorGround: null,
        cache,
      });
    };

    const step0 = runStep(10, 0, 8.5);
    const step2Arrived = runStep(30, 2, 14.5);
    const step4Arrived = runStep(45, 4, 17.0);
    const stepAllArrived = runStep(60, 6, 20.5);

    expect(step0.pips).toHaveLength(6);
    expect(step2Arrived.pips).toHaveLength(6);
    expect(step4Arrived.pips).toHaveLength(6);
    expect(step2Arrived.fills).toEqual(step0.fills);
    expect(step4Arrived.fills).toEqual(step0.fills);
    expect(step2Arrived.orderSig).toBe(step0.orderSig);
    expect(step4Arrived.orderSig).toBe(step0.orderSig);

    // Once all 6 leave MoveOrdersChannel, overlays clear cleanly.
    expect(stepAllArrived.ribbons).toHaveLength(0);
    expect(stepAllArrived.fills).toHaveLength(0);
    expect(stepAllArrived.pips).toHaveLength(0);
  });

  it('transitions seamlessly when leg 0 finishes and leg 1 promotes to active order', () => {
    const cache = createCommandRouteCache();
    const outBothLegs = collectCommandOverlay({
      db,
      map,
      snapshot: makeSnapshot(10, {
        [SquadsChannel.id]: {
          squads: [
            {
              id: 2,
              faction: 1,
              members: [20, 21],
              memberCount: 2,
              strength: 2,
              order: { kind: 'advance', x: 14.5, y: 10.5, radius: 0 },
              phase: 'moving',
              centroid: { x: 6.5, y: 10.5 },
              waypoints: [{ kind: 'advance', x: 24.5, y: 13.5 }],
            },
          ],
        },
        [DenseUnitsChannel.id]: {
          handles: new Float64Array([20, 21]),
          x: new Float32Array([6.2, 6.8]),
          y: new Float32Array([10.5, 10.5]),
          kind: new Uint16Array([0, 0]),
          faction: new Uint16Array([1, 1]),
          moving: new Uint8Array([1, 1]),
          hpBp: new Uint16Array([10000, 10000]),
          energyBp: new Uint16Array([10000, 10000]),
        },
      }),
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([20]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache,
    });

    const spineBefore = findPrimarySpine(outBothLegs);
    expect(spineBefore).toBeDefined();
    const terminalBefore = spineBefore?.points[spineBefore.points.length - 1];

    // Pop leg 0: leg 1 promotes while squad is right past leg 0.
    const outPromoted = collectCommandOverlay({
      db,
      map,
      snapshot: makeSnapshot(25, {
        [SquadsChannel.id]: {
          squads: [
            {
              id: 2,
              faction: 1,
              members: [20, 21],
              memberCount: 2,
              strength: 2,
              order: { kind: 'advance', x: 24.5, y: 13.5, radius: 0 },
              phase: 'moving',
              centroid: { x: 15.2, y: 10.7 },
              waypoints: [],
            },
          ],
        },
        [DenseUnitsChannel.id]: {
          handles: new Float64Array([20, 21]),
          x: new Float32Array([15.0, 15.4]),
          y: new Float32Array([10.7, 10.7]),
          kind: new Uint16Array([0, 0]),
          faction: new Uint16Array([1, 1]),
          moving: new Uint8Array([1, 1]),
          hpBp: new Uint16Array([10000, 10000]),
          energyBp: new Uint16Array([10000, 10000]),
        },
      }),
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([20]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache,
    });

    const spineAfter = findPrimarySpine(outPromoted);
    const terminalAfter = spineAfter?.points[spineAfter.points.length - 1];
    expect(terminalBefore).toBeDefined();
    expect(terminalAfter).toBeDefined();
    if (terminalBefore !== undefined && terminalAfter !== undefined) {
      expect(terminalAfter.x).toBeCloseTo(terminalBefore.x, 4);
      expect(terminalAfter.y).toBeCloseTo(terminalBefore.y, 4);
    }
  });

  it('replans around a new blocking draft placed across the committed corridor', () => {
    const cache = createCommandRouteCache();
    const snap = makeSnapshot(10, {
      [SquadsChannel.id]: {
        squads: [
          {
            id: 3,
            faction: 1,
            members: [30, 31],
            memberCount: 2,
            strength: 2,
            order: { kind: 'advance', x: 22.5, y: 10.5, radius: 0 },
            phase: 'moving',
            centroid: { x: 6.5, y: 10.5 },
          },
        ],
      },
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([30, 31]),
        x: new Float32Array([6.2, 6.8]),
        y: new Float32Array([10.5, 10.5]),
        kind: new Uint16Array([0, 0]),
        faction: new Uint16Array([1, 1]),
        moving: new Uint8Array([1, 1]),
        hpBp: new Uint16Array([10000, 10000]),
        energyBp: new Uint16Array([10000, 10000]),
      },
    });

    const clearOut = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([30]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache,
    });
    const clearSpine = findPrimarySpine(clearOut);
    expect(clearSpine?.points.some((p) => p.x >= 14 && p.x < 16 && p.y >= 9 && p.y < 12)).toBe(
      true,
    );

    // Interfere by placing a solid build draft across cells (14, 9..11).
    const blockedOut = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([30]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [
        {
          id: 501,
          kindId: 'frontline_td:turret',
          x: 14,
          y: 9,
          w: 2,
          h: 3,
          blueprint: false,
          activate: true,
          queuedAtTick: 1,
          flushed: false,
          flushedAtTick: null,
        },
      ],
      shiftHeld: false,
      cursorGround: null,
      cache,
    });
    const blockedSpine = findPrimarySpine(blockedOut);
    expect(blockedSpine).toBeDefined();
    expect(blockedSpine?.points.some((p) => p.x >= 14 && p.x < 16 && p.y >= 9 && p.y < 12)).toBe(
      false,
    );
  });

  it('replans cleanly when external force displaces squad centroid more than 4.5 cells off route', () => {
    const cache = createCommandRouteCache();
    const baseChannels = (cx: number, cy: number): Snapshot['channels'] => ({
      [SquadsChannel.id]: {
        squads: [
          {
            id: 4,
            faction: 1,
            members: [40, 41],
            memberCount: 2,
            strength: 2,
            order: { kind: 'advance', x: 22.5, y: 10.5, radius: 0 },
            phase: 'moving',
            centroid: { x: cx, y: cy },
          },
        ],
      },
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([40, 41]),
        x: new Float32Array([cx - 0.3, cx + 0.3]),
        y: new Float32Array([cy, cy]),
        kind: new Uint16Array([0, 0]),
        faction: new Uint16Array([1, 1]),
        moving: new Uint8Array([1, 1]),
        hpBp: new Uint16Array([10000, 10000]),
        energyBp: new Uint16Array([10000, 10000]),
      },
    });

    collectCommandOverlay({
      db,
      map,
      snapshot: makeSnapshot(10, baseChannels(6.5, 10.5)),
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([40]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache,
    });

    const displacedOut = collectCommandOverlay({
      db,
      map,
      snapshot: makeSnapshot(20, baseChannels(10.5, 17.5)),
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([40]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache,
    });
    const spine = findPrimarySpine(displacedOut);
    const startPt = spine?.points[0];
    expect(startPt).toBeDefined();
    if (startPt !== undefined) {
      expect(startPt.x).toBeCloseTo(10.5, 1);
      expect(startPt.y).toBeCloseTo(17.5, 1);
    }
  });

  it('updates fog styling from gray dash to solid cyan on fog reveal without altering route coordinates', () => {
    const cache = createCommandRouteCache();
    const halfFog = new Uint8Array(map.width * map.height);
    const fullVision = new Uint8Array(map.width * map.height).fill(1);
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < 14 && x < map.width; x++) {
        halfFog[y * map.width + x] = 1;
      }
    }
    const channels: Snapshot['channels'] = {
      [SquadsChannel.id]: {
        squads: [
          {
            id: 5,
            faction: 1,
            members: [70, 71],
            memberCount: 2,
            strength: 2,
            order: { kind: 'advance', x: 22.5, y: 10.5, radius: 0 },
            phase: 'moving',
            centroid: { x: 6.5, y: 10.5 },
          },
        ],
      },
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([70, 71]),
        x: new Float32Array([6.2, 6.8]),
        y: new Float32Array([10.5, 10.5]),
        kind: new Uint16Array([0, 0]),
        faction: new Uint16Array([1, 1]),
        moving: new Uint8Array([1, 1]),
        hpBp: new Uint16Array([10000, 10000]),
        energyBp: new Uint16Array([10000, 10000]),
      },
    };

    const fogOut = collectCommandOverlay({
      db,
      map,
      snapshot: makeSnapshot(10, channels, { [`${VISION_STATE_LAYER_ID}#1`]: halfFog }, [
        `${VISION_STATE_LAYER_ID}#1`,
      ]),
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([70]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache,
    });
    expect(fogOut.ribbons.some((r) => r.color === '#8b9db0')).toBe(true);
    const fogEnd = fogOut.ribbons.find((r) => r.color === '#8b9db0')?.points.slice(-1)[0];

    const revealedOut = collectCommandOverlay({
      db,
      map,
      snapshot: makeSnapshot(15, channels, { [`${VISION_STATE_LAYER_ID}#1`]: fullVision }, [
        `${VISION_STATE_LAYER_ID}#1`,
      ]),
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([70]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache,
    });
    expect(revealedOut.ribbons.some((r) => r.color === '#8b9db0')).toBe(false);
    const solidEnd = findPrimarySpine(revealedOut)?.points.slice(-1)[0];
    expect(fogEnd).toBeDefined();
    expect(solidEnd).toBeDefined();
    if (fogEnd !== undefined && solidEnd !== undefined) {
      expect(solidEnd.x).toBeCloseTo(fogEnd.x, 4);
      expect(solidEnd.y).toBeCloseTo(fogEnd.y, 4);
    }
  });

  it('emits constant-world-width outer rails, file lanes, and always-on hover preview without Shift', () => {
    const fullVision = new Uint8Array(map.width * map.height).fill(1);
    const visionLayers = { [`${VISION_STATE_LAYER_ID}#1`]: fullVision };
    const visionChanged = [`${VISION_STATE_LAYER_ID}#1`];
    const idleSquadSnap = makeSnapshot(
      10,
      {
        [SquadsChannel.id]: {
          squads: [
            {
              id: 9,
              faction: 1,
              members: [81, 82, 83],
              memberCount: 3,
              strength: 3,
              order: { kind: 'idle', x: 0, y: 0, radius: 0 },
              phase: 'holding',
              centroid: { x: 6.5, y: 10.5 },
            },
          ],
        },
        [DenseUnitsChannel.id]: {
          handles: new Float64Array([81, 82, 83, 84, 85]),
          x: new Float32Array([6.2, 6.8, 6.5, 6.2, 6.8]),
          y: new Float32Array([10.2, 10.2, 10.8, 16.5, 16.5]),
          kind: new Uint16Array([0, 0, 0, 0, 0]),
          faction: new Uint16Array([1, 1, 1, 1, 1]),
          moving: new Uint8Array([0, 0, 0, 0, 0]),
          hpBp: new Uint16Array([10000, 10000, 10000, 10000, 10000]),
          energyBp: new Uint16Array([10000, 10000, 10000, 10000, 10000]),
        },
      },
      visionLayers,
      visionChanged,
    );

    // Both idle squad (81..83) and idle loose group (84, 85) get live ghost rails + file lanes + outline hull + ETA.
    const hoverOut = collectCommandOverlay({
      db,
      map,
      snapshot: idleSquadSnap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([81, 84, 85]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      hoverPreviewAllowed: true,
      cursorGround: { x: 18.5, y: 12.5 },
      cache: createCommandRouteCache(),
    });
    const previewRails = hoverOut.ribbons.filter(
      (r) =>
        r.color === PREVIEW_COLOR &&
        r.flowSpeed === 0 &&
        r.dashMode === 1 &&
        !isClosedLoop(r) &&
        r.points.length > 2,
    );
    expect(previewRails.length).toBeGreaterThanOrEqual(4);
    expect(previewRails.every((r) => r.halfWidth === previewRails[0]?.halfWidth)).toBe(true);
    // Preview hull is outline-only: dashed boundary loop, no holographic fill.
    expect(hoverOut.fills.some((f) => f.mode === 0)).toBe(false);
    expect(hoverOut.ribbons.some((r) => r.dashMode === 1 && r.points.length > 4)).toBe(true);
    expect(hoverOut.labels.some((l) => l.tone === 'eta')).toBe(true);
    // File lanes (dashMode 4) are emitted unconditionally for multi-unit groups.
    expect(hoverOut.ribbons.some((r) => r.dashMode === 4)).toBe(true);
    expect(hoverOut.orderSig).toBe('');

    // Hovering elsewhere over an active committed order adds ghost preview rails while keeping committed orderSig & cyan rails intact.
    const activeSnap = makeSnapshot(
      12,
      {
        [SquadsChannel.id]: {
          squads: [
            {
              id: 9,
              faction: 1,
              members: [81, 82, 83],
              memberCount: 3,
              strength: 3,
              order: { kind: 'advance', x: 22.5, y: 10.5, radius: 0 },
              phase: 'moving',
              centroid: { x: 6.5, y: 10.5 },
            },
          ],
        },
        [DenseUnitsChannel.id]: {
          handles: new Float64Array([81, 82, 83]),
          x: new Float32Array([6.2, 6.8, 6.5]),
          y: new Float32Array([10.2, 10.2, 10.8]),
          kind: new Uint16Array([0, 0, 0]),
          faction: new Uint16Array([1, 1, 1]),
          moving: new Uint8Array([1, 1, 1]),
          hpBp: new Uint16Array([10000, 10000, 10000]),
          energyBp: new Uint16Array([10000, 10000, 10000]),
        },
      },
      visionLayers,
      visionChanged,
    );
    const baseOut = collectCommandOverlay({
      db,
      map,
      snapshot: activeSnap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([81]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      hoverPreviewAllowed: false,
      cursorGround: null,
      cache: createCommandRouteCache(),
    });
    const withHoverOut = collectCommandOverlay({
      db,
      map,
      snapshot: activeSnap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([81]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      hoverPreviewAllowed: true,
      cursorGround: { x: 16.5, y: 18.5 },
      cache: createCommandRouteCache(),
    });
    expect(withHoverOut.orderSig).toBe(baseOut.orderSig);
    const hasCommittedRail = (o: CommandOverlayOutput) =>
      o.ribbons.some(
        (r) =>
          r.flowSpeed === 0 &&
          r.dashMode === 0 &&
          r.color === MOVE_COLOR &&
          !isClosedLoop(r) &&
          r.points.length > 2,
      );
    const hasPreviewRail = (o: CommandOverlayOutput) =>
      o.ribbons.some(
        (r) =>
          r.flowSpeed === 0 &&
          r.dashMode === 1 &&
          r.color === PREVIEW_COLOR &&
          !isClosedLoop(r) &&
          r.points.length > 2,
      );
    expect(hasCommittedRail(withHoverOut)).toBe(true);
    expect(hasPreviewRail(withHoverOut)).toBe(true);
    // Committed outer corridor rails (halfWidth 0.046) dock at the rear rim of the destination hull (goalX = 22.5) without overlapping its interior.
    const committedRails = baseOut.ribbons.filter(
      (r) =>
        r.halfWidth < 0.05 &&
        r.flowSpeed === 0 &&
        r.dashMode === 0 &&
        (r.color === MOVE_COLOR || r.color === ENGAGE_COLOR) &&
        !isClosedLoop(r) &&
        r.points.length >= 2,
    );
    expect(committedRails.length).toBeGreaterThanOrEqual(2);
    const maxCommittedRailX = Math.max(...committedRails.flatMap((r) => r.points.map((p) => p.x)));
    expect(maxCommittedRailX).toBeLessThanOrEqual(22.5 - 0.75);
  });

  it('preserves muted destination outline and target diamond when left-click deselects to ambient', () => {
    const cache = createCommandRouteCache();
    const ambientSnap = makeSnapshot(10, {
      [SquadsChannel.id]: {
        squads: [
          {
            id: 11,
            faction: 1,
            members: [90, 91, 92, 93],
            memberCount: 4,
            strength: 4,
            order: { kind: 'advance', x: 24.5, y: 10.5, radius: 0 },
            phase: 'moving',
            centroid: { x: 6.5, y: 10.5 },
            heading: { hx: 1, hy: 0 },
          },
        ],
      },
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([90, 91, 92, 93]),
        x: new Float32Array([6.2, 6.8, 6.2, 6.8]),
        y: new Float32Array([10.0, 10.0, 11.0, 11.0]),
        kind: new Uint16Array([0, 0, 0, 0]),
        faction: new Uint16Array([1, 1, 1, 1]),
        moving: new Uint8Array([1, 1, 1, 1]),
        hpBp: new Uint16Array([10000, 10000, 10000, 10000]),
        energyBp: new Uint16Array([10000, 10000, 10000, 10000]),
      },
    });
    const out = collectCommandOverlay({
      db,
      map,
      snapshot: ambientSnap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set(),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache,
    });
    expect(out.fills).toHaveLength(0);
    expect(out.pips).toHaveLength(0);
    expect(out.labels).toHaveLength(0);
    expect(out.ribbons.some((r) => r.dashMode === 4)).toBe(false);
    // Quiet spine exists alongside muted concave boundary loop and 4-point closed target diamond.
    expect(findPrimarySpine(out)).toBeDefined();
    expect(
      out.ribbons.some((r) => isClosedLoop(r) && r.opacity <= 0.4 && r.points.length > 5),
    ).toBe(true);
    expect(
      out.ribbons.some(
        (r) =>
          isClosedLoop(r) &&
          r.points.length === 5 &&
          r.points.some((p) => Math.abs(p.x - 24.5) < 0.01 && Math.abs(p.y - 10.5) < 0.3),
      ),
    ).toBe(true);
  });

  it('matches loose hover preview slot footprint identically to committed loose MoveOrdersChannel spiral slots', () => {
    const handles = [101, 102, 103, 104, 105];
    const startSnap = makeSnapshot(10, {
      [DenseUnitsChannel.id]: {
        handles: new Float64Array(handles),
        x: new Float32Array([6.1, 6.4, 6.7, 6.2, 6.6]),
        y: new Float32Array([10.1, 10.3, 10.2, 10.7, 10.8]),
        kind: new Uint16Array(handles.length).fill(0),
        faction: new Uint16Array(handles.length).fill(1),
        moving: new Uint8Array(handles.length).fill(0),
        hpBp: new Uint16Array(handles.length).fill(10000),
        energyBp: new Uint16Array(handles.length).fill(10000),
      },
    });

    const previewOut = collectCommandOverlay({
      db,
      map,
      snapshot: startSnap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set(handles),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      hoverPreviewAllowed: true,
      cursorGround: { x: 18.5, y: 12.5 },
      cache: createCommandRouteCache(),
    });

    const grid = buildKnownBlockerGrid(db, map, startSnap, 1);
    const groundCls = db.movementClasses.list.find((m) => !m.ignoresBlockers)?.index ?? 0;
    const spiralSlots = collectKnownSpiralSlots(grid, 18.5, 12.5, groundCls, handles);
    const commitSnap = makeSnapshot(11, {
      [DenseUnitsChannel.id]: {
        handles: new Float64Array(handles),
        x: new Float32Array([6.1, 6.4, 6.7, 6.2, 6.6]),
        y: new Float32Array([10.1, 10.3, 10.2, 10.7, 10.8]),
        kind: new Uint16Array(handles.length).fill(0),
        faction: new Uint16Array(handles.length).fill(1),
        moving: new Uint8Array(handles.length).fill(1),
        hpBp: new Uint16Array(handles.length).fill(10000),
        energyBp: new Uint16Array(handles.length).fill(10000),
      },
      [MoveOrdersChannel.id]: {
        orders: spiralSlots.map((s) => ({
          handle: s.handle,
          goalId: 77,
          targetX: s.x,
          targetY: s.y,
          waypoints: [],
        })),
      },
    });
    const commitOut = collectCommandOverlay({
      db,
      map,
      snapshot: commitSnap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set(handles),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache: createCommandRouteCache(),
    });

    expect(previewOut.pips).toHaveLength(handles.length);
    expect(commitOut.pips).toHaveLength(handles.length);
    const sortPips = (list: CommandOverlayOutput['pips']) =>
      [...list].sort((a, b) => a.x - b.x || a.y - b.y);
    const sortedPreview = sortPips(previewOut.pips);
    const sortedCommit = sortPips(commitOut.pips);
    for (let i = 0; i < handles.length; i++) {
      expect(sortedPreview[i]?.x).toBeCloseTo(sortedCommit[i]?.x ?? Number.NaN, 4);
      expect(sortedPreview[i]?.y).toBeCloseTo(sortedCommit[i]?.y ?? Number.NaN, 4);
    }
  });

  it('freezes baked file lane and outer rail vertices when advancing along route with lateral jiggle', () => {
    const cache = createCommandRouteCache();
    const runTick = (tick: number, cx: number, wobblyOffset: number) =>
      collectCommandOverlay({
        db,
        map,
        snapshot: makeSnapshot(tick, {
          [SquadsChannel.id]: {
            squads: [
              {
                id: 12,
                faction: 1,
                members: [110, 111, 112, 113],
                memberCount: 4,
                strength: 4,
                order: { kind: 'advance', x: 24.5, y: 10.5, radius: 0 },
                phase: 'moving',
                centroid: { x: cx, y: 10.5 },
                heading: { hx: 1, hy: 0 },
              },
            ],
          },
          [DenseUnitsChannel.id]: {
            handles: new Float64Array([110, 111, 112, 113]),
            x: new Float32Array([cx - 0.3, cx + 0.3, cx - 0.3, cx + 0.3]),
            y: new Float32Array([
              10.0 + wobblyOffset,
              10.0 - wobblyOffset,
              11.0 + wobblyOffset,
              11.0 - wobblyOffset,
            ]),
            kind: new Uint16Array([0, 0, 0, 0]),
            faction: new Uint16Array([1, 1, 1, 1]),
            moving: new Uint8Array([1, 1, 1, 1]),
            hpBp: new Uint16Array([10000, 10000, 10000, 10000]),
            energyBp: new Uint16Array([10000, 10000, 10000, 10000]),
          },
        }),
        unitPositions: new Map(),
        observer: 1,
        mode: 'command',
        selected: new Set([110]),
        hovered: null,
        pausedSquadPlans: [],
        pausedUnitPlans: [],
        pausedBuildPlacements: [],
        shiftHeld: false,
        cursorGround: null,
        cache,
      });

    const out0 = runTick(10, 6.5, 0.0);
    const out1 = runTick(20, 8.8, 0.7);
    const out2 = runTick(30, 11.2, -0.65);

    const extractLanesAndRails = (o: CommandOverlayOutput) => ({
      lanes: o.ribbons
        .filter((r) => r.dashMode === 4)
        .map((r) => r.points.filter((p) => p.x > 16))
        .sort((a, b) => (a[0]?.y ?? 0) - (b[0]?.y ?? 0)),
      rails: o.ribbons
        .filter(
          (r) => r.flowSpeed === 0 && r.dashMode === 0 && !isClosedLoop(r) && r.points.length > 3,
        )
        .map((r) => r.points.filter((p) => p.x > 16))
        .sort((a, b) => (a[0]?.y ?? 0) - (b[0]?.y ?? 0)),
    });

    const ref = extractLanesAndRails(out0);
    expect(ref.lanes.length).toBeGreaterThanOrEqual(2);
    expect(ref.rails.length).toBeGreaterThanOrEqual(2);
    expect(extractLanesAndRails(out1)).toEqual(ref);
    expect(extractLanesAndRails(out2)).toEqual(ref);
  });

  it('keeps speedFactor locked to 1.0 in unexplored fog cells (fog-safe)', () => {
    const emptyFog = new Uint8Array(map.width * map.height);
    const fogSnap = makeSnapshot(1, {}, { [`${VISION_STATE_LAYER_ID}#1`]: emptyFog });
    const grid = buildKnownBlockerGrid(db, map, fogSnap, 1);
    const groundCls = db.movementClasses.list.find((m) => !m.ignoresBlockers)?.index ?? 0;
    const pred = predictCorridorRoute({
      grid,
      startX: 6.5,
      startY: 10.5,
      goalX: 20.5,
      goalY: 10.5,
      cls: groundCls,
      targetHalfW: 1.5,
    });
    expect(pred.samples.length).toBeGreaterThanOrEqual(2);
    expect(pred.samples.every((s) => s.inFog && s.speedFactor === 1)).toBe(true);
  });

  it('keeps collectKnownSpiralSlots strictly within the connected component when bounded near a river barrier', () => {
    const fullVision = new Uint8Array(map.width * map.height).fill(1);
    const baseGrid = buildKnownBlockerGrid(
      db,
      map,
      makeSnapshot(1, {}, { [`${VISION_STATE_LAYER_ID}#1`]: fullVision }),
      1,
    );
    // Split open plateau with an impassable 2-cell river at x = 16, 17 (with local pockets on west edge).
    const splitGrid = { ...baseGrid, blocked: new Uint8Array(baseGrid.blocked) };
    for (let y = 0; y < splitGrid.height; y++) {
      splitGrid.blocked[y * splitGrid.width + 16] = 1;
      splitGrid.blocked[y * splitGrid.width + 17] = 1;
      if (y !== 10 && y !== 11) {
        splitGrid.blocked[y * splitGrid.width + 13] = 1;
      }
    }
    const handles = Array.from({ length: 24 }, (_, i) => 200 + i);
    const groundCls = db.movementClasses.list.find((m) => !m.ignoresBlockers)?.index ?? 0;
    const slots = collectKnownSpiralSlots(splitGrid, 14.5, 10.5, groundCls, handles);
    expect(slots).toHaveLength(24);
    expect(slots.every((s) => s.x < 16)).toBe(true);
  });

  it('docks outer rails behind reversed custom facing using incoming approach tangent and keeps paused draft global bearing', () => {
    const fullVision = new Uint8Array(map.width * map.height).fill(1);
    const out = collectCommandOverlay({
      db,
      map,
      snapshot: makeSnapshot(
        10,
        {
          [SquadsChannel.id]: {
            squads: [
              {
                id: 21,
                faction: 1,
                members: [301, 302, 303, 304],
                memberCount: 4,
                strength: 4,
                order: { kind: 'advance', x: 22.5, y: 10.5, radius: 0, facing: { hx: -1, hy: 0 } },
                phase: 'moving',
                centroid: { x: 6.5, y: 10.5 },
              },
            ],
          },
          [DenseUnitsChannel.id]: {
            handles: new Float64Array([301, 302, 303, 304]),
            x: new Float32Array([6.1, 6.9, 6.1, 6.9]),
            y: new Float32Array([10.0, 10.0, 11.0, 11.0]),
            kind: new Uint16Array([0, 0, 0, 0]),
            faction: new Uint16Array([1, 1, 1, 1]),
            moving: new Uint8Array([1, 1, 1, 1]),
            hpBp: new Uint16Array([10000, 10000, 10000, 10000]),
            energyBp: new Uint16Array([10000, 10000, 10000, 10000]),
          },
        },
        { [`${VISION_STATE_LAYER_ID}#1`]: fullVision },
      ),
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([301]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache: createCommandRouteCache(),
    });
    const rails = out.ribbons.filter(
      (r) =>
        r.halfWidth < 0.05 &&
        r.flowSpeed === 0 &&
        r.dashMode === 0 &&
        !isClosedLoop(r) &&
        r.points.length >= 2,
    );
    expect(rails.length).toBeGreaterThanOrEqual(2);
    const maxRailX = Math.max(...rails.flatMap((r) => r.points.map((p) => p.x)));
    // Even with reversed facing (-1, 0), incoming tangent (+1, 0) backs rails cleanly behind goalX = 22.5.
    expect(maxRailX).toBeLessThanOrEqual(22.5 - 0.75);
  });

  it('omits corridor rails on ambient blocked routes and preserves per-leg colors during Shift append preview', () => {
    const fullVision = new Uint8Array(map.width * map.height).fill(1);
    const blockedSnap = makeSnapshot(
      10,
      {
        [SquadsChannel.id]: {
          squads: [
            {
              id: 22,
              faction: 1,
              members: [311, 312],
              memberCount: 2,
              strength: 2,
              order: { kind: 'advance', x: 22.5, y: 10.5, radius: 0 },
              phase: 'moving',
              blocked: true,
              centroid: { x: 6.5, y: 10.5 },
            },
          ],
        },
        [DenseUnitsChannel.id]: {
          handles: new Float64Array([311, 312]),
          x: new Float32Array([6.2, 6.8]),
          y: new Float32Array([10.5, 10.5]),
          kind: new Uint16Array([0, 0]),
          faction: new Uint16Array([1, 1]),
          moving: new Uint8Array([1, 1]),
          hpBp: new Uint16Array([10000, 10000]),
          energyBp: new Uint16Array([10000, 10000]),
        },
      },
      { [`${VISION_STATE_LAYER_ID}#1`]: fullVision },
    );
    const ambientBlocked = collectCommandOverlay({
      db,
      map,
      snapshot: blockedSnap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set(),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache: createCommandRouteCache(),
    });
    expect(
      ambientBlocked.ribbons.some(
        (r) => r.halfWidth < 0.05 && r.flowSpeed === 0 && !isClosedLoop(r) && r.points.length > 2,
      ),
    ).toBe(false);

    // Committed leg 0 + Shift-appended leg 1 must color leg 0 file lanes MOVE_COLOR and leg 1 PREVIEW_COLOR.
    const shiftOut = collectCommandOverlay({
      db,
      map,
      snapshot: makeSnapshot(
        11,
        {
          [SquadsChannel.id]: {
            squads: [
              {
                id: 23,
                faction: 1,
                members: [321, 322, 323],
                memberCount: 3,
                strength: 3,
                order: { kind: 'advance', x: 14.5, y: 10.5, radius: 0 },
                phase: 'moving',
                centroid: { x: 6.5, y: 10.5 },
              },
            ],
          },
          [DenseUnitsChannel.id]: {
            handles: new Float64Array([321, 322, 323]),
            x: new Float32Array([6.2, 6.8, 6.5]),
            y: new Float32Array([10.2, 10.2, 10.8]),
            kind: new Uint16Array([0, 0, 0]),
            faction: new Uint16Array([1, 1, 1]),
            moving: new Uint8Array([1, 1, 1]),
            hpBp: new Uint16Array([10000, 10000, 10000]),
            energyBp: new Uint16Array([10000, 10000, 10000]),
          },
        },
        { [`${VISION_STATE_LAYER_ID}#1`]: fullVision },
      ),
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([321]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: true,
      hoverPreviewAllowed: true,
      cursorGround: { x: 22.5, y: 10.5 },
      cache: createCommandRouteCache(),
    });
    const fileLanes = shiftOut.ribbons.filter((r) => r.dashMode === 4);
    expect(fileLanes.some((r) => r.color === MOVE_COLOR)).toBe(true);
    expect(fileLanes.some((r) => r.color === PREVIEW_COLOR)).toBe(true);
  });

  it('distinguishes equal-cardinality selection sets in selectionKey while staying order-invariant', () => {
    expect(selectionKey(new Set())).toBe('0');
    expect(selectionKey(new Set([10, 11]))).not.toBe(selectionKey(new Set([20, 21])));
    expect(selectionKey(new Set([10, 11]))).toBe(selectionKey(new Set([11, 10])));
  });

  it('claims distinct group keys when a shared-goalId loose group splits into multiple spatial clusters (#19 A1)', () => {
    const cache = createCommandRouteCache();
    const handles = [61, 62, 63, 64];
    const orders = handles.map((h, i) => ({
      handle: h,
      goalId: 9,
      targetX: 20.5 + (i % 2) * 1.1,
      targetY: 10.5 + Math.floor(i / 2) * 1.1,
      waypoints: [],
    }));
    const runFrame = (tick: number, xs: readonly number[], ys: readonly number[]) =>
      collectCommandOverlay({
        db,
        map,
        snapshot: makeSnapshot(tick, {
          [DenseUnitsChannel.id]: {
            handles: new Float64Array(handles),
            x: new Float32Array(xs),
            y: new Float32Array(ys),
            kind: new Uint16Array([0, 0, 0, 0]),
            faction: new Uint16Array([1, 1, 1, 1]),
            moving: new Uint8Array([1, 1, 1, 1]),
            hpBp: new Uint16Array([10000, 10000, 10000, 10000]),
            energyBp: new Uint16Array([10000, 10000, 10000, 10000]),
          },
          [MoveOrdersChannel.id]: { orders },
        }),
        unitPositions: new Map(),
        observer: 1,
        mode: 'command',
        selected: new Set(handles),
        hovered: null,
        pausedSquadPlans: [],
        pausedUnitPlans: [],
        pausedBuildPlacements: [],
        shiftHeld: false,
        cursorGround: null,
        cache,
      });

    // Frame 1: all 4 units clustered together -> 1 looseGroup entry.
    runFrame(10, [6.2, 6.8, 6.2, 6.8], [10.2, 10.2, 10.8, 10.8]);
    expect(cache.looseGroups.size).toBe(1);

    // Frame 2: units split > 12 cells apart into {61,62} and {63,64} while keeping goalId=9.
    const split1 = runFrame(20, [6.2, 6.8, 22.2, 22.8], [10.2, 10.2, 10.2, 10.2]);
    expect(cache.looseGroups.size).toBe(2);
    expect(cache.committed.size).toBe(2);
    const committedBefore = new Map([...cache.committed.entries()].map(([k, v]) => [k, v.route]));
    expect(new Set(split1.labels.map((l) => l.key)).size).toBe(split1.labels.length);

    // Frame 3: slight advance of both clusters reuses their own distinct committed routes without thrashing.
    runFrame(25, [7.2, 7.8, 21.6, 22.2], [10.2, 10.2, 10.2, 10.2]);
    expect(cache.looseGroups.size).toBe(2);
    expect(cache.committed.size).toBe(2);
    for (const [k, prevRoute] of committedBefore) {
      expect(cache.committed.get(k)?.route).toBe(prevRoute);
    }
  });

  it('re-plans leg 1 when leg 0 shifts endpoint and re-bakes committed routes when targetHalfW changes (#19 A2)', () => {
    const cache = createCommandRouteCache();
    const runTwoLeg = (
      tick: number,
      members: readonly number[],
      drafts: { x: number; y: number; w: number; h: number }[],
    ) =>
      collectCommandOverlay({
        db,
        map,
        snapshot: makeSnapshot(tick, {
          [SquadsChannel.id]: {
            squads: [
              {
                id: 31,
                faction: 1,
                members: [...members],
                memberCount: members.length,
                strength: members.length,
                order: { kind: 'advance', x: 14.5, y: 10.5, radius: 0 },
                phase: 'moving',
                centroid: { x: 6.5, y: 10.5 },
                waypoints: [{ kind: 'advance', x: 24.5, y: 10.5 }],
              },
            ],
          },
          [DenseUnitsChannel.id]: {
            handles: new Float64Array(members),
            x: new Float32Array(members.map((_, i) => 6.0 + (i % 3) * 0.6)),
            y: new Float32Array(members.map((_, i) => 9.5 + Math.floor(i / 3) * 0.9)),
            kind: new Uint16Array(members.length).fill(0),
            faction: new Uint16Array(members.length).fill(1),
            moving: new Uint8Array(members.length).fill(1),
            hpBp: new Uint16Array(members.length).fill(10000),
            energyBp: new Uint16Array(members.length).fill(10000),
          },
        }),
        unitPositions: new Map(),
        observer: 1,
        mode: 'command',
        selected: new Set([members[0] ?? 1]),
        hovered: null,
        pausedSquadPlans: [],
        pausedUnitPlans: [],
        pausedBuildPlacements: drafts.map((d, idx) => ({
          id: 900 + idx,
          kindId: 'frontline_td:turret',
          x: d.x,
          y: d.y,
          w: d.w,
          h: d.h,
          blueprint: false,
          activate: true,
          queuedAtTick: 1,
          flushed: false,
          flushedAtTick: null,
        })),
        shiftHeld: false,
        cursorGround: null,
        cache,
      });

    // Initial 9-unit squad establishes wide corridor and leg 1 anchored at (14.5, 10.5).
    runTwoLeg(10, [1, 2, 3, 4, 5, 6, 7, 8, 9], []);
    const leg0Key = [...cache.committed.keys()].find((k) => k.includes('14,10'));
    const leg1Key = [...cache.committed.keys()].find((k) => k.includes('24,10'));
    expect(leg0Key).toBeDefined();
    expect(leg1Key).toBeDefined();
    const wideHalfW = cache.committed.get(leg0Key ?? '')?.targetHalfW ?? 0;

    // 1. Block (14, 10) with a 2x2 structure so leg 0 snaps away from (14.5, 10.5):
    // leg 1 MUST re-anchor its start to leg 0's new goal instead of leaving a floating gap.
    runTwoLeg(15, [1, 2, 3, 4, 5, 6, 7, 8, 9], [{ x: 14, y: 10, w: 2, h: 2 }]);
    const newLeg0 = cache.committed.get(leg0Key ?? '');
    const newLeg1 = cache.committed.get(leg1Key ?? '');
    expect(newLeg0).toBeDefined();
    expect(newLeg1).toBeDefined();
    const leg1Start = newLeg1?.route.samples[0];
    expect(leg1Start).toBeDefined();
    if (newLeg0 !== undefined && leg1Start !== undefined) {
      const gdx = leg1Start.x - newLeg0.route.goalX;
      const gdy = leg1Start.y - newLeg0.route.goalY;
      const gap = Math.sqrt(gdx * gdx + gdy * gdy);
      expect(gap).toBeLessThan(0.25);
    }

    // 2. Casualties shrink squad from 9 -> 2 units: targetHalfW drops and cached corridor re-bakes.
    runTwoLeg(20, [1, 2], []);
    const shrunkHalfW = cache.committed.get(leg0Key ?? '')?.targetHalfW ?? 0;
    expect(shrunkHalfW).toBeLessThan(wideHalfW - 0.1);
  });

  it('uses forward-monotonic arc window in sliceCommittedLeg so hairpin turns never swallow untraversed route (#19 A3)', () => {
    const cache = createCommandRouteCache();
    // C-shaped hairpin barrier: horizontal wall at y = 10 from x = 5..17 plus west cap
    // at x = 5, y = 7..13, forcing an eastbound U-turn around x = 18:
    // start at (7.5, 9.5) -> east above wall -> around x=18 -> west below wall to (7.5, 11.5).
    const hairpinWall = [
      {
        id: 801,
        kindId: 'frontline_td:turret',
        x: 5,
        y: 10,
        w: 13,
        h: 1,
        blueprint: false,
        activate: true,
        queuedAtTick: 1,
        flushed: false,
        flushedAtTick: null,
      },
      {
        id: 802,
        kindId: 'frontline_td:turret',
        x: 5,
        y: 7,
        w: 1,
        h: 7,
        blueprint: false,
        activate: true,
        queuedAtTick: 1,
        flushed: false,
        flushedAtTick: null,
      },
    ];
    const runHairpin = (tick: number, cx: number, cy: number) =>
      collectCommandOverlay({
        db,
        map,
        snapshot: makeSnapshot(tick, {
          [SquadsChannel.id]: {
            squads: [
              {
                id: 41,
                faction: 1,
                members: [401, 402],
                memberCount: 2,
                strength: 2,
                order: { kind: 'advance', x: 7.5, y: 11.5, radius: 0 },
                phase: 'moving',
                centroid: { x: cx, y: cy },
              },
            ],
          },
          [DenseUnitsChannel.id]: {
            handles: new Float64Array([401, 402]),
            x: new Float32Array([cx - 0.2, cx + 0.2]),
            y: new Float32Array([cy, cy]),
            kind: new Uint16Array([0, 0]),
            faction: new Uint16Array([1, 1]),
            moving: new Uint8Array([1, 1]),
            hpBp: new Uint16Array([10000, 10000]),
            energyBp: new Uint16Array([10000, 10000]),
          },
        }),
        unitPositions: new Map(),
        observer: 1,
        mode: 'command',
        selected: new Set([401]),
        hovered: null,
        pausedSquadPlans: [],
        pausedUnitPlans: [],
        pausedBuildPlacements: hairpinWall,
        shiftHeld: false,
        cursorGround: null,
        cache,
      });

    runHairpin(10, 7.5, 9.5);
    const entry = [...cache.committed.values()][0];
    expect(entry).toBeDefined();
    const totalArc = entry?.route.arcLength ?? 0;
    expect(totalArc).toBeGreaterThan(20);

    // Move unit slightly east and closer to the wall edge (y = 9.95, still on outbound arm,
    // even though the return arm at y = 11.5 is only ~1.55 cells away).
    // Even if nudged to (9.0, 10.6) (closer in 2D Euclidean distance to return arm y=11.5 than outbound y=9.5),
    // the forward-monotonic window MUST stay on the outbound arm instead of swallowing 18+ cells of route!
    const out = runHairpin(15, 9.0, 10.6);
    expect(entry?.lastConsumedArc ?? 999).toBeLessThan(6);
    const spine = findPrimarySpine(out);
    expect(spine).toBeDefined();
    // Remaining route still travels east around the hairpin tip at x >= 17.5.
    expect(spine?.points.some((p) => p.x >= 17.5)).toBe(true);
  });
});
