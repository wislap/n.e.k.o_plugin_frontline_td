import { beforeEach, describe, expect, it } from 'vitest';
import { contentId } from '../core/index';
import {
  WARDROBE_OVERLAY_ID,
  closeWardrobeOverlay,
  openWardrobeOverlay,
  useHubStageStore,
} from './hub-stage-store';
import { useOverlayStore } from './overlay-store';

describe('useHubStageStore', () => {
  beforeEach(() => {
    useHubStageStore.getState().reset();
    useOverlayStore.getState().reset();
  });

  it('starts on Level-1 title with idle transition and sister avatar default (3A)', () => {
    const state = useHubStageStore.getState();
    expect(state.screen).toBe('title');
    expect(state.transition).toEqual({ kind: 'idle' });
    expect(state.activeStation).toBeNull();
    expect(state.nearbyStation).toBeNull();
    expect(state.teleportTarget).toBeNull();
    expect(state.avatarPref).toEqual({ source: 'builtin', builtinId: 'sister' });
    expect(state.avatarStatus).toBe('idle');
    expect(state.avatarVersion).toBe(0);
  });

  it('transitions title -> hub and supports fast-cut vs standard duration', () => {
    const store = useHubStageStore.getState();
    store.enterHub();
    let next = useHubStageStore.getState();
    expect(next.screen).toBe('hub');
    expect(next.transition.kind).toBe('title-to-hub');
    const normalDuration = next.transition.kind === 'title-to-hub' ? next.transition.durationMs : 0;

    store.reset();
    store.enterHub(true);
    next = useHubStageStore.getState();
    expect(next.screen).toBe('hub');
    expect(next.transition.kind).toBe('title-to-hub');
    const fastDuration = next.transition.kind === 'title-to-hub' ? next.transition.durationMs : 0;
    expect(fastDuration).toBeGreaterThan(0);
    expect(fastDuration).toBeLessThan(normalDuration);

    store.finishTitleToHub();
    expect(useHubStageStore.getState().transition).toEqual({ kind: 'idle' });
  });

  it('does not clear an unrelated transition when finishTitleToHub is called', () => {
    const scenarioId = contentId('frontline_td:sector_proto_01');
    const store = useHubStageStore.getState();
    store.enterHub();
    store.beginDeployDive(scenarioId, true);
    store.finishTitleToHub();
    expect(useHubStageStore.getState().transition.kind).toBe('deploy-dive');
  });

  it('handles deploy-dive and exit-rise lifecycle cleanly', () => {
    const scenarioId = contentId('frontline_td:sector_proto_01');
    const store = useHubStageStore.getState();
    store.enterHub(true);
    store.finishTitleToHub();
    store.setActiveStation('war-table');
    store.setNearbyStation('war-table');
    store.requestTeleport('foundry');

    store.beginDeployDive(scenarioId, false, 7);
    let state = useHubStageStore.getState();
    expect(state.transition.kind).toBe('deploy-dive');
    if (state.transition.kind === 'deploy-dive') {
      expect(state.transition.scenarioId).toBe(scenarioId);
      expect(state.transition.durationMs).toBeGreaterThan(0);
      expect(state.transition.matchKey).toBe(7);
    }
    expect(state.activeStation).toBeNull();
    expect(state.teleportTarget).toBeNull();

    store.finishDeployDive();
    state = useHubStageStore.getState();
    expect(state.screen).toBe('match');
    expect(state.transition).toEqual({ kind: 'idle' });
    expect(state.nearbyStation).toBeNull();

    store.beginExitRise(true);
    state = useHubStageStore.getState();
    expect(state.transition.kind).toBe('exit-rise');
    if (state.transition.kind === 'exit-rise') {
      expect(state.transition.durationMs).toBeGreaterThan(0);
    }

    store.finishExitRise();
    state = useHubStageStore.getState();
    expect(state.screen).toBe('hub');
    expect(state.transition).toEqual({ kind: 'idle' });
  });

  it('tracks station focus, proximity, teleport requests, and returnToTitle', () => {
    const store = useHubStageStore.getState();
    store.enterHub(true);
    store.setNearbyStation('foundry');
    store.setActiveStation('foundry');
    store.requestTeleport('academy');

    let state = useHubStageStore.getState();
    expect(state.nearbyStation).toBe('foundry');
    expect(state.activeStation).toBe('foundry');
    expect(state.teleportTarget).toBe('academy');

    store.clearTeleport();
    expect(useHubStageStore.getState().teleportTarget).toBeNull();

    store.returnToTitle();
    state = useHubStageStore.getState();
    expect(state.screen).toBe('title');
    expect(state.transition).toEqual({ kind: 'idle' });
    expect(state.activeStation).toBeNull();
    expect(state.nearbyStation).toBeNull();
    expect(state.teleportTarget).toBeNull();
  });

  it('updates VRM avatar preferences, status, version, and resets cleanly', () => {
    const store = useHubStageStore.getState();
    store.setAvatarPref({ source: 'custom', builtinId: 'sister', customName: 'my-model.vrm' });
    store.setAvatarStatus('loaded');
    store.bumpAvatarVersion();
    store.bumpAvatarVersion();

    let state = useHubStageStore.getState();
    expect(state.avatarPref).toEqual({
      source: 'custom',
      builtinId: 'sister',
      customName: 'my-model.vrm',
    });
    expect(state.avatarStatus).toBe('loaded');
    expect(state.avatarVersion).toBe(2);

    store.reset();
    state = useHubStageStore.getState();
    expect(state.avatarPref).toEqual({ source: 'builtin', builtinId: 'sister' });
    expect(state.avatarStatus).toBe('idle');
    expect(state.avatarVersion).toBe(0);
  });

  it('opens and closes hub-wardrobe cleanly through useOverlayStore HubOverlayId API', () => {
    openWardrobeOverlay();
    expect(useOverlayStore.getState().topOverlay()?.id).toBe(WARDROBE_OVERLAY_ID);
    expect(useOverlayStore.getState().hasInputBlocker()).toBe(true);

    // Also closes when buried beneath standalone settings without mutating stack directly.
    useOverlayStore.getState().openSettings('general', { standalone: true });
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual([
      WARDROBE_OVERLAY_ID,
      'settings',
    ]);
    closeWardrobeOverlay();
    expect(useOverlayStore.getState().stack.map((e) => e.id)).toEqual(['settings']);
  });
});
