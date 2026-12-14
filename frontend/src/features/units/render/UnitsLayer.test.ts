import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import { factionColorHex } from '../../../render/faction-colors';
import { DenseUnitsChannel, type DenseUnits } from '../protocol';
import { createUnitInstances } from './UnitsLayer';

const kinds = [
  { radius: 0.35, scale: 1, air: false },
  { radius: 0.4, scale: 0.9, air: true },
];
const grid = { width: 8, height: 8, ramps: new Uint8Array(64) };
const heights = new Uint8Array(64);
const none = new Set<number>();

interface Row {
  handle: number;
  x: number;
  air?: boolean;
  energy?: number;
  faction?: number;
}

function snapshot(rows: Row[], observer = 1): Snapshot {
  const units: DenseUnits = {
    handles: Float64Array.from(rows, (r) => r.handle),
    x: Float32Array.from(rows, (r) => r.x),
    y: new Float32Array(rows.length).fill(3),
    kind: Uint16Array.from(rows, (r) => (r.air ? 1 : 0)),
    faction: Uint16Array.from(rows, (r) => r.faction ?? 1),
    moving: new Uint8Array(rows.length),
    hpBp: new Uint16Array(rows.length).fill(10000),
    energyBp: Uint16Array.from(rows, (r) => r.energy ?? 0xffff),
  };
  return {
    tick: toTick(1),
    observer: toFactionId(observer),
    channels: { [DenseUnitsChannel.id]: units },
    layers: {},
    changedLayers: [],
    events: [],
  };
}

function fixture(capacity = 4) {
  const mesh = () =>
    new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial(), capacity);
  const meshes = { robot: mesh(), drone: mesh(), shadow: mesh(), ring: mesh(), energy: mesh() };
  const update = createUnitInstances(meshes, kinds, 2500, grid);
  function draw(
    latest: Snapshot | null,
    selected = none,
    blend = 0,
    previous: Snapshot | null = null,
    time = 50,
  ) {
    return update(
      { latest, previous, receivedAt: 0, intervalMs: 50 },
      selected,
      heights,
      blend,
      time,
    );
  }
  return { ...meshes, draw };
}

function versions(mesh: THREE.InstancedMesh) {
  const dim = mesh.geometry.getAttribute('aDim') as THREE.InstancedBufferAttribute;
  return [mesh.instanceMatrix.version, mesh.instanceColor?.version, dim.version];
}

describe('unit instance streams', () => {
  it('keeps interpolating poses across snapshots without uploading unchanged appearance', () => {
    const { draw, robot, drone, shadow, ring } = fixture();
    const air = { handle: 2, x: 4, air: true };
    const rows = [{ handle: 1, x: 2 }, air];
    const from = snapshot(rows);
    const to = snapshot([{ handle: 1, x: 4 }, air]);
    draw(from);
    const initial = versions(robot);
    draw(snapshot(rows));
    expect(versions(robot)).toEqual(initial);
    const selected = new Set([1]);
    draw(from, selected);
    expect(versions(robot)).toEqual([1, 2, 2]);
    expect(versions(drone)).toEqual([1, 1, 1]);
    expect(ring.count).toBe(1);
    draw(to, selected, 0, from, 25);
    expect(robot.instanceMatrix.array[12]).toBe(3);
    expect(ring.instanceMatrix.array[12]).toBe(3);
    draw(to, selected, 0, from, 50);
    expect(robot.instanceMatrix.array[12]).toBe(4);
    expect(versions(robot)).toEqual([3, 2, 2]);
    draw(to, selected, 1, from);
    expect(versions(drone)).toEqual([2, 1, 1]);
    expect(shadow.instanceMatrix.version).toBe(1);
    expect(versions(robot)).toEqual([3, 2, 2]);
    draw(to);
    expect(ring.visible).toBe(false);
    expect(versions(robot)).toEqual([3, 3, 3]);
  });

  it('tracks effective energy bands, observer colors and packed slot replacement', () => {
    const { draw, robot, energy } = fixture();
    const row = { handle: 1, x: 2 };
    draw(snapshot([row]));
    draw(snapshot([{ ...row, energy: 2499 }]));
    expect(versions(robot)).toEqual([1, 2, 2]);
    expect(energy.count).toBe(1);
    draw(snapshot([{ ...row, energy: 12 }]));
    expect(versions(robot)).toEqual([1, 2, 2]);
    expect(energy.instanceColor?.version).toBe(1);
    draw(snapshot([{ ...row, energy: 0 }]));
    expect(versions(robot)).toEqual([1, 3, 3]);
    expect(energy.instanceColor?.version).toBe(2);
    expect(energy.instanceMatrix.version).toBe(1);
    draw(snapshot([{ ...row, energy: 2500 }]));
    expect(energy.visible).toBe(false);
    expect(versions(robot)).toEqual([1, 4, 4]);
    draw(snapshot([row], 2));
    expect(versions(robot)).toEqual([1, 5, 4]);
    const second = { handle: 2, x: 3, faction: 2 };
    draw(snapshot([row, second]));
    draw(snapshot([second]));
    expect(robot.count).toBe(1);
    expect(robot.instanceMatrix.array[12]).toBe(3);
    expect(robot.instanceColor?.getX(0)).toBeCloseTo(new THREE.Color(factionColorHex(2, 1)).r);
  });

  it('hides undersized meshes, seeds replacements and handles empty and missing channels', () => {
    const small = fixture(1);
    const latest = snapshot([
      { handle: 1, x: 1 },
      { handle: 2, x: 2 },
    ]);
    expect(small.draw(latest)).toBe(2);
    expect(small.robot.visible).toBe(false);
    const { draw, robot } = fixture(2);
    draw(latest);
    expect(versions(robot)).toEqual([1, 1, 1]);
    draw(snapshot([]));
    expect(robot.count).toBe(0);
    draw(latest);
    expect(robot.visible).toBe(true);
    expect(versions(robot)).toEqual([2, 2, 2]);
    draw(null);
    expect(robot.visible).toBe(false);
  });
});
