import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntentContext, type IntentRouter } from '../client/intent';
import { createSimClient, type WorkerLike } from '../client/sim-client';
import { COMMAND_REJECTED, toFactionId, toTick, type Snapshot } from '../core/index';
import type { MatchSetup, WorkerToMain } from '../protocol/index';
import type { HudContext } from './hud-panels';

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
    t: (key: string, opts?: { reason?: string; refunds?: string }) =>
      opts?.reason !== undefined
        ? `${key}:${opts.reason}`
        : opts?.refunds !== undefined
          ? `${key}:${opts.refunds}`
          : key,
  }),
}));

const { useInteractionStore } = await import('../client/interaction-store');
const { loadContent } = await import('../content/index');
const { useRuntimeStore } = await import('../client/runtime-store');
const { useToastStore } = await import('./toast-store');
const { IconCargo, IconKeycap } = await import('./icons');
const { SHELL_HUD_PANELS, installRejectedToastDrain } = await import('./shell-panels');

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

function snapWithRejected(tick: number, reasons: string[]): Snapshot {
  return {
    tick: toTick(tick),
    observer: toFactionId(1),
    channels: {},
    events: reasons.map((reason) => ({
      type: COMMAND_REJECTED.type,
      payload: { reason },
    })),
    layers: {},
    changedLayers: [],
  };
}

const noopRouter: IntentRouter = {
  dispatch: () => undefined,
  setCanvasHandler: () => undefined,
};

describe('installRejectedToastDrain', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('resets its event cursor on client.restart() even when new events arrive within the 100 ms coalescer window', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start({} as MatchSetup);
    const rejected: string[] = [];
    const cleanup = installRejectedToastDrain(client, (reason) => {
      rejected.push(reason);
    });

    // t=0: 5 rejected events advance cursor to 5.
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: snapWithRejected(1, ['pre_0', 'pre_1', 'pre_2', 'pre_3', 'pre_4']),
    });
    expect(rejected).toEqual(['pre_0', 'pre_1', 'pre_2', 'pre_3', 'pre_4']);

    // t=20 ms: restart() resets worker eventSeq to 0 inside the 100 ms window.
    rejected.length = 0;
    vi.advanceTimersByTime(20);
    client.restart({} as MatchSetup);

    // t=40 ms: 6 new events arrive (seq 1..6 > old cursor 5) before trailing flush.
    vi.advanceTimersByTime(20);
    worker.emit({
      kind: 'snapshot',
      sessionId: 2,
      snapshot: snapWithRejected(1, ['post_0', 'post_1', 'post_2', 'post_3', 'post_4', 'post_5']),
    });

    // t=100 ms: trailing flush must deliver all 6 post-restart events.
    vi.advanceTimersByTime(60);
    expect(rejected).toEqual(['post_0', 'post_1', 'post_2', 'post_3', 'post_4', 'post_5']);

    // Cleanup unsubscribes from future updates.
    cleanup();
    rejected.length = 0;
    vi.advanceTimersByTime(100);
    worker.emit({
      kind: 'snapshot',
      sessionId: 2,
      snapshot: snapWithRejected(2, ['after_cleanup']),
    });
    vi.advanceTimersByTime(100);
    expect(rejected).toEqual([]);
  });

  it('persists cursor across re-installs via cursorRef so language switches never replay old rejections', () => {
    const worker = fakeWorker();
    const client = createSimClient(worker);
    client.start({} as MatchSetup);
    const cursorRef = { current: 0 };
    const rejected: string[] = [];

    const cleanup1 = installRejectedToastDrain(
      client,
      (reason) => {
        rejected.push(`en:${reason}`);
      },
      cursorRef,
    );
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: snapWithRejected(1, ['not_covered']),
    });
    expect(rejected).toEqual(['en:not_covered']);
    cleanup1();

    // Re-install with same cursorRef (e.g. after locale switch) must not replay 'not_covered'.
    const cleanup2 = installRejectedToastDrain(
      client,
      (reason) => {
        rejected.push(`zh:${reason}`);
      },
      cursorRef,
    );
    expect(rejected).toEqual(['en:not_covered']);

    vi.advanceTimersByTime(100);
    worker.emit({
      kind: 'snapshot',
      sessionId: 1,
      snapshot: snapWithRejected(2, ['occupied']),
    });
    expect(rejected).toEqual(['en:not_covered', 'zh:occupied']);
    cleanup2();
  });
});

describe('ToastsPanel markup', () => {
  const toastsDef = SHELL_HUD_PANELS.find((p) => p.id === 'shell.toasts');

  beforeEach(() => {
    useToastStore.setState({ items: [] });
    useRuntimeStore.getState().reset();
  });

  afterEach(() => {
    useToastStore.setState({ items: [] });
    useRuntimeStore.getState().reset();
  });

  function renderToasts(): string {
    expect(toastsDef).toBeDefined();
    if (toastsDef === undefined) {
      return '';
    }
    const Toasts = toastsDef.Component;
    const client = createSimClient(fakeWorker());
    return renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <Toasts ctx={{ client } as unknown as HudContext} />
      </IntentContext.Provider>,
    );
  }

  it('renders nothing when there is no worker error and no toast items', () => {
    expect(renderToasts()).toBe('');
  });

  it('renders active toast items from useToastStore', () => {
    useToastStore.setState({
      items: [{ id: 't1', tone: 'danger', text: 'hud.rejected:reason.no_funds' }],
    });
    const html = renderToasts();
    expect(html).toContain('hud.rejected:reason.no_funds');
    expect(html).not.toContain('role="alert"');
  });

  it('renders workerError alert and restart button from useRuntimeStore', () => {
    useRuntimeStore.getState().setError('worker crashed');
    const html = renderToasts();
    expect(html).toContain('role="alert"');
    expect(html).toContain('dev.error worker crashed');
    expect(html).toContain('end.restart');
  });
});

describe('HUD icons (H-UH-08, H-UH-09)', () => {
  it('renders distinct glyphs for ammo vs material and reflects dynamic keycap labels', () => {
    const ammoSvg = renderToStaticMarkup(<IconCargo id="ammo" />);
    const materialSvg = renderToStaticMarkup(<IconCargo id="material" />);
    expect(ammoSvg).not.toBe(materialSvg);

    const keycapH = renderToStaticMarkup(<IconKeycap label="H" />);
    expect(keycapH).toContain('>H</text>');
    expect(keycapH).not.toContain('>K</text>');
  });
});

describe('ToolBannerPanel demolish hover preview', () => {
  it('renders salvage refund preview when hovering a demolishable structure', () => {
    const db = loadContent();
    const material = db.cargos.byId('frontline_td:material');
    if (material === undefined) throw new Error('material missing');
    useInteractionStore.getState().enterDemolish();
    useInteractionStore
      .getState()
      .setDemolishHover({ handle: 12, refunds: [{ cargo: material.index, milli: 15_000 }] });

    const bannerDef = SHELL_HUD_PANELS.find((p) => p.id === 'shell.toolBanner');
    expect(bannerDef).toBeDefined();
    if (bannerDef === undefined) return;
    const Banner = bannerDef.Component;
    const html = renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <Banner ctx={{ db } as unknown as HudContext} />
      </IntentContext.Provider>,
    );
    expect(html).toContain('hud.tool.demolish_hover_refund:15 cargo.material');

    useInteractionStore.getState().reset();
  });
});
