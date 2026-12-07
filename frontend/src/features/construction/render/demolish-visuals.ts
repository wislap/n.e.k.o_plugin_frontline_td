// Client-side demolition teardown visuals (box highlight, progress bar,
// hover highlight, and salvage completion burst) for StructuresLayer.
import * as THREE from 'three';
import type { ContentDb } from '../../../content/index';
import type { InstanceWriter } from '../../../render/instance-writer';
import { OVERLAY_Y } from '../../../render/overlay-elevation';
import { VISUAL } from '../../../render/theme/index';
import { terrainY } from '../../../client/world';
import { STATE_DEMOLISHING, type ConstructionStructures } from '../protocol';

const BURST_LIFT = OVERLAY_Y.commandNode + 0.02;
const QUAT_EPSILON = 1e-4;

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
const BURST_COLOR = new THREE.Color(VISUAL.markers.warn);
const TEMP_BURST_COLOR = new THREE.Color();
const TEMP_BAR_OFFSET = new THREE.Vector3();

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

export interface DemolishSyncOptions {
  readonly observer?: number | null;
  readonly diedHandles?: ReadonlySet<number>;
  readonly ramps?: ArrayLike<number>;
}

/**
 * Tracks active STATE_DEMOLISHING handles across snapshots and emits a short
 * expanding ring burst when a completed demolition disappears from the channel.
 * Filters by observer (avoids fog-exit false bursts), skips combat deaths
 * (via diedHandles), resets cleanly on null snapshots, and swaps two reusable
 * Maps only when the channel identity changes (zero per-frame Map churn).
 */
export class DemolishBurstTracker {
  private prev = new Map<number, TrackedDemolish>();
  private scratch = new Map<number, TrackedDemolish>();
  private lastChannel: ConstructionStructures | undefined = undefined;
  private readonly bursts: DemolishBurst[] = [];

  reset(): void {
    this.prev.clear();
    this.scratch.clear();
    this.bursts.length = 0;
    this.lastChannel = undefined;
  }

  hasActiveBursts(): boolean {
    return this.bursts.length > 0;
  }

