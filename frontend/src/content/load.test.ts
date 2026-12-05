import { describe, expect, it } from 'vitest';
import { loadContent } from './load';
import { BASE_PACK_CONTENT } from './packs';
import type { ContentSource } from './load';
import { proto01 } from './frontline_td/maps/proto_01';
import { contentId } from '../core/index';
import type { MapContent } from '../features/terrain/content';

function sourceWith(overrides: Partial<ContentSource>): ContentSource {
  return { ...BASE_PACK_CONTENT, ...overrides };
}

describe('loadContent', () => {
  it('loads the base pack and exposes registries', () => {
    const db = loadContent();
    expect(db.surfaces.list.length).toBe(6);
    expect(db.movementClasses.list).toHaveLength(2);
    expect(db.movementClasses.byId('frontline_td:air')?.index).toBe(0);
    expect(db.movementClasses.byId('frontline_td:ground')?.index).toBe(1);
    expect(db.units.byId('frontline_td:robot')?.cellsPerTick).toBeCloseTo(0.125);
    const map = db.maps.byId('frontline_td:proto_01');
    expect(map?.grid.width).toBe(96);
    expect(map?.grid.heights).toHaveLength(96 * 64);
  });

  it('assigns numeric indices by sorting full ids', () => {
    const db = loadContent();
    const ids = db.surfaces.list.map((s) => s.id);
    expect([...ids].sort()).toEqual(ids);
  });

  it('resolves surface costs into per-class arrays', () => {
    const db = loadContent();
    const airCls = db.movementClasses.byId('frontline_td:air')?.index ?? -1;
    const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? -1;
    const ground = db.surfaces.byId('frontline_td:ground');
    const rock = db.surfaces.byId('frontline_td:rock');
    expect(ground?.costs[groundCls]).toBe(10);
    expect(ground?.costs[airCls]).toBe(10);
    expect(rock?.costs[groundCls]).toBe(-1);
    expect(rock?.costs[airCls]).toBe(10);
  });

  it('reports a bad legend surface', () => {
    const map: MapContent = {
      ...proto01,
      legend: { '.': { surface: contentId('frontline_td:nope'), height: 0 } },
      rows: ['.'.repeat(96), ...proto01.rows.slice(1)],
    };
    expect(() => loadContent(sourceWith({ maps: [map] }))).toThrow(/unknown surface/);
  });

  it('reports a bad unit movement class', () => {
    const units = [
      {
        id: contentId('frontline_td:bad'),
        speed: 1,
        radius: 0.5,
        movementClass: contentId('frontline_td:flying'),
        hp: 100,
      },
    ];
    expect(() => loadContent(sourceWith({ units }))).toThrow(/unknown movement class/);
  });

  it('reports a bad surface cost class', () => {
    const surfaces = [
      {
        id: contentId('frontline_td:x'),
        costs: { 'frontline_td:flying': 5 },
        speedBp: 10000,
        color: '#000000',
      },
    ];
    expect(() => loadContent(sourceWith({ surfaces }))).toThrow(/unknown movement class/);
  });

  it('reports map row/width mismatches', () => {
    const map: MapContent = { ...proto01, rows: ['short', ...proto01.rows.slice(1)] };
    expect(() => loadContent(sourceWith({ maps: [map] }))).toThrow(/length/);
    const map2: MapContent = { ...proto01, rows: proto01.rows.slice(0, 63) };
    expect(() => loadContent(sourceWith({ maps: [map2] }))).toThrow(/expected 64 rows/);
  });

  it('collects all problems into one error', () => {
    const map: MapContent = { ...proto01, rows: proto01.rows.slice(0, 10) };
    const units = [
      {
        id: contentId('frontline_td:bad'),
        speed: 1,
        radius: 0.5,
        movementClass: contentId('frontline_td:flying'),
        hp: 100,
      },
    ];
    let message = '';
    try {
      loadContent(sourceWith({ maps: [map], units }));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain('expected 64 rows');
    expect(message).toContain('unknown movement class');
  });

  it('resolves expected build categories and rejects invalid categories', () => {
    const db = loadContent();
    expect(db.structures.byId('frontline_td:station')?.build?.category).toBe('logistics');
    expect(db.structures.byId('frontline_td:supply_depot')?.build?.category).toBe('logistics');
    expect(db.structures.byId('frontline_td:miner')?.build?.category).toBe('production');
    expect(db.structures.byId('frontline_td:power_plant')?.build?.category).toBe('production');
    expect(db.structures.byId('frontline_td:ammo_factory')?.build?.category).toBe('production');
    const refinery = db.structures.byId('frontline_td:refinery');
    expect(refinery?.build?.category).toBe('production');
    expect(refinery?.requiresUnlock).toBeUndefined();
    expect(db.structures.byId('frontline_td:turret')?.build?.category).toBe('military');
    expect(db.structures.byId('frontline_td:robot_factory')?.build?.category).toBe('military');

    const badStructures = [
      {
        id: contentId('frontline_td:bad_cat'),
        footprint: { w: 1, h: 1 },
        visual: { height: 1 },
        build: {
          cost: { 'frontline_td:material': 10 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
          category: 'invalid_category',
        },
      },
    ];
    expect(() => loadContent(sourceWith({ structures: badStructures }))).toThrow(
      /must be one of logistics, production, military/,
    );

    const defaultStructures = [
      {
        id: contentId('frontline_td:default_cat'),
        footprint: { w: 1, h: 1 },
        visual: { height: 1 },
        build: {
          cost: { 'frontline_td:material': 10 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
        },
      },
    ];
    const defaultDb = loadContent(
      sourceWith({
        structures: defaultStructures,
      }),
    );
    expect(defaultDb.structures.byId('frontline_td:default_cat')?.build?.category).toBe(
      'production',
    );
  });

  it('derives sorted deduplicated capability tags and preserves requiresUnlock', () => {
    const baseDb = loadContent();
    expect(baseDb.units.byId('frontline_td:robot')?.tags).toEqual([
      'frontline_td:domain.ground',
      'frontline_td:kind.unit',
      'frontline_td:move.ground',
      'frontline_td:robot',
      'frontline_td:role.combat',
    ]);
    expect(baseDb.units.byId('frontline_td:raider')?.tags).toEqual([
      'frontline_td:domain.ground',
      'frontline_td:kind.unit',
      'frontline_td:move.ground',
      'frontline_td:raider',
      'frontline_td:role.combat',
      'frontline_td:role.interceptor',
    ]);
    expect(baseDb.structures.byId('frontline_td:main_base')?.tags).toEqual([
      'frontline_td:domain.ground',
      'frontline_td:kind.structure',
      'frontline_td:main_base',
      'frontline_td:role.core',
      'frontline_td:role.logistics',
      'frontline_td:role.producer',
    ]);
    expect(baseDb.structures.byId('frontline_td:turret')?.tags).toEqual([
      'frontline_td:cat.military',
      'frontline_td:domain.ground',
      'frontline_td:kind.structure',
      'frontline_td:role.combat',
      'frontline_td:role.turret',
      'frontline_td:turret',
    ]);
    expect(baseDb.units.byId('frontline_td:robot')?.requiresUnlock).toBeUndefined();
    expect(baseDb.structures.byId('frontline_td:turret')?.requiresUnlock).toBeUndefined();

    const customUnits = [
      {
        id: contentId('frontline_td:custom_scout'),
        speed: 2,
        radius: 0.4,
        movementClass: contentId('frontline_td:ground'),
        hp: 30,
        tags: [
          contentId('frontline_td:zz_custom'),
          contentId('frontline_td:kind.unit'),
          contentId('frontline_td:aa_custom'),
          contentId('frontline_td:aa_custom'),
        ],
        requiresUnlock: contentId('frontline_td:unlock.scout'),
      },
    ];
    const customStructures = [
      {
        id: contentId('frontline_td:custom_node'),
        footprint: { w: 2, h: 2 },
        visual: { height: 1 },
        node: { connect: 10, service: 4, vehicles: 2 },
        build: {
          cost: { 'frontline_td:material': 10 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
          category: 'logistics',
        },
        tags: [
          contentId('frontline_td:zz_tag'),
          contentId('frontline_td:role.logistics'),
          contentId('frontline_td:aa_tag'),
        ],
        requiresUnlock: contentId('frontline_td:unlock.node'),
      },
      {
        id: contentId('frontline_td:wall'),
        footprint: { w: 1, h: 1 },
        visual: { height: 1 },
        hp: 500,
        build: {
          cost: { 'frontline_td:material': 5 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
          category: 'military',
        },
        tags: [contentId('frontline_td:role.wall')],
      },
      {
        id: contentId('frontline_td:untagged_military'),
        footprint: { w: 1, h: 1 },
        visual: { height: 1 },
        hp: 300,
        build: {
          cost: { 'frontline_td:material': 5 },
          time: 1,
          demolishTime: 1,
          salvageBp: 5000,
          category: 'military',
        },
      },
    ];
    const customDb = loadContent(
      sourceWith({
        units: customUnits,
        structures: customStructures,
      }),
    );
    const scout = customDb.units.byId('frontline_td:custom_scout');
    expect(scout?.tags).toEqual([
      'frontline_td:aa_custom',
      'frontline_td:custom_scout',
      'frontline_td:domain.ground',
      'frontline_td:kind.unit',
      'frontline_td:move.ground',
      'frontline_td:zz_custom',
    ]);
    expect(scout?.requiresUnlock).toBe('frontline_td:unlock.scout');

    const node = customDb.structures.byId('frontline_td:custom_node');
    expect(node?.tags).toEqual([
      'frontline_td:aa_tag',
      'frontline_td:cat.logistics',
      'frontline_td:custom_node',
      'frontline_td:domain.ground',
      'frontline_td:kind.structure',
      'frontline_td:role.logistics',
      'frontline_td:zz_tag',
    ]);
    expect(node?.requiresUnlock).toBe('frontline_td:unlock.node');

    expect(customDb.structures.byId('frontline_td:wall')?.tags).toContain('frontline_td:role.wall');
    expect(customDb.structures.byId('frontline_td:untagged_military')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
    expect(baseDb.structures.byId('frontline_td:robot_factory')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
    expect(baseDb.structures.byId('frontline_td:turret')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
    expect(baseDb.structures.byId('frontline_td:station')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
    expect(baseDb.structures.byId('frontline_td:supply_depot')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
    expect(baseDb.structures.byId('frontline_td:main_base')?.tags).not.toContain(
      'frontline_td:role.wall',
    );
  });
});

describe('proto_01 outpost points (M5 batch A)', () => {
  const db = loadContent();
  const map = db.maps.byId('frontline_td:proto_01');
  const outpost = db.structures.byId('frontline_td:outpost');
  const hive = db.structures.byId('frontline_td:hive');
  const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? -1;
  if (map === undefined || outpost === undefined || hive === undefined) {
    throw new Error('base pack map/outpost/hive missing');
  }
  const hivePoint = map.points['enemy_north'];
  const hiveCentre = {
    x: (hivePoint?.x ?? 0) + hive.footprint.w / 2,
    y: (hivePoint?.y ?? 0) + hive.footprint.h / 2,
  };

  it('exposes the three outpost points with valid 3x3 footprints', () => {
    for (const name of ['outpost_south', 'outpost_west', 'outpost_east'] as const) {
      const p = map.points[name];
      expect(p, `${name} point`).toBeDefined();
      const point = p ?? { x: 0, y: 0 };
      const cx = point.x + 1.5;
      const cy = point.y + 1.5;
      // Outside the hive exclusion radius (16 cells); squared distance,
      // purity-zone-safe (no Math.hypot).
      const dhx = cx - hiveCentre.x;
      const dhy = cy - hiveCentre.y;
      const r = hive.exclusion ?? 0;
      expect(dhx * dhx + dhy * dhy, `${name} outside hive exclusion`).toBeGreaterThan(r * r);
      let h0 = -1;
      for (let dy = 0; dy < 3; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          const x = point.x + dx;
          const y = point.y + dy;
          const idx = y * map.grid.width + x;
          const surface = db.surfaces.byIndex(map.grid.surfaces[idx] ?? 0);
          // Flat, ground-passable, no ramp, not on a deposit field.
          expect(
            surface && (surface.costs[groundCls] ?? -1) >= 0,
            `${name} cell ${x},${y} passable`,
          ).toBe(true);
          expect(map.grid.ramps[idx], `${name} cell ${x},${y} off ramps`).toBe(0);
          expect(surface?.deposit, `${name} cell ${x},${y} not ore`).toBeUndefined();
          const h = map.grid.heights[idx] ?? -1;
          if (h0 < 0) {
            h0 = h;
          }
          expect(h, `${name} cell ${x},${y} flat`).toBe(h0);
        }
      }
    }
  });

  it('outpost content carries capture and exclusion profiles', () => {
    expect(outpost.footprint).toEqual({ w: 3, h: 3 });
    expect(outpost.build).toBeUndefined();
    expect(outpost.exclusion).toBe(12);
    expect(outpost.capture).toEqual({
      radius: 4,
      radiusSq: 16,
      ticks: 600,
      rebuildTicks: 400,
      rebuildStartHpBp: 5000,
      rebuildCostBp: 0,
    });
    expect(hive.exclusion).toBe(16);
  });

  it('rejects capture.rebuildCostBp > 0 when build profile is absent', () => {
    const badStructures = BASE_PACK_CONTENT.structures.map((s) =>
      s.id === contentId('frontline_td:outpost') && 'capture' in s
        ? { ...s, capture: { ...s.capture, rebuildCostBp: 5000 } }
        : s,
    );
    expect(() => loadContent(sourceWith({ structures: badStructures }))).toThrow(
      /rebuildCostBp > 0 without a build profile/,
    );
  });
});

describe('canyon_02 map and footprints', () => {
  const db = loadContent();
  const map = db.maps.byId('frontline_td:canyon_02');
  const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? -1;
  const outpost = db.structures.byId('frontline_td:outpost');
  const hive = db.structures.byId('frontline_td:hive');
  const mainBase = db.structures.byId('frontline_td:main_base');
  const depot = db.structures.byId('frontline_td:supply_depot');
  if (
    map === undefined ||
    outpost === undefined ||
    hive === undefined ||
    mainBase === undefined ||
    depot === undefined
  ) {
    throw new Error('base pack canyon_02 or required structures missing');
  }

  function assertFlatGroundFootprint(
    label: string,
    point: { x: number; y: number },
    w: number,
    h: number,
    targetMap: NonNullable<typeof map>,
  ): void {
    expect(point.x, `${label} x>=0`).toBeGreaterThanOrEqual(0);
    expect(point.y, `${label} y>=0`).toBeGreaterThanOrEqual(0);
    expect(point.x + w, `${label} x+w<=width`).toBeLessThanOrEqual(targetMap.width);
    expect(point.y + h, `${label} y+h<=height`).toBeLessThanOrEqual(targetMap.height);
    let h0 = -1;
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const x = point.x + dx;
        const y = point.y + dy;
        const idx = y * targetMap.grid.width + x;
        const surface = db.surfaces.byIndex(targetMap.grid.surfaces[idx] ?? 0);
        expect(
          surface && (surface.costs[groundCls] ?? -1) >= 0,
          `${label} cell ${x},${y} passable`,
        ).toBe(true);
        expect(targetMap.grid.ramps[idx], `${label} cell ${x},${y} off ramps`).toBe(0);
        expect(surface?.deposit, `${label} cell ${x},${y} not ore`).toBeUndefined();
        const ch = targetMap.grid.heights[idx] ?? -1;
        if (h0 < 0) {
          h0 = ch;
        }
        expect(ch, `${label} cell ${x},${y} flat`).toBe(h0);
      }
    }
  }

  it('registers all four maps in canonical alphabetical order', () => {
    expect(db.maps.list.map((m) => m.id)).toEqual([
      'frontline_td:archipelago_04',
      'frontline_td:canyon_02',
      'frontline_td:citadel_03',
      'frontline_td:proto_01',
    ]);
    expect(map.width).toBe(96);
    expect(map.height).toBe(64);
    expect(map.points['enemy_rally']).toBeDefined();
  });

  it('validates all start structure footprints have zero overlaps and passable flat ground', () => {
    const placements = [
      { label: 'player_start', point: map.points['player_start'], def: mainBase },
      { label: 'border_south_supply', point: map.points['border_south_supply'], def: depot },
      { label: 'enemy_north', point: map.points['enemy_north'], def: hive },
      { label: 'outpost_north', point: map.points['outpost_north'], def: outpost },
      { label: 'outpost_south', point: map.points['outpost_south'], def: outpost },
      { label: 'outpost_center', point: map.points['outpost_center'], def: outpost },
    ] as const;

    const rects: { label: string; x: number; y: number; w: number; h: number }[] = [];
    for (const p of placements) {
      expect(p.point, `${p.label} defined`).toBeDefined();
      const pt = p.point ?? { x: 0, y: 0 };
      assertFlatGroundFootprint(p.label, pt, p.def.footprint.w, p.def.footprint.h, map);
      const rect = { label: p.label, x: pt.x, y: pt.y, w: p.def.footprint.w, h: p.def.footprint.h };
      for (const prev of rects) {
        const overlaps =
          rect.x < prev.x + prev.w &&
          rect.x + rect.w > prev.x &&
          rect.y < prev.y + prev.h &&
          rect.y + rect.h > prev.y;
        expect(overlaps, `${rect.label} overlaps ${prev.label}`).toBe(false);
      }
      rects.push(rect);
    }

    const hivePt = map.points['enemy_north'] ?? { x: 0, y: 0 };
    const hiveCx = hivePt.x + hive.footprint.w / 2;
    const hiveCy = hivePt.y + hive.footprint.h / 2;
    const hiveEx = hive.exclusion ?? 0;
    const opEx = outpost.exclusion ?? 0;
    const outpostCenters: { name: string; cx: number; cy: number }[] = [];
    for (const name of ['outpost_north', 'outpost_south', 'outpost_center'] as const) {
      const pt = map.points[name] ?? { x: 0, y: 0 };
      const cx = pt.x + outpost.footprint.w / 2;
      const cy = pt.y + outpost.footprint.h / 2;
      const dhx = cx - hiveCx;
      const dhy = cy - hiveCy;
      expect(dhx * dhx + dhy * dhy, `${name} outside hive exclusion`).toBeGreaterThan(
        hiveEx * hiveEx,
      );
      for (const other of outpostCenters) {
        const dx = cx - other.cx;
        const dy = cy - other.cy;
        expect(dx * dx + dy * dy, `${name} outside ${other.name} exclusion`).toBeGreaterThan(
          opEx * opEx,
        );
      }
      outpostCenters.push({ name, cx, cy });
    }
  });

  it('connects player_start to all enemy and outpost points across the dual-canyon chokepoint', () => {
    const start = map.points['player_start'] ?? { x: 0, y: 0 };
    const isPassable = (x: number, y: number): boolean => {
      if (x < 0 || y < 0 || x >= map.width || y >= map.height) return false;
      const idx = y * map.width + x;
      const surface = db.surfaces.byIndex(map.grid.surfaces[idx] ?? 0);
      return surface !== undefined && (surface.costs[groundCls] ?? -1) >= 0;
    };
    const canStep = (x0: number, y0: number, x1: number, y1: number): boolean => {
      if (!isPassable(x1, y1)) return false;
      const h0 = map.grid.heights[y0 * map.width + x0] ?? 0;
      const h1 = map.grid.heights[y1 * map.width + x1] ?? 0;
      const dh = h1 - h0;
      if (dh > 1 || dh < -1) return false;
      if (dh === 1 && map.grid.ramps[y0 * map.width + x0] !== 1) return false;
      if (dh === -1 && map.grid.ramps[y1 * map.width + x1] !== 1) return false;
      if (x0 !== x1 && y0 !== y1) {
        if (!isPassable(x1, y0) || !isPassable(x0, y1)) return false;
      }
      return true;
    };

    // Confirm central ridge blocks direct middle crossing at x=45, y=30
    expect(isPassable(45, 30)).toBe(false);

    const seen = new Set<number>([start.y * map.width + start.x]);
    const queue: { x: number; y: number }[] = [start];
    const DIRS = [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
      [1, -1],
      [1, 1],
      [-1, 1],
      [-1, -1],
    ] as const;
    while (queue.length > 0) {
      const cur = queue.pop();
      if (cur === undefined) break;
      for (const [dx, dy] of DIRS) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        const key = ny * map.width + nx;
        if (seen.has(key) || !canStep(cur.x, cur.y, nx, ny)) continue;
        seen.add(key);
        queue.push({ x: nx, y: ny });
      }
    }

    for (const ptName of [
      'border_south_supply',
      'enemy_north',
      'enemy_east',
      'enemy_rally',
      'outpost_north',
      'outpost_south',
      'outpost_center',
    ]) {
      const pt = map.points[ptName];
      expect(pt, `${ptName} exists`).toBeDefined();
      expect(seen.has((pt?.y ?? 0) * map.width + (pt?.x ?? 0)), `${ptName} reachable`).toBe(true);
    }
  });

  it('connects plateau ramps independently through north and south canyon lanes with 2x2 heavy clearance around blocked structures', () => {
    const blocked = new Uint8Array(map.width * map.height);
    const placements = [
      { pt: map.points['player_start'], def: mainBase },
      { pt: map.points['border_south_supply'], def: depot },
      { pt: map.points['enemy_north'], def: hive },
      { pt: map.points['outpost_north'], def: outpost },
      { pt: map.points['outpost_south'], def: outpost },
      { pt: map.points['outpost_center'], def: outpost },
    ];
    for (const { pt, def } of placements) {
      expect(pt).toBeDefined();
      if (pt === undefined) continue;
      for (let dy = 0; dy < def.footprint.h; dy += 1) {
        for (let dx = 0; dx < def.footprint.w; dx += 1) {
          blocked[(pt.y + dy) * map.width + (pt.x + dx)] = 1;
        }
      }
    }

    const edgePassable = (ax: number, ay: number, bx: number, by: number): boolean => {
      if (ax < 0 || ay < 0 || ax >= map.width || ay >= map.height) return false;
      if (bx < 0 || by < 0 || bx >= map.width || by >= map.height) return false;
      const ai = ay * map.width + ax;
      const bi = by * map.width + bx;
      if (blocked[ai] === 1 || blocked[bi] === 1) return false;
      const sa = db.surfaces.byIndex(map.grid.surfaces[ai] ?? 0);
      const sb = db.surfaces.byIndex(map.grid.surfaces[bi] ?? 0);
      if ((sa?.costs[groundCls] ?? -1) < 0 || (sb?.costs[groundCls] ?? -1) < 0) return false;
      const dh = (map.grid.heights[bi] ?? 0) - (map.grid.heights[ai] ?? 0);
      if (dh > 1 || dh < -1) return false;
      if (dh === 1 && map.grid.ramps[ai] !== 1) return false;
      if (dh === -1 && map.grid.ramps[bi] !== 1) return false;
      return true;
    };

    const heavyPassable = (x: number, y: number): boolean =>
      edgePassable(x, y, x + 1, y) &&
      edgePassable(x, y, x, y + 1) &&
      edgePassable(x + 1, y, x + 1, y + 1) &&
      edgePassable(x, y + 1, x + 1, y + 1);

    const bfsHeavy = (
      seeds: readonly { x: number; y: number }[],
      allowed: (x: number, y: number) => boolean,
    ): Set<number> => {
      const seen = new Set<number>();
      const queue: { x: number; y: number }[] = [];
      for (const s of seeds) {
        if (heavyPassable(s.x, s.y) && allowed(s.x, s.y)) {
          seen.add(s.y * map.width + s.x);
          queue.push(s);
        }
      }
      const dirs = [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const;
      while (queue.length > 0) {
        const cur = queue.shift();
        if (cur === undefined) break;
        for (const [dx, dy] of dirs) {
          const nx = cur.x + dx;
          const ny = cur.y + dy;
          const key = ny * map.width + nx;
          if (seen.has(key) || !allowed(nx, ny) || !heavyPassable(nx, ny)) continue;
          const bridgesOk =
            dx === 1
              ? edgePassable(cur.x + 1, cur.y, nx + 1, ny) &&
                edgePassable(cur.x + 1, cur.y + 1, nx + 1, ny + 1)
              : dx === -1
                ? edgePassable(cur.x, cur.y, nx, ny) && edgePassable(cur.x, cur.y + 1, nx, ny + 1)
                : dy === 1
                  ? edgePassable(cur.x, cur.y + 1, nx, ny + 1) &&
                    edgePassable(cur.x + 1, cur.y + 1, nx + 1, ny + 1)
                  : edgePassable(cur.x, cur.y, nx, ny) &&
                    edgePassable(cur.x + 1, cur.y, nx + 1, ny);
          if (!bridgesOk) continue;
          seen.add(key);
          queue.push({ x: nx, y: ny });
        }
      }
      return seen;
    };

    const rally = map.points['enemy_rally'] ?? { x: 0, y: 0 };
    const rallyKey = rally.y * map.width + rally.x;
    // Plateau start cell near main_base reaches both north (11,41) and east (24,50) ramps.
    const plateauReach = bfsHeavy([{ x: 14, y: 46 }], () => true);
    expect(plateauReach.has(41 * map.width + 11)).toBe(true);
    expect(plateauReach.has(50 * map.width + 24)).toBe(true);

    // North lane: top ramp -> north of central rock ridge -> east approach -> enemy_rally.
    const northReach = bfsHeavy([{ x: 11, y: 41 }], (x, y) => !(x >= 25 && y >= 41));
    expect(northReach.has(rallyKey)).toBe(true);

    // South lane: east ramp -> south of central rock ridge -> east approach -> enemy_rally.
    const southReach = bfsHeavy([{ x: 24, y: 50 }], (x, y) => !(x >= 25 && y <= 21));
    expect(southReach.has(rallyKey)).toBe(true);
  });
});

describe('ADR 0074 content schemas (weapons, armor, domain, factionGrant)', () => {
  it('resolves orthogonal weapon fields, unit domain/armor, and structure factionGrant', () => {
    const db = loadContent(
      sourceWith({
        units: [
          ...BASE_PACK_CONTENT.units,
          {
            id: contentId('frontline_td:test_gunship'),
            speed: 4,
            radius: 0.4,
            movementClass: contentId('frontline_td:air'),
            domain: 'air',
            hp: 80,
            armor: 5,
            weapon: {
              range: 9,
              minRange: 2,
              damage: 18,
              cooldown: 1.5,
              delivery: 'ballistic',
              projectileSpeed: 10,
              aoeRadius: 2.5,
              targetDomains: 'both',
              armorPierceBp: 3000,
              status: { kind: 'slow', duration: 2, valueBp: 4000 },
              energyDrain: 3,
            },
          },
        ],
        structures: [
          ...BASE_PACK_CONTENT.structures,
          {
            id: contentId('frontline_td:test_relay_grant'),
            footprint: { w: 2, h: 2 },
            visual: { height: 1 },
            hp: 400,
            armor: 12,
            factionGrant: {
              unlocks: [contentId('frontline_td:unlock.heavy')],
              modifiers: [
                {
                  stat: contentId('frontline_td:production.speed'),
                  op: 'rate_bp',
                  value: 2000,
                  tags: [contentId('frontline_td:kind.structure')],
                },
              ],
            },
          },
        ],
      }),
    );

    const gunship = db.units.byId('frontline_td:test_gunship');
    expect(gunship?.domain).toBe('air');
    expect(gunship?.armorMilli).toBe(5000);
    expect(gunship?.tags).toContain('frontline_td:domain.air');
    expect(gunship?.weapon).toMatchObject({
      range: 9,
      minRange: 2,
      delivery: 'ballistic',
      projectileCellsPerTick: 0.5,
      aoeRadius: 2.5,
      targetDomains: 'both',
      armorPierceBp: 3000,
      energyDrainMilli: 3000,
      status: { kind: 'slow', durationTicks: 40, valueBp: 4000 },
    });

    const relay = db.structures.byId('frontline_td:test_relay_grant');
    expect(relay?.armorMilli).toBe(12000);
    expect(relay?.factionGrant?.unlocks).toEqual(['frontline_td:unlock.heavy']);
    expect(relay?.factionGrant?.modifiers).toHaveLength(1);
  });

  it('rejects non-instant weapon without projectileSpeed and minRange >= range', () => {
    expect(() =>
      loadContent(
        sourceWith({
          units: [
            {
              id: contentId('frontline_td:bad_homing'),
              speed: 2,
              radius: 0.35,
              movementClass: contentId('frontline_td:ground'),
              hp: 50,
              weapon: {
                range: 5,
                minRange: 5,
                damage: 10,
                cooldown: 1,
                delivery: 'homing',
              },
            },
          ],
        }),
      ),
    ).toThrow(/minRange.*projectileSpeed|projectileSpeed.*minRange/s);
  });

  it('resolves Milestone B air/anti-air/armor units and tactical structures', () => {
    const db = loadContent();
    const airCls = db.movementClasses.byId('frontline_td:air');
    expect(airCls?.ignoresBlockers).toBe(true);
    expect(airCls?.ignoresHeight).toBe(true);
    expect(airCls?.ignoresSurfaceSlow).toBe(true);
    expect(airCls?.layer).toBe('air');

    expect(db.units.byId('frontline_td:interceptor_drone')?.domain).toBe('air');
    expect(db.units.byId('frontline_td:wasp')?.domain).toBe('air');
    expect(db.units.byId('frontline_td:vanguard_mech')?.armorMilli).toBe(4000);
    expect(db.units.byId('frontline_td:beetle')?.armorMilli).toBe(2000);

    expect(db.structures.byId('frontline_td:aa_battery')?.weapon?.delivery).toBe('homing');
    expect(db.structures.byId('frontline_td:mortar_battery')?.weapon?.delivery).toBe('ballistic');
    expect(db.structures.byId('frontline_td:cryo_tower')?.weapon?.status?.kind).toBe('slow');
    expect(db.structures.byId('frontline_td:tactical_radar')?.factionGrant?.modifiers).toHaveLength(
      2,
    );
    expect(db.structures.byId('frontline_td:drone_hangar')?.producer?.unitOutput).toHaveLength(1);
    expect(db.structures.byId('frontline_td:heavy_bay')?.producer?.unitOutput).toHaveLength(1);
    expect(db.structures.byId('frontline_td:spire_hive')?.core).toBe(true);
  });

  it('derives unit domain from movementClass.layer and rejects explicit domain/layer conflicts (Ab4)', () => {
    const db = loadContent(
      sourceWith({
        units: [
          ...BASE_PACK_CONTENT.units,
          {
            id: contentId('frontline_td:derived_air_unit'),
            speed: 3,
            radius: 0.35,
            movementClass: contentId('frontline_td:air'),
            hp: 50,
          },
          {
            id: contentId('frontline_td:derived_ground_unit'),
            speed: 2,
            radius: 0.35,
            movementClass: contentId('frontline_td:ground'),
            hp: 50,
          },
        ],
      }),
    );
    expect(db.units.byId('frontline_td:derived_air_unit')?.domain).toBe('air');
    expect(db.units.byId('frontline_td:derived_air_unit')?.tags).toContain(
      'frontline_td:domain.air',
    );
    expect(db.units.byId('frontline_td:derived_ground_unit')?.domain).toBe('ground');

    expect(() =>
      loadContent(
        sourceWith({
          units: [
            {
              id: contentId('frontline_td:bad_air_on_ground'),
              speed: 3,
              radius: 0.35,
              movementClass: contentId('frontline_td:ground'),
              domain: 'air',
              hp: 50,
            },
          ],
        }),
      ),
    ).toThrow(/conflicts with movement class/);

    expect(() =>
      loadContent(
        sourceWith({
          units: [
            {
              id: contentId('frontline_td:bad_ground_on_air'),
              speed: 3,
              radius: 0.35,
              movementClass: contentId('frontline_td:air'),
              domain: 'ground',
              hp: 50,
            },
          ],
        }),
      ),
    ).toThrow(/conflicts with movement class/);
  });

  it('rejects unknown factionGrant modifier stat and malformed factionGrant unlocks at load time (Ab6)', () => {
    expect(() =>
      loadContent(
        sourceWith({
          structures: [
            ...BASE_PACK_CONTENT.structures,
            {
              id: contentId('frontline_td:bad_stat_grant'),
              footprint: { w: 2, h: 2 },
              visual: { height: 1 },
              hp: 100,
              factionGrant: {
                modifiers: [
                  {
                    stat: contentId('frontline_td:nonexistent.stat'),
                    op: 'rate_bp',
                    value: 1000,
                  },
                ],
              },
            },
          ],
        }),
      ),
    ).toThrow(/unknown stat/);

    expect(() =>
      loadContent(
        sourceWith({
          structures: [
            ...BASE_PACK_CONTENT.structures,
            {
              id: contentId('frontline_td:bad_unlock_grant'),
              footprint: { w: 2, h: 2 },
              visual: { height: 1 },
              hp: 100,
              factionGrant: {
                unlocks: ['not-a-valid-content-id'],
              },
            },
          ],
        }),
      ),
    ).toThrow(/content load failed/);
  });

  it('validates citadel_03 2-tier ridge, archipelago_04 sea bridges, and neutral ruin footprints', () => {
    const db = loadContent();
    const groundCls = db.movementClasses.byId('frontline_td:ground')?.index ?? 1;
    const citadel = db.maps.byId('frontline_td:citadel_03');
    const archipelago = db.maps.byId('frontline_td:archipelago_04');
    expect(citadel).toBeDefined();
    expect(archipelago).toBeDefined();
    if (citadel === undefined || archipelago === undefined) return;

    const assertReachable = (m: typeof citadel, pointNames: readonly string[]): void => {
      const start = m.points['player_start'] ?? { x: 0, y: 0 };
      const passable = (x: number, y: number): boolean => {
        if (x < 0 || y < 0 || x >= m.width || y >= m.height) return false;
        const surf = db.surfaces.byIndex(m.grid.surfaces[y * m.width + x] ?? 0);
        return surf !== undefined && (surf.costs[groundCls] ?? -1) >= 0;
      };
      const canStep = (x0: number, y0: number, x1: number, y1: number): boolean => {
        if (!passable(x1, y1)) return false;
        const h0 = m.grid.heights[y0 * m.width + x0] ?? 0;
        const h1 = m.grid.heights[y1 * m.width + x1] ?? 0;
        const dh = h1 - h0;
        if (dh > 1 || dh < -1) return false;
        if (dh === 1 && m.grid.ramps[y0 * m.width + x0] !== 1) return false;
        if (dh === -1 && m.grid.ramps[y1 * m.width + x1] !== 1) return false;
        if (x0 !== x1 && y0 !== y1 && (!passable(x1, y0) || !passable(x0, y1))) return false;
        return true;
      };
      const seen = new Set<number>([start.y * m.width + start.x]);
      const queue = [start];
      while (queue.length > 0) {
        const cur = queue.pop();
        if (cur === undefined) break;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cur.x + dx;
            const ny = cur.y + dy;
            const key = ny * m.width + nx;
            if (!seen.has(key) && canStep(cur.x, cur.y, nx, ny)) {
              seen.add(key);
              queue.push({ x: nx, y: ny });
            }
          }
        }
      }
      for (const name of pointNames) {
        const pt = m.points[name];
        expect(pt, `${m.id} point ${name}`).toBeDefined();
        if (pt !== undefined) {
          expect(seen.has(pt.y * m.width + pt.x), `${m.id} ${name} reachable`).toBe(true);
        }
      }
    };

    const summit = citadel.points['outpost_citadel'];
    expect(summit).toBeDefined();
    if (summit !== undefined) {
      expect(citadel.grid.heights[summit.y * citadel.width + summit.x]).toBe(2);
    }
    assertReachable(citadel, [
      'border_citadel_radar',
      'enemy_north',
      'enemy_east',
      'enemy_rally',
      'outpost_citadel',
      'outpost_north_pass',
      'ruin_west_overlook',
      'ruin_south_depot',
    ]);
    assertReachable(archipelago, [
      'border_archipelago_supply',
      'enemy_north',
      'enemy_east',
      'enemy_rally',
      'outpost_north_reef',
      'outpost_center_atoll',
      'outpost_east_port',
      'ruin_north_atoll',
      'ruin_south_atoll',
    ]);
  });
});
