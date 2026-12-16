// Pure 2D camera-oriented spatializer: culls off-screen world cues and computes
// yaw-aligned stereo pan + distance/zoom attenuation without touching Three.js.
import type { AudioListenerPose } from './types';

// Stereo pan and distance-attenuated gain sample for an audible world position.
export interface SpatialSample {
  readonly gain: number;
  readonly pan: number;
}

const MIN_GROUND_SPAN = 8;
const MIN_AUDIBLE_RADIUS = 18;
const AUDIBLE_RADIUS_FACTOR = 1.35;
const PAN_HALF_SPAN_FACTOR = 0.6;
const MAX_STEREO_PAN = 0.85;
const MIN_AUDIBLE_GAIN = 0.02;

// Computes yaw-rotated stereo pan and zoom/distance-attenuated gain, or null when culled.
export function computeWorldSpatial(
  x: number,
  y: number,
  pose: AudioListenerPose,
): SpatialSample | null {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(pose.centerX) ||
    !Number.isFinite(pose.centerY) ||
    !Number.isFinite(pose.yawRad) ||
    !Number.isFinite(pose.groundSpan)
  ) {
    return null;
  }
  const span = Math.max(MIN_GROUND_SPAN, pose.groundSpan);
  const audibleRadius = Math.max(MIN_AUDIBLE_RADIUS, span * AUDIBLE_RADIUS_FACTOR);
  const dx = x - pose.centerX;
  const dy = y - pose.centerY;
  const dist = Math.hypot(dx, dy);
  if (dist > audibleRadius) {
    return null;
  }

  // Matches camera-math rotatePanVector({ x: 1, y: 0 }, yaw): screen-right is (+cos, +sin).
  const right = dx * Math.cos(pose.yawRad) + dy * Math.sin(pose.yawRad);
  const panZoomScale = Math.min(1, 35 / Math.max(20, span)) * 0.85 + 0.15;
  const rawPan = (right / Math.max(MIN_GROUND_SPAN, span * PAN_HALF_SPAN_FACTOR)) * panZoomScale;
  const pan = Math.max(-MAX_STEREO_PAN, Math.min(MAX_STEREO_PAN, rawPan));

  const normDist = dist / audibleRadius;
  const distAtten = 1 - normDist * normDist;
  const zoomAtten = Math.max(0.45, Math.min(1, 28 / Math.max(20, span * 0.85)));
  const gain = Math.max(0, Math.min(1, distAtten * zoomAtten));
  if (gain < MIN_AUDIBLE_GAIN) {
    return null;
  }
  return { gain, pan };
}
