// 3-tier stage state (Level 1 Title -> Level 2 Command Hub -> Level 3 Battle):
// tracks screen tier, camera/stage transition phases, diegetic station focus
// and proximity, quick-jump teleport requests, and VRM avatar preferences.
import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import type { ContentId } from '../core/index';
import { isOverlayTopMost, useOverlayStore, type HubOverlayId } from './overlay-store';
import { usePreloadStore } from './preload-store';
import { useWarTableStore } from './war-table-store';

type AppScreen = 'title' | 'hub' | 'match';

export type HubStationId = 'war-table' | 'foundry' | 'academy' | 'contracts' | 'wardrobe';

type StageTransition =
  | { readonly kind: 'idle' }
  | { readonly kind: 'title-to-hub'; readonly startedAtMs: number; readonly durationMs: number }
  | {
      readonly kind: 'deploy-dive';
      readonly scenarioId: ContentId;
      readonly startedAtMs: number;
      readonly durationMs: number;
    }
  | { readonly kind: 'exit-rise'; readonly startedAtMs: number; readonly durationMs: number };

export interface VrmAvatarPref {
  readonly source: 'builtin' | 'custom';
  readonly builtinId: 'sensei' | 'sister';
  readonly customName?: string | undefined;
}

export type VrmAvatarStatus = 'idle' | 'loading' | 'loaded' | 'fallback';

const TITLE_TO_HUB_DURATION_MS = 750;
const TITLE_TO_HUB_FAST_MS = 120;
const DEPLOY_DIVE_DURATION_MS = 1400;
const DEPLOY_DIVE_FAST_MS = 160;
const EXIT_RISE_DURATION_MS = 700;
const EXIT_RISE_FAST_MS = 140;

const IDLE_TRANSITION: StageTransition = { kind: 'idle' };

const DEFAULT_AVATAR_PREF: VrmAvatarPref = {
  source: 'builtin',
  builtinId: 'sensei',
};

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export interface HubStageState {
  readonly screen: AppScreen;
  readonly transition: StageTransition;
  readonly activeStation: HubStationId | null;
  readonly nearbyStation: HubStationId | null;
  readonly teleportTarget: HubStationId | null;
  readonly avatarPref: VrmAvatarPref;
  readonly avatarStatus: VrmAvatarStatus;
  readonly avatarVersion: number;
  enterHub(fast?: boolean): void;
  finishTitleToHub(): void;
  returnToTitle(): void;
  beginDeployDive(scenarioId: ContentId, fast?: boolean): void;
  finishDeployDive(): void;
  beginExitRise(fast?: boolean): void;
  finishExitRise(): void;
  setActiveStation(station: HubStationId | null): void;
  setNearbyStation(station: HubStationId | null): void;
  requestTeleport(station: HubStationId): void;
  clearTeleport(): void;
  setAvatarPref(pref: VrmAvatarPref): void;
  setAvatarStatus(status: VrmAvatarStatus): void;
  bumpAvatarVersion(): void;
  reset(): void;
}

