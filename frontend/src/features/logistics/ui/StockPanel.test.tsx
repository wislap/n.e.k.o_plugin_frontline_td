import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SimClient, SnapshotPair } from '../../../client/sim-client';
import { loadContent } from '../../../content/index';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import type { HudContext } from '../../../ui/hud-panels';
import {
  LogisticsBurstConsumedEvent,
  LogisticsNetworkChannel,
  type LogisticsNetwork,
} from '../protocol';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      if (opts === undefined) {
        return key;
      }
      const parts = Object.entries(opts)
        .filter(([k]) => k !== 'defaultValue')
        .map(([k, v]) => `${k}=${String(v)}`);
      return parts.length > 0 ? `${key}:${parts.join(',')}` : key;
    },
  }),
}));

const { StockPanel } = await import('./StockPanel');

function makeNetwork(cargoCount: number, ammoIdx: number): LogisticsNetwork {
  const zeros = () => new Array<number>(cargoCount).fill(0);
  const stock = zeros();
  stock[ammoIdx] = 50_000;
  const prodRate = zeros();
  prodRate[ammoIdx] = 3_000; // +3/s production
  const consRate = zeros();
  consRate[ammoIdx] = 500; // 0.5/s steady consumption
  const netRate = zeros();
  netRate[ammoIdx] = 2_500; // +2.5/s before burst
  return {
    stock,
    prodRate,
    consRate,
    netRate,
    nodes: { handles: new Float64Array(0), x: new Float32Array(0), y: new Float32Array(0) },
    links: {
      a: new Uint16Array(0),
      b: new Uint16Array(0),
      outBp: new Uint16Array(0),
      inBp: new Uint16Array(0),
      outSat: new Uint8Array(0),
      inSat: new Uint8Array(0),
      pathOffsets: new Uint32Array(0),
      pathCells: new Uint32Array(0),
      m: new Uint32Array(0),
      quotaOut: new Int32Array(0),
      quotaIn: new Int32Array(0),
      volOut: new Int32Array(0),
      volIn: new Int32Array(0),
      intercept: new Uint16Array(0),
    },
    unmet: [],
    unmetExport: [],
    priorities: ['lifeline', 'construction', 'production'],
  };
}

describe('StockPanel', () => {
  it('overlays client-side 5s burst consumption onto consRate tooltip and netRate badge', () => {
    const db = loadContent();
    const ammo = db.cargos.byId('frontline_td:ammo');
    if (ammo === undefined) {
      throw new Error('ammo cargo missing');
    }
    const snap: Snapshot = {
      tick: toTick(20),
      observer: toFactionId(1),
      channels: {
        [LogisticsNetworkChannel.id]: makeNetwork(db.cargos.list.length, ammo.index),
      },
      events: [],
      layers: {},
      changedLayers: [],
    };
    const client = {
      snapshots: (): SnapshotPair => ({
        previous: null,
        latest: snap,
        receivedAt: 0,
        intervalMs: 0,
      }),
      eventsSince: (cursor: number) =>
        cursor === 0
          ? {
              events: [
                {
                  seq: 1,
                  type: LogisticsBurstConsumedEvent.type,
                  // 20_000 milli over 5s = 4_000 milli/s burst consumption.
                  // consRate: 500 + 4_000 = 4_500 (4.5/s); netRate: 2_500 - 4_000 = -1_500 (-1.5/s).
                  payload: { faction: 1, cargo: ammo.index, amount: 20_000 },
                },
              ],
              cursor: 1,
            }
          : { events: [], cursor: 1 },
      subscribe: () => () => undefined,
      submit: vi.fn(),
    } as unknown as SimClient;

    const ctx = { db, client, map: null, isHostile: () => false } as HudContext;
    const html = renderToStaticMarkup(<StockPanel ctx={ctx} />);

    expect(html).toContain('data-cargo="ammo"');
    expect(html).toContain('prod=3,cons=4.5');
    expect(html).toContain('-1.5');
  });
});
