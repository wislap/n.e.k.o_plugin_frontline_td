// EndScreen unit tests: verifies MatchSummaryChannel outcome rendering, dialog
// ARIA/stack-order contract, zero empty settlement strip, and Decision 4c-A
// forced return-to-claim CTA.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { contentId, toFactionId, toTick, type Snapshot } from '../core/index';
import { MatchSummaryChannel, type MatchSetup, type WorkerToMain } from '../protocol/index';
import { createSimClient, type WorkerLike } from '../client/sim-client';

vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  type Creator<T> = import('zustand/vanilla').StateCreator<T>;
  const createImpl = <T,>(createState: Creator<T>) => {
    const api = createStore<T>()(createState);
    const useBound = (selector?: (s: T) => unknown): unknown =>
      selector !== undefined ? selector(api.getState()) : api.getState();
    return Object.assign(useBound, api);
  };
  return {
    create: (<T,>(createState?: Creator<T>) =>
      createState !== undefined
        ? createImpl(createState)
        : (fn: Creator<T>) => createImpl(fn)) as unknown,
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (
      key: string,
      opts?: {
        count?: number;
        time?: string;
        credits?: number;
        threshold?: number;
        actual?: number;
      },
    ) =>
      opts?.count !== undefined
        ? `${key}:${opts.count}`
        : opts?.time !== undefined
          ? `${key}:${opts.time}`
          : opts?.credits !== undefined
            ? `${key}:${opts.credits}`
            : opts?.actual !== undefined && opts.threshold !== undefined
              ? `${key}:${opts.actual}/${opts.threshold}`
              : opts?.threshold !== undefined
                ? `${key}:${opts.threshold}`
                : key,
  }),
}));

const { useOverlayStore } = await import('../client/overlay-store');
const { EndScreen } = await import('./EndScreen');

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

function endedSnapshot(
  observer: number,
  winner: number,
  tick = 2400,
  overrides?: {
    unitsAlive?: number;
    structuresAlive?: number;
    enemyWaves?: number;
    capturesCompleted?: number;
    stock?: Record<string, number>;
  },
): Snapshot {
  return {
    tick: toTick(tick),
    observer: toFactionId(observer),
    channels: {
      [MatchSummaryChannel.id]: {
        ended: true,
        winner,
        tick: toTick(tick),
        factions: [
          {
            faction: toFactionId(1),
            unitsAlive: overrides?.unitsAlive ?? 5,
            structuresAlive: overrides?.structuresAlive ?? 4,
            wavesLaunched: 0,
            capturesCompleted: overrides?.capturesCompleted ?? 0,
            constructionsCompleted: 1,
            roadSegmentsCompleted: 0,
            lowestCoreHpBp: 10000,
            powerOutEntityTicks: 0,
            interceptedCycles: 0,
            peakUnitsAlive: overrides?.unitsAlive ?? 5,
            stock: overrides?.stock ?? { material: 1200 },
            lossesByTag: {},
            capturesByTag: {},
          },
          {
            faction: toFactionId(2),
            unitsAlive: 0,
            structuresAlive: 0,
            wavesLaunched: overrides?.enemyWaves ?? 6,
            capturesCompleted: 0,
            constructionsCompleted: 0,
            roadSegmentsCompleted: 0,
            lowestCoreHpBp: 0,
            powerOutEntityTicks: 0,
            interceptedCycles: 0,
            peakUnitsAlive: 0,
            stock: {},
            lossesByTag: {},
            capturesByTag: {},
          },
        ],
      },
    },
    events: [],
    layers: {},
    changedLayers: [],
  };
}

