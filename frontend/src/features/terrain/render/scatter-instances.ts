// Each map owns its occupancy mask and the ordered props currently packed
// into each mesh. Neither worker snapshots nor camera motion imply a GPU write.
import * as THREE from 'three';
import { terrainY } from '../../../client/world';
import type { ContentDb } from '../../../content/index';
import { readChannel, readLayer, type Snapshot } from '../../../core/index';
import { commitInstancedMesh, ensureInstanceColor } from '../../../render/instanced-mesh';
import { InstanceWriter } from '../../../render/instance-writer';
import { RoadWorksChannel, SalvageChannel, StructuresChannel } from '../../construction/protocol';
import { ROAD_LAYER_ID } from '../../logistics/protocol';
import { VISION_STATE_LAYER_ID } from '../../vision/protocol';
import type { TerrainGrid } from '../content';
import type { PropInstance, PropKind } from './scatter-assets';

export const SCATTER_MESH_PREFIX = 'scatter-';
const FLOWER_COLORS = ['#f4f2e8', '#ffd94d', '#e8ecf4', '#d7e8ff'] as const;
const MEADOW_VIEW_DIST = 85;

export interface MeadowTint {
  rampLow: THREE.Color;
  rampHigh: THREE.Color;
  hMin: number;
  hMax: number;
}

interface ScatterMap {
  readonly grid: Pick<TerrainGrid, 'width' | 'height' | 'ramps'>;
  readonly heights: ArrayLike<number>;
  readonly props: Readonly<Record<PropKind, readonly PropInstance[]>>;
  readonly db: ContentDb;
  readonly meadowTint: MeadowTint | null;
}

interface Batch {
  readonly kind: PropKind;
  readonly meadow: boolean;
  mesh: THREE.InstancedMesh | null;
  readonly visible: PropInstance[];
  dirty: boolean;
  initialized: boolean;
}

