// Damaged-unit HP bars (ADR 0062, ADR 0075): reads unit snapshot
// channels and pushes damaged bars, hovering over air units in 3D view.
import { useCallback, useMemo, useRef } from 'react';
import { ChannelPositionInterpolator } from '../../../client/interpolate';
import type { SnapshotPair } from '../../../client/sim-client';
import { airHoverOffset } from '../../../client/world';
import { cameraTransitionState } from '../../../render/camera-transition';
import { HpBars, type HpBarSink } from '../../../render/hp-bars';
import type { SceneLayerProps } from '../../../render/scene';
import { DenseUnitsChannel } from '../protocol';

const UNIT_BAR_TOP = 0.8;

export function UnitHpBars({ ctx }: SceneLayerProps) {
  const { db } = ctx;
  const isAirByKind = useMemo(() => db.units.list.map((u) => u.domain === 'air'), [db]);
  const interpRef = useRef(new ChannelPositionInterpolator(DenseUnitsChannel));
  const collect = useCallback(
    (pair: SnapshotPair, alpha: number, sink: HpBarSink): void => {
      const interp = interpRef.current;
      const units = interp.update(pair);
      if (units === null) {
        return;
      }
      const airHoverY = airHoverOffset(cameraTransitionState.info2d);
      for (let i = 0; i < units.handles.length; i++) {
        const bp = units.hpBp[i] ?? 10000;
        if (bp >= 10000) {
          continue;
        }
        const pos = interp.interpolated(units, i, alpha);
        const kind = units.kind[i] ?? 0;
        const hoverY = isAirByKind[kind] === true ? airHoverY : 0;
        sink.push(pos.x, pos.y, UNIT_BAR_TOP + hoverY, 0.9, bp);
      }
    },
    [isAirByKind],
  );

  return (
    <HpBars
      client={ctx.client}
      heights={ctx.heights}
      ramps={ctx.map.grid.ramps}
      mapWidth={ctx.map.grid.width}
      mapHeight={ctx.map.grid.height}
      collect={collect}
    />
  );
}
