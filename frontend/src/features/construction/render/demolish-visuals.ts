// Client-side demolition teardown visuals (box highlight, progress bar,
// hover highlight, and salvage completion burst) for StructuresLayer.
import * as THREE from 'three';
import type { ContentDb } from '../../../content/index';
import type { InstanceWriter } from '../../../render/instance-writer';
import { VISUAL } from '../../../render/theme/index';
import { terrainY } from '../../../client/world';
import { STATE_DEMOLISHING, type ConstructionStructures } from '../protocol';

function commitOverlayMesh(mesh: THREE.InstancedMesh, count: number): void {
  mesh.count = count;
  mesh.visible = count > 0;
  if (count > 0) {
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, count * 16);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor !== null) {
      mesh.instanceColor.clearUpdateRanges();
      mesh.instanceColor.addUpdateRange(0, count * 3);
      mesh.instanceColor.needsUpdate = true;
    }
  }
}

export const DEMOLISH_BURST_MS = 340;

const DANGER_COLOR = new THREE.Color(VISUAL.markers.danger);
const WARN_COLOR = new THREE.Color(VISUAL.markers.warn);

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/** Vertical teardown scale from 1.0 down to 0.12 as demolish progress advances. */
export function demolishHeightScale(progress: number): number {
  return Math.max(0.12, 1 - clamp01(progress) * 0.88);
}

/** Horizontal X/Z footprint scale subtly tightening during demolition. */
export function demolishFootprintScale(progress: number): number {
  return 0.92 * (0.86 + 0.14 * (1 - clamp01(progress)));
}

/** Dim factor inside aDim during active demolition (0.86 -> 0.42). */
export function demolishDimFactor(progress: number): number {
  return 0.86 - clamp01(progress) * 0.44;
}

/** Color lerp factor toward danger red as demolition completes (0.38 -> 0.82). */
export function demolishTintMix(progress: number): number {
  return 0.38 + clamp01(progress) * 0.44;
}

interface TrackedDemolish {
  readonly cx: number;
  readonly groundY: number;
  readonly cy: number;
  readonly radius: number;
}

export interface DemolishBurst {
  readonly cx: number;
  readonly groundY: number;
  readonly cy: number;
  readonly radius: number;
  readonly startedAtMs: number;
}

/**
 * Tracks active STATE_DEMOLISHING handles across snapshots and emits a short
 * expanding ring burst when a demolished handle disappears from the channel.
 */
export class DemolishBurstTracker {
  private prev = new Map<number, TrackedDemolish>();
  private readonly bursts: DemolishBurst[] = [];

  sync(
    channel: ConstructionStructures | undefined,
    heights: ArrayLike<number>,
    mapWidth: number,
    mapHeight: number,
    db: ContentDb,
    nowMs: number,
  ): readonly DemolishBurst[] {
    const next = new Map<number, TrackedDemolish>();
    if (channel !== undefined) {
      for (let i = 0; i < channel.handles.length; i++) {
        if ((channel.state[i] ?? 0) !== STATE_DEMOLISHING) {
          continue;
        }
        const kind = db.structures.byIndex(channel.kind[i] ?? 0);
        if (kind === undefined) {
          continue;
        }
        const w = kind.footprint.w;
        const h = kind.footprint.h;
        const cx = (channel.x[i] ?? 0) + w / 2;
        const cy = (channel.y[i] ?? 0) + h / 2;
        const groundY = terrainY(heights, mapWidth, mapHeight, cx, cy);
        const handle = channel.handles[i] ?? 0;
        next.set(handle, { cx, groundY, cy, radius: Math.max(w, h) * 0.65 });
      }
    }

    for (const [handle, entry] of this.prev) {
      if (!next.has(handle)) {
        this.bursts.push({ ...entry, startedAtMs: nowMs });
      }
    }
    this.prev = next;

    let write = 0;
    for (let i = 0; i < this.bursts.length; i++) {
      const b = this.bursts[i];
      if (b !== undefined && nowMs - b.startedAtMs < DEMOLISH_BURST_MS) {
        this.bursts[write] = b;
        write += 1;
      }
    }
    this.bursts.length = write;
    return this.bursts;
  }
}

export interface DemolishOverlayMeshes {
  readonly boxMesh: THREE.InstancedMesh | null;
  readonly barBgMesh: THREE.InstancedMesh | null;
  readonly barFillMesh: THREE.InstancedMesh | null;
  readonly burstMesh: THREE.InstancedMesh | null;
}

