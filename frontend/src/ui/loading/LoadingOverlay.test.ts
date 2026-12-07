import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('zustand', async () => {
  const { createStore } = await import('zustand/vanilla');
  type Creator<T> = import('zustand/vanilla').StateCreator<T>;
  const createImpl = <T>(createState: Creator<T>) => {
    const api = createStore<T>()(createState);
    const useBound = (selector?: (s: T) => unknown): unknown =>
      selector !== undefined ? selector(api.getState()) : api.getState();
    return Object.assign(useBound, api);
  };
  return {
    create: (<T>(createState?: Creator<T>) =>
      createState !== undefined
        ? createImpl(createState)
        : (fn: Creator<T>) => createImpl(fn)) as unknown,
  };
});

await import('../../i18n');
const { usePreloadStore } = await import('../../client/preload-store');
const { LoadingOverlay } = await import('./LoadingOverlay');

describe('LoadingOverlay', () => {
  beforeEach(() => {
    usePreloadStore.getState().reset();
  });

  it('renders nothing when preload is idle', () => {
    const html = renderToStaticMarkup(createElement(LoadingOverlay));
    expect(html).toBe('');
  });

  it('renders localized cold-boot progress bar, subsystem chips, and modal focus isolation', () => {
    const sid = usePreloadStore.getState().beginBoot(false);
    usePreloadStore.getState().completeTask('storage', false, sid);
    usePreloadStore.getState().setTaskProgress('war_table_glb', 0.5, sid);

    const html = renderToStaticMarkup(createElement(LoadingOverlay));
    expect(html).toContain('data-testid="loading-overlay"');
    expect(html).toContain('data-loading-mode="boot"');
    expect(html).toContain('data-loading-phase="loading"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="20"');
    expect(html).toContain('20%');
    expect(html).not.toContain('loading.');
  });

  it('renders exiting phase with non-blocking attributes and degraded chips after failsafe', () => {
    const sid = usePreloadStore.getState().beginBoot(true);
    usePreloadStore.getState().completeTask('storage', false, sid);
    usePreloadStore.getState().forceComplete('timeout', sid);

    const html = renderToStaticMarkup(createElement(LoadingOverlay));
    expect(html).toContain('data-loading-mode="boot"');
    expect(html).toContain('data-loading-phase="exiting"');
    expect(html).toContain('tabindex="-1"');
    expect(html).not.toContain('aria-modal="true"');
    expect(html).toContain('data-chip-status="degraded"');
    expect(html).toContain('aria-valuenow="100"');
    expect(html).toContain('100%');
    expect(html).not.toContain('loading.');
  });
});
