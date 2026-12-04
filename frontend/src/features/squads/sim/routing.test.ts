import { describe, expect, it } from 'vitest';
import { contentId, toFactionId } from '../../../core/index';
import { loadContent } from '../../../content/index';
import type { ResolvedSurface } from '../../../content/index';
import { createSimulation, Faction, InWorld } from '../../../kernel/index';
import type { SimConfig, SimModule } from '../../../kernel/index';
import { makeGrid } from '../../../testing/index';
import { createCombatModule } from '../../combat/sim/index';
import { Structure } from '../../construction/sim/index';
import { createLogisticsModule } from '../../logistics/sim/index';
import { createPathingModule } from '../../pathing/sim/index';
import type { PathingApi } from '../../pathing/sim/index';
import { CLEARANCE_STANDARD } from '../../terrain/rules/index';
import { createTerrainApi } from '../../terrain/sim/index';
import { retargetStructure, traceRoute } from './routing';
import { DEPOT, F2, structureInit } from './test-world';

const ROUTE_MAX_CELLS = 512;

interface CellDir {
  dx: number;
  dy: number;
}

function makeGridPathing(dirs: ReadonlyMap<string, CellDir>): {
  pathing: PathingApi;
  released: number[];
} {
  let nextGoal = 1;
  const released: number[] = [];
  const pathing: PathingApi = {
    acquireGoal: () => nextGoal++,
    releaseGoal: (goalId) => {
      released.push(goalId);
    },
    goalRefCount: () => 1,
    reachable: () => true,
    distanceAt: () => null,
    directionAt: (_goalId, x, y) => dirs.get(`${x},${y}`) ?? null,
    smoothDirectionAt: () => null,
    invalidateCells: () => undefined,
  };
  return { pathing, released };
}

describe('traceRoute', () => {
  it('caps a >520-cell snake corridor at ROUTE_MAX_CELLS points (1024 numbers)', () => {
    const width = 30;
    const rows = 20; // 600 cells total
    const snake: Array<[number, number]> = [];
    for (let y = 0; y < rows; y++) {
      if (y % 2 === 0) {
        for (let x = 0; x < width; x++) snake.push([x, y]);
      } else {
        for (let x = width - 1; x >= 0; x--) snake.push([x, y]);
      }
    }

    const dirs = new Map<string, CellDir>();
    for (let i = 0; i < snake.length - 1; i++) {
      const [cx, cy] = snake[i] ?? [0, 0];
      const [nx, ny] = snake[i + 1] ?? [0, 0];
      dirs.set(`${cx},${cy}`, { dx: nx - cx, dy: ny - cy });
    }
    const [gx, gy] = snake[snake.length - 1] ?? [0, 0];
    dirs.set(`${gx},${gy}`, { dx: 0, dy: 0 });

    const { pathing, released } = makeGridPathing(dirs);
    const route = traceRoute(pathing, 0, 0.5, 0.5, gx + 0.5, gy + 0.5);

    expect(route).not.toBeNull();
    expect(route?.length).toBeLessThanOrEqual(ROUTE_MAX_CELLS * 2);
    expect(route?.length).toBe(ROUTE_MAX_CELLS * 2);
    expect(route?.slice(0, 4)).toEqual([0, 0, 1, 0]);
    expect(released).toEqual([1]);
  });

  it('traces normal short routes cleanly to (tx, ty)', () => {
    const dirs = new Map<string, CellDir>([
      ['1,1', { dx: 1, dy: 0 }],
      ['2,1', { dx: 1, dy: 0 }],
      ['3,1', { dx: 0, dy: 1 }],
      ['3,2', { dx: 0, dy: 0 }],
    ]);
    const { pathing, released } = makeGridPathing(dirs);
    const route = traceRoute(pathing, 0, 1.5, 1.5, 3.5, 2.5);

    expect(route).toEqual([1, 1, 2, 1, 3, 1, 3, 2]);
    expect(released).toEqual([1]);
  });

  it('returns null and releases the goal when start is unreachable', () => {
    const { pathing, released } = makeGridPathing(new Map());
    expect(traceRoute(pathing, 0, 0.5, 0.5, 5.5, 5.5)).toBeNull();
    expect(released).toEqual([1]);
  });
});

describe('retargetStructure', () => {
  it('does not wrap horizontally across opposite map edges (H-MC-09)', () => {
    // 16x12 map split vertically by a wall at x=8; enemy 2x2 depot sits on the
    // east edge at (14, 4) (footprint covers x=14..15, y=4..5).
    // West-edge cell (0, 6) at dx=-1 previously wrapped to (15, 5) in flat coords!
    const rows = Array.from({ length: 12 }, () => '.'.repeat(8) + '#' + '.'.repeat(7));
    const db = loadContent();
    const grid = makeGrid(rows);
    const surfaces: ResolvedSurface[] = [
      { id: contentId('a:g'), index: 0, costs: [10], speedBp: 10000, color: '#000000' },
      { id: contentId('a:x'), index: 1, costs: [-1], speedBp: 10000, color: '#000000' },
    ];
    const terrain = createTerrainApi(grid, surfaces);
    const pathing = createPathingModule(terrain, 1);
    const logistics = createLogisticsModule(db, terrain, { starts: [], hasWeapon: () => false });
    const combat = createCombatModule();
    let result: { x: number; y: number } | null | undefined;
    const probeMod: SimModule = {
      id: 'frontline_td:test.retarget_wrap_probe',
      install(builder) {
        builder.onStart((ctx) => {
          ctx.spawn([[Faction, { id: F2 }], [InWorld], ...structureInit(DEPOT, 14, 4)]);
        });
        builder.system({
          id: 'frontline_td:test.retarget_wrap_probe.sys',
          phase: 'orders',
          run(ctx) {
            if (ctx.tick === 1) {
              expect(ctx.query([Structure, Faction, InWorld]).length).toBeGreaterThan(0);
              result = retargetStructure(
                ctx,
                {
                  db,
                  terrain,
                  pathing: pathing.api,
                  combat,
                  logistics,
                  energyCargo: 0,
                },
                toFactionId(1),
                0,
                0.5,
                6.5,
                CLEARANCE_STANDARD,
              );
            }
          },
        });
      },
    };
    const cfg: SimConfig = {
      seed: 1,
      factions: [{ id: toFactionId(1) }, { id: F2 }],
      relations: [{ a: toFactionId(1), b: F2, relation: 'hostile' }],
      grid: { width: grid.width, height: grid.height },
      rngStreams: [],
      controllers: [],
    };
    const sim = createSimulation(cfg, [pathing.module, logistics, combat, probeMod]);
    sim.step();
    sim.step();
    expect(result).toBeNull();
  });
});
