// Pure-Node HubModalShell tests: verifies single-source overlay stack zIndex
// and inert derivation without prop-drilling across stacked Hub modals.
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

const { useOverlayStore } = await import('../../client/overlay-store');
const { HubModalShell } = await import('./HubModalShell');

describe('HubModalShell', () => {
  beforeEach(() => {
    useOverlayStore.getState().reset({ clearInterceptors: true });
  });

  it('derives stack-ordered zIndex and inert directly from useOverlayStore without layer props', () => {
    useOverlayStore.getState().openHubOverlay('hub-contracts', { dismissible: true });
    useOverlayStore.getState().openHubOverlay('hub-mail', { dismissible: true });

    const html = renderToStaticMarkup(
      <>
        <HubModalShell
          overlayId="hub-contracts"
          ariaLabel="Contracts"
          data-testid="shell-contracts"
          onClose={vi.fn()}
        >
          <span>contracts</span>
        </HubModalShell>
        <HubModalShell
          overlayId="hub-mail"
          variant="drawer"
          ariaLabel="Mail"
          data-testid="shell-mail"
          onClose={vi.fn()}
        >
          <span>mail</span>
        </HubModalShell>
      </>,
    );

    expect(html).toMatch(/style="z-index:1000"[^>]*inert=""[^>]*data-testid="shell-contracts"/);
    expect(html).toMatch(/style="z-index:1010"[^>]*data-testid="shell-mail"/);
    expect(html).not.toMatch(/style="z-index:1010"[^>]*inert=""[^>]*data-testid="shell-mail"/);
  });
});
