import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadContent } from '../../../content/index';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { RoadWorksChannel, SalvageChannel, StructuresChannel } from '../../construction/protocol';
import { ROAD_LAYER_ID } from '../../logistics/protocol';
import { VISION_STATE_LAYER_ID } from '../../vision/protocol';
import type { PropInstance, PropKind } from './scatter-assets';
import { createScatterInstances, SCATTER_MESH_PREFIX } from './scatter-instances';

const db = loadContent();
const visionId = VISION_STATE_LAYER_ID + '#1';
const grid = { width: 100, height: 1, ramps: new Uint8Array(100) };
const heights = new Uint8Array(100);
const center = { x: 1, y: 0.5 };
const prop = (x: number): PropInstance => ({
  x,
  z: 0.5,
  cell: Math.floor(x),
  rotY: Math.PI,
  lean: 0,
  scale: 1,
  tint: x / 100,
  yOffset: 0,
});
const props = {
  grass: [prop(2.5), prop(86.5)],
  flower: [prop(3.5), prop(86.5)],
  stone: [prop(4.5), prop(5.5)],
  ore: [prop(6.5)],
  shrub: [prop(7.5)],
};
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose();
});

function snapshot({ structureX = 20, hp = 10000 } = {}): Snapshot {
  return {
    tick: toTick(1),
    observer: toFactionId(1),
    events: [],
    changedLayers: [],
    layers: { [visionId]: new Uint8Array(100).fill(2), [ROAD_LAYER_ID]: new Uint8Array(100) },
    channels: {
      [StructuresChannel.id]: {
        handles: new Float64Array([1]),
        kind: new Uint16Array([db.structures.byId('frontline_td:turret')?.index ?? 0]),
        x: new Uint16Array([structureX]),
        y: new Uint16Array(1),
        hpBp: new Uint16Array([hp]),
      },
      [RoadWorksChannel.id]: { projects: { cells: new Uint32Array([21]) } },
      [SalvageChannel.id]: {
        handles: new Float64Array([2]),
        x: new Float32Array([22.5]),
        y: new Float32Array([0.5]),
      },
    },
  };
}

function fixture(content = db) {
  const group = new THREE.Group();
  const geometry = new THREE.BoxGeometry();
  const material = new THREE.MeshBasicMaterial();
  cleanup.push(() => {
    geometry.dispose();
    material.dispose();
  });
  function makeMesh(kind: PropKind) {
    const mesh = new THREE.InstancedMesh(geometry, material, props[kind].length);
    mesh.name = SCATTER_MESH_PREFIX + kind;
    group.add(mesh);
    cleanup.push(() => {
      mesh.dispose();
    });
    return mesh;
  }
  const meshes = {
    grass: makeMesh('grass'),
    flower: makeMesh('flower'),
    stone: makeMesh('stone'),
    ore: makeMesh('ore'),
    shrub: makeMesh('shrub'),
  };
  const instances = createScatterInstances({ db: content, grid, heights, props, meadowTint: null });
  instances.bind(group);
  const frame = (s: Snapshot, visible = true, x = 1, density = 1) => {
    instances.update(s, { x, y: center.y }, density, visible);
  };
  const versions = () =>
    Object.values(meshes).map((m) => [m.instanceMatrix.version, m.instanceColor?.version]);
  return { group, meshes, makeMesh, instances, frame, versions };
}

