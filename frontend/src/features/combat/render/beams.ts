// Combat beam & projectile collection (M3 D, ADR 0075): collects
// instant tracers, animated homing tracers, and ballistic arcs + AoE
// splash rings from combat.shot events.
import type { SnapshotEventEntry } from '../../../core/index';
import { CombatShot, DELIVERY_INSTANT, type ShotPayload } from '../protocol';

export interface Beam {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  // Wall-clock spawn time (performance.now()), for animation and fade-out.
  born: number;
  delivery: number;
  // Active travel/fade duration in milliseconds.
  durationMs: number;
  aoeRadius: number;
  srcAir: boolean;
  dstAir: boolean;
}

export const BEAM_LIFE_MS = 150;
export const IMPACT_RING_MS = 220;
const TICK_MS = 50;

export function totalLifeMs(b: Beam): number {
  return b.durationMs + (b.aoeRadius > 0 ? IMPACT_RING_MS : 0);
}

export function impactRingState(b: Beam, elapsed: number): { radius: number; fade: number } | null {
  if (b.aoeRadius <= 0 || elapsed < b.durationMs) {
    return null;
  }
  const progress = Math.min(1, (elapsed - b.durationMs) / IMPACT_RING_MS);
  return {
    radius: b.aoeRadius * (0.35 + 0.65 * progress),
    fade: 1 - progress,
  };
}

// Extract beam/projectile geometry from newly delivered events.
export function collectBeams(events: readonly SnapshotEventEntry[], now: number): Beam[] {
  const beams: Beam[] = [];
  for (const event of events) {
    if (event.type !== CombatShot.type) {
      continue;
    }
    const p = event.payload as ShotPayload;
    const delivery = p.delivery ?? DELIVERY_INSTANT;
    const durationMs =
      delivery === DELIVERY_INSTANT
        ? BEAM_LIFE_MS
        : Math.max(BEAM_LIFE_MS, (p.flightTicks ?? 1) * TICK_MS);
    beams.push({
      x0: p.x0,
      y0: p.y0,
      x1: p.x1,
      y1: p.y1,
      born: now,
      delivery,
      durationMs,
      aoeRadius: p.aoeRadius ?? 0,
      srcAir: p.srcAir === true,
      dstAir: p.dstAir === true,
    });
  }
  return beams;
}
