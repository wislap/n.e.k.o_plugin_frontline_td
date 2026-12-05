// Movement module assembly (design §7.3): steer along the pathing flow
// field, uniform-grid separation, then integrate with passability checks.
// The spatial hash is movement-internal until combat needs it (M3).
import type { EntityHandle, EntityId, Serializable } from '../../../core/index';
import { CombatDied } from '../../combat/protocol';
import { Faction } from '../../../kernel/index';
import type { SimModule, SpawnInit } from '../../../kernel/index';
import type { PathingApi } from '../../pathing/sim/index';
import type { TerrainApi } from '../../terrain/sim/index';
import { FormationGuide, MoveTarget, Mover, Position, RouteFollow, Velocity } from './components';
import { clearFormationGuide, installMovementIntents, releaseHeldGoal } from './intents';
import { makeIntegrate } from './integrate';
import {
  createRouteChainStore,
  releaseRouteFollow,
  type RouteChainStore,
  type RouteFollowView,
} from './route-chain';
import { makeSeparate } from './separate';
import { makeSteer } from './steer';
import {
  MoveOrdersChannel,
  MoveSpeed,
  type MoveOrdersSnapshot,
  type UnitMoveOrderView,
} from '../protocol';
import { MoveWaypointQueue } from './waypoint-queue';

export { MoveSpeed };

// Spawn tuples for a movable entity: callers add Faction/InWorld/UnitKind.
export function moverComponents(
  x: number,
  y: number,
  speed: number,
  radius: number,
  cls: number,
): SpawnInit {
  return [
    [Position, { x, y }],
    [Velocity, { x: 0, y: 0 }],
    [Mover, { speed, radius, cls }],
    [MoveTarget, { goal: 0, x: 0, y: 0, active: 0, stall: 0 }],
    [FormationGuide, { maxSpeed: 0, active: 0 }],
    [RouteFollow, { chain: 0, gate: 0, lane: 0, active: 0 }],
  ];
}

export function createMovementModule(terrain: TerrainApi, pathing: PathingApi): SimModule {
  const routeRefs: WeakRef<RouteChainStore>[] = [];
  terrain.onBlockedChange(() => {
    for (let i = routeRefs.length - 1; i >= 0; i--) {
      const r = routeRefs[i]?.deref();
      if (r === undefined) {
        routeRefs.splice(i, 1);
      } else {
        r.rejoinMemo.reset();
      }
    }
  });

  return {
    id: 'frontline_td:movement',
    install(builder) {
      const velW = builder.claimWriter(Velocity);
      const posW = builder.claimWriter(Position);
      const tgtW = builder.claimWriter(MoveTarget);
      const guideW = builder.claimWriter(FormationGuide);
      const routeW = builder.claimWriter(RouteFollow);
      const routes = createRouteChainStore();
      const waypointQueue = new MoveWaypointQueue();
      routeRefs.push(new WeakRef(routes));
      const separate = makeSeparate(terrain, () => velW);
      const steer = makeSteer(terrain, pathing, routes, waypointQueue, separate, {
        vel: () => velW,
        tgt: () => tgtW,
        guide: () => guideW,
        route: () => routeW,
      });
      const integrate = makeIntegrate(terrain, { pos: () => posW, vel: () => velW });
      // Mover is read-only after spawn (stats come from content).
      builder.ownComponent(Mover);
      builder.bindStat(MoveSpeed, (ctx, id) => ctx.has(Mover, id));

      builder.state('frontline_td:movement.routes', {
        save: () => {
          const out: { routes: Serializable; blocked: number[]; waypoints?: Serializable } = {
            routes: routes.save(),
            blocked: separate.saveBlocked(),
          };
          if (waypointQueue.size > 0) {
            out.waypoints = waypointQueue.save();
          }
          return out;
        },
        load: (data) => {
          const d = data as unknown as {
            routes?: Serializable;
            blocked?: number[];
            waypoints?: Serializable;
          };
          routes.load(d.routes ?? data);
          separate.loadBlocked(d.blocked ?? []);
          waypointQueue.load(d.waypoints);
        },
      });

      installMovementIntents(
        builder,
        terrain,
        pathing,
        routes,
        waypointQueue,
        tgtW,
        guideW,
        routeW,
      );

      builder.system({ id: 'frontline_td:movement.steer', phase: 'movement', run: steer });
      builder.system({
        id: 'frontline_td:movement.separate',
        phase: 'movement',
        run: separate.run,
      });
      builder.system({ id: 'frontline_td:movement.integrate', phase: 'movement', run: integrate });

      // Dead movers release their shared goal in the same cleanup phase,
      // before combat's despawn runs — module order fixes the structural
      // queue (despawn order is observable through entity-id reuse).
      // Only active===1 still owns a goal: hold/stop already released.
      builder.system({
        id: 'frontline_td:movement.release_dead',
        phase: 'cleanup',
        reads: [CombatDied],
        run(ctx) {
          const target = ctx.read(MoveTarget);
          const out = ctx.write(tgtW);
          const guideOut = ctx.write(guideW);
          const routeOut = ctx.write(routeW) as RouteFollowView;
          for (const p of ctx.read(CombatDied)) {
            waypointQueue.clear(p.handle);
            const id = ctx.resolve(p.handle as EntityHandle);
            if (id === null || !ctx.has(Mover, id)) {
              continue;
            }
            releaseHeldGoal(pathing, target, id);
            clearFormationGuide(guideOut, id);
            releaseRouteFollow(routes, routeOut, id);
            out.goal[id] = 0;
            out.active[id] = 0;
            out.stall[id] = 0;
          }
        },
      });

      builder.snapshotChannel(MoveOrdersChannel, (ctx, observer) => {
        const fac = ctx.read(Faction);
        const tgt = ctx.read(MoveTarget);
        const orders: UnitMoveOrderView[] = [];
        for (const id of ctx.query([Mover, MoveTarget, Faction])) {
          if ((fac.id[id] ?? -1) !== observer) {
            continue;
          }
          const h = ctx.handleOf(id as EntityId);
          if (h === null) {
            continue;
          }
          const handle = Number(h);
          const queued = waypointQueue.get(handle);
          const isMoving = (tgt.active[id] ?? 0) === 1;
          if (!isMoving && (queued === undefined || queued.length === 0)) {
            continue;
          }
          const goalId = isMoving ? (tgt.goal[id] ?? -1) : -1;
          orders.push({
            handle,
            ...(goalId >= 0 ? { goalId } : {}),
            targetX: tgt.x[id] ?? 0,
            targetY: tgt.y[id] ?? 0,
            waypoints: queued !== undefined ? queued.map((w) => ({ x: w.x, y: w.y })) : [],
          });
        }
        return { orders } satisfies MoveOrdersSnapshot;
      });
    },
  };
}
