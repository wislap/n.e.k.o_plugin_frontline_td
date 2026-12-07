import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SPEED_STEPS } from '../protocol/index';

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

await import('../i18n');
const { IntentContext } = await import('../client/intent');
const { applyBootstrapPreferences, patchDebugGraphicsOverride, patchGraphicsPreference } =
  await import('../client/preferences');
const { useRuntimeStore } = await import('../client/runtime-store');
const { useUiStore } = await import('../client/ui-store');
const { GraphicsSection } = await import('../ui/system-menu/GraphicsSection');
const { DebugPanel } = await import('./DebugPanel');

describe('DebugPanel', () => {
  beforeEach(() => {
    useRuntimeStore.getState().reset();
    useUiStore.getState().reset();
    applyBootstrapPreferences(null, { writePrefs: () => Promise.resolve() });
  });

  it('renders speed control buttons dynamically from non-zero SPEED_STEPS', () => {
    const router = { dispatch: vi.fn(), setCanvasHandler: vi.fn() };
    const html = renderToStaticMarkup(
      <IntentContext.Provider value={router}>
        <DebugPanel sceneLayerIds={['terrain', 'units']} />
      </IntentContext.Provider>,
    );

    const nonZeroSpeeds = SPEED_STEPS.filter((speed) => speed > 0);
    for (const speed of nonZeroSpeeds) {
      expect(html).toContain(`×${speed}`);
    }
    expect(html).toContain('data-scene-layer="terrain"');
    expect(html).toContain('data-scene-layer="units"');
  });

  it('isolates DebugPanel temporary render overrides from GraphicsSection persisted switches', () => {
    const router = { dispatch: vi.fn(), setCanvasHandler: vi.fn() };
    patchDebugGraphicsOverride({ renderCost: { bloom: false } });
    patchGraphicsPreference({ renderCost: { shadows: false } });

    const debugHtml = renderToStaticMarkup(
      <IntentContext.Provider value={router}>
        <DebugPanel sceneLayerIds={[]} />
      </IntentContext.Provider>,
    );
    const graphicsHtml = renderToStaticMarkup(<GraphicsSection />);

    // DebugPanel shows effective state: bloom is unchecked (override preserved) and shadows is unchecked.
    expect(debugHtml).toMatch(/data-cost="bloom"(?! checked="")/);
    expect(debugHtml).toMatch(/data-cost="shadows"(?! checked="")/);
    // GraphicsSection reads persisted state: Bloom stays checked while Real-time Shadows is unchecked.
    expect(graphicsHtml).toContain('aria-checked="true" aria-label="Bloom"');
    expect(graphicsHtml).toContain('aria-checked="false" aria-label="Real-time Shadows"');
  });
});