export const useHubStageStore = create<HubStageState>()((set, get) => ({
  screen: 'title',
  transition: IDLE_TRANSITION,
  activeStation: null,
  nearbyStation: null,
  teleportTarget: null,
  avatarPref: DEFAULT_AVATAR_PREF,
  avatarStatus: 'idle',
  avatarVersion: 0,
  enterHub: (fast = false) => {
    set({
      screen: 'hub',
      transition: {
        kind: 'title-to-hub',
        startedAtMs: nowMs(),
        durationMs: fast ? TITLE_TO_HUB_FAST_MS : TITLE_TO_HUB_DURATION_MS,
      },
      activeStation: null,
    });
  },
  finishTitleToHub: () => {
    if (get().transition.kind !== 'title-to-hub') {
      return;
    }
    set({ transition: IDLE_TRANSITION });
  },
  returnToTitle: () => {
    set({
      screen: 'title',
      transition: IDLE_TRANSITION,
      activeStation: null,
      nearbyStation: null,
      teleportTarget: null,
    });
  },
  beginDeployDive: (scenarioId, fast = false) => {
    set({
      transition: {
        kind: 'deploy-dive',
        scenarioId,
        startedAtMs: nowMs(),
        durationMs: fast ? DEPLOY_DIVE_FAST_MS : DEPLOY_DIVE_DURATION_MS,
      },
      activeStation: null,
      teleportTarget: null,
    });
  },
  finishDeployDive: () => {
    set({
      screen: 'match',
      transition: IDLE_TRANSITION,
      activeStation: null,
      nearbyStation: null,
      teleportTarget: null,
    });
  },
  beginExitRise: (fast = false) => {
    set({
      transition: {
        kind: 'exit-rise',
        startedAtMs: nowMs(),
        durationMs: fast ? EXIT_RISE_FAST_MS : EXIT_RISE_DURATION_MS,
      },
      activeStation: null,
      nearbyStation: null,
      teleportTarget: null,
    });
  },
  finishExitRise: () => {
    set({
      screen: 'hub',
      transition: IDLE_TRANSITION,
      activeStation: null,
    });
  },
  setActiveStation: (station) => {
    if (get().activeStation !== station) {
      set({ activeStation: station });
    }
  },
  setNearbyStation: (station) => {
    if (get().nearbyStation !== station) {
      set({ nearbyStation: station });
    }
  },
  requestTeleport: (station) => {
    set({ teleportTarget: station });
  },
  clearTeleport: () => {
    if (get().teleportTarget !== null) {
      set({ teleportTarget: null });
    }
  },
  setAvatarPref: (pref) => {
    set({ avatarPref: pref });
  },
  setAvatarStatus: (status) => {
    if (get().avatarStatus !== status) {
      set({ avatarStatus: status });
    }
  },
  bumpAvatarVersion: () => {
    set((s) => ({ avatarVersion: s.avatarVersion + 1 }));
  },
  reset: () => {
    usePreloadStore.getState().reset();
    set({
      screen: 'title',
      transition: IDLE_TRANSITION,
      activeStation: null,
      nearbyStation: null,
      teleportTarget: null,
      avatarPref: DEFAULT_AVATAR_PREF,
      avatarStatus: 'idle',
      avatarVersion: 0,
    });
  },
}));

export const WARDROBE_OVERLAY_ID = 'hub-wardrobe';

const STATION_OVERLAY_MAP: Readonly<
  Partial<Record<HubStationId, HubOverlayId | typeof WARDROBE_OVERLAY_ID>>
> = {
  contracts: 'hub-contracts',
  foundry: 'hub-foundry',
  academy: 'hub-academy',
  wardrobe: WARDROBE_OVERLAY_ID,
};

export function stationOverlayId(
  station: HubStationId,
): HubOverlayId | typeof WARDROBE_OVERLAY_ID | undefined {
  return STATION_OVERLAY_MAP[station];
}

export function openWardrobeOverlay(): void {
  useOverlayStore.getState().pushOverlay({
    id: WARDROBE_OVERLAY_ID,
    blocksInput: true,
    pausesSim: false,
    dismissible: true,
  });
}

export function closeWardrobeOverlay(): void {
  const store = useOverlayStore.getState();
  if (isOverlayTopMost(store.stack, WARDROBE_OVERLAY_ID)) {
    store.popDismissible();
    return;
  }
  useOverlayStore.setState((s) => {
    const next = s.stack.filter((e) => e.id !== WARDROBE_OVERLAY_ID);
    return next.length === s.stack.length ? s : { stack: next };
  });
}

export function useStationOverlaySync(
  activeStation: HubStationId | null,
  modalOpen: boolean,
  wardrobeOpen: boolean,
  stackLen: number,
): void {
  const prevRef = useRef<{ station: HubStationId | null; modalOpen: boolean }>({
    station: activeStation,
    modalOpen: false,
  });
  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { station: activeStation, modalOpen };
    if (activeStation !== prev.station && activeStation !== null) {
      const overlayId = stationOverlayId(activeStation);
      if (overlayId === WARDROBE_OVERLAY_ID && !wardrobeOpen) {
        openWardrobeOverlay();
      } else if (
        overlayId !== undefined &&
        overlayId !== WARDROBE_OVERLAY_ID &&
        !useOverlayStore.getState().stack.some((e) => e.id === overlayId)
      ) {
        useOverlayStore.getState().openHubOverlay(overlayId, { dismissible: true });
      }
      return;
    }
    if (prev.modalOpen && !modalOpen && activeStation !== null && activeStation !== 'war-table') {
      useHubStageStore.getState().setActiveStation(null);
    }
  }, [activeStation, modalOpen, wardrobeOpen]);

  useEffect(() => {
    if (activeStation !== 'war-table' || stackLen > 0) return;
    return useOverlayStore.getState().registerEscapeInterceptor(() => {
      const wt = useWarTableStore.getState();
      if (wt.mode === 'tactical' && wt.selectedPoiId !== null) {
        wt.selectPoi(null);
        return true;
      }
      if (wt.mode === 'tactical') {
        wt.setMode('galaxy');
        return true;
      }
      useHubStageStore.getState().setActiveStation(null);
      return true;
    });
  }, [activeStation, stackLen]);
}
