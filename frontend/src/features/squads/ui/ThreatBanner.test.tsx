import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createSimClient, type WorkerLike } from '../../../client/sim-client';
import { createSnapshotReader } from '../../../client/use-snapshot';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import type { MatchSetup, WorkerToMain } from '../../../protocol/index';
import type { HudContext } from '../../../ui/hud-panels';
import { SquadsChannel, type SquadView } from '../protocol';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { count?: number; time?: string }) =>
      opts?.count !== undefined && opts.time !== undefined
        ? `${key}:${opts.count}:${opts.time}`
        : key,
  }),
}));

const { ThreatBanner, selectThreat, sameThreat } = await import('./ThreatBanner');

function fakeWorker(): WorkerLike & { emit(message: WorkerToMain): void } {
  let listener: ((event: MessageEvent<WorkerToMain>) => void) | null = null;
  return {
    postMessage: () => undefined,
    addEventListener: (_type, cb) => {
      listener = cb;
    },
    emit(message) {
      listener?.({ data: message } as MessageEvent<WorkerToMain>);
    },
  };
}

function snapshotWithThreat(tick: number, launchTickOffset = 100): Snapshot {
  const squad: SquadView = {
    id: 1,
    faction: 2,
    memberCount: 4,
    strength: 4,
    order: { kind: 'gather', x: 10, y: 10, radius: 3, launchTick: tick + launchTickOffset },
    phase: 'gather',
    centroid: { x: 10, y: 10 },
  };
  return {
    tick: toTick(tick),
    observer: toFactionId(1),
    channels: { [SquadsChannel.id]: { squads: [squad] } },
    events: [],
    layers: {},
    changedLayers: [],
  };
}

function emptySnapshot(tick: number): Snapshot {
  return {
    tick: toTick(tick),
    observer: toFactionId(1),
    channels: { [SquadsChannel.id]: { squads: [] } },
    events: [],
    layers: {},
    changedLayers: [],
  };
}

describe('ThreatBanner selector & dedupe', () => {
  it('selects threat summary and preserves reference across equal summaries', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start({} as MatchSetup);
    const read = createSnapshotReader(client, selectThreat, sameThreat);

    expect(read()).toBeNull();

    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshotWithThreat(10, 100) });
    const first = read();
    expect(first).toEqual({ count: 4, ticksLeft: 100 });

    // Same remaining ticks -> sameThreat holds -> cached reference preserved.
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshotWithThreat(20, 100) });
    expect(read()).toBe(first);

    // Remaining ticks changes -> returns updated summary.
    worker.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshotWithThreat(20, 60) });
    const updated = read();
    expect(updated).toEqual({ count: 4, ticksLeft: 60 });
    expect(updated).not.toBe(first);

    // Restart clears latest to null -> returns null.
    client.restart({} as MatchSetup);
    expect(read()).toBeNull();
  });
});

describe('ThreatBanner markup', () => {
  it('renders threat banner, clears synchronously on client swap, and renders again on new threat', () => {
    const workerA = fakeWorker();
    const clientA = createSimClient(workerA);
    clientA.start({} as MatchSetup);
    workerA.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshotWithThreat(10, 100) });

    const workerB = fakeWorker();
    const clientB = createSimClient(workerB);
    clientB.start({} as MatchSetup);

    const htmlA = renderToStaticMarkup(
      <ThreatBanner ctx={{ client: clientA } as unknown as HudContext} />,
    );
    expect(htmlA).toContain('hud.threat:4:00:05');

    // Swapping ctx.client to clientB (latest === null) renders empty synchronously.
    const htmlSwap = renderToStaticMarkup(
      <ThreatBanner ctx={{ client: clientB } as unknown as HudContext} />,
    );
    expect(htmlSwap).toBe('');

    // Receiving a threat snapshot on clientB renders the new threat.
    workerB.emit({ kind: 'snapshot', sessionId: 1, snapshot: snapshotWithThreat(20, 40) });
    const htmlB = renderToStaticMarkup(
      <ThreatBanner ctx={{ client: clientB } as unknown as HudContext} />,
    );
    expect(htmlB).toContain('hud.threat:4:00:02');

    // Snapshot with no threats renders empty.
    workerB.emit({ kind: 'snapshot', sessionId: 1, snapshot: emptySnapshot(30) });
    const htmlCleared = renderToStaticMarkup(
      <ThreatBanner ctx={{ client: clientB } as unknown as HudContext} />,
    );
    expect(htmlCleared).toBe('');
  });
});
