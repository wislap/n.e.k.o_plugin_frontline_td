// Shot tracers (M3 D): line segments from combat.shot events, fading
// over ~150 ms. The client's event log delivers each event to this
// consumer exactly once via its own cursor.
import { useEffect, useRef } from 'react';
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
import { terrainY } from '../../../client/world';
import { VISUAL } from '../../../render/theme/index';
import { VISION_STATE_LAYER_ID } from '../../vision/protocol';
import { isCellVisible } from '../../vision/rules/index';
import { BEAM_LIFE_MS, collectBeams, type Beam } from './beams';
import { renderNowMs } from '../../../client/capture-mode';
import { readLayer } from '../../../core/index';

const MAX_BEAMS = 256;
const BEAM_COLOR = new THREE.Color(VISUAL.markers.tracer);
const BEAM_LIFT = 0.6;

export function BeamsLayer({ ctx }: SceneLayerProps) {
  const { client, heights } = ctx;
  const { width: mapWidth, height: mapHeight, ramps } = ctx.map.grid;
  // Mutable GPU-side state lives behind a ref: created lazily inside
  // useFrame, attached to the object imperatively, disposed on unmount.
  const bufRef = useRef<LineBuffer | null>(null);
  useEffect(() => {
    return () => {
      bufRef.current?.geometry.dispose();
    };
  }, []);
  const active = useRef<Beam[]>([]);
  // Start from the current tail of the event log so WebGL context-restore
  // remounts do not replay up to 256 historical tracers simultaneously.
  const eventCursor = useRef<number | null>(null);
  useEffect(() => {
    eventCursor.current = client.eventsSince(Number.MAX_SAFE_INTEGER).cursor;
    active.current.length = 0;
  }, [client]);
  const wasEmptyRef = useRef(true);
  const segsRef = useRef<THREE.LineSegments>(null);
  const tempColorRef = useRef(new THREE.Color());

  useFrame(() => {
    const segs = segsRef.current;
    if (segs === null) {
      return;
    }
    bufRef.current ??= createLineBuffer(MAX_BEAMS * 2, true);
    const buf = bufRef.current;
    bindLineBuffer(segs, buf);
    const now = renderNowMs();
    eventCursor.current ??= client.eventsSince(Number.MAX_SAFE_INTEGER).cursor;
    const delivered = client.eventsSince(eventCursor.current);
    eventCursor.current = delivered.cursor;
    const latest = client.snapshots().latest;
    if (delivered.events.length > 0) {
      // Fog: events are all-visible on the wire; hide a shot only when
      // neither endpoint's cell is visible to the observer.
      const fog = readLayer(latest, `${VISION_STATE_LAYER_ID}#${latest?.observer}`);
      for (const beam of collectBeams(delivered.events, now)) {
        if (
          fog === null ||
          isCellVisible(fog, mapWidth, beam.x0, beam.y0) ||
          isCellVisible(fog, mapWidth, beam.x1, beam.y1)
        ) {
          active.current.push(beam);
        }
      }
      if (active.current.length > MAX_BEAMS) {
        active.current.splice(0, active.current.length - MAX_BEAMS);
      }
    }
    // Drop expired beams in place and rebuild the buffers (fade by darkening).
    const beams = active.current;
    let write = 0;
    for (let i = 0; i < beams.length; i++) {
      const b = beams[i];
      if (b !== undefined && now - b.born < BEAM_LIFE_MS) {
        beams[write] = b;
        write += 1;
      }
    }
    beams.length = write;

    if (beams.length === 0) {
      if (!wasEmptyRef.current) {
        commitLineBuffer(buf, 0);
        wasEmptyRef.current = true;
      }
      segs.visible = false;
      return;
    }
    wasEmptyRef.current = false;

    ensureLineCapacity(buf, beams.length * 2);
    bindLineBuffer(segs, buf);
    const positions = buf.positions;
    const colors = buf.colors;
    if (colors === null) {
      return;
    }

    let count = 0;
    const color = tempColorRef.current;
    for (const beam of beams) {
      const fade = 1 - (now - beam.born) / BEAM_LIFE_MS;
      color.copy(BEAM_COLOR).multiplyScalar(fade);
      const base = count * 6;
      positions[base] = beam.x0;
      positions[base + 1] =
        terrainY(heights, mapWidth, mapHeight, beam.x0, beam.y0, ramps) + BEAM_LIFT;
      positions[base + 2] = beam.y0;
      positions[base + 3] = beam.x1;
      positions[base + 4] =
        terrainY(heights, mapWidth, mapHeight, beam.x1, beam.y1, ramps) + BEAM_LIFT;
      positions[base + 5] = beam.y1;
      colors[base] = color.r;
      colors[base + 1] = color.g;
      colors[base + 2] = color.b;
      colors[base + 3] = color.r;
      colors[base + 4] = color.g;
      colors[base + 5] = color.b;
      count += 1;
    }
    commitLineBuffer(buf, count * 2);
    segs.visible = count > 0;
  });

  return (
    <lineSegments ref={segsRef} visible={false} frustumCulled={false}>
      <lineBasicMaterial vertexColors transparent opacity={0.9} />
    </lineSegments>
  );
}
