// Squads/movement protocol adapter for `usePauseCommandStore` (ADR 0073):
// connects snapshot waypoint-count inspection and batched SquadsOrder / MoveCommand
// flushing into the shared `client/pause-command-store` instance.
import {
  configurePauseCommandAdapter,
  usePauseCommandStore,
} from '../../../client/pause-command-store';
import type { SimClient } from '../../../client/sim-client';
import { readChannel, type Snapshot } from '../../../core/index';
import { MAX_UNIT_WAYPOINTS, MoveCommand, MoveOrdersChannel } from '../../movement/protocol';
import { MAX_SQUAD_WAYPOINTS, SquadsChannel, SquadsOrder } from '../protocol';

function existingSquadCount(snapshot: Snapshot | null, squadId: number): number {
  const squads = readChannel(snapshot, SquadsChannel)?.squads;
  const sq = squads?.find((s) => s.id === squadId);
  if (sq === undefined) {
    return 0;
  }
  const active =
    sq.order.kind === 'idle' || (sq.order.kind === 'guard' && sq.phase === 'holding') ? 0 : 1;
  return active + (sq.waypoints?.length ?? 0);
}

function existingUnitCount(snapshot: Snapshot | null, handle: number): number {
  const orders = readChannel(snapshot, MoveOrdersChannel)?.orders;
  const entry = orders?.find((o) => o.handle === handle);
  if (entry === undefined) {
    return 0;
  }
  return 1 + entry.waypoints.length;
}

configurePauseCommandAdapter({
  maxSquadWaypoints: MAX_SQUAD_WAYPOINTS,
  maxUnitWaypoints: MAX_UNIT_WAYPOINTS,
  existingSquadCount,
  existingUnitCount,
  submitFlushCommands(client, pendingSquads, pendingUnits) {
    for (const plan of pendingSquads) {
      for (let i = 0; i < plan.waypoints.length; i++) {
        const wp = plan.waypoints[i];
        if (wp === undefined) {
          continue;
        }
        const isAppend = plan.mode === 'append' || i > 0;
        client.submit({
          type: SquadsOrder.type,
          payload: {
            squad: plan.squad,
            kind: wp.kind,
            x: wp.x,
            y: wp.y,
            ...(wp.radius !== undefined ? { radius: wp.radius } : {}),
            ...(wp.facing !== undefined ? { hx: wp.facing.hx, hy: wp.facing.hy } : {}),
            ...(isAppend ? { append: true } : {}),
          },
        });
      }
    }
    // Group identical loose-unit command plans so a 30-unit box move emits compact batches.
    const unitBatches = new Map<
      string,
      {
        mode: 'replace' | 'append';
        waypoints: readonly { readonly x: number; readonly y: number }[];
        handles: number[];
      }
    >();
    for (const plan of pendingUnits) {
      const key = `${plan.mode}:${plan.waypoints.map((w) => `${w.x},${w.y}`).join(';')}`;
      let batch = unitBatches.get(key);
      if (batch === undefined) {
        batch = { mode: plan.mode, waypoints: plan.waypoints, handles: [] };
        unitBatches.set(key, batch);
      }
      batch.handles.push(plan.handle);
    }
    for (const batch of unitBatches.values()) {
      for (let i = 0; i < batch.waypoints.length; i++) {
        const wp = batch.waypoints[i];
        if (wp === undefined) {
          continue;
        }
        const isAppend = batch.mode === 'append' || i > 0;
        for (let offset = 0; offset < batch.handles.length; offset += 256) {
          client.submit({
            type: MoveCommand.type,
            payload: {
              units: batch.handles.slice(offset, offset + 256),
              x: wp.x,
              y: wp.y,
              ...(isAppend ? { append: true } : {}),
            },
          });
        }
      }
    }
  },
});

export function subscribeCommandPlanPruning(client: SimClient): () => void {
  return client.subscribe(() => {
    const latest = client.snapshots().latest;
    if (latest !== null) {
      usePauseCommandStore.getState().pruneExecuted(Number(latest.tick));
    }
  });
}

export { usePauseCommandStore };