  sync(
    channel: ConstructionStructures | undefined,
    heights: ArrayLike<number>,
    mapWidth: number,
    mapHeight: number,
    db: ContentDb,
    nowMs: number,
    opts?: DemolishSyncOptions,
  ): readonly DemolishBurst[] {
    if (channel === undefined) {
      this.prev.clear();
      this.lastChannel = undefined;
    } else if (channel !== this.lastChannel) {
      this.lastChannel = channel;
      const observer = opts?.observer ?? null;
      const diedHandles = opts?.diedHandles;
      const ramps = opts?.ramps;
      const next = this.scratch;
      next.clear();
      for (let i = 0; i < channel.handles.length; i++) {
        if ((channel.state[i] ?? 0) !== STATE_DEMOLISHING) {
          continue;
        }
        if (observer !== null && (channel.faction[i] ?? 0) !== observer) {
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
        const groundY = terrainY(heights, mapWidth, mapHeight, cx, cy, ramps);
        const handle = channel.handles[i] ?? 0;
        next.set(handle, { cx, groundY, cy, radius: Math.max(w, h) * 0.65 });
      }

      for (const [handle, entry] of this.prev) {
        if (!next.has(handle) && !(diedHandles !== undefined && diedHandles.has(handle))) {
          this.bursts.push({ ...entry, startedAtMs: nowMs });
        }
      }
      this.scratch = this.prev;
      this.prev = next;
    }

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

export interface DemolishOverlayCache {
  channel: ConstructionStructures | undefined;
  hoveredHandle: number | null;
  heights: ArrayLike<number> | null;
  capacity: number;
  boxCount: number;
  barCount: number;
  burstCount: number;
  camQuat: THREE.Quaternion;
}

export function makeDemolishOverlayCache(): DemolishOverlayCache {
  return {
    channel: undefined,
    hoveredHandle: null,
    heights: null,
    capacity: -1,
    boxCount: 0,
    barCount: 0,
    burstCount: 0,
    camQuat: new THREE.Quaternion(NaN, NaN, NaN, NaN),
  };
}

function quatChanged(a: THREE.Quaternion, b: THREE.Quaternion): boolean {
  return (
    Math.abs(a.x - b.x) > QUAT_EPSILON ||
    Math.abs(a.y - b.y) > QUAT_EPSILON ||
    Math.abs(a.z - b.z) > QUAT_EPSILON ||
    Math.abs(a.w - b.w) > QUAT_EPSILON
  );
}

export function updateDemolishOverlays(
  meshes: DemolishOverlayMeshes,
  tracker: DemolishBurstTracker,
  cache: DemolishOverlayCache,
  channel: ConstructionStructures | undefined,
  heights: ArrayLike<number>,
  ramps: ArrayLike<number> | undefined,
  mapWidth: number,
  mapHeight: number,
  db: ContentDb,
  capacity: number,
  cameraQuat: THREE.Quaternion,
  nowMs: number,
  hoveredHandle: number | null,
  observer: number | null,
  diedHandles: ReadonlySet<number> | undefined,
  writer: InstanceWriter,
): void {
  const { boxMesh, barBgMesh, barFillMesh, burstMesh } = meshes;
  const channelChanged = channel !== cache.channel;
  const staticDirty =
    channelChanged ||
    hoveredHandle !== cache.hoveredHandle ||
    heights !== cache.heights ||
    capacity !== cache.capacity ||
    (cache.barCount > 0 && quatChanged(cache.camQuat, cameraQuat));

  if (staticDirty) {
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
        const groundY = terrainY(heights, mapWidth, mapHeight, cx, cy, ramps);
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
          writer.setQuat(barBgMesh, barCount, cx, barY, cy, cameraQuat, barW, 0.12, 0.08);
          const remain = Math.max(0.03, 1 - clamp01(progress));
          const fillW = barW * remain;
          TEMP_BAR_OFFSET.set(-(barW - fillW) / 2, 0, 0.02).applyQuaternion(cameraQuat);
          writer.setQuat(
            barFillMesh,
            barCount,
            cx + TEMP_BAR_OFFSET.x,
            barY + TEMP_BAR_OFFSET.y,
            cy + TEMP_BAR_OFFSET.z,
            cameraQuat,
            fillW,
            0.09,
            0.08,
          );
          barCount += 1;
        }
      }
    }

    if (boxMesh !== null && (boxCount > 0 || cache.boxCount > 0 || capacity !== cache.capacity)) {
      commitOverlayMesh(boxMesh, boxCount);
    }
    if (barBgMesh !== null && (barCount > 0 || cache.barCount > 0 || capacity !== cache.capacity)) {
      commitOverlayMesh(barBgMesh, barCount);
    }
    if (
      barFillMesh !== null &&
      (barCount > 0 || cache.barCount > 0 || capacity !== cache.capacity)
    ) {
      commitOverlayMesh(barFillMesh, barCount);
    }

    cache.channel = channel;
    cache.hoveredHandle = hoveredHandle;
    cache.heights = heights;
    cache.capacity = capacity;
    cache.boxCount = boxCount;
    cache.barCount = barCount;
    cache.camQuat.copy(cameraQuat);
  }

  if (boxMesh !== null && cache.boxCount > 0 && !Array.isArray(boxMesh.material)) {
    const mat = boxMesh.material as THREE.MeshBasicMaterial;
    mat.opacity = 0.22 + 0.16 * (0.5 + 0.5 * Math.sin(nowMs / 140));
  }

  if (!channelChanged && !tracker.hasActiveBursts() && cache.burstCount === 0) {
    return;
  }

  const bursts = tracker.sync(channel, heights, mapWidth, mapHeight, db, nowMs, {
    observer,
    ...(diedHandles !== undefined ? { diedHandles } : {}),
    ...(ramps !== undefined ? { ramps } : {}),
  });
  if (burstMesh !== null) {
    const burstCount = Math.min(bursts.length, capacity);
    for (let i = 0; i < burstCount; i++) {
      const b = bursts[i];
      if (b === undefined) {
        continue;
      }
      const u = clamp01((nowMs - b.startedAtMs) / DEMOLISH_BURST_MS);
      const scale = b.radius * (0.75 + u * 0.85);
      writer.setFlat(burstMesh, i, b.cx, b.groundY + BURST_LIFT, b.cy, scale, scale);
      TEMP_BURST_COLOR.copy(BURST_COLOR).multiplyScalar(1 - u);
      burstMesh.setColorAt(i, TEMP_BURST_COLOR);
    }
    if (burstCount > 0 || cache.burstCount > 0) {
      commitOverlayMesh(burstMesh, burstCount);
    }
    cache.burstCount = burstCount;
  }
}
