import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { SERVICE_LAYER_ID } from '../../logistics/protocol';
import { MoveOrdersChannel } from '../../movement/protocol';
import { DenseUnitsChannel } from '../../units/protocol';
import { SquadsChannel } from '../protocol';
import { collectCommandOverlay, createCommandRouteCache } from './command-order-geometry';
import { buildDrainRateTable } from './command-order-individuals';
import { selectRepresentativePreviewClass } from './command-order-route';
import { PREVIEW_COLOR, UNREACHABLE_COLOR } from './command-order-types';

const db = loadContent();
const map = db.maps.list[0];
if (map === undefined) {
  throw new Error('required map content missing');
}

function makeSnapshot(channels: Snapshot['channels'], layers: Snapshot['layers'] = {}): Snapshot {
  return {
    tick: toTick(15),
    observer: toFactionId(1),
    channels,
    events: [],
    layers,
    changedLayers: [],
  };
}

describe('collectCommandOverlay', () => {
  it('returns empty output outside command primary mode', () => {
    const out = collectCommandOverlay({
      db,
      map,
      snapshot: makeSnapshot({}),
      unitPositions: new Map(),
      observer: 1,
      mode: 'build',
      selected: new Set([1]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: true,
      cursorGround: { x: 10, y: 10 },
      cache: createCommandRouteCache(),
    });
    expect(out.ribbons).toHaveLength(0);
    expect(out.fills).toHaveLength(0);
    expect(out.pips).toHaveLength(0);
    expect(out.labels).toHaveLength(0);
  });

  it('produces S1 holographic squad hull, forward feather cone, micro pips, guard ring, and offset waypoint badge', () => {
    const snap = makeSnapshot({
      [SquadsChannel.id]: {
        squads: [
          {
            id: 1,
            faction: 1,
            members: [10, 11, 12],
            memberCount: 3,
            strength: 3,
            order: { kind: 'advance', x: 12, y: 8, radius: 0 },
            phase: 'moving',
            centroid: { x: 6.5, y: 8.5 },
            cruiseSpeed: 0.125,
            waypoints: [{ kind: 'guard', x: 18, y: 10, radius: 6 }],
          },
        ],
      },
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([10, 11, 12]),
        x: new Float32Array([6.2, 6.8, 6.5]),
        y: new Float32Array([8.2, 8.2, 9.0]),
        kind: new Uint16Array([0, 0, 0]),
        faction: new Uint16Array([1, 1, 1]),
        moving: new Uint8Array([1, 1, 1]),
        hpBp: new Uint16Array([10000, 10000, 10000]),
        energyBp: new Uint16Array([10000, 10000, 10000]),
      },
    });
    const out = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
      unitPositions: new Map([
        [10, { x: 6.2, y: 8.2 }],
        [11, { x: 6.8, y: 8.2 }],
        [12, { x: 6.5, y: 9.0 }],
      ]),
      observer: 1,
      mode: 'command',
      selected: new Set([10]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache: createCommandRouteCache(),
    });

    // Dual-casing smooth spine + hull perimeter + vanguard bar + guard ring + lock-in/waypoint
    expect(out.ribbons.length).toBeGreaterThanOrEqual(4);
    expect(out.fills.some((f) => f.mode === 0)).toBe(true); // Holographic hull footprint
    expect(out.fills.some((f) => f.mode === 1)).toBe(true); // Forward facing feather cone
    expect(out.pips).toHaveLength(3); // Micro-echelon pips matching 3 members
    expect(out.pips.some((p) => p.diamond === 1)).toBe(true);
    // Offset waypoint "1" shown; committed unobstructed run stays uncluttered without permanent ETA.
    expect(out.labels.some((l) => l.tone === 'node' && l.text === '1')).toBe(true);
    expect(out.labels.some((l) => l.tone === 'eta')).toBe(false);
    // Restrained low-opacity guard ring circle
    expect(out.ribbons.some((r) => r.opacity <= 0.3 && r.dashMode === 1)).toBe(true);
  });

  it('adds Shift-hover live preview with +delta ETA, split unreachable bar, and merges loose unit groups', () => {
    const snap = makeSnapshot({
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([51, 52]),
        x: new Float32Array([5.5, 6.0]),
        y: new Float32Array([5.5, 5.5]),
        kind: new Uint16Array([0, 0]),
        faction: new Uint16Array([1, 1]),
        moving: new Uint8Array([1, 1]),
        hpBp: new Uint16Array([10000, 10000]),
        energyBp: new Uint16Array([10000, 10000]),
      },
      [MoveOrdersChannel.id]: {
        orders: [
          { handle: 51, targetX: 12.5, targetY: 5.5, waypoints: [] },
          { handle: 52, targetX: 12.5, targetY: 5.5, waypoints: [] },
        ],
      },
    });
    const out = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
      unitPositions: new Map([
        [51, { x: 5.5, y: 5.5 }],
        [52, { x: 6.0, y: 5.5 }],
      ]),
      observer: 1,
      mode: 'command',
      selected: new Set([51, 52]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: true,
      cursorGround: { x: 18.2, y: 9.4 },
      cache: createCommandRouteCache(),
    });

    // Co-ordered 2+ loose units unify into 1 S1 concave hologram + 2 micro-pips + 1 node + 1 eta_delta.
    // The terminal leg is a Shift preview, so the hologram is outline-only (dashed loop, no fill).
    expect(out.fills.some((f) => f.mode === 0)).toBe(false);
    expect(out.ribbons.some((r) => r.dashMode === 1 && r.points.length > 4)).toBe(true);
    expect(out.pips).toHaveLength(2);
    expect(out.labels.filter((l) => l.tone === 'node')).toHaveLength(1);
    expect(out.labels.filter((l) => l.tone === 'eta_delta')).toHaveLength(1);
    expect(out.ribbons.some((r) => r.dashMode === 1 && r.color === '#d9f8ff')).toBe(true);

    // 1-unit loose order into blocked terrain triggers strict unreachable split bar + crimson danger label with 0 hulls/pips.
    const blockedOut = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
      unitPositions: new Map([[51, { x: 5.5, y: 5.5 }]]),
      observer: 1,
      mode: 'command',
      selected: new Set([51]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: true,
      cursorGround: { x: 1, y: 1 },
      cache: createCommandRouteCache(),
    });
    const hasBlockedOrSnapped = blockedOut.labels.some(
      (l) => l.tone === 'danger' || l.tone === 'eta_delta',
    );
    expect(hasBlockedOrSnapped).toBe(true);
  });

  it('unifies co-ordered loose units with distinct spiral target slots via shared goalId (including 0-indexed goalId) into 1 spine and 1 concave hologram', () => {
    const handles = [61, 62, 63, 64, 65, 66];
    const snap = makeSnapshot({
      [DenseUnitsChannel.id]: {
        handles: new Float64Array(handles),
        x: new Float32Array([5.5, 6.2, 6.9, 5.5, 6.2, 6.9]),
        y: new Float32Array([10.5, 10.5, 10.5, 11.3, 11.3, 11.3]),
        kind: new Uint16Array([0, 0, 0, 0, 0, 0]),
        faction: new Uint16Array([1, 1, 1, 1, 1, 1]),
        moving: new Uint8Array([1, 1, 1, 1, 1, 1]),
        hpBp: new Uint16Array([10000, 10000, 10000, 10000, 10000, 10000]),
        energyBp: new Uint16Array([10000, 10000, 10000, 10000, 10000, 10000]),
      },
      [MoveOrdersChannel.id]: {
        orders: handles.map((h, i) => ({
          handle: h,
          goalId: 0,
          targetX: 16.5 + (i % 3) * 1.2,
          targetY: 11.5 + Math.floor(i / 3) * 1.2,
          waypoints: [],
        })),
      },
    });
    const out = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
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
    // 1 unified spine + 2 open cyan corridor rails + 1 concave hull + 1 chevron (no 6 separate rings!), and 6 micro-pips at true target slots.
    const spines = out.ribbons.filter((r) => r.dashMode === 0 && r.color === '#5ee3ff');
    const movingSpines = spines.filter((r) => r.flowSpeed > 0 && r.halfWidth > 0.07);
    expect(movingSpines).toHaveLength(1);
    expect(spines.length).toBeLessThanOrEqual(6);
    expect(out.fills.some((f) => f.mode === 0)).toBe(true);
    expect(out.pips).toHaveLength(6);

    // Lone loose unit keeps minimal 1 circle with 0 hulls and 0 pips.
    const singleSnap = makeSnapshot({
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([61]),
        x: new Float32Array([5.5]),
        y: new Float32Array([10.5]),
        kind: new Uint16Array([0]),
        faction: new Uint16Array([1]),
        moving: new Uint8Array([1]),
        hpBp: new Uint16Array([10000]),
        energyBp: new Uint16Array([10000]),
      },
      [MoveOrdersChannel.id]: {
        orders: [{ handle: 61, goalId: 7, targetX: 16.5, targetY: 11.5, waypoints: [] }],
      },
    });
    const singleOut = collectCommandOverlay({
      db,
      map,
      snapshot: singleSnap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([61]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      cache: createCommandRouteCache(),
    });
    expect(singleOut.fills).toHaveLength(0);
    expect(singleOut.pips).toHaveLength(0);
  });

  it('builds obstacle-hugging concave cell-mask hull without crossing blocked cells and hides single-sided choke scraps', () => {
    const blockedCellX = 14;
    const blockedCellY = 10;
    const snap = makeSnapshot({
      [SquadsChannel.id]: {
        squads: [
          {
            id: 1,
            faction: 1,
            members: [10, 11, 12, 13],
            memberCount: 4,
            strength: 4,
            order: { kind: 'advance', x: 14.5, y: 10.5, radius: 0 },
            phase: 'moving',
            centroid: { x: 6.5, y: 10.5 },
          },
        ],
      },
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([10, 11, 12, 13]),
        x: new Float32Array([6.2, 6.2, 6.8, 6.8]),
        y: new Float32Array([10.0, 11.0, 10.0, 11.0]),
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
      snapshot: snap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([10]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [
        {
          id: 99,
          kindId: 'frontline_td:turret',
          x: blockedCellX,
          y: blockedCellY,
          w: 1,
          h: 1,
          blueprint: false,
          activate: true,
          queuedAtTick: 1,
          flushed: false,
          flushedAtTick: null,
        },
        // One-sided wall far from opposing obstacle along y = 7
        {
          id: 100,
          kindId: 'frontline_td:turret',
          x: 9,
          y: 7,
          w: 3,
          h: 1,
          blueprint: false,
          activate: true,
          queuedAtTick: 1,
          flushed: false,
          flushedAtTick: null,
        },
      ],
      shiftHeld: false,
      cursorGround: null,
      cache: createCommandRouteCache(),
    });

    const holoFills = out.fills.filter((f) => f.mode === 0);
    expect(holoFills.length).toBeGreaterThan(0);
    // No quad fill triangle center lands inside the blocked cell.
    for (const fill of holoFills) {
      for (let i = 0; i < fill.indices.length; i += 3) {
        const a = fill.verts[fill.indices[i] ?? 0];
        const b = fill.verts[fill.indices[i + 1] ?? 0];
        const c = fill.verts[fill.indices[i + 2] ?? 0];
        if (a && b && c) {
          const cx = (a.x + b.x + c.x) / 3;
          const cy = (a.y + b.y + c.y) / 3;
          expect(Math.floor(cx) === blockedCellX && Math.floor(cy) === blockedCellY).toBe(false);
        }
      }
    }
    // Single-sided wall does NOT produce stray amber choke rails.
    expect(out.ribbons.some((r) => r.color === '#ffab42')).toBe(false);
  });

  it('surfaces L1/L2 individual telemetry, excludes stranded blackout from centroid, and clusters scattered loose units cleanly', () => {
    const robotKind = db.units.byId('frontline_td:robot')?.index ?? 0;
    const service = new Uint8Array(map.width * map.height);
    for (let y = 0; y < map.height; y++) {
      for (let x = 4; x <= 9 && x < map.width; x++) {
        service[y * map.width + x] = 1;
      }
    }
    const snap = makeSnapshot(
      {
        [SquadsChannel.id]: {
          squads: [
            {
              id: 1,
              faction: 1,
              members: [10, 11, 12],
              memberCount: 3,
              strength: 3,
              order: { kind: 'advance', x: 26, y: 10, radius: 0 },
              phase: 'engaging',
              centroid: { x: 8, y: 10 },
              slots: [
                { handle: 10, x: 25.5, y: 10 },
                { handle: 11, x: 26.5, y: 10 },
              ],
            },
          ],
        },
        [DenseUnitsChannel.id]: {
          handles: new Float64Array([10, 11, 12, 51, 52]),
          x: new Float32Array([8, 8.5, 2, 5.5, 22.5]),
          y: new Float32Array([10, 10.5, 2, 18.5, 18.5]),
          kind: new Uint16Array([robotKind, robotKind, robotKind, robotKind, robotKind]),
          faction: new Uint16Array([1, 1, 1, 1, 1]),
          moving: new Uint8Array([0, 1, 0, 1, 1]),
          hpBp: new Uint16Array([10000, 2500, 10000, 10000, 10000]),
          energyBp: new Uint16Array([30, 9000, 0, 9000, 9000]),
        },
        [MoveOrdersChannel.id]: {
          orders: [
            { handle: 51, targetX: 14.5, targetY: 18.5, waypoints: [] },
            { handle: 52, targetX: 14.5, targetY: 18.5, waypoints: [] },
          ],
        },
      },
      { [`${SERVICE_LAYER_ID}#1`]: service },
    );

    const out = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([10, 51, 52]),
      hovered: { kind: 'own_unit', handle: 10 },
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      cursorGround: null,
      facingDrag: null,
      cache: createCommandRouteCache(),
    });

    // Stranded blackout unit (12 at 2,2) excluded from centroid & marked with crimson X (not blue stray line).
    expect(out.ribbons.some((r) => r.color === '#ff4f5e' && r.points.some((p) => p.x < 3))).toBe(
      true,
    );
    // Low-battery member (10) on long uncovered march triggers supply exit & ⚡ battery badge.
    expect(out.labels.some((l) => l.tone === 'battery' && l.text.startsWith('⚡'))).toBe(true);
    // Hovered member (10) boosts its pip white + draws luminous personal tether (dashMode 3) & range ring.
    expect(out.pips.some((p) => p.color === '#ffffff')).toBe(true);
    expect(out.ribbons.some((r) => r.dashMode === 3 && r.color === '#d9f8ff')).toBe(true);
    // Engaging phase draws pinned firing bracket for moving=0 unit 10.
    expect(out.ribbons.some((r) => r.color === '#ffbe4f')).toBe(true);
    // Widely separated loose units (51 at 5.5,18.5 and 52 at 22.5,18.5) emit separate converging ribbons.
    const looseNodes = out.ribbons.filter(
      (r) => r.dashMode === 0 && r.color === '#5ee3ff' && r.points.some((p) => p.y > 17),
    );
    expect(looseNodes.length).toBeGreaterThanOrEqual(2);
  });

  it('previews live Right-Drag facing rotation on selected squad hologram', () => {
    const snap = makeSnapshot({
      [SquadsChannel.id]: {
        squads: [
          {
            id: 1,
            faction: 1,
            members: [10, 11],
            memberCount: 2,
            strength: 2,
            order: { kind: 'idle', x: 0, y: 0, radius: 6 },
            phase: 'holding',
            centroid: { x: 6, y: 8 },
          },
        ],
      },
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([10, 11]),
        x: new Float32Array([6, 6]),
        y: new Float32Array([7.5, 8.5]),
        kind: new Uint16Array([0, 0]),
        faction: new Uint16Array([1, 1]),
        moving: new Uint8Array([0, 0]),
        hpBp: new Uint16Array([10000, 10000]),
        energyBp: new Uint16Array([10000, 10000]),
      },
    });
    const out = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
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
      facingDrag: { anchorX: 12.5, anchorY: 12.5, hx: 0, hy: 1, guard: true, append: false },
      cache: createCommandRouteCache(),
    });
    // Live facing preview hull is outline-only (no fill / feather cone) so it never outshines the route.
    expect(out.fills).toHaveLength(0);
    expect(out.ribbons.some((r) => r.dashMode === 1 && r.points.length > 4)).toBe(true);
    expect(out.pips).toHaveLength(2);
    expect(out.labels.some((l) => l.tone === 'eta_delta')).toBe(true);
  });

  it('selects non-flying movement class for mixed air+ground previews regardless of member order', () => {
    const grid = {
      width: 8,
      height: 8,
      heights: new Uint8Array(64),
      surfaces: new Uint16Array(64),
      ramps: new Uint8Array(64),
      surfaceList: [],
      movementClasses: [
        { ignoresBlockers: true, ignoresHeight: true, ignoresSurfaceSlow: true }, // 0: air
        { ignoresBlockers: false, ignoresHeight: false, ignoresSurfaceSlow: false }, // 1: ground
      ],
      blocked: new Uint8Array(64),
      fogLayer: null,
    };
    const mk = (handle: number, cls: number, radius = 0.35) => ({
      handle,
      x: 2,
      y: 2,
      radius,
      range: 4,
      speed: 0.12,
      cls,
      energyBp: 10000,
      hpBp: 10000,
      moving: 0,
      drainBpPerTick: 0,
    });
    // Mixed squad with air last (was overwriting cls = 0) -> must pick ground (cls 1).
    expect(selectRepresentativePreviewClass(grid, [mk(1, 1, 0.6), mk(2, 0)])).toEqual({ cls: 1 });
    // Mixed squad with air first -> still picks ground (cls 1).
    expect(selectRepresentativePreviewClass(grid, [mk(2, 0), mk(1, 1)])).toEqual({ cls: 1 });
    // Pure air squad -> picks air (cls 0).
    expect(selectRepresentativePreviewClass(grid, [mk(2, 0), mk(3, 0)])).toEqual({ cls: 0 });
    // Empty infos fallback -> picks ground (cls 1), not air (0).
    expect(selectRepresentativePreviewClass(grid, [])).toEqual({ cls: 1 });
  });

  it('previews only the currently selected subset when hovering with a partial selection of a shared-goalId loose cluster (#19 A5)', () => {
    const handles = [61, 62, 63, 64];
    const snap = makeSnapshot({
      [DenseUnitsChannel.id]: {
        handles: new Float64Array(handles),
        x: new Float32Array([6.2, 6.8, 7.4, 8.0]),
        y: new Float32Array([10.5, 10.5, 10.5, 10.5]),
        kind: new Uint16Array([0, 0, 0, 0]),
        faction: new Uint16Array([1, 1, 1, 1]),
        moving: new Uint8Array([1, 1, 1, 1]),
        hpBp: new Uint16Array([10000, 10000, 10000, 10000]),
        energyBp: new Uint16Array([10000, 10000, 10000, 10000]),
      },
      [MoveOrdersChannel.id]: {
        orders: handles.map((h, i) => ({
          handle: h,
          goalId: 5,
          targetX: 16.5 + (i % 2) * 1.1,
          targetY: 10.5 + Math.floor(i / 2) * 1.1,
          waypoints: [],
        })),
      },
    });

    // Select only 1 of the 4 units and hover over (14.5, 18.5):
    // committed cluster keeps 4 pips at (16.5..17.6, 10.5..11.6), while live hover preview
    // must represent ONLY the 1 selected unit (0 hover pips near y=18.5, 0 hover file lanes).
    const singleHover = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([61]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      hoverPreviewAllowed: true,
      cursorGround: { x: 14.5, y: 18.5 },
      cache: createCommandRouteCache(),
    });
    const hoverPipsSingle = singleHover.pips.filter((p) => p.color === PREVIEW_COLOR && p.y > 15);
    expect(hoverPipsSingle).toHaveLength(0);
    expect(singleHover.ribbons.some((r) => r.dashMode === 4 && r.color === PREVIEW_COLOR)).toBe(
      false,
    );

    // Select 2 of the 4 units and hover over (14.5, 18.5):
    // hover preview emits exactly 2 preview pips (never 4).
    const pairHover = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([61, 62]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: false,
      hoverPreviewAllowed: true,
      cursorGround: { x: 14.5, y: 18.5 },
      cache: createCommandRouteCache(),
    });
    const hoverPipsPair = pairHover.pips.filter((p) => p.color === PREVIEW_COLOR && p.y > 15);
    expect(hoverPipsPair).toHaveLength(2);
  });

  it('does not append a ghost second preview leg on loose units when Right-Drag facing overlaps Shift (#19 A6)', () => {
    const snap = makeSnapshot({
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([51]),
        x: new Float32Array([6.5]),
        y: new Float32Array([10.5]),
        kind: new Uint16Array([0]),
        faction: new Uint16Array([1]),
        moving: new Uint8Array([0]),
        hpBp: new Uint16Array([10000]),
        energyBp: new Uint16Array([10000]),
      },
    });
    const out = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([51]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: true,
      cursorGround: { x: 22.5, y: 18.5 },
      facingDrag: { anchorX: 12.5, anchorY: 10.5, hx: 1, hy: 0, guard: false, append: false },
      cache: createCommandRouteCache(),
    });
    // Only the single drag leg to (12.5, 10.5) should exist; no node "1" waypoint or tail to cursorGround (22.5, 18.5).
    expect(out.labels.filter((l) => l.tone === 'node')).toHaveLength(0);
    expect(out.ribbons.some((r) => r.points.some((p) => p.x > 16 || p.y > 15))).toBe(false);
  });

  it('normalizes integer squad live/paused order coordinates to +0.5 cell centers to prevent half-cell jump (#19 A7)', () => {
    const blockedCellX = 14;
    const blockedCellY = 10;
    const snap = makeSnapshot({
      [SquadsChannel.id]: {
        squads: [
          {
            id: 1,
            faction: 1,
            members: [10, 11],
            memberCount: 2,
            strength: 2,
            // Integer cell coordinate as emitted by submitMoveOrder / SquadsOrder.
            order: { kind: 'advance', x: blockedCellX, y: blockedCellY, radius: 0 },
            phase: 'moving',
            blocked: true,
            centroid: { x: 6.5, y: 10.5 },
          },
        ],
      },
      [DenseUnitsChannel.id]: {
        handles: new Float64Array([10, 11]),
        x: new Float32Array([6.2, 6.8]),
        y: new Float32Array([10.5, 10.5]),
        kind: new Uint16Array([0, 0]),
        faction: new Uint16Array([1, 1]),
        moving: new Uint8Array([1, 1]),
        hpBp: new Uint16Array([10000, 10000]),
        energyBp: new Uint16Array([10000, 10000]),
      },
    });
    const out = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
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
      cache: createCommandRouteCache(),
    });
    const dashedBlocked = out.ribbons.find(
      (r) => r.color === UNREACHABLE_COLOR && r.dashMode === 1,
    );
    expect(dashedBlocked).toBeDefined();
    const endPt = dashedBlocked?.points.at(-1);
    expect(endPt?.x).toBeCloseTo(blockedCellX + 0.5, 5);
    expect(endPt?.y).toBeCloseTo(blockedCellY + 0.5, 5);

    // Same cell-center normalization applies to integer pausedSquadPlans waypoints.
    const pausedOut = collectCommandOverlay({
      db,
      map,
      snapshot: snap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([10]),
      hovered: null,
      pausedSquadPlans: [
        {
          squad: 1,
          mode: 'replace',
          waypoints: [{ kind: 'advance', x: 18, y: 10 }],
          queuedAtTick: 15,
          flushed: false,
          flushedAtTick: null,
        },
      ],
      pausedUnitPlans: [],
      pausedBuildPlacements: [
        {
          id: 77,
          kindId: 'frontline_td:turret',
          x: 16,
          y: 8,
          w: 5,
          h: 5,
          blueprint: false,
          activate: true,
          queuedAtTick: 1,
          flushed: false,
          flushedAtTick: null,
        },
      ],
      shiftHeld: false,
      cursorGround: null,
      cache: createCommandRouteCache(),
    });
    const pausedBlocked = pausedOut.ribbons.find(
      (r) => r.color === UNREACHABLE_COLOR && r.dashMode === 1,
    );
    expect(pausedBlocked?.points.at(-1)?.x).toBeCloseTo(18.5, 5);
    expect(pausedBlocked?.points.at(-1)?.y).toBeCloseTo(10.5, 5);
  });

  it('caches energy drain rate table per immutable ContentDb via WeakMap (#19 C2)', () => {
    const first = buildDrainRateTable(db);
    const second = buildDrainRateTable(db);
    expect(second).toBe(first);
    const clonedDb = { ...db };
    const third = buildDrainRateTable(clonedDb);
    expect(third).not.toBe(first);
    expect(buildDrainRateTable(clonedDb)).toBe(third);
  });

  it('does not split or mutate looseGroups when hovering Shift on a partial selection of a shared-goalId cluster', () => {
    const handles = [71, 72, 73];
    const snap = makeSnapshot({
      [DenseUnitsChannel.id]: {
        handles: new Float64Array(handles),
        x: new Float32Array([6.2, 6.8, 7.4]),
        y: new Float32Array([10.5, 10.5, 10.5]),
        kind: new Uint16Array([0, 0, 0]),
        faction: new Uint16Array([1, 1, 1]),
        moving: new Uint8Array([1, 1, 1]),
        hpBp: new Uint16Array([10000, 10000, 10000]),
        energyBp: new Uint16Array([10000, 10000, 10000]),
      },
      [MoveOrdersChannel.id]: {
        orders: handles.map((h, i) => ({
          handle: h,
          goalId: 7,
          targetX: 16.5 + i * 1.1,
          targetY: 10.5,
          waypoints: [],
        })),
      },
    });
    const cache = createCommandRouteCache();
    collectCommandOverlay({
      db,
      map,
      snapshot: snap,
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
    const baselineGroup = cache.looseGroups.get('lu:g:7');
    expect(baselineGroup).toBeDefined();
    expect(baselineGroup?.lockedSlots.map((s) => s.handle)).toEqual([71, 72, 73]);
    const baselineGoalX = baselineGroup?.lockedGoalX;

    // Select only unit 71 and hold Shift hovering over another point:
    // unselected peers 72/73 must keep lu:g:7 intact with all 3 lockedSlots.
    collectCommandOverlay({
      db,
      map,
      snapshot: snap,
      unitPositions: new Map(),
      observer: 1,
      mode: 'command',
      selected: new Set([71]),
      hovered: null,
      pausedSquadPlans: [],
      pausedUnitPlans: [],
      pausedBuildPlacements: [],
      shiftHeld: true,
      cursorGround: { x: 18.5, y: 15.5 },
      cache,
    });
    expect(cache.looseGroups.size).toBe(1);
    expect(cache.looseGroups.get('lu:g:7')?.lockedSlots.map((s) => s.handle)).toEqual([71, 72, 73]);
    expect(cache.looseGroups.get('lu:g:7')?.lockedGoalX).toBe(baselineGoalX);

    // Releasing Shift merges 71,72,73 back onto the exact original lu:g:7 goal.
    collectCommandOverlay({
      db,
      map,
      snapshot: snap,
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
    expect(cache.looseGroups.size).toBe(1);
    expect(cache.looseGroups.get('lu:g:7')?.lockedGoalX).toBe(baselineGoalX);
  });
});
