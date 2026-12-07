// Pure-Node unit tests for War Table pointer interaction isolation, WeakMap
// frame caching, spatial HUD signature invalidation, ReflectorNode guards,
// and WarTableHologram GPU lifecycle/renderOrder hygiene (zero jsdom).
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useHubStageStore } from '../../client/hub-stage-store';
import { useOverlayStore } from '../../client/overlay-store';
import {
  subscribeWarTableScreenAnchors,
  useWarTableStore,
  type WarTableIntel,
} from '../../client/war-table-store';
import type { ContentId } from '../../core/index';
import {
  createProceduralBridgeShell,
  guardBridgeReflectorNode,
  type GuardedReflectorNode,
} from './orbital-bridge-shell';
import { createWarTableHologramSystem } from './war-table-hologram';
import { HOLO_RENDER_ORDER } from './war-table-hologram-shaders';
import {
  bindWarTablePointerHandlers,
  stepWarTableFrame,
  type WarTableInteractionSystems,
} from './war-table-interaction';
import { buildSpatialHudSignature } from './war-table-spatial-hud';

const SECTOR_1 = 'frontline_td:proto_01' as ContentId;
const CONTRACT_1 = 'frontline_td:frontier_push' as ContentId;

function makeSampleIntel(): WarTableIntel {
  return {
    planets: [
      {
        scenarioId: SECTOR_1,
        mapLocalName: 'proto_01',
        titleKey: 'hub.sector.proto_01.title',
        descKey: 'hub.sector.proto_01.desc',
        difficulty: 'standard',
        biome: 'outpost',
        orbitRadius: 0.42,
        orbitAngleRad: 0.4,
        status: 'available',
        contractId: CONTRACT_1,
        contractTitleKey: 'hub.contract.frontier_push.title',
        neighborIds: [],
        totalEnemies: 12,
        hasAirThreat: false,
        hasHeavyThreat: false,
        ruinCount: 1,
        bestTicks: null,
      },
    ],
    tactical: {
      scenarioId: SECTOR_1,
      mapLocalName: 'proto_01',
      titleKey: 'hub.sector.proto_01.title',
      gridWidth: 24,
      gridHeight: 16,
      maxElevation: 1,
      waterPct: 12,
      oreCount: 6,
      forestCount: 8,
      ruinCount: 1,
      totalEnemies: 12,
      hasAirThreat: false,
      hasHeavyThreat: false,
      enemyBreakdown: [],
      allyUnitCount: 4,
      allyStock: [{ cargoLocal: 'material', amount: 120 }],
      pois: [],
    },
    activeProject: {
      projectId: CONTRACT_1,
      titleKey: 'hub.contract.frontier_push.title',
      conqueredCount: 0,
      totalSectors: 2,
      kpis: [
        {
          id: 'frontline_td:kpi_1' as ContentId,
          titleKey: 'kpi.fast.title',
          descKey: 'kpi.fast.desc',
          threshold: 300,
          rewardCredits: 100,
          rewardResearch: 20,
          rewardPractice: 15,
        },
      ],
    },
    selectedSector: {
      scenarioId: SECTOR_1,
      borderBonuses: [],
    },
  };
}

function createFakeDomAndWindow() {
  const domListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();

  const addTo = (
    map: Map<string, Set<(ev: unknown) => void>>,
    type: string,
    fn: (ev: unknown) => void,
  ) => {
    let set = map.get(type);
    if (set === undefined) {
      set = new Set();
      map.set(type, set);
    }
    set.add(fn);
  };
  const removeFrom = (
    map: Map<string, Set<(ev: unknown) => void>>,
    type: string,
    fn: (ev: unknown) => void,
  ) => {
    map.get(type)?.delete(fn);
  };

  const dom = {
    style: { cursor: '' },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      addTo(domListeners, type, fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      removeFrom(domListeners, type, fn);
    },
  };

  const win = {
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      addTo(winListeners, type, fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      removeFrom(winListeners, type, fn);
    },
  };

  const emitDom = (type: string, ev: Record<string, unknown>) => {
    for (const fn of domListeners.get(type) ?? []) fn(ev);
  };
  const emitWin = (type: string, ev: Record<string, unknown>) => {
    for (const fn of winListeners.get(type) ?? []) fn(ev);
  };

  return { dom, win, emitDom, emitWin };
}

