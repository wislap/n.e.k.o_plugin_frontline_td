// Shot tracers, homing AA trails, and ballistic parabolic arcs + AoE splash
// rings (M3 D, ADR 0075): reads combat.shot events and renders all delivery
// kinds into a single dynamic LineSegments buffer with zero per-frame allocs.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { SceneLayerProps } from '../../../render/scene';
import {
  bindLineBuffer,
  commitLineBuffer,
  createLineBuffer,
  ensureLineCapacity,
  type LineBuffer,
} from '../../../render/line-buffer';
import { AIR_HOVER_Y, airHoverOffset, terrainY } from '../../../client/world';
import { ChannelPositionInterpolator, interpAlpha } from '../../../client/interpolate';
import { useRuntimeStore } from '../../../client/runtime-store';
import { VISUAL } from '../../../render/theme/index';
import { cameraTransitionState } from '../../../render/camera-transition';
import { DenseUnitsChannel } from '../../units/protocol';
import { VISION_STATE_LAYER_ID } from '../../vision/protocol';
import { isCellVisible } from '../../vision/rules/index';
import { DELIVERY_BALLISTIC, DELIVERY_HOMING } from '../protocol';
import { advanceSimClockMs, collectBeams, impactRingState, totalLifeMs, type Beam } from './beams';
import { renderNowMs } from '../../../client/capture-mode';
import { readLayer } from '../../../core/index';

const MAX_BEAMS = 256;
const BEAM_COLOR = new THREE.Color(VISUAL.markers.tracer);
const HOMING_COLOR = new THREE.Color(VISUAL.markers.tracerHoming);
const BALLISTIC_COLOR = new THREE.Color(VISUAL.markers.tracerBallistic);
const BEAM_LIFT = 0.6;
const RING_SEGMENTS = 12;

function pushSeg(
  buf: LineBuffer,
  segIdx: number,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  color: THREE.Color,
): number {
  ensureLineCapacity(buf, (segIdx + 1) * 2);
  const pos = buf.positions;
  const col = buf.colors;
  const base = segIdx * 6;
  pos[base] = x0;
  pos[base + 1] = y0;
  pos[base + 2] = z0;
  pos[base + 3] = x1;
  pos[base + 4] = y1;
  pos[base + 5] = z1;
  if (col !== null) {
    col[base] = color.r;
    col[base + 1] = color.g;
    col[base + 2] = color.b;
    col[base + 3] = color.r;
    col[base + 4] = color.g;
    col[base + 5] = color.b;
  }
  return segIdx + 1;
}

interface BeamRenderCache {
  simNowMs: number;
  airHoverY: number;
  heights: ArrayLike<number> | null;
  latestSnap: unknown;
  prevSnap: unknown;
  alpha: number;
  segCount: number;
}

function updateBeamEndpoint(beam: Beam, x: number, y: number): void {
  beam.x1 = x;
  beam.y1 = y;
}