describe('EndScreen', () => {
  beforeEach(() => {
    useOverlayStore.getState().reset();
  });

  it('shows MatchSummaryChannel stats with accessible dialog semantics without stats.probes lag', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start({} as MatchSetup);
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: endedSnapshot(1, 1, 2400, { capturesCompleted: 2 }),
    });

    const html = renderToStaticMarkup(<EndScreen client={client} onRestart={() => undefined} />);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="end.victory"');
    expect(html).toContain('z-index:1000');
    expect(html).toContain('end.victory');
    expect(html).toContain('end.units:5');
    expect(html).toContain('end.structures:4');
    expect(html).toContain('end.waves:6');
    expect(html).toContain('end.captures:2');
    expect(html).toContain('end.stock.material:1200');
    expect(html).not.toContain('end.waves:0');
    expect(html).not.toContain('data-testid="end-settlement-summary"');
  });

  it('derives stack-ordered z-index and marks EndScreen inert when another overlay stacks above it', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start({} as MatchSetup);
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: endedSnapshot(1, 1, 2400),
    });

    const store = useOverlayStore.getState();
    store.openEndScreen();
    expect(store.popDismissible()).toBe(false);
    expect(store.topOverlay()?.id).toBe('end-screen');

    const topHtml = renderToStaticMarkup(<EndScreen client={client} onRestart={() => undefined} />);
    expect(topHtml).toContain('z-index:1000');
    expect(topHtml).not.toContain('inert=""');

    store.openSettings('general', { standalone: true });
    const buriedHtml = renderToStaticMarkup(
      <EndScreen client={client} onRestart={() => undefined} />,
    );
    expect(buriedHtml).toContain('z-index:1000');
    expect(buriedHtml).toContain('inert=""');
  });

  it('shows defeat and hides empty settlement strip when rewardCredits is 0 and no flags', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start({} as MatchSetup);
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: endedSnapshot(1, 2, 2400, { unitsAlive: 0, structuresAlive: 0, stock: {} }),
    });

    const html = renderToStaticMarkup(
      <EndScreen
        client={client}
        onRestart={() => undefined}
        settlementSummary={{
          rewardCredits: 0,
          offerGenerated: false,
          campaignCompleted: false,
          kpiResults: [
            {
              kpiId: contentId('frontline_td:kpi.red_ridge.zero_blackout'),
              titleKey: 'hub.kpi.red_ridge.zero_blackout.title',
              descKey: 'hub.kpi.red_ridge.zero_blackout.desc',
              threshold: 500,
              actual: 800,
              met: false,
            },
          ],
        }}
      />,
    );
    expect(html).toContain('end.defeat');
    expect(html).toContain('end.waves:6');
    expect(html).not.toContain('end.return_to_hub');
    expect(html).not.toContain('data-testid="end-settlement-summary"');
    expect(html).toContain('data-testid="end-kpi-list"');
  });

  it('renders forced Return to Claim Directive CTA and hides Play Again when offer is pending', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start({} as MatchSetup);
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: endedSnapshot(1, 1, 1200, { enemyWaves: 3 }),
    });

    const offerHtml = renderToStaticMarkup(
      <EndScreen
        client={client}
        onRestart={() => undefined}
        onExitToHub={() => undefined}
        settlementSummary={{ rewardCredits: 100, offerGenerated: true, campaignCompleted: false }}
      />,
    );
    expect(offerHtml).toContain('data-testid="end-settlement-summary"');
    expect(offerHtml).toContain('end.settlement_credits:100');
    expect(offerHtml).toContain('end.settlement_offer');
    expect(offerHtml).toContain('end.return_to_claim_offer');
    expect(offerHtml).not.toContain('end.restart');

    const pendingHtml = renderToStaticMarkup(
      <EndScreen
        client={client}
        onRestart={() => undefined}
        onExitToHub={() => undefined}
        hasPendingOffer
      />,
    );
    expect(pendingHtml).toContain('end.return_to_claim_offer');
    expect(pendingHtml).not.toContain('end.restart');

    const normalHubHtml = renderToStaticMarkup(
      <EndScreen
        client={client}
        onRestart={() => undefined}
        onExitToHub={() => undefined}
        settlementSummary={{ rewardCredits: 50, offerGenerated: false, campaignCompleted: false }}
      />,
    );
    expect(normalHubHtml).toContain('end.return_to_hub');
    expect(normalHubHtml).toContain('end.restart');

    const kpiHtml = renderToStaticMarkup(
      <EndScreen
        client={client}
        onRestart={() => undefined}
        onExitToHub={() => undefined}
        settlementSummary={{
          rewardCredits: 250,
          rewardResearch: 75,
          rewardPractice: 70,
          offerGenerated: false,
          campaignCompleted: true,
          kpiResults: [
            {
              kpiId: contentId('frontline_td:kpi.red_ridge.zero_blackout'),
              titleKey: 'hub.kpi.red_ridge.zero_blackout.title',
              descKey: 'hub.kpi.red_ridge.zero_blackout.desc',
              threshold: 500,
              actual: 120,
              met: true,
            },
            {
              kpiId: contentId('frontline_td:kpi.red_ridge.rapid_clearance'),
              titleKey: 'hub.kpi.red_ridge.rapid_clearance.title',
              descKey: 'hub.kpi.red_ridge.rapid_clearance.desc',
              threshold: 18000,
              actual: 21000,
              met: false,
            },
          ],
        }}
      />,
    );
    expect(kpiHtml).toContain('data-testid="end-settlement-research"');
    expect(kpiHtml).toContain('end.settlement_research:75');
    expect(kpiHtml).toContain('data-testid="end-settlement-practice"');
    expect(kpiHtml).toContain('end.settlement_practice:70');
    expect(kpiHtml).toContain('data-testid="end-kpi-list"');
    expect(kpiHtml).toContain('end.kpi_met');
    expect(kpiHtml).toContain('end.kpi_missed');
    expect(kpiHtml).toContain('hub.kpi.red_ridge.zero_blackout.desc:500');
    expect(kpiHtml).toContain('end.kpi_ratio:120/500');
    expect(kpiHtml).toContain('hub.kpi.red_ridge.rapid_clearance.desc:18000');
    expect(kpiHtml).toContain('end.kpi_ratio:21000/18000');
  });
});