function createMockSystems(opts?: {
  readonly planetHitMesh?: THREE.Mesh;
  readonly deployPadAtOrigin?: boolean;
}): {
  readonly systems: WarTableInteractionSystems;
  readonly syncIntel: ReturnType<typeof vi.fn>;
  readonly syncData: ReturnType<typeof vi.fn>;
} {
  const syncIntel = vi.fn();
  const syncData = vi.fn();
  const hitMesh = opts?.planetHitMesh ?? new THREE.Mesh(new THREE.SphereGeometry(2, 8, 8));
  hitMesh.userData = { warTableHit: { kind: 'planet', id: SECTOR_1 } };
  hitMesh.updateMatrixWorld(true);

  const deployHit = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
  deployHit.userData = { warTableHit: { kind: 'deploy', id: 'deploy' } };
  if (opts?.deployPadAtOrigin !== true) {
    deployHit.position.set(100, 100, 100);
  }
  deployHit.updateMatrixWorld(true);

  const systems: WarTableInteractionSystems = {
    galaxy: {
      group: new THREE.Group(),
      syncIntel,
      update: vi.fn(),
      getRaycastTargets: () => [hitMesh],
      getPlanetAnchorWorldPos: () => false,
      dispose: vi.fn(),
    },
    holo: {
      group: new THREE.Group(),
      setTerrainData: vi.fn(),
      setPropsLibrary: vi.fn(),
      setTacticalVisible: vi.fn(),
      setLayerMode: vi.fn(),
      syncTacticalPois: vi.fn(),
      setFocusedPoi: vi.fn(),
      getRaycastTargets: () => [],
      getPoiLocalCoords: () => null,
      getPoiAnchorWorldPos: () => false,
      update: vi.fn(),
      dispose: vi.fn(),
    },
    deployPad: {
      group: new THREE.Group(),
      update: vi.fn(),
      getHitMesh: () => deployHit,
      getAnchorWorldPos: () => false,
      dispose: vi.fn(),
    },
    spatialHud: {
      group: new THREE.Group(),
      syncData,
      update: vi.fn(),
      dispose: vi.fn(),
    },
  };
  return { systems, syncIntel, syncData };
}