export function BeamsLayer({ ctx }: SceneLayerProps) {
  const { client, heights } = ctx;
  const { width: mapWidth, height: mapHeight, ramps } = ctx.map.grid;
  const bufRef = useRef<LineBuffer | null>(null);
  useEffect(() => {
    return () => {
      bufRef.current?.geometry.dispose();
    };
  }, []);
  const active = useRef<Beam[]>([]);
  const eventCursor = useRef<number | null>(null);
  const simNowMsRef = useRef(0);
  const lastWallMsRef = useRef<number | null>(null);
  const unitInterpRef = useRef(new ChannelPositionInterpolator(DenseUnitsChannel));
  const homingTargetsRef = useRef(new Set<number>());
  const targetPosRef = useRef(new Map<number, { x: number; y: number }>());
  const targetPoolRef = useRef<{ x: number; y: number }[]>([]);
  const renderCacheRef = useRef<BeamRenderCache>({
    simNowMs: -1,
    airHoverY: -1,
    heights: null,
    latestSnap: null,
    prevSnap: null,
    alpha: -1,
    segCount: 0,
  });
  useEffect(() => {
    eventCursor.current = client.eventsSince(Number.MAX_SAFE_INTEGER).cursor;
    active.current.length = 0;
    simNowMsRef.current = 0;
    lastWallMsRef.current = null;
    renderCacheRef.current.simNowMs = -1;
    renderCacheRef.current.segCount = 0;
  }, [client]);
  const wasEmptyRef = useRef(true);
  const segsRef = useRef<THREE.LineSegments>(null);
  const tempColorRef = useRef(new THREE.Color());

  useLayoutEffect(() => {
    if (segsRef.current !== null) {
      bufRef.current ??= createLineBuffer(MAX_BEAMS * 4, true);
      bindLineBuffer(segsRef.current, bufRef.current);
    }
  }, []);

  useFrame(() => {
    const segs = segsRef.current;
    if (segs === null) {
      return;
    }
    bufRef.current ??= createLineBuffer(MAX_BEAMS * 4, true);
    const buf = bufRef.current;
    bindLineBuffer(segs, buf);
    const wallNow = renderNowMs();
    const frameDtMs =
      lastWallMsRef.current === null ? 0 : Math.max(0, wallNow - lastWallMsRef.current);
    lastWallMsRef.current = wallNow;
    simNowMsRef.current = advanceSimClockMs(
      simNowMsRef.current,
      frameDtMs,
      useRuntimeStore.getState().stats,
    );
    const now = simNowMsRef.current;
    eventCursor.current ??= client.eventsSince(Number.MAX_SAFE_INTEGER).cursor;
    const delivered = client.eventsSince(eventCursor.current);
    eventCursor.current = delivered.cursor;
    const pair = client.snapshots();
    const latest = pair.latest;
    let beamsDirty = false;
    if (delivered.events.length > 0) {
      const fog = readLayer(latest, `${VISION_STATE_LAYER_ID}#${latest?.observer}`);
      for (const beam of collectBeams(delivered.events, now)) {
        if (
          fog === null ||
          isCellVisible(fog, mapWidth, beam.x0, beam.y0) ||
          isCellVisible(fog, mapWidth, beam.x1, beam.y1)
        ) {
          active.current.push(beam);
          beamsDirty = true;
        }
      }
      if (active.current.length > MAX_BEAMS) {
        active.current.splice(0, active.current.length - MAX_BEAMS);
      }
    }

    const beams = active.current;
    const homingTargets = homingTargetsRef.current;
    homingTargets.clear();
    let write = 0;
    for (let i = 0; i < beams.length; i++) {
      const b = beams[i];
      if (b !== undefined && now - b.born < totalLifeMs(b)) {
        beams[write] = b;
        write += 1;
        if (b.delivery === DELIVERY_HOMING && b.to !== undefined && now - b.born <= b.durationMs) {
          homingTargets.add(b.to);
        }
      }
    }
    if (write !== beams.length) {
      beams.length = write;
      beamsDirty = true;
    }

    if (beams.length === 0) {
      if (!wasEmptyRef.current) {
        commitLineBuffer(buf, 0);
        wasEmptyRef.current = true;
        renderCacheRef.current.simNowMs = -1;
        renderCacheRef.current.segCount = 0;
      }
      segs.visible = false;
      return;
    }
    wasEmptyRef.current = false;

    const airHoverY = airHoverOffset(cameraTransitionState.blend);
    const hasHoming = homingTargets.size > 0;
    const alpha = hasHoming ? interpAlpha(wallNow, pair.receivedAt, pair.intervalMs) : 1;
    const rc = renderCacheRef.current;
    if (
      !beamsDirty &&
      rc.simNowMs === now &&
      rc.airHoverY === airHoverY &&
      rc.heights === heights &&
      (!hasHoming ||
        (rc.latestSnap === pair.latest && rc.prevSnap === pair.previous && rc.alpha === alpha))
    ) {
      segs.visible = rc.segCount > 0;
      return;
    }

    const targetPos = targetPosRef.current;
    targetPos.clear();
    if (hasHoming) {
      const dense = unitInterpRef.current.update(pair);
      if (dense !== null) {
        const pool = targetPoolRef.current;
        let poolIdx = 0;
        const needed = homingTargets.size;
        for (let i = 0; i < dense.handles.length; i++) {
          const h = dense.handles[i] ?? 0;
          if (!homingTargets.has(h)) {
            continue;
          }
          const pos = unitInterpRef.current.interpolated(dense, i, alpha);
          let slot = pool[poolIdx];
          if (slot === undefined) {
            slot = { x: pos.x, y: pos.y };
            pool.push(slot);
          } else {
            slot.x = pos.x;
            slot.y = pos.y;
          }
          poolIdx += 1;
          targetPos.set(h, slot);
          if (targetPos.size >= needed) {
            break;
          }
        }
      }
    }

    const airLiftScale = airHoverY / AIR_HOVER_Y;
    let segCount = 0;
    const color = tempColorRef.current;

    for (const beam of beams) {
      const elapsed = Math.max(0, now - beam.born);
      let tx = beam.x1;
      let ty = beam.y1;
      if (
        beam.delivery === DELIVERY_HOMING &&
        beam.to !== undefined &&
        elapsed <= beam.durationMs
      ) {
        const liveTarget = targetPos.get(beam.to);
        if (liveTarget !== undefined) {
          tx = liveTarget.x;
          ty = liveTarget.y;
          updateBeamEndpoint(beam, tx, ty);
        }
      }
      const y0Base =
        terrainY(heights, mapWidth, mapHeight, beam.x0, beam.y0, ramps) +
        BEAM_LIFT +
        (beam.srcAir ? airHoverY : 0);
      const y1Ground = terrainY(heights, mapWidth, mapHeight, tx, ty, ramps);
      const y1Base = y1Ground + BEAM_LIFT + (beam.dstAir ? airHoverY : 0);

      if (beam.delivery === DELIVERY_HOMING) {
        if (elapsed <= beam.durationMs) {
          const t = Math.min(1, elapsed / beam.durationMs);
          const t0 = Math.max(0, t - 0.25);
          color.copy(HOMING_COLOR);
          const sx0 = beam.x0 + (tx - beam.x0) * t0;
          const sy0 = y0Base + (y1Base - y0Base) * t0 + 0.4 * Math.sin(Math.PI * t0);
          const sz0 = beam.y0 + (ty - beam.y0) * t0;
          const sx1 = beam.x0 + (tx - beam.x0) * t;
          const sy1 = y0Base + (y1Base - y0Base) * t + 0.4 * Math.sin(Math.PI * t);
          const sz1 = beam.y0 + (ty - beam.y0) * t;
          segCount = pushSeg(buf, segCount, sx0, sy0, sz0, sx1, sy1, sz1, color);
        }
      } else if (beam.delivery === DELIVERY_BALLISTIC) {
        if (elapsed <= beam.durationMs) {
          const t = Math.min(1, elapsed / beam.durationMs);
          const t0 = Math.max(0, t - 0.18);
          const dx = beam.x1 - beam.x0;
          const dz = beam.y1 - beam.y0;
          const dist = Math.hypot(dx, dz);
          const arcH = Math.max(1.8, Math.min(6, dist * 0.35)) * airLiftScale;
          color.copy(BALLISTIC_COLOR);
          const sx0 = beam.x0 + dx * t0;
          const sy0 = y0Base + (y1Base - y0Base) * t0 + 4 * arcH * t0 * (1 - t0);
          const sz0 = beam.y0 + dz * t0;
          const sx1 = beam.x0 + dx * t;
          const sy1 = y0Base + (y1Base - y0Base) * t + 4 * arcH * t * (1 - t);
          const sz1 = beam.y0 + dz * t;
          segCount = pushSeg(buf, segCount, sx0, sy0, sz0, sx1, sy1, sz1, color);
        }
      } else if (elapsed <= beam.durationMs) {
        const fade = Math.max(0, 1 - elapsed / beam.durationMs);
        color.copy(BEAM_COLOR).multiplyScalar(fade);
        segCount = pushSeg(
          buf,
          segCount,
          beam.x0,
          y0Base,
          beam.y0,
          beam.x1,
          y1Base,
          beam.y1,
          color,
        );
      }

      const ring = impactRingState(beam, elapsed);
      if (ring !== null) {
        const ringColor =
          beam.delivery === DELIVERY_HOMING
            ? HOMING_COLOR
            : beam.delivery === DELIVERY_BALLISTIC
              ? BALLISTIC_COLOR
              : BEAM_COLOR;
        color.copy(ringColor).multiplyScalar(ring.fade);
        const ringY = y1Ground + (beam.dstAir ? airHoverY : 0) + 0.16;
        for (let s = 0; s < RING_SEGMENTS; s++) {
          const a0 = (s / RING_SEGMENTS) * Math.PI * 2;
          const a1 = ((s + 1) / RING_SEGMENTS) * Math.PI * 2;
          segCount = pushSeg(
            buf,
            segCount,
            beam.x1 + Math.cos(a0) * ring.radius,
            ringY,
            beam.y1 + Math.sin(a0) * ring.radius,
            beam.x1 + Math.cos(a1) * ring.radius,
            ringY,
            beam.y1 + Math.sin(a1) * ring.radius,
            color,
          );
        }
      }
    }

    bindLineBuffer(segs, buf);
    commitLineBuffer(buf, segCount * 2);
    segs.visible = segCount > 0;
    rc.simNowMs = now;
    rc.airHoverY = airHoverY;
    rc.heights = heights;
    rc.latestSnap = pair.latest;
    rc.prevSnap = pair.previous;
    rc.alpha = alpha;
    rc.segCount = segCount;
  });

  return (
    <lineSegments ref={segsRef} visible={false} frustumCulled={false}>
      <lineBasicMaterial vertexColors transparent opacity={0.9} depthWrite={false} />
    </lineSegments>
  );
}