export function updateDemolishOverlays(
  meshes: DemolishOverlayMeshes,
  tracker: DemolishBurstTracker,
  channel: ConstructionStructures | undefined,
  heights: ArrayLike<number>,
  mapWidth: number,
  mapHeight: number,
  db: ContentDb,
  capacity: number,
  glyphYawRot: number,
  nowMs: number,
  hoveredHandle: number | null,
  writer: InstanceWriter,
): void {
  const { boxMesh, barBgMesh, barFillMesh, burstMesh } = meshes;
  let boxCount = 0;
  let barCount = 0;

  if (channel !== undefined) {
    for (let i = 0; i < channel.handles.length; i++) {
      const handle = channel.handles[i] ?? 0;
      const state = channel.state[i] ?? 0;
      const isDemolishing = state === STATE_DEMOLISHING;
      const isHovered = !isDemolishing && hoveredHandle !== null && handle === hoveredHandle;
      if (!isDemolishing && !isHovered) {
        continue;
      }
      const kindIndex = channel.kind[i] ?? 0;
      const kind = db.structures.byIndex(kindIndex);
      if (kind === undefined) {
        continue;
      }
      const w = kind.footprint.w;
      const h = kind.footprint.h;
      const cx = (channel.x[i] ?? 0) + w / 2;
      const cy = (channel.y[i] ?? 0) + h / 2;
      const groundY = terrainY(heights, mapWidth, mapHeight, cx, cy);
      const full = kind.visual.height;
      const progress = (channel.progressBp[i] ?? 0) / 10000;
      const boxScaleH = isDemolishing ? demolishHeightScale(progress) : 1.04;
      const boxHeight = Math.max(0.28, full * boxScaleH);

      if (boxMesh !== null && boxCount < capacity) {
        const pad = isDemolishing ? 0.1 : 0.14;
        writer.set(
          boxMesh,
          boxCount,
          cx,
          groundY + boxHeight / 2,
          cy,
          w + pad,
          boxHeight + 0.08,
          h + pad,
        );
        boxMesh.setColorAt(boxCount, isDemolishing ? DANGER_COLOR : WARN_COLOR);
        boxCount += 1;
      }

      if (isDemolishing && barBgMesh !== null && barFillMesh !== null && barCount < capacity) {
        const barW = Math.max(0.9, Math.min(w, h) * 0.72);
        const barY = groundY + full * demolishHeightScale(progress) + 0.34;
        writer.setEuler(barBgMesh, barCount, cx, barY, cy, 0, glyphYawRot, 0, barW, 0.12, 0.08);
        const remain = Math.max(0.03, 1 - clamp01(progress));
        const fillW = barW * remain;
        const offsetX = -(barW - fillW) / 2;
        const fx = cx + Math.cos(glyphYawRot) * offsetX;
        const fz = cy - Math.sin(glyphYawRot) * offsetX;
        writer.setEuler(barFillMesh, barCount, fx, barY, fz, 0, glyphYawRot, 0, fillW, 0.09, 0.1);
        barCount += 1;
      }
    }
  }

  if (boxMesh !== null) {
    commitOverlayMesh(boxMesh, boxCount);
    if (boxCount > 0 && !Array.isArray(boxMesh.material)) {
      const mat = boxMesh.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.22 + 0.16 * (0.5 + 0.5 * Math.sin(nowMs / 140));
    }
  }
  if (barBgMesh !== null) {
    commitOverlayMesh(barBgMesh, barCount);
  }
  if (barFillMesh !== null) {
    commitOverlayMesh(barFillMesh, barCount);
  }

  const bursts = tracker.sync(channel, heights, mapWidth, mapHeight, db, nowMs);
  if (burstMesh !== null) {
    const burstCount = Math.min(bursts.length, capacity);
    let maxAlpha = 0;
    for (let i = 0; i < burstCount; i++) {
      const b = bursts[i];
      if (b === undefined) {
        continue;
      }
      const u = clamp01((nowMs - b.startedAtMs) / DEMOLISH_BURST_MS);
      const scale = b.radius * (0.75 + u * 0.85);
      maxAlpha = Math.max(maxAlpha, 1 - u);
      writer.setFlat(burstMesh, i, b.cx, b.groundY + 0.16, b.cy, scale, scale);
    }
    commitOverlayMesh(burstMesh, burstCount);
    if (burstCount > 0 && !Array.isArray(burstMesh.material)) {
      (burstMesh.material as THREE.MeshBasicMaterial).opacity = 0.82 * maxAlpha;
    }
  }
}
