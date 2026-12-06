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

interface WarTableState {
  readonly mode: WarTableMode;
  readonly layer: WarTableLayer;
  readonly selectedPlanetId: ContentId | null;
  readonly hoveredPlanetId: ContentId | null;
  readonly selectedPoiId: string | null;
  readonly hoveredPoiId: string | null;
  readonly deployHovered: boolean;
  readonly deployPressedAtMs: number;
  readonly orbitAzimuth: number;
  readonly orbitPitch: number;
  readonly orbitRadius: number;
  readonly targetAzimuth: number | null;
  readonly azimuthVelocity: number;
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
  setOrbitPose(
    azimuth: number,
    pitch: number,
    radius: number,
    targetAzimuth: number | null,
    azimuthVelocity: number,
  ): void;
  setIntel(intel: WarTableIntel | null): void;
  registerActions(actions: WarTableActionBridge | null): void;
  reset(): void;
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
  orbitAzimuth: DEFAULT_AZIMUTH,
  orbitPitch: DEFAULT_GALAXY_PITCH,
  orbitRadius: DEFAULT_GALAXY_RADIUS,
  targetAzimuth: null,
  azimuthVelocity: 0,
  intel: null,
  actions: null,
  enterFocus: (selectedScenarioId) => {
    const prev = get();
    const keepExistingPlanet =
      prev.selectedPlanetId !== null &&
      (prev.intel === null ||
        prev.intel.planets.some((p) => p.scenarioId === prev.selectedPlanetId));
    set({
      selectedPlanetId: keepExistingPlanet ? prev.selectedPlanetId : selectedScenarioId,
      hoveredPlanetId: null,
      hoveredPoiId: null,
      deployHovered: false,
      targetAzimuth: null,
      azimuthVelocity: 0,
    });
  },
  setMode: (mode) => {
    if (get().mode === mode) return;
    set({
      mode,
      hoveredPlanetId: null,
      hoveredPoiId: null,
      targetAzimuth: null,
      azimuthVelocity: 0,
      orbitPitch: mode === 'galaxy' ? DEFAULT_GALAXY_PITCH : DEFAULT_TACTICAL_PITCH,
      orbitRadius: mode === 'galaxy' ? DEFAULT_GALAXY_RADIUS : DEFAULT_TACTICAL_RADIUS,
    });
  },
  setLayer: (layer) => {
    set({ layer });
  },
  selectPlanet: (scenarioId, aimAzimuth) => {
    set({
      selectedPlanetId: scenarioId,
      ...(aimAzimuth !== undefined ? { targetAzimuth: aimAzimuth, azimuthVelocity: 0 } : {}),
    });
  },
  setHoveredPlanet: (scenarioId) => {
    if (get().hoveredPlanetId !== scenarioId) {
      set({ hoveredPlanetId: scenarioId });
    }
  },
  selectPoi: (poiId, aimAzimuth) => {
    set({
      selectedPoiId: poiId,
      ...(aimAzimuth !== undefined ? { targetAzimuth: aimAzimuth, azimuthVelocity: 0 } : {}),
    });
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
  setOrbitPose: (orbitAzimuth, orbitPitch, orbitRadius, targetAzimuth, azimuthVelocity) => {
    set({ orbitAzimuth, orbitPitch, orbitRadius, targetAzimuth, azimuthVelocity });
  },
  setIntel: (intel) => {
    set({ intel });
  },
  registerActions: (actions) => {
    set({ actions });
  },
  reset: () => {
    set({
      mode: 'galaxy',
      layer: 'composite',
      selectedPlanetId: null,
      hoveredPlanetId: null,
      selectedPoiId: null,
      hoveredPoiId: null,
      deployHovered: false,
      deployPressedAtMs: 0,
      orbitAzimuth: DEFAULT_AZIMUTH,
      orbitPitch: DEFAULT_GALAXY_PITCH,
      orbitRadius: DEFAULT_GALAXY_RADIUS,
      targetAzimuth: null,
      azimuthVelocity: 0,
      intel: null,
      actions: null,
    });
  },
}));
