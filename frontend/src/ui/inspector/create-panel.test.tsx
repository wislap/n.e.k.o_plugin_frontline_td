import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IntentContext, type IntentRouter } from '../../client/intent';
import type { SimClient, SnapshotPair } from '../../client/sim-client';
import { loadContent } from '../../content/index';
import type { HudContext } from '../hud-panels';
import { defineInspectorSubject, indexInspectorSubjects } from './registry';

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

const { useInspectorStore } = await import('../../client/inspector-store');
const { createInspectorPanel } = await import('./create-panel');

const noopRouter: IntentRouter = {
  dispatch: () => undefined,
  setCanvasHandler: () => undefined,
};

describe('createInspectorPanel gating', () => {
  const db = loadContent();

  beforeEach(() => {
    useInspectorStore.getState().reset();
  });

  it('reads zero snapshots when no subject is hovered or pinned, and renders when pinned', () => {
    const resolve = vi.fn(() => ({ label: 'ok' }));
    const subjects = indexInspectorSubjects([
      defineInspectorSubject({
        kind: 'own_unit',
        inspects: true,
        hostile: false,
        resolve,
        title: (v) => v.label,
        View: ({ view }) => <span>{view.label}</span>,
      }),
    ]);
    const InspectorPanel = createInspectorPanel(subjects);

    const snapshots = vi.fn<() => SnapshotPair>(() => ({
      previous: null,
      latest: null,
      receivedAt: 0,
      intervalMs: 0,
    }));
    const client = {
      snapshots,
      inspection: () => null,
      inspect: vi.fn(),
      subscribe: vi.fn(() => () => undefined),
    } as unknown as SimClient;
    const ctx = { db, client, map: null, isHostile: () => false } as HudContext;

    // Idle state: no hovered/pinned subject -> 0 snapshot reads, empty markup.
    const emptyHtml = renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <InspectorPanel ctx={ctx} />
      </IntentContext.Provider>,
    );
    expect(emptyHtml).toBe('');
    expect(snapshots).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();

    // Pinned subject -> mounts active panel and resolves.
    useInspectorStore.getState().pin({ kind: 'own_unit', handle: 7 });
    const activeHtml = renderToStaticMarkup(
      <IntentContext.Provider value={noopRouter}>
        <InspectorPanel ctx={ctx} />
      </IntentContext.Provider>,
    );
    expect(activeHtml).toContain('ok');
    expect(snapshots).toHaveBeenCalled();
    expect(resolve).toHaveBeenCalledTimes(1);
  });
});