describe('scatter instance updates', () => {
  it('keeps all buffers unchanged for copied channels, health changes and already explored ore', () => {
    const byIndex = vi.fn((index: number) => db.structures.byIndex(index));
    const { frame, versions } = fixture({ ...db, structures: { ...db.structures, byIndex } });
    frame(snapshot());
    expect(byIndex).toHaveBeenCalledTimes(1);
    const initial = versions();
    const next = snapshot({ hp: 8000 });
    next.tick = toTick(2);
    next.layers[visionId] = new Uint8Array(100).fill(1);
    frame(next);
    expect(byIndex).toHaveBeenCalledTimes(1);
    expect(versions()).toEqual(initial);
  });

  it('uses the exact focus within one four-cell interval and defers hidden changes until 3D returns', () => {
    const { frame, meshes, versions } = fixture();
    const s = snapshot();
    frame(s);
    const initial = versions();
    frame(s, true, 1.1);
    expect(versions()).toEqual(initial);
    frame(s, true, 1.6);
    expect(meshes.grass.count).toBe(2);
    expect(meshes.flower.count).toBe(2);
    expect(versions().slice(2)).toEqual(initial.slice(2));
    const moved = versions();
    const next = snapshot();
    next.channels[RoadWorksChannel.id] = { projects: { cells: new Uint32Array([86]) } };
    frame(next, false, 1.6);
    expect(versions()).toEqual(moved);
    frame(next, true, 1.6);
    expect(meshes.grass.count).toBe(1);
    expect(meshes.flower.count).toBe(1);
    const returned = versions();
    frame(snapshotWithRoad(86), true, 1.6);
    expect(versions()).toEqual(returned);
  });

  it('only rewrites changed ordered batches, including equal counts and restored visibility', () => {
    const { frame, meshes, versions } = fixture();
    frame(snapshotWithRoad(4));
    const first = versions();
    expect(meshes.stone.count).toBe(1);
    expect(meshes.stone.instanceMatrix.array[12]).toBe(5.5);
    frame(snapshotWithRoad(5));
    expect(meshes.stone.count).toBe(1);
    expect(meshes.stone.instanceMatrix.array[12]).toBe(4.5);
    expect(versions()[2]).not.toEqual(first[2]);
    expect(versions().filter((_, i) => i !== 2)).toEqual(first.filter((_, i) => i !== 2));
    const hidden = snapshot();
    hidden.layers[visionId] = new Uint8Array(100);
    frame(hidden);
    expect(meshes.ore.visible).toBe(false);
    expect(meshes.stone.count).toBe(2);
    const before = versions();
    frame(snapshot());
    expect(meshes.ore.visible).toBe(true);
    expect(versions()[3]).not.toEqual(before[3]);
    expect(versions().slice(0, 3)).toEqual(before.slice(0, 3));
  });

  it('writes new terrain elevations into reused meshes even when the visible list is identical', () => {
    const { group, meshes, frame } = fixture();
    const s = snapshot();
    frame(s);
    expect(meshes.stone.instanceMatrix.array[13]).toBe(0);
    const changed = createScatterInstances({
      db,
      grid,
      heights: new Uint8Array(100).fill(2),
      props,
      meadowTint: null,
    });
    changed.bind(group);
    changed.update(s, center, 1, true);
    expect(meshes.stone.instanceMatrix.array[13]).toBe(1);
  });

  it('updates structure footprints and salvage and respects grass density and mesh replacement', () => {
    const { frame, meshes, versions, group, instances, makeMesh } = fixture();
    const s = snapshot();
    frame(s);
    const initial = versions();
    const build = snapshot({ structureX: 2 });
    build.channels[SalvageChannel.id] = {
      handles: new Float64Array([2]),
      x: new Float32Array([7.5]),
      y: new Float32Array([0.2]),
    };
    frame(build);
    expect(meshes.grass.visible).toBe(false);
    expect(meshes.shrub.visible).toBe(false);
    frame(s, true, 1, 0.25);
    expect(meshes.shrub.visible).toBe(true);
    expect(meshes.grass.visible).toBe(false);
    group.remove(meshes.grass);
    instances.bind(group);
    frame(s);
    const fresh = makeMesh('grass');
    instances.bind(group);
    expect(fresh.instanceColor).not.toBeNull();
    frame(s);
    expect(fresh.count).toBe(1);
    expect(fresh.instanceMatrix.version).toBeGreaterThan(0);
    expect(versions().slice(1, 4)).toEqual(initial.slice(1, 4));
  });
});

function snapshotWithRoad(cell: number): Snapshot {
  const s = snapshot();
  const road = new Uint8Array(100);
  road[cell] = 1;
  s.layers[ROAD_LAYER_ID] = road;
  return s;
}
