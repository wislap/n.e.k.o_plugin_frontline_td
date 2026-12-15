// Capture audio contribution (ADR 0062, ADR 0085): footprint-centre capture
// completion cue and contested tug-of-war continuous loop gated by Fog of War.
import type { AudioContributionDef } from '../../../client/audio-contributions';
import type { ContentDb } from '../../../content/index';
import { readChannel } from '../../../core/index';
import { CaptureCompleted, CapturePointsChannel, type CaptureCompletedPayload } from '../protocol';

// Creates the capture client audio contribution for capture completions and contested loops.
export function createCaptureAudioContribution(db: ContentDb): AudioContributionDef {
  return {
    id: 'frontline_td:capture.audio',
    order: 30,
    onTick(ctx) {
      for (const ev of ctx.events) {
        if (ev.type === CaptureCompleted.type) {
          const p = ev.payload as CaptureCompletedPayload;
          const kind = db.structures.byIndex(p.kind);
          const cx = p.x + (kind?.footprint.w ?? 0) * 0.5;
          const cy = p.y + (kind?.footprint.h ?? 0) * 0.5;
          ctx.emitWorld('capture.complete', cx, cy, {
            ownFaction: p.faction === ctx.observer,
          });
        }
      }
      const points = readChannel(ctx.snapshot, CapturePointsChannel);
      if (points === null) {
        ctx.setWorldLoop('loop.capture_contested', 0, 0, 0);
        return;
      }
      let bestDistSq = Infinity;
      let bestX = 0;
      let bestY = 0;
      let found = false;
      for (let i = 0; i < points.handles.length; i++) {
        if ((points.contested[i] ?? 0) !== 1) continue;
        const px = points.x[i] ?? 0;
        const py = points.y[i] ?? 0;
        if (!ctx.isPointVisible(px, py)) continue;
        const dx = px - ctx.listenerX;
        const dy = py - ctx.listenerY;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestX = px;
          bestY = py;
          found = true;
        }
      }
      if (found) {
        ctx.setWorldLoop('loop.capture_contested', 1, bestX, bestY);
      } else {
        ctx.setWorldLoop('loop.capture_contested', 0, 0, 0);
      }
    },
  };
}