describe('war-table-interaction & hologram invariants', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useWarTableStore.getState().reset();
    useOverlayStore.getState().closeAll(true);
    useHubStageStore.setState({
      screen: 'title',
      activeStation: null,
      transition: { kind: 'idle' },
    });
  });

  it('filters non-canvas pointer events, prevents ghost 2D-HUD clicks, and resets cursor on exit', () => {
    const { dom, win, emitDom, emitWin } = createFakeDomAndWindow();
    vi.stubGlobal('window', win);

    const cam = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 100);
    cam.position.set(0, 0, 5);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);

    const { systems } = createMockSystems();
    const intel = makeSampleIntel();
    const onSelectSector = vi.fn();
    useWarTableStore.getState().setIntel(intel);
    useWarTableStore.getState().registerActions({
      onSelectSector,
      onDeploy: vi.fn(),
      onSelectProject: undefined,
    });
    useHubStageStore.setState({
      screen: 'hub',
      activeStation: 'war-table',
      transition: { kind: 'idle' },
    });

    const isFocusActive = () => useHubStageStore.getState().activeStation === 'war-table';
    const unbind = bindWarTablePointerHandlers(
      dom as unknown as HTMLElement,
      { current: cam },
      systems,
      isFocusActive,
    );

    try {
      // Hovering the canvas over the planet sets hover state and pointer cursor
      emitWin('pointermove', { target: dom, clientX: 400, clientY: 300 });
      expect(useWarTableStore.getState().hoveredPlanetId).toBe(SECTOR_1);
      expect(dom.style.cursor).toBe('pointer');

      // Moving onto a 2D HUD sibling (target !== dom) clears 3D-owned hover and resets cursor
      const hudButton = { tagName: 'BUTTON' };
      emitWin('pointermove', { target: hudButton, clientX: 400, clientY: 300 });
      expect(useWarTableStore.getState().hoveredPlanetId).toBeNull();
      expect(dom.style.cursor).toBe('');

      // Hovering a 2D HUD button sets store hover directly; subsequent pointermove
      // events on that HUD button must NOT erase the 2D HUD's hover state
      useWarTableStore.getState().setHoveredPlanet(SECTOR_1);
      useWarTableStore.getState().setDeployHovered(true);
      emitWin('pointermove', { target: hudButton, clientX: 401, clientY: 301 });
      expect(useWarTableStore.getState().hoveredPlanetId).toBe(SECTOR_1);
      expect(useWarTableStore.getState().deployHovered).toBe(true);
      expect(dom.style.cursor).toBe('');

      // Re-hover canvas, then click a 2D HUD button at the same coordinates -> NO ghost 3D click
      emitWin('pointermove', { target: dom, clientX: 400, clientY: 300 });
      emitWin('pointerup', { target: hudButton, button: 0, clientX: 400, clientY: 300 });
      expect(onSelectSector).not.toHaveBeenCalled();

      // Clicking canvas directly selects planet and triggers onSelectSector
      emitDom('pointerdown', { target: dom, button: 0, clientX: 400, clientY: 300 });
      emitWin('pointerup', { target: dom, button: 0, clientX: 400, clientY: 300 });
      expect(useWarTableStore.getState().selectedPlanetId).toBe(SECTOR_1);
      expect(onSelectSector).toHaveBeenCalledWith(SECTOR_1);

      // Re-hover canvas so cursor is 'pointer', then exit War Table focus -> cursor resets immediately
      emitWin('pointermove', { target: dom, clientX: 400, clientY: 300 });
      expect(dom.style.cursor).toBe('pointer');
      useHubStageStore.setState({ activeStation: null });
      expect(dom.style.cursor).toBe('');
      expect(useWarTableStore.getState().hoveredPlanetId).toBeNull();
    } finally {
      unbind();
    }
  });

  it('skips hidden deploy pad hit mesh in tactical mode and allows clicks when visible', () => {
    const { dom, win, emitDom, emitWin } = createFakeDomAndWindow();
    vi.stubGlobal('window', win);

    const cam = new THREE.PerspectiveCamera(45, 800 / 600, 0.1, 100);
    cam.position.set(0, 0, 5);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);

    const { systems } = createMockSystems({ deployPadAtOrigin: true });
    const onDeploy = vi.fn();
    useWarTableStore.getState().setIntel(makeSampleIntel());
    useWarTableStore.getState().selectPlanet(SECTOR_1);
    useWarTableStore.getState().setMode('tactical');
    useWarTableStore.getState().registerActions({
      onSelectSector: vi.fn(),
      onDeploy,
      onSelectProject: undefined,
    });
    useHubStageStore.setState({
      screen: 'hub',
      activeStation: 'war-table',
      transition: { kind: 'idle' },
    });

    const isFocusActive = () => useHubStageStore.getState().activeStation === 'war-table';
    const unbind = bindWarTablePointerHandlers(
      dom as unknown as HTMLElement,
      { current: cam },
      systems,
      isFocusActive,
    );

    try {
      // Deploy pad hidden -> raycast skips its hit mesh
      systems.deployPad.group.visible = false;
      emitDom('pointerdown', { target: dom, button: 0, clientX: 400, clientY: 300 });
      emitWin('pointerup', { target: dom, button: 0, clientX: 400, clientY: 300 });
      expect(onDeploy).not.toHaveBeenCalled();

      // Deploy pad visible -> click dispatches onDeploy
      systems.deployPad.group.visible = true;
      emitDom('pointerdown', { target: dom, button: 0, clientX: 400, clientY: 300 });
      emitWin('pointerup', { target: dom, button: 0, clientX: 400, clientY: 300 });
      expect(onDeploy).toHaveBeenCalledTimes(1);
      expect(onDeploy).toHaveBeenCalledWith(SECTOR_1);
    } finally {
      unbind();
    }
  });

  it('hits WeakMap frame cache keyed by holo so syncIntel and empty anchors do not churn at 60Hz', () => {
    const cam = new THREE.PerspectiveCamera();
    const { systems, syncIntel } = createMockSystems();
    useWarTableStore.getState().setIntel(makeSampleIntel());
    useHubStageStore.setState({ screen: 'hub', activeStation: null, transition: { kind: 'idle' } });

    const anchorListener = vi.fn();
    const unsub = subscribeWarTableScreenAnchors(anchorListener);
    anchorListener.mockClear();

    try {
      // Simulate 5 frames even with fresh wrapper objects sharing systems.holo
      for (let i = 0; i < 5; i += 1) {
        stepWarTableFrame({ ...systems }, cam, 800, 600, i * 0.016, 0.016, (k) => k, 'en');
      }
      expect(syncIntel).toHaveBeenCalledTimes(1);
      expect(anchorListener).toHaveBeenCalledTimes(1);
    } finally {
      unsub();
    }
  });

  it('invalidates spatial HUD signature on language switch, default planet status, stock, and KPIs', () => {
    const intel = makeSampleIntel();
    const sigEn = buildSpatialHudSignature(
      'galaxy',
      intel,
      intel.activeProject,
      intel.selectedSector,
      null,
      'en',
    );
    const sigZh = buildSpatialHudSignature(
      'galaxy',
      intel,
      intel.activeProject,
      intel.selectedSector,
      null,
      'zh-CN',
    );
    expect(sigZh).not.toBe(sigEn);

    // Changing default planet[0] status while selectedPlanetId is null invalidates signature
    const firstPlanet = intel.planets[0];
    if (firstPlanet === undefined) throw new Error('Expected sample planet');
    const conqueredIntel: WarTableIntel = {
      ...intel,
      planets: [{ ...firstPlanet, status: 'conquered' }],
    };
    const sigConquered = buildSpatialHudSignature(
      'galaxy',
      conqueredIntel,
      conqueredIntel.activeProject,
      conqueredIntel.selectedSector,
      null,
      'en',
    );
    expect(sigConquered).not.toBe(sigEn);

    // Changing tactical allyStock invalidates signature
    const baseTactical = intel.tactical;
    if (baseTactical === null) throw new Error('Expected sample tactical intel');
    const boostedIntel: WarTableIntel = {
      ...intel,
      tactical: {
        ...baseTactical,
        allyStock: [{ cargoLocal: 'material', amount: 180 }],
      },
    };
    const sigBoosted = buildSpatialHudSignature(
      'tactical',
      boostedIntel,
      boostedIntel.activeProject,
      boostedIntel.selectedSector,
      SECTOR_1,
      'en',
    );
    const sigBaseTac = buildSpatialHudSignature(
      'tactical',
      intel,
      intel.activeProject,
      intel.selectedSector,
      SECTOR_1,
      'en',
    );
    expect(sigBoosted).not.toBe(sigBaseTac);
  });

  it('enforces WarTableHologram renderOrder ladder, disposes motes InstancedMesh, and avoids unmount rebuild', () => {
    const holo = createWarTableHologramSystem(true);
    holo.setTerrainData({ width: 8, height: 8 });

    const motesMeshes: Array<{ dispose(): void }> = [];
    holo.group.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && obj.geometry instanceof THREE.PlaneGeometry) {
        motesMeshes.push(obj);
      }
      if (obj instanceof THREE.Mesh) {
        expect(obj.renderOrder).toBeGreaterThanOrEqual(HOLO_RENDER_ORDER.GLASS);
      }
    });
    const motesMesh = motesMeshes[0];
    expect(motesMesh).toBeDefined();
    if (motesMesh === undefined) return;
    const disposeSpy = vi.spyOn(motesMesh, 'dispose');

    // Calling setPropsLibrary(null) should detach cleanly without crashing or rebuilding
    holo.setPropsLibrary(null);
    holo.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(1);
  });

  it('exposes clean HubBridgeShellHandle and guards ReflectorNode against precompile & shadow double-render', () => {
    const gradientStub = { addColorStop: () => undefined };
    const ctxTarget: Record<string, unknown> = {
      createLinearGradient: () => gradientStub,
      createRadialGradient: () => gradientStub,
    };
    const ctxStub = new Proxy(ctxTarget, {
      get(target, prop: string) {
        if (prop in target) return target[prop];
        return () => undefined;
      },
    });
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctxStub,
      }),
    });

    const shell = createProceduralBridgeShell(
      { hullHex: '#1b2433', accentHex: '#5ce1ff', hazardHex: '#ffb347' },
      false,
    );
    expect(shell.group).toBeInstanceOf(THREE.Group);
    expect(shell.reflectiveFloor).toBeInstanceOf(THREE.Mesh);
    expect(typeof shell.setReflectionActive).toBe('function');
    expect('darkMetalMat' in shell).toBe(false);
    expect('hullMat' in shell).toBe(false);

    // Verify ReflectorBaseNode guard directly: skips precompile, freezes shadows, gates on hasOutput & active.
    const scene = new THREE.Scene();
    const dirLight = new THREE.DirectionalLight('#ffffff', 1);
    dirLight.castShadow = true;
    dirLight.shadow.autoUpdate = true;
    scene.add(dirLight);

    const observedShadowAuto: boolean[] = [];
    let simulateOutput = false;
    const origSpy = vi.fn(() => {
      observedShadowAuto.push(dirLight.shadow.autoUpdate);
      fakeReflector.hasOutput = simulateOutput;
      return undefined;
    });
    const fakeReflector: GuardedReflectorNode = {
      hasOutput: false,
      updateBefore: origSpy,
    };
    const uMix = { value: 0 };
    const setActive = guardBridgeReflectorNode(fakeReflector, uMix);

    // 1. Precompilation guard skips synchronous render
    fakeReflector.updateBefore({ renderer: { _precompilationState: {} }, scene });
    expect(origSpy).not.toHaveBeenCalled();

    // 2. Back-facing early exit (returns undefined, hasOutput=false) keeps uMix at 0
    simulateOutput = false;
    fakeReflector.updateBefore({ renderer: { _precompilationState: null }, scene });
    expect(origSpy).toHaveBeenCalledTimes(1);
    expect(observedShadowAuto).toEqual([false]);
    expect(dirLight.shadow.autoUpdate).toBe(true);
    expect(uMix.value).toBe(0);

    // 3. Real render (hasOutput=true) enables uMix=1 while freezing shadows during pass
    simulateOutput = true;
    fakeReflector.updateBefore({ renderer: { _precompilationState: null }, scene });
    expect(origSpy).toHaveBeenCalledTimes(2);
    expect(observedShadowAuto).toEqual([false, false]);
    expect(dirLight.shadow.autoUpdate).toBe(true);
    expect(uMix.value).toBe(1);

    // 4. Disabling reflection immediately zeroes uMix and skips further reflector renders
    setActive(false);
    expect(uMix.value).toBe(0);
    fakeReflector.updateBefore({ renderer: { _precompilationState: null }, scene });
    expect(origSpy).toHaveBeenCalledTimes(2);

    shell.dispose();
  });
});
