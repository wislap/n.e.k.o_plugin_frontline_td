// State machine & zero-re-render 3D->2D projection bus for the interactive
// War Table focus experience (Galaxy 3D Orrery <-> Sculpted Tactical Diorama,
// curved floating spatial HUDs, POI laser callouts, and diegetic table deploy).
import { create } from 'zustand';
import type { ContentId } from '../core/index';

interface WarTableKpiBrief {
  readonly id: ContentId;
  readonly titleKey: string;
  readonly descKey: string;
  readonly threshold: number;
  readonly rewardCredits: number;
  readonly rewardResearch: number;
  readonly rewardPractice: number;
}

export interface WarTableProjectBrief {
  readonly projectId: ContentId;
  readonly titleKey: string;
  readonly conqueredCount: number;
  readonly totalSectors: number;
  readonly kpis: readonly WarTableKpiBrief[];
}

export interface WarTableSectorBrief {
  readonly scenarioId: ContentId;
  readonly borderBonuses: readonly { readonly id: ContentId; readonly titleKey: string }[];
}

export type WarTableMode = 'galaxy' | 'tactical';
export type WarTableLayer = 'composite' | 'elevation' | 'threat' | 'resources';

export interface WarTableUnitCount {
  readonly unitId: ContentId;
  readonly localName: string;
  readonly titleKey: string;
  readonly count: number;
  readonly isAir: boolean;
  readonly isHeavy: boolean;
}

export interface WarTableStockItem {
  readonly cargoLocal: string;
  readonly amount: number;
}

export interface WarTablePlanetIntel {
  readonly scenarioId: ContentId;
  readonly mapLocalName: string;
  readonly titleKey: string;
  readonly descKey: string;
  readonly difficulty: 'standard' | 'elevated';
  readonly biome: 'outpost' | 'canyon' | 'citadel' | 'archipelago';
  readonly orbitRadius: number;
  readonly orbitAngleRad: number;
  readonly status: 'conquered' | 'available' | 'locked' | 'other_contract';
  readonly contractId: ContentId | null;
  readonly contractTitleKey: string | null;
  readonly neighborIds: readonly ContentId[];
  readonly totalEnemies: number;
  readonly hasAirThreat: boolean;
  readonly hasHeavyThreat: boolean;
  readonly ruinCount: number;
  readonly bestTicks: number | null;
}

export interface WarTablePoiIntel {
  readonly id: string;
  readonly pointName: string;
  readonly kind: 'hq' | 'enemy' | 'outpost' | 'ruin';
  readonly x: number;
  readonly y: number;
  readonly titleKey: string;
  readonly subtitleKey: string;
  readonly units: readonly WarTableUnitCount[];
  readonly totalUnits: number;
  readonly hasAirThreat: boolean;
}

export interface WarTableTacticalIntel {
  readonly scenarioId: ContentId;
  readonly mapLocalName: string;
  readonly titleKey: string;
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly maxElevation: number;
  readonly waterPct: number;
  readonly oreCount: number;
  readonly forestCount: number;
  readonly ruinCount: number;
  readonly totalEnemies: number;
  readonly hasAirThreat: boolean;
  readonly hasHeavyThreat: boolean;
  readonly enemyBreakdown: readonly WarTableUnitCount[];
  readonly allyUnitCount: number;
  readonly allyStock: readonly WarTableStockItem[];
  readonly pois: readonly WarTablePoiIntel[];
}

export interface WarTableIntel {
  readonly planets: readonly WarTablePlanetIntel[];
  readonly tactical: WarTableTacticalIntel | null;
  readonly activeProject: WarTableProjectBrief | null;
  readonly selectedSector: WarTableSectorBrief | null;
}

export interface ProjectedAnchor {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  readonly visible: boolean;
}

interface WarTableScreenAnchorsSnapshot {
  deployPad: { x: number; y: number; visible: boolean };
  callouts: ProjectedAnchor[];
}

const DEFAULT_ANCHORS: WarTableScreenAnchorsSnapshot = {
  deployPad: { x: 0, y: 0, visible: false },
  callouts: [],
};

type AnchorListener = (snapshot: WarTableScreenAnchorsSnapshot) => void;
const anchorListeners = new Set<AnchorListener>();
let currentAnchors: WarTableScreenAnchorsSnapshot = DEFAULT_ANCHORS;

