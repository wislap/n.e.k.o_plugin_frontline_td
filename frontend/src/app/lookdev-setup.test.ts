import { describe, expect, it, vi } from 'vitest';
import { loadContent } from '../content/index';
import { toFactionId, type Snapshot } from '../core/index';
import type { SimClient } from '../client/sim-client';
import { CombatShot } from '../features/combat/protocol';
import { ROAD_LAYER_ID } from '../features/logistics/protocol';
import { buildLookDevSetup, wrapLookDevClient } from './lookdev-setup';

const db = loadContent();

describe('lookdev-setup', () => {
  it('builds a deterministic LookDev setup on proto_01 with in-bounds industrial and combat entities', () => {
    const setup = buildLookDevSetup(12345);
    expect(setup.mapId).toBe('frontline_td:proto_01');
    const map = db.maps.byId(setup.mapId ?? '');
    expect(map).toBeDefined();
    if (map === undefined) return;

    const f1 = setup.factions.find((f) => f.id === toFactionId(1));
    const f2 = setup.factions.find((f) => f.id === toFactionId(2));
    expect(f1?.start?.structures?.length ?? 0).toBeGreaterThanOrEqual(10);
    expect(f1?.start?.units.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(f2?.start?.units.length ?? 0).toBeGreaterThan(0);

    for (const f of setup.factions) {
      for (const s of f.start?.structures ?? []) {
        expect(s.x).toBeGreaterThanOrEqual(0);
        expect(s.x).toBeLessThan(map.width);
        expect(s.y).toBeGreaterThanOrEqual(0);
        expect(s.y).toBeLessThan(map.height);
      }
      for (const u of f.start?.units ?? []) {
        expect(u.x).toBeGreaterThanOrEqual(0);
        expect(u.x).toBeLessThan(map.width);
        expect(u.y).toBeGreaterThanOrEqual(0);
        expect(u.y).toBeLessThan(map.height);
      }
    }
  });

  it('wraps SimClient to inject cached LookDev roads and static combat shot tracers', () => {
    const width = 60;
    const height = 60;
    const baseSnapshot = {
      tick: 0,
      observer: toFactionId(1),
      layers: {},
      channels: {},
    } as unknown as Snapshot;

    const baseClient = {
      start: vi.fn(),
      stop: vi.fn(),
      reset: vi.fn(),
      restart: vi.fn(),
      setSpeedIndex: vi.fn(),
      issue: vi.fn(),
      isRunning: vi.fn(() => true),
      snapshots: vi.fn(() => ({ previous: baseSnapshot, latest: baseSnapshot, tickMs: 50 })),
      eventsSince: vi.fn(() => ({ events: [], cursor: 0 })),
      queryStats: vi.fn(),
      inspect: vi.fn(),
      subscribe: vi.fn(() => () => undefined),
    } as unknown as SimClient;

    const wrapped = wrapLookDevClient(baseClient, width, height);
    const snapA = wrapped.snapshots();
    const snapB = wrapped.snapshots();
    expect(snapA.latest).not.toBeNull();
    expect(snapB.latest).toBe(snapA.latest);
    expect(snapA.previous).toBe(snapA.latest);

    const roadLayer = snapA.latest?.layers[ROAD_LAYER_ID];
    expect(roadLayer).toBeInstanceOf(Uint8Array);
    expect(roadLayer?.length).toBe(width * height);
    const pavedCount = Array.from(roadLayer ?? []).filter((v) => v > 0).length;
    expect(pavedCount).toBeGreaterThan(20);

    const initEvents = wrapped.eventsSince(0);
    expect(initEvents.events.length).toBe(3);
    expect(initEvents.events.every((e) => e.type === CombatShot.type)).toBe(true);
    expect(wrapped.eventsSince(initEvents.cursor).events).toEqual([]);
    expect(wrapped.eventsSince(Number.MAX_SAFE_INTEGER)).toEqual({ events: [], cursor: 0 });
  });
});
