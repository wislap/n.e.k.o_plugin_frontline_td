// Pure-Node SystemMenu markup tests (ADR 0065 / 0070): verifies Pause Hub,
// unified left-anchored Settings drawer across all 3 tabs, custom FieldSwitch,
// and Controls default collapsed squad 1-9 group via renderToStaticMarkup.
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

await import('../../i18n');
const { useKeybindingStore } = await import('../../client/keybinding-store');
const { useOverlayStore } = await import('../../client/overlay-store');
const {
  applyBootstrapPreferences,
  patchAudioPreference,
  patchDebugGraphicsOverride,
  patchGraphicsPreference,
  resetAudioPreferences,
} = await import('../../client/preferences');
const { resetClientState } = await import('../../client/session');
const { HudShell } = await import('../HudShell');
const { SystemMenu } = await import('./SystemMenu');

describe('SystemMenu markup', () => {
  beforeEach(() => {
    useOverlayStore.getState().reset({ clearInterceptors: true });
    resetClientState();
    useKeybindingStore.getState().resetAll();
    applyBootstrapPreferences(null, { writePrefs: () => Promise.resolve() });
  });

  it('marks HudShell inert and aria-hidden only while receded behind an overlay', () => {
    const activeHtml = renderToStaticMarkup(<HudShell primaryMode="command" receded={false} />);
    expect(activeHtml).not.toContain('inert');
    expect(activeHtml).not.toContain('aria-hidden');

    const recededHtml = renderToStaticMarkup(<HudShell primaryMode="command" receded />);
    expect(recededHtml).toContain('inert=""');
    expect(recededHtml).toContain('aria-hidden="true"');
  });

  it('renders nothing when no system overlay is open', () => {
    const html = renderToStaticMarkup(<SystemMenu onRestart={vi.fn()} mapName="proto_01" />);
    expect(html).toBe('');
  });

  it('renders Pause Hub with resume vs tactical-pause CTA and draft pill', () => {
    useOverlayStore.getState().openPause();
    useOverlayStore.getState().setWillResumeOnClose(true);
    const runningHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" pauseDraftCount={3} />,
    );
    expect(runningHtml).toContain('PROTO_01');
    expect(runningHtml).toContain('data-system-overlay="pause"');
    expect(runningHtml).toContain('3');

    useOverlayStore.getState().setWillResumeOnClose(false);
    const pausedHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" pauseDraftCount={0} />,
    );
    expect(pausedHtml).not.toBe(runningHtml);
  });

  it('renders unified left-anchored Settings drawer with accessible ARIA across all 4 tabs', () => {
    useOverlayStore.getState().openSettings('general');
    const generalHtml = renderToStaticMarkup(<SystemMenu onRestart={vi.fn()} mapName="proto_01" />);
    expect(generalHtml).toContain('data-system-overlay="settings"');
    expect(generalHtml).toContain('data-settings-nav="true"');
    expect(generalHtml).toContain('role="tablist"');
    expect(generalHtml).toContain('aria-orientation="vertical"');
    expect(generalHtml).toContain('aria-controls="settings-tabpanel"');
    expect(generalHtml).toContain('role="radiogroup"');
    expect(generalHtml).toContain('role="radio"');
    expect(generalHtml).not.toContain('role="switch"');

    useOverlayStore.getState().openSettings('graphics');
    const graphicsHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" />,
    );
    expect(graphicsHtml).toContain('data-system-overlay="settings"');
    expect(graphicsHtml).toContain('data-settings-nav="true"');
    expect(graphicsHtml).toContain('role="switch"');
    expect(graphicsHtml).toContain('type="range"');
    expect(graphicsHtml).toContain('aria-valuetext="');
    expect(graphicsHtml).not.toContain('dirtyDot');

    // DebugPanel overrides must NOT leak into GraphicsSection persisted dirty indicators.
    patchDebugGraphicsOverride({ renderCost: { bloom: false } });
    const debugOnlyGraphicsHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" />,
    );
    expect(debugOnlyGraphicsHtml).not.toContain('dirtyDot');

    patchGraphicsPreference({ renderCost: { bloom: false } });
    const dirtyGraphicsHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" />,
    );
    expect(dirtyGraphicsHtml).toContain('dirtyDot');

    useOverlayStore.getState().openSettings('audio');
    const audioHtml = renderToStaticMarkup(<SystemMenu onRestart={vi.fn()} mapName="proto_01" />);
    expect(audioHtml).toContain('data-system-overlay="settings"');
    expect(audioHtml).toContain('data-audio="none"');
    expect(audioHtml).toContain('role="switch"');
    expect(audioHtml).toContain('aria-checked="true"');
    expect(audioHtml).toContain('aria-valuetext="60%"');
    expect(audioHtml).toContain('aria-valuetext="85%"');
    expect(audioHtml).toContain('aria-valuetext="80%"');
    expect(audioHtml).not.toContain('dirtyDot');

    patchAudioPreference({ muted: false });
    const dirtyAudioHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" />,
    );
    expect(dirtyAudioHtml).toContain('aria-checked="false"');
    expect(dirtyAudioHtml).toContain('dirtyDot');

    resetAudioPreferences();
    const resetAudioHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" />,
    );
    expect(resetAudioHtml).toContain('aria-checked="true"');
    expect(resetAudioHtml).not.toContain('dirtyDot');

    useOverlayStore.getState().openSettings('controls');
    const controlsHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" />,
    );
    expect(controlsHtml).toContain('data-system-overlay="settings"');
    expect(controlsHtml).toContain('data-settings-nav="true"');
    expect(controlsHtml).toContain('aria-live="polite"');
    expect(controlsHtml).toContain('data-keybinding-action="global.pause"');
    expect(controlsHtml).toContain('data-keybinding-action="camera.pan_up"');
    expect(controlsHtml).toContain('data-keybinding-action="global.escape"');
    expect(controlsHtml).toContain('data-capture-slot="global.pause:0"');
    expect(controlsHtml).toContain('(1: Space)');
    expect(controlsHtml).toContain('aria-expanded="false"');
    expect(controlsHtml).not.toContain('data-keybinding-action="command.squad_select.1"');
    expect(controlsHtml).not.toContain('data-keybinding-action="build.category.1"');
  });

  it('renders Exit to Command Hub action only when onExitToHub is provided and standalone back label from Hub', () => {
    useOverlayStore.getState().openPause();
    const withoutExit = renderToStaticMarkup(<SystemMenu onRestart={vi.fn()} mapName="proto_01" />);
    const withExit = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} onExitToHub={vi.fn()} mapName="proto_01" />,
    );
    expect(withoutExit).not.toContain('Exit to Command Hub');
    expect(withExit).toContain('Exit to Command Hub');
    // Pause remains locked on the overlay stack until onExitToHub stops the worker.
    expect(useOverlayStore.getState().hasSimPauseLock()).toBe(true);

    useOverlayStore.getState().openSettings('general', { standalone: true });
    const standaloneHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} onExitToHub={vi.fn()} />,
    );
    expect(standaloneHtml).toContain('data-system-overlay="settings"');
    expect(standaloneHtml).toContain('<span>Back</span>');
    expect(standaloneHtml).not.toContain('<span>Pause</span>');
    expect(standaloneHtml).toContain('scrimSettingsHub');
    expect(standaloneHtml).toContain('tabindex="0"');
    expect(standaloneHtml).toContain('tabindex="-1"');
  });

  it('applies stack-ordered zIndex and inert when another overlay is stacked above SystemMenu', () => {
    useOverlayStore.getState().openSettings('general');
    const stackedHtml = renderToStaticMarkup(<SystemMenu onRestart={vi.fn()} mapName="proto_01" />);
    // pause (index 0) + settings (index 1) -> z-index: 1010, top-most (not inert)
    expect(stackedHtml).toContain('style="z-index:1010"');
    expect(stackedHtml).not.toMatch(/style="z-index:1010"[^>]*inert=""/);

    useOverlayStore.getState().openHubOverlay('hub-save-manager', { dismissible: true });
    const obscuredHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" />,
    );
    expect(obscuredHtml).toContain('style="z-index:1010"');
    expect(obscuredHtml).toMatch(/style="z-index:1010"[^>]*inert=""/);
    expect(obscuredHtml).toMatch(/style="z-index:1010"[^>]*aria-hidden="true"/);

    // Pause obscured beneath context-lost is marked inert and cannot hijack Esc via 'pause' owner.
    useOverlayStore.getState().reset({ clearInterceptors: true });
    useOverlayStore.getState().openPause();
    const pauseConfirmInterceptor = vi.fn(() => true);
    const unsubPause = useOverlayStore
      .getState()
      .registerEscapeInterceptor(pauseConfirmInterceptor, 'pause');
    useOverlayStore.getState().openContextLost();
    const contextLostOverPauseHtml = renderToStaticMarkup(
      <SystemMenu onRestart={vi.fn()} mapName="proto_01" />,
    );
    expect(contextLostOverPauseHtml).toMatch(/style="z-index:1000"[^>]*inert=""/);
    expect(useOverlayStore.getState().consumeEscape()).toBe(true);
    expect(pauseConfirmInterceptor).not.toHaveBeenCalled();

    // Settings obscured beneath hub-save-manager cannot hijack Esc via 'settings' owner.
    useOverlayStore.getState().closeContextLost();
    useOverlayStore.getState().openSettings('controls');
    const controlsInterceptor = vi.fn(() => true);
    const unsubSettings = useOverlayStore
      .getState()
      .registerEscapeInterceptor(controlsInterceptor, 'settings');
    useOverlayStore.getState().openHubOverlay('hub-save-manager', { dismissible: true });
    expect(useOverlayStore.getState().consumeEscape()).toBe(true);
    expect(controlsInterceptor).not.toHaveBeenCalled();
    expect(useOverlayStore.getState().topOverlay()?.id).toBe('settings');

    unsubPause();
    unsubSettings();
  });
});