export function publishWarTableScreenAnchors(
  deployPad: { readonly x: number; readonly y: number; readonly visible: boolean },
  callouts: readonly ProjectedAnchor[],
): void {
  currentAnchors = {
    deployPad: { x: deployPad.x, y: deployPad.y, visible: deployPad.visible },
    callouts: callouts.map((c) => ({ ...c })),
  };
  for (const listener of anchorListeners) {
    listener(currentAnchors);
  }
}

export function subscribeWarTableScreenAnchors(listener: AnchorListener): () => void {
  anchorListeners.add(listener);
  listener(currentAnchors);
  return () => {
    anchorListeners.delete(listener);
  };
}

interface WarTableActionBridge {
  readonly onSelectSector: (scenarioId: ContentId) => void;
  readonly onDeploy: (scenarioId: ContentId) => void;
  readonly onSelectProject: ((projectId: ContentId) => void) | undefined;
}

const DEFAULT_GALAXY_PITCH = 0.58;
const DEFAULT_GALAXY_RADIUS = 2.95;
const DEFAULT_TACTICAL_PITCH = 0.67;
const DEFAULT_TACTICAL_RADIUS = 2.74;
const DEFAULT_AZIMUTH = -0.78;

// Non-reactive 60Hz orbit camera physics buffer (AGENTS.md: high-frequency
// frame physics stays outside Zustand/React). Mutated in useFrame and reset on
// mode/selection/lifecycle transitions.
export interface WarTableOrbitState {
  azimuth: number;
  pitch: number;
  radius: number;
  targetAzimuth: number | null;
  azimuthVelocity: number;
}

export const warTableOrbitState: WarTableOrbitState = {
  azimuth: DEFAULT_AZIMUTH,
  pitch: DEFAULT_GALAXY_PITCH,
  radius: DEFAULT_GALAXY_RADIUS,
  targetAzimuth: null,
  azimuthVelocity: 0,
};

export function setWarTableOrbitPose(
  azimuth: number,
  pitch: number,
  radius: number,
  targetAzimuth: number | null,
  azimuthVelocity: number,
): void {
  warTableOrbitState.azimuth = azimuth;
  warTableOrbitState.pitch = pitch;
  warTableOrbitState.radius = radius;
  warTableOrbitState.targetAzimuth = targetAzimuth;
  warTableOrbitState.azimuthVelocity = azimuthVelocity;
}

function resetWarTableOrbitState(): void {
  warTableOrbitState.azimuth = DEFAULT_AZIMUTH;
  warTableOrbitState.pitch = DEFAULT_GALAXY_PITCH;
  warTableOrbitState.radius = DEFAULT_GALAXY_RADIUS;
  warTableOrbitState.targetAzimuth = null;
  warTableOrbitState.azimuthVelocity = 0;
}

interface WarTableState {
  readonly mode: WarTableMode;
  readonly layer: WarTableLayer;
  readonly selectedPlanetId: ContentId | null;
  readonly hoveredPlanetId: ContentId | null;
  readonly selectedPoiId: string | null;
  readonly hoveredPoiId: string | null;
  readonly deployHovered: boolean;
  readonly deployPressedAtMs: number;
  readonly intel: WarTableIntel | null;
  readonly actions: WarTableActionBridge | null;
  enterFocus(selectedScenarioId: ContentId | null): void;
  setMode(mode: WarTableMode): void;
  setLayer(layer: WarTableLayer): void;
  selectPlanet(scenarioId: ContentId | null, aimAzimuth?: number | null): void;
  setHoveredPlanet(scenarioId: ContentId | null): void;
  selectPoi(poiId: string | null, aimAzimuth?: number | null): void;
  setHoveredPoi(poiId: string | null): void;
  setDeployHovered(hovered: boolean): void;
  triggerDeployPress(): void;
  setIntel(intel: WarTableIntel | null): void;
  registerActions(actions: WarTableActionBridge | null): void;
  reset(opts?: { readonly preserveBindings?: boolean }): void;
}

