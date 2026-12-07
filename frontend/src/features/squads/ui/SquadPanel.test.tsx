import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntentContext, type IntentRouter } from '../../../client/intent';
import type { SimClient, SnapshotPair } from '../../../client/sim-client';
import { loadContent } from '../../../content/index';
import { toFactionId, toTick, type Snapshot } from '../../../core/index';
import type { HudContext } from '../../../ui/hud-panels';
import { SquadsChannel } from '../protocol';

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
    t: (key: string) => key,
  }),
}));

const { useInteractionStore } = await import('../../../client/interaction-store');
const { useSelectionStore } = await import('../../../client/selection-store');
const { SquadPanel } = await import('./SquadPanel');

const noopRouter: IntentRouter = {
  dispatch: () => undefined,
  setCanvasHandler: () => undefined,
};

describe('SquadPanel gating', () => {
  const db = loadContent();

  beforeEach(() => {
    useInteractionStore.getState().reset();
    useSelectionStore.getState().reset();
  });

  it('reads zero snapshots outside command mode and renders squads when in command mode', () => {
    const snap: Snapshot = {
      tick: toTick(10),
      observer: toFactionId(1),
      channels: {
        [SquadsChannel.id]: {
          squads: [
            {
              id: 1,
              faction: 1,
              tag: 'g:1',
              memberCount: 3,
              members: [10, 11, 12],
              strength: 4,
              order: { kind: 'idle', x: 0, y: 0, radius: 0 },
              phase: 'holding',
              centroid: { x: 5, y: 5 },
            },
          ],
        },
      },
      events: [],
      layers: {},
      changedLayers: [],
    };
    const snapshots = vi.fn<() => SnapshotPair>(() => ({
      previous: null,
      latest: snap,
      receivedAt: 0,
      intervalMs: 0,
    }));
    const client = {
      snapshots,
      subscribe: vi.fn(() => () => undefined),
      submit: vi.fn(),
    } as unknown as SimClient;
    const ctx = { db, client, map: null, isHostile: () => false } as HudContext;

    // Build mode -> hidden, zero snapshot reads.
    useInteractionStore.getState().setMode('build');
    expect(
      renderToStaticMarkup(
        <IntentContext.Provider value={noopRouter}>
          <SquadPanel ctx={ctx} />
        </IntentContext.Provider>,
      ),
    ).toBe('');
    expect(snapshots).not.toHaveBeenCalled();

    // Logistics mode -> hidden, zero snapshot reads.
    useInteractionStore.getState().setMode('logistics');
    expect(
      renderToStaticMarkup(
        <IntentContext.Provider value={noopRouter}>
          <SquadPanel ctx={ctx} />
        </IntentContext.Provider>,
      ),
    ).toBe('');
    expect(snapshots).not.toHaveBeenCalled();

    // Command mode -> renders squad pill.
    useInteractionStore.getState().setMode('command');
    const html = renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <SquadPanel ctx={ctx} />
      </IntentContext.Provider>,
    );
    expect(html).toContain('3/4');
    expect(snapshots).toHaveBeenCalled();
  });
});
