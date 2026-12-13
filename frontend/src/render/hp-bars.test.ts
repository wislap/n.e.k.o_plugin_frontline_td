import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { Snapshot } from '../core/index';
import type { SnapshotPair } from '../client/sim-client';
import { airHoverOffset } from '../client/world';
import { cameraTransitionState } from './camera-transition';
import { ensureInstanceColor } from './instanced-mesh';
import { InstanceWriter } from './instance-writer';
import { makeHpBarsCache, PooledHpBarSink, stepHpBarsFrame, type HpBarCollector } from './hp-bars';

function makeSnap(tick: number): Snapshot {
  return {
    tick,
    observer: 0,
    channels: new Map(),
    layers: new Map(),
    stats: new Map(),
  } as unknown as Snapshot;
}

describe('HpBars dirty-gating', () => {
  it('skips redundant GPU buffer uploads and collector scans on paused frames and re-orients billboards on camera rotation', () => {
    const bgGeo = new THREE.PlaneGeometry(1, 0.12);
    const fgGeo = new THREE.PlaneGeometry(1, 0.084);
    const mat = new THREE.MeshBasicMaterial();
    const bg = new THREE.InstancedMesh(bgGeo, mat, 8);
    const fg = new THREE.InstancedMesh(fgGeo, mat, 8);
    ensureInstanceColor(fg);

    const heights = new Uint8Array(16);
    const writer = new InstanceWriter();
    const color = new THREE.Color();
    const offset = new THREE.Vector3();
    const cache = makeHpBarsCache();
    const setCapacity = vi.fn();
    const sink = new PooledHpBarSink();

    const collectCalls = vi.fn();
    const collect: HpBarCollector = (_pair, _alpha, s) => {
      collectCalls();
      s.push(2, 2, 1.0, 0.8, 5000);
    };

    const snap = makeSnap(10);
    const pair: SnapshotPair = {
      latest: snap,
      previous: snap,
      receivedAt: 1000,
      intervalMs: 50,
    };
    const camQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.6, 0.3, 0));

    // Frame 1 (alpha === 1, paused): collects and uploads once.
    stepHpBarsFrame(
      bg,
      fg,
      pair,
      1,
      collect,
      heights,
      undefined,
      4,
      4,
      8,
      setCapacity,
      camQuat,
      sink,
      writer,
      color,
      offset,
      cache,
    );
    expect(collectCalls).toHaveBeenCalledTimes(1);
    expect(bg.visible).toBe(true);
    expect(fg.visible).toBe(true);
    const bgVer1 = bg.instanceMatrix.version;
    const fgVer1 = fg.instanceMatrix.version;
    const colVer1 = fg.instanceColor?.version ?? 0;

    // Frame 2 (paused, stationary camera): zero collector calls and zero VBO uploads.
    stepHpBarsFrame(
      bg,
      fg,
      pair,
      1,
      collect,
      heights,
      undefined,
      4,
      4,
      8,
      setCapacity,
      camQuat,
      sink,
      writer,
      color,
      offset,
      cache,
    );
    expect(collectCalls).toHaveBeenCalledTimes(1);
    expect(bg.instanceMatrix.version).toBe(bgVer1);
    expect(fg.instanceMatrix.version).toBe(fgVer1);
    expect(fg.instanceColor?.version).toBe(colVer1);

    // Frame 3 (paused, camera orbits): re-orients billboards without re-scanning snapshot channels.
    const rotatedQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.6, 1.1, 0));
    stepHpBarsFrame(
      bg,
      fg,
      pair,
      1,
      collect,
      heights,
      undefined,
      4,
      4,
      8,
      setCapacity,
      rotatedQuat,
      sink,
      writer,
      color,
      offset,
      cache,
    );
    expect(collectCalls).toHaveBeenCalledTimes(1);
    expect(bg.instanceMatrix.version).toBe(bgVer1 + 1);
    expect(fg.instanceMatrix.version).toBe(fgVer1 + 1);

    expect(fg.instanceColor?.version).toBe(colVer1);
    bgGeo.dispose();
    fgGeo.dispose();
    mat.dispose();
  });

  it('moves only airborne bars when the same paused snapshot changes view and reverses', () => {
    const bg = new THREE.InstancedMesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), 2);
    const fg = new THREE.InstancedMesh(bg.geometry, bg.material, 2);
    ensureInstanceColor(fg);
    const pair = { latest: makeSnap(4), previous: null, receivedAt: 0, intervalMs: 50 };
    const sink = new PooledHpBarSink();
    const cache = makeHpBarsCache();
    const collect = vi.fn<HpBarCollector>((_, _alpha, bars) => {
      bars.push(1, 1, 0.8, 0.9, 6200, true);
      bars.push(2, 2, 0.8, 0.9, 6200);
    });
    const heights = new Uint8Array(16);
    const original = cameraTransitionState.blend;
    try {
      for (const blend of [0, 0.4, 1, 0.7, 0]) {
        cameraTransitionState.blend = blend;
        stepHpBarsFrame(
          bg,
          fg,
          pair,
          1,
          collect,
          heights,
          undefined,
          4,
          4,
          2,
          vi.fn(),
          new THREE.Quaternion(),
          sink,
          new InstanceWriter(),
          new THREE.Color(),
          new THREE.Vector3(),
          cache,
        );
        for (const mesh of [bg, fg]) {
          expect(mesh.instanceMatrix.array[13]).toBeCloseTo(1.05 + airHoverOffset(blend));
          expect(mesh.instanceMatrix.array[29]).toBeCloseTo(1.05);
        }
      }
      expect(collect).toHaveBeenCalledTimes(1);
      expect(fg.instanceColor?.version).toBe(1);
    } finally {
      cameraTransitionState.blend = original;
      bg.geometry.dispose();
      bg.material.dispose();
    }
  });
});