function sameValues(a: ArrayLike<number> | undefined, b: ArrayLike<number> | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function readOccupancy(snapshot: Snapshot) {
  return {
    structures: readChannel(snapshot, StructuresChannel),
    salvage: readChannel(snapshot, SalvageChannel),
    roadworks: readChannel(snapshot, RoadWorksChannel)?.projects.cells,
    road: readLayer(snapshot, ROAD_LAYER_ID) ?? undefined,
  };
}

type OccupancyInputs = ReturnType<typeof readOccupancy>;

// Structured cloning also copies channels with unchanged footprints. HP,
// construction progress, IDs and road project metadata cannot affect scatter.
function sameOccupancy(a: OccupancyInputs, b: OccupancyInputs): boolean {
  return (
    sameValues(a.structures?.kind, b.structures?.kind) &&
    sameValues(a.structures?.x, b.structures?.x) &&
    sameValues(a.structures?.y, b.structures?.y) &&
    sameValues(a.salvage?.x, b.salvage?.x) &&
    sameValues(a.salvage?.y, b.salvage?.y) &&
    sameValues(a.roadworks, b.roadworks) &&
    sameValues(a.road, b.road)
  );
}

function rebuildOccupancy(
  occupied: Uint8Array,
  { grid, db }: ScatterMap,
  { structures, roadworks, road, salvage }: OccupancyInputs,
): void {
  const cells = occupied.length;
  occupied.fill(0);
  if (structures !== null) {
    for (let i = 0; i < structures.handles.length; i++) {
      const k = db.structures.byIndex(structures.kind[i] ?? 0);
      if (k === undefined) {
        continue;
      }
      const x0 = structures.x[i] ?? 0;
      const y0 = structures.y[i] ?? 0;
      for (let dy = 0; dy < k.footprint.h; dy++) {
        for (let dx = 0; dx < k.footprint.w; dx++) {
          const cx = x0 + dx;
          const cy = y0 + dy;
          if (cx >= 0 && cx < grid.width && cy >= 0 && cy < grid.height) {
            occupied[cy * grid.width + cx] = 1;
          }
        }
      }
    }
  }
  if (road !== undefined) {
    for (let i = 0; i < cells && i < road.length; i++) {
      if ((road[i] ?? 0) >= 1) {
        occupied[i] = 1;
      }
    }
  }
  if (roadworks !== undefined) {
    for (let i = 0; i < roadworks.length; i++) {
      const c = roadworks[i] ?? 0;
      if (c >= 0 && c < cells) {
        occupied[c] = 1;
      }
    }
  }
  if (salvage !== null) {
    for (let i = 0; i < salvage.handles.length; i++) {
      const cx = Math.floor(salvage.x[i] ?? 0);
      const cy = Math.floor(salvage.y[i] ?? 0);
      if (cx >= 0 && cx < grid.width && cy >= 0 && cy < grid.height) {
        occupied[cy * grid.width + cx] = 1;
      }
    }
  }
}

// Compare the ordered prefix against the same immutable prop list. A count
// alone misses two occupied cells swapping places, and a new mesh still needs
// its first commit even when the selection is empty.
function selectVisible(
  batch: Batch,
  props: readonly PropInstance[],
  occupied: Uint8Array,
  vision: ArrayLike<number> | null,
  center: { x: number; y: number },
  density: number,
): boolean {
  const { kind, visible, meadow } = batch;
  let changed = !batch.initialized;
  let count = 0;
  for (const p of props) {
    if (occupied[p.cell] !== 0) continue;
    if (kind === 'grass' && p.rotY > density * Math.PI * 2) continue;
    if (meadow) {
      const dx = p.x - center.x;
      const dz = p.z - center.y;
      if (dx * dx + dz * dz > MEADOW_VIEW_DIST * MEADOW_VIEW_DIST) continue;
    }
    // Ambient props are shaded by the fog shader. Only ore needs CPU hiding.
    if (kind === 'ore' && vision?.[p.cell] === 0) continue;
    if (visible[count] !== p) {
      visible[count] = p;
      changed = true;
    }
    count++;
  }
  if (visible.length !== count) {
    visible.length = count;
    changed = true;
  }
  return changed;
}

export function createScatterInstances(map: ScatterMap) {
  const { grid, heights, props, meadowTint } = map;
  const { width: mapWidth, height: mapHeight, ramps } = grid;
  const occupied = new Uint8Array(mapWidth * mapHeight);
  const batches: Batch[] = (Object.keys(props) as PropKind[]).map((kind) => ({
    kind,
    meadow: kind === 'grass' || kind === 'flower',
    visible: [],
    mesh: null,
    dirty: true,
    initialized: false,
  }));
  const writer = new InstanceWriter();
  const scratchColor = new THREE.Color();
  const hSpan = meadowTint === null ? 1 : Math.max(meadowTint.hMax - meadowTint.hMin, 1e-3);
  let previous: Snapshot | null = null;
  let occupancy: OccupancyInputs | undefined;
  let vision: ArrayLike<number> | null = null;
  let camX: number;
  let camY: number;
  let grassDensity: number;

  const bind = (group: THREE.Group): void => {
    for (const batch of batches) {
      const node = group.getObjectByName(SCATTER_MESH_PREFIX + batch.kind);
      const mesh = node instanceof THREE.InstancedMesh ? node : null;
      if (mesh === batch.mesh) continue;
      batch.mesh = mesh;
      batch.initialized = false;
      batch.dirty = true;
      // Allocate before prewarm, including for ore hidden by fog.
      if (mesh !== null) ensureInstanceColor(mesh);
    }
  };

  function write(
    mesh: THREE.InstancedMesh,
    kind: PropKind,
    visible: readonly PropInstance[],
  ): void {
    let count = 0;
    for (const p of visible) {
      const scale = p.scale;
      writer.setEuler(
        mesh,
        count,
        p.x,
        terrainY(heights, mapWidth, mapHeight, p.x, p.z, ramps) + p.yOffset,
        p.z,
        p.lean,
        p.rotY,
        0,
        scale,
        scale,
        scale,
      );
      const t = p.tint;
      if (kind === 'flower') {
        const ci = Math.floor((p.rotY / (Math.PI * 2)) * FLOWER_COLORS.length);
        scratchColor.set(FLOWER_COLORS[ci % FLOWER_COLORS.length] ?? '#ffffff');
        scratchColor.multiplyScalar(t);
      } else if (kind === 'grass' && meadowTint !== null) {
        // Match the rendered terrain PBR grass linear albedo (pbrGrass * mix(1, meadowTint*1.85, 0.38))
        // so grass blades blend smoothly into the meadow without over-bright or black spikes.
        const hNorm = Math.min(1, Math.max(0, ((heights[p.cell] ?? 0) - meadowTint.hMin) / hSpan));
        scratchColor.copy(meadowTint.rampLow).lerp(meadowTint.rampHigh, hNorm);
        scratchColor.setRGB(
          0.265 * (0.62 + scratchColor.r * 1.85 * 0.38) * t,
          0.325 * (0.62 + scratchColor.g * 1.85 * 0.38) * t,
          0.175 * (0.62 + scratchColor.b * 1.85 * 0.38) * t,
        );
      } else {
        scratchColor.setRGB(t, t, t);
      }
      mesh.setColorAt(count, scratchColor);
      count++;
    }
    commitInstancedMesh(mesh, count);
  }

  const update = (
    snapshot: Snapshot,
    center: { x: number; y: number },
    density: number,
    meadowVisible: boolean,
  ): void => {
    let occupancyChanged = false;
    let visionChanged = false;
    if (previous !== snapshot) {
      const next = readOccupancy(snapshot);
      if (!occupancy || !sameOccupancy(occupancy, next)) {
        rebuildOccupancy(occupied, map, next);
        occupancyChanged = true;
      }
      occupancy = next;
      const nextVision = readLayer(snapshot, `${VISION_STATE_LAYER_ID}#${snapshot.observer}`);
      visionChanged = vision !== nextVision;
      vision = nextVision;
      previous = snapshot;
    }
    // Even a sub-cell pan can cross the distance threshold of a single tuft.
    const moved = camX !== center.x || camY !== center.y;
    const densityChanged = density !== grassDensity;
    camX = center.x;
    camY = center.y;
    grassDensity = density;
    for (const batch of batches) {
      const { kind, mesh, meadow } = batch;
      if (
        occupancyChanged ||
        (meadow && moved) ||
        (kind === 'grass' && densityChanged) ||
        (kind === 'ore' && visionChanged)
      ) {
        batch.dirty = true;
      }
      // Keep changes pending while tactical view hides the meadow.
      if (!batch.dirty || mesh === null || (meadow && !meadowVisible)) continue;
      batch.dirty = false;
      if (selectVisible(batch, props[kind], occupied, vision, center, density)) {
        write(mesh, kind, batch.visible);
        batch.initialized = true;
      }
    }
  };
  return { bind, update };
}