export const useWarTableStore = create<WarTableState>()((set, get) => ({
  mode: 'galaxy',
  layer: 'composite',
  selectedPlanetId: null,
  hoveredPlanetId: null,
  selectedPoiId: null,
  hoveredPoiId: null,
  deployHovered: false,
  deployPressedAtMs: 0,
  intel: null,
  actions: null,
  enterFocus: (selectedScenarioId) => {
    const prev = get();
    const existingPlanet =
      prev.selectedPlanetId !== null
        ? prev.intel?.planets.find((p) => p.scenarioId === prev.selectedPlanetId)
        : undefined;
    const keepExistingPlanet =
      prev.selectedPlanetId !== null &&
      (prev.intel === null ||
        (existingPlanet !== undefined && existingPlanet.status !== 'other_contract'));
    const nextPlanetId = keepExistingPlanet ? prev.selectedPlanetId : selectedScenarioId;
    const nextMode: WarTableMode = keepExistingPlanet ? prev.mode : 'galaxy';
    warTableOrbitState.targetAzimuth = null;
    warTableOrbitState.azimuthVelocity = 0;
    if (nextMode !== prev.mode) {
      warTableOrbitState.pitch = DEFAULT_GALAXY_PITCH;
      warTableOrbitState.radius = DEFAULT_GALAXY_RADIUS;
    }
    set({
      mode: nextMode,
      selectedPlanetId: nextPlanetId,
      selectedPoiId: keepExistingPlanet ? prev.selectedPoiId : null,
      hoveredPlanetId: null,
      hoveredPoiId: null,
      deployHovered: false,
    });
  },
  setMode: (mode) => {
    if (get().mode === mode) return;
    warTableOrbitState.targetAzimuth = null;
    warTableOrbitState.azimuthVelocity = 0;
    warTableOrbitState.pitch = mode === 'galaxy' ? DEFAULT_GALAXY_PITCH : DEFAULT_TACTICAL_PITCH;
    warTableOrbitState.radius = mode === 'galaxy' ? DEFAULT_GALAXY_RADIUS : DEFAULT_TACTICAL_RADIUS;
    set({
      mode,
      hoveredPlanetId: null,
      hoveredPoiId: null,
      ...(mode === 'galaxy' ? { selectedPoiId: null } : {}),
    });
  },
  setLayer: (layer) => {
    set({ layer });
  },
  selectPlanet: (scenarioId, aimAzimuth) => {
    const changed = get().selectedPlanetId !== scenarioId;
    if (aimAzimuth !== undefined) {
      warTableOrbitState.targetAzimuth = aimAzimuth;
      warTableOrbitState.azimuthVelocity = 0;
    }
    if (!changed) return;
    set({
      selectedPlanetId: scenarioId,
      selectedPoiId: null,
      hoveredPoiId: null,
    });
  },
  setHoveredPlanet: (scenarioId) => {
    if (get().hoveredPlanetId !== scenarioId) {
      set({ hoveredPlanetId: scenarioId });
    }
  },
  selectPoi: (poiId, aimAzimuth) => {
    if (aimAzimuth !== undefined) {
      warTableOrbitState.targetAzimuth = aimAzimuth;
      warTableOrbitState.azimuthVelocity = 0;
    }
    if (get().selectedPoiId !== poiId) {
      set({ selectedPoiId: poiId });
    }
  },
  setHoveredPoi: (poiId) => {
    if (get().hoveredPoiId !== poiId) {
      set({ hoveredPoiId: poiId });
    }
  },
  setDeployHovered: (hovered) => {
    if (get().deployHovered !== hovered) {
      set({ deployHovered: hovered });
    }
  },
  triggerDeployPress: () => {
    set({
      deployPressedAtMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    });
  },
  setIntel: (intel) => {
    set({ intel });
  },
  registerActions: (actions) => {
    set({ actions });
  },
  reset: (opts) => {
    resetWarTableOrbitState();
    currentAnchors = DEFAULT_ANCHORS;
    for (const listener of anchorListeners) {
      listener(currentAnchors);
    }
    set((prev) => ({
      mode: 'galaxy',
      layer: 'composite',
      selectedPlanetId: null,
      hoveredPlanetId: null,
      selectedPoiId: null,
      hoveredPoiId: null,
      deployHovered: false,
      deployPressedAtMs: 0,
      intel: opts?.preserveBindings === true ? prev.intel : null,
      actions: opts?.preserveBindings === true ? prev.actions : null,
    }));
  },
}));
