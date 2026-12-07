// Squads minimap contribution (ADR 0062 step 4a): hostile squad threat
// routes and pulsing gather diamonds. Moved verbatim from
// collectMinimapEntities and paint-minimap.ts.
import { readChannel } from '../../../core/index';
import type { MinimapMark, MinimapMarkDef } from '../../../ui/minimap/index';
import { MINIMAP_PALETTE } from '../../../ui/minimap/palette';
import { MoveOrdersChannel } from '../../movement/protocol';
import { DenseUnitsChannel } from '../../units/protocol';
import { SquadsChannel } from '../protocol';
import { usePauseCommandStore } from './pause-command-plan';

const OWN_COMMAND_ROUTE_COLOR = '#5ee3ff';

const threatsMarks: MinimapMarkDef = {
  id: 'squads.threats',
  order: 10,
  collect({ snapshot, isHostile, nowMs }) {
    const squadsChan = readChannel(snapshot, SquadsChannel) ?? undefined;
    if (squadsChan === undefined) {
      return [];
    }
    const observer = snapshot?.observer ?? 0;
    const marks: MinimapMark[] = [];
    for (const s of squadsChan.squads) {
      if (
        !isHostile(observer, s.faction) ||
        (s.order.kind !== 'gather' && s.order.kind !== 'advance')
      ) {
        continue;
      }
      const route = s.route ?? [];
      if (route.length >= 4) {
        marks.push({
          kind: 'path',
          points: route,
          color: MINIMAP_PALETTE.hostile,
          lineWidth: 1.25,
          dash: [4, 3],
        });
      }
      if (s.order.kind === 'gather') {
        const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.008);
        marks.push({
          kind: 'diamond',
          x: s.order.x,
          y: s.order.y,
          radiusPx: 3 + pulse * 2,
          color: pulse > 0.5 ? MINIMAP_PALETTE.hostile : MINIMAP_PALETTE.warn,
          lineWidth: 1.5,
        });
      }
    }
    return marks;
  },
  isAnimating({ snapshot, isHostile }) {
    const squadsChan = readChannel(snapshot, SquadsChannel) ?? undefined;
    if (squadsChan === undefined) {
      return false;
    }
    const observer = snapshot?.observer ?? 0;
    for (const s of squadsChan.squads) {
      if (isHostile(observer, s.faction) && s.order.kind === 'gather') {
        return true;
      }
    }
    return false;
  },
};

const ownOrderMarks: MinimapMarkDef = {
  id: 'squads.own_orders',
  order: 12,
  collect({ snapshot, selected }) {
    if (snapshot === null) {
      return [];
    }
    const observer = snapshot.observer;
    const squads = readChannel(snapshot, SquadsChannel)?.squads ?? [];
    const moveOrders = readChannel(snapshot, MoveOrdersChannel)?.orders ?? [];
    const dense = readChannel(snapshot, DenseUnitsChannel);
    const { squadPlans, unitPlans } = usePauseCommandStore.getState();

    const pausedSquadMap = new Map(
      squadPlans.filter((p) => !p.flushed).map((p) => [p.squad, p] as const),
    );
    const pausedUnitMap = new Map(
      unitPlans.filter((p) => !p.flushed).map((p) => [p.handle, p] as const),
    );

    const marks: MinimapMark[] = [];
    const squaddedHandles = new Set<number>();

    for (const s of squads) {
      if (s.faction !== observer) {
        continue;
      }
      const members = s.members ?? [];
      for (const h of members) {
        squaddedHandles.add(h);
      }
      const plan = pausedSquadMap.get(s.id);
      const isSelected = members.some((h) => selected.has(h));
      if (!isSelected && plan === undefined) {
        continue;
      }
      const pts: number[] = [s.centroid.x, s.centroid.y];
      if (plan?.mode === 'replace') {
        for (const wp of plan.waypoints) {
          pts.push(wp.x + 0.5, wp.y + 0.5);
        }
      } else {
        if (s.order.kind === 'advance' || (s.order.kind === 'guard' && s.phase !== 'holding')) {
          pts.push(s.order.x, s.order.y);
        }
        for (const wp of s.waypoints ?? []) {
          pts.push(wp.x, wp.y);
        }
        if (plan?.mode === 'append') {
          for (const wp of plan.waypoints) {
            pts.push(wp.x + 0.5, wp.y + 0.5);
          }
        }
      }
      if (pts.length >= 4) {
        marks.push({
          kind: 'path',
          points: pts,
          color: OWN_COMMAND_ROUTE_COLOR,
          lineWidth: 1.4,
          ...(plan !== undefined ? { dash: [4, 3] } : {}),
        });
        const endX = pts[pts.length - 2] ?? 0;
        const endY = pts[pts.length - 1] ?? 0;
        marks.push({
          kind: 'dot',
          x: endX,
          y: endY,
          sizePx: 3,
          color: OWN_COMMAND_ROUTE_COLOR,
        });
      }
    }

    if (dense !== null && (selected.size > 0 || pausedUnitMap.size > 0)) {
      const posMap = new Map<number, { x: number; y: number }>();
      for (let i = 0; i < dense.handles.length; i++) {
        if ((dense.faction[i] ?? -1) === observer) {
          posMap.set(dense.handles[i] ?? 0, {
            x: dense.x[i] ?? 0,
            y: dense.y[i] ?? 0,
          });
        }
      }
      const orderMap = new Map(moveOrders.map((o) => [o.handle, o] as const));
      const drawnSigs = new Set<string>();
      for (const [h, pos] of posMap) {
        if (squaddedHandles.has(h)) {
          continue;
        }
        const plan = pausedUnitMap.get(h);
        if (!selected.has(h) && plan === undefined) {
          continue;
        }
        const order = orderMap.get(h);
        const pts: number[] = [pos.x, pos.y];
        if (plan?.mode === 'replace') {
          for (const wp of plan.waypoints) {
            pts.push(wp.x + 0.5, wp.y + 0.5);
          }
        } else {
          if (order !== undefined) {
            pts.push(order.targetX, order.targetY);
            for (const wp of order.waypoints) {
              pts.push(wp.x + 0.5, wp.y + 0.5);
            }
          }
          if (plan?.mode === 'append') {
            for (const wp of plan.waypoints) {
              pts.push(wp.x + 0.5, wp.y + 0.5);
            }
          }
        }
        if (pts.length >= 4) {
          let sig: string;
          if (plan?.mode === 'replace') {
            sig = `r:${pts.slice(2).join(',')}`;
          } else if (order !== undefined && order.goalId !== undefined && order.goalId >= 0) {
            const tail: number[] = [];
            for (const wp of order.waypoints) {
              tail.push(wp.x + 0.5, wp.y + 0.5);
            }
            if (plan?.mode === 'append') {
              for (const wp of plan.waypoints) {
                tail.push(wp.x + 0.5, wp.y + 0.5);
              }
            }
            sig = `g:${order.goalId}|${tail.join(',')}`;
          } else {
            sig = pts.slice(2).join(',');
          }
          if (drawnSigs.has(sig)) {
            continue;
          }
          drawnSigs.add(sig);
          marks.push({
            kind: 'path',
            points: pts,
            color: OWN_COMMAND_ROUTE_COLOR,
            lineWidth: 1.25,
            ...(plan !== undefined ? { dash: [4, 3] } : {}),
          });
        }
      }
    }

    return marks;
  },
  subscribe(onChange) {
    return usePauseCommandStore.subscribe(onChange);
  },
};

export const squadsMinimapMarks: readonly MinimapMarkDef[] = [threatsMarks, ownOrderMarks];
