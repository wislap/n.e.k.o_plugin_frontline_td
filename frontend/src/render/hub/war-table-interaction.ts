// Raycasting & 3D->2D screen-anchor projection coordinator for the War Table
// focus experience: handles hover/click on 3D Galaxy planets, 3D POI landmarks,
// and the diegetic 3D Deploy Launch Pad while publishing zero-re-render screen
// coordinates to WarTableFocusHud.
import * as THREE from 'three';
import { useHubStageStore } from '../../client/hub-stage-store';
import { useOverlayStore } from '../../client/overlay-store';
import {
  publishWarTableScreenAnchors,
  useWarTableStore,
  warTableOrbitState,
  type ProjectedAnchor,
} from '../../client/war-table-store';
import type { ContentId } from '../../core/index';
import type { WarTableDeployPad } from './war-table-deploy-pad';
import type { WarTableGalaxySystem } from './war-table-galaxy';
import type { WarTableHologramSystem } from './war-table-hologram';
import {
  applyWarTableOrbitDrag,
  applyWarTableOrbitWheel,
  azimuthFacingLocalPoint,
} from './war-table-orbit';
import type { SpatialHudTranslateFn, WarTableSpatialHudSystem } from './war-table-spatial-hud';

// Shared 5px click-vs-drag squared threshold (strict `> 25` commits drag and
// suppresses click so drag commit and click are strictly mutually exclusive).
const WAR_TABLE_DRAG_THRESHOLD_SQ = 25;

let warTablePointerDragging = false;

export function isWarTablePointerDragging(): boolean {
  return warTablePointerDragging;
}

function normalizeWheelDeltaY(ev: WheelEvent): number {
  if (ev.deltaMode === 1) return ev.deltaY * 16;
  if (ev.deltaMode === 2) return ev.deltaY * 400;
  return ev.deltaY;
}

function readPointerId(ev: PointerEvent): number {
  return typeof ev.pointerId === 'number' ? ev.pointerId : 0;
}

type HitPayload =
  | { readonly kind: 'planet'; readonly id: ContentId }
  | { readonly kind: 'poi'; readonly id: string }
  | { readonly kind: 'deploy'; readonly id: 'deploy' };

function readHitPayload(obj: THREE.Object3D): HitPayload | null {
  const payload = (obj.userData as { warTableHit?: HitPayload } | undefined)?.warTableHit;
  return payload ?? null;
}

export interface WarTableInteractionSystems {
  readonly galaxy: WarTableGalaxySystem;
  readonly holo: WarTableHologramSystem;
  readonly deployPad: WarTableDeployPad;
  readonly spatialHud: WarTableSpatialHudSystem;
}

interface WarTableFrameCache {
  lastIntel: unknown;
  lastHighlightPlanet: ContentId | null;
  lastHoveredPlanet: ContentId | null;
  anchorsCleared: boolean;
}

// Key cache by the stable WarTableHologramSystem instance (rather than the outer
// parameter bag) so even accidental ad-hoc callers never defeat the WeakMap cache.
const frameCacheByHolo = new WeakMap<WarTableHologramSystem, WarTableFrameCache>();

function getFrameCache(systems: WarTableInteractionSystems): WarTableFrameCache {
  let cache = frameCacheByHolo.get(systems.holo);
  if (cache === undefined) {
    cache = {
      lastIntel: undefined,
      lastHighlightPlanet: null,
      lastHoveredPlanet: null,
      anchorsCleared: false,
    };
    frameCacheByHolo.set(systems.holo, cache);
  }
  return cache;
}

export function stepWarTableFrame(
  systems: WarTableInteractionSystems,
  camera: THREE.Camera,
  viewportW: number,
  viewportH: number,
  timeSec: number,
  dt: number,
  t: SpatialHudTranslateFn,
  language = '',
): void {
  const stageState = useHubStageStore.getState();
  const inFocus =
    stageState.screen === 'hub' &&
    stageState.activeStation === 'war-table' &&
    !useOverlayStore.getState().hasInputBlocker();
  const wt = useWarTableStore.getState();
  const effectiveMode = wt.mode;
  const isTactical = effectiveMode === 'tactical';
  const showTactical = isTactical || stageState.transition.kind === 'deploy-dive';
  const focusPoi = wt.hoveredPoiId ?? wt.selectedPoiId;
  const cache = getFrameCache(systems);

  systems.holo.setTacticalVisible(showTactical);
  if (showTactical) {
    systems.holo.setLayerMode(wt.layer);
    systems.holo.syncTacticalPois(wt.intel?.tactical?.pois ?? []);
    systems.holo.setFocusedPoi(inFocus ? focusPoi : wt.selectedPoiId);
  }
  systems.holo.update(timeSec);

  const highlightPlanet = wt.selectedPlanetId ?? wt.intel?.tactical?.scenarioId ?? null;
  const hoveredPlanet = inFocus ? wt.hoveredPlanetId : null;
  if (
    cache.lastIntel !== wt.intel ||
    cache.lastHighlightPlanet !== highlightPlanet ||
    cache.lastHoveredPlanet !== hoveredPlanet
  ) {
    cache.lastIntel = wt.intel;
    cache.lastHighlightPlanet = highlightPlanet;
    cache.lastHoveredPlanet = hoveredPlanet;
    systems.galaxy.syncIntel(wt.intel, highlightPlanet, hoveredPlanet);
  }
  systems.galaxy.update(timeSec, !showTactical);

  if (inFocus && wt.intel !== null) {
    systems.spatialHud.syncData(
      wt.mode,
      wt.intel,
      wt.intel.activeProject,
      wt.intel.selectedSector,
      wt.selectedPlanetId,
      t,
      language,
    );
  }
  systems.spatialHud.update(timeSec, dt, warTableOrbitState.azimuth, inFocus, wt.mode);

  const activeScenarioId = wt.selectedPlanetId ?? wt.intel?.tactical?.scenarioId ?? null;
  const activePlanet = wt.intel?.planets.find((p) => p.scenarioId === activeScenarioId);
  const canDeploy = activePlanet?.status === 'available' || activePlanet?.status === 'conquered';
  systems.deployPad.update(
    timeSec,
    dt,
    warTableOrbitState.azimuth,
    inFocus && isTactical,
    canDeploy,
    wt.deployHovered,
    wt.deployPressedAtMs,
  );

  publishWarTableAnchorsFrame(camera, viewportW, viewportH, systems, inFocus, cache);
}

export function bindWarTablePointerHandlers(
  dom: HTMLElement,
  cameraRef: { current: THREE.Camera | null },
  systems: WarTableInteractionSystems,
  isFocusActive: () => boolean,
): () => void {
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let activePointerId: number | null = null;
  let activeButton = -1;
  let downX = 0;
  let downY = 0;
  let lastX = 0;
  let lastY = 0;
  let dragCommitted = false;
  let cursorApplied = false;
  let canvasHoverOwned = false;

  const setDragging = (dragging: boolean): void => {
    dragCommitted = dragging;
    warTablePointerDragging = dragging;
  };

  const releaseActivePointer = (releaseCapture: boolean): void => {
    const pointerId = activePointerId;
    activePointerId = null;
    activeButton = -1;
    setDragging(false);
    if (releaseCapture && pointerId !== null) {
      try {
        if (typeof dom.hasPointerCapture === 'function' && dom.hasPointerCapture(pointerId)) {
          dom.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore synthetic or already-released captures.
      }
    }
  };

  const clearHoverAndCursor = (force: boolean): void => {
    if (cursorApplied) {
      dom.style.cursor = '';
      cursorApplied = false;
    }
    if (!force && !canvasHoverOwned) {
      return;
    }
    canvasHoverOwned = false;
    const wt = useWarTableStore.getState();
    if (wt.deployHovered) wt.setDeployHovered(false);
    if (wt.hoveredPlanetId !== null) wt.setHoveredPlanet(null);
    if (wt.hoveredPoiId !== null) wt.setHoveredPoi(null);
  };

  const pickHit = (clientX: number, clientY: number): HitPayload | null => {
    const cam = cameraRef.current;
    if (cam === null || !isFocusActive()) return null;
    const rect = dom.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, cam);

    const wt = useWarTableStore.getState();
    const targets: THREE.Object3D[] =
      wt.mode === 'galaxy'
        ? [...systems.galaxy.getRaycastTargets()]
        : [
            ...(systems.deployPad.group.visible ? [systems.deployPad.getHitMesh()] : []),
            ...systems.holo.getRaycastTargets(),
          ];

    const hits = raycaster.intersectObjects(targets, false);
    const first = hits[0];
    return first !== undefined ? readHitPayload(first.object) : null;
  };

  const onPointerDown = (ev: PointerEvent): void => {
    if (ev.target !== dom || !isFocusActive()) {
      return;
    }
    if (ev.button !== 0 && ev.button !== 2) {
      return;
    }
    // Never allow a second finger or alternate button to hijack an active pointer.
    if (activePointerId !== null) {
      return;
    }
    if (ev.button === 2 && typeof ev.preventDefault === 'function') {
      ev.preventDefault();
    }
    const pointerId = readPointerId(ev);
    activePointerId = pointerId;
    activeButton = ev.button;
    downX = ev.clientX;
    downY = ev.clientY;
    lastX = ev.clientX;
    lastY = ev.clientY;
    setDragging(false);
    try {
      if (typeof dom.setPointerCapture === 'function') {
        dom.setPointerCapture(pointerId);
      }
    } catch {
      // Ignore synthetic pointer events without an active browser pointer ID.
    }
  };

  const onPointerMove = (ev: PointerEvent): void => {
    if (!isFocusActive()) {
      releaseActivePointer(true);
      clearHoverAndCursor(true);
      return;
    }
    if (activePointerId !== null) {
      const pointerId = readPointerId(ev);
      if (pointerId !== activePointerId) {
        return;
      }
      if (ev.buttons === 0) {
        releaseActivePointer(true);
        return;
      }
      const dx = ev.clientX - lastX;
      const dy = ev.clientY - lastY;
      lastX = ev.clientX;
      lastY = ev.clientY;
      const netDx = ev.clientX - downX;
      const netDy = ev.clientY - downY;
      if (!dragCommitted && netDx * netDx + netDy * netDy > WAR_TABLE_DRAG_THRESHOLD_SQ) {
        setDragging(true);
        clearHoverAndCursor(false);
      }
      if (dragCommitted) {
        applyWarTableOrbitDrag(dx, dy);
      }
      // Skip hover raycasting while pointer is pressed or actively orbiting.
      return;
    }
    if (ev.target !== dom) {
      // Only clear hover state that the 3D canvas itself set; preserve hover
      // state owned by 2D WarTableFocusHud buttons during pointer moves over HUD.
      clearHoverAndCursor(false);
      return;
    }
    const hit = pickHit(ev.clientX, ev.clientY);
    const wt = useWarTableStore.getState();
    wt.setDeployHovered(hit?.kind === 'deploy');
    wt.setHoveredPlanet(hit?.kind === 'planet' ? hit.id : null);
    wt.setHoveredPoi(hit?.kind === 'poi' ? hit.id : null);
    canvasHoverOwned = hit !== null;
    const wantPointer = hit !== null;
    if (wantPointer !== cursorApplied) {
      dom.style.cursor = wantPointer ? 'pointer' : '';
      cursorApplied = wantPointer;
    }
  };

  const onPointerUp = (ev: PointerEvent): void => {
    const pointerId = readPointerId(ev);
    if (activePointerId === null || pointerId !== activePointerId) {
      return;
    }
    const wasCommitted = dragCommitted;
    const button = activeButton;
    const startX = downX;
    const startY = downY;
    releaseActivePointer(true);
    if (wasCommitted || button !== 0 || ev.button !== 0 || ev.target !== dom || !isFocusActive()) {
      return;
    }
    const distSq = (ev.clientX - startX) ** 2 + (ev.clientY - startY) ** 2;
    if (distSq > WAR_TABLE_DRAG_THRESHOLD_SQ) return;

    const hit = pickHit(ev.clientX, ev.clientY);
    if (hit === null) return;
    const wt = useWarTableStore.getState();

    if (hit.kind === 'deploy') {
      const scenarioId = wt.selectedPlanetId ?? wt.intel?.tactical?.scenarioId;
      const planet = wt.intel?.planets.find((p) => p.scenarioId === scenarioId);
      if (
        scenarioId !== undefined &&
        (planet?.status === 'available' || planet?.status === 'conquered')
      ) {
        wt.triggerDeployPress();
        wt.actions?.onDeploy(scenarioId);
      }
      return;
    }

    if (hit.kind === 'planet') {
      const planet = wt.intel?.planets.find((p) => p.scenarioId === hit.id);
      if (planet !== undefined) {
        const aim = azimuthFacingLocalPoint(
          Math.cos(planet.orbitAngleRad) * planet.orbitRadius,
          Math.sin(planet.orbitAngleRad) * planet.orbitRadius,
        );
        const alreadySelected = wt.selectedPlanetId === hit.id;
        wt.selectPlanet(hit.id, aim);
        if (
          planet.status === 'available' ||
          planet.status === 'conquered' ||
          planet.status === 'locked'
        ) {
          wt.actions?.onSelectSector(hit.id);
        }
        if (alreadySelected && (planet.status === 'available' || planet.status === 'conquered')) {
          wt.setMode('tactical');
        }
      }
      return;
    }

    const coords = systems.holo.getPoiLocalCoords(hit.id);
    const aim = coords !== null ? azimuthFacingLocalPoint(coords[0], coords[1]) : null;
    wt.selectPoi(wt.selectedPoiId === hit.id ? null : hit.id, aim);
  };

  const onPointerCancel = (ev: PointerEvent): void => {
    const pointerId = readPointerId(ev);
    if (activePointerId !== null && pointerId !== activePointerId) {
      return;
    }
    releaseActivePointer(true);
    clearHoverAndCursor(true);
  };

  const onLostPointerCapture = (ev: PointerEvent): void => {
    const pointerId = readPointerId(ev);
    if (activePointerId === pointerId) {
      releaseActivePointer(false);
    }
  };

  const onPointerLeave = (): void => {
    if (activePointerId === null) {
      clearHoverAndCursor(false);
    }
  };

  const onWheel = (ev: WheelEvent): void => {
    if (!isFocusActive()) return;
    applyWarTableOrbitWheel(normalizeWheelDeltaY(ev));
  };

  const onBlur = (): void => {
    releaseActivePointer(true);
    clearHoverAndCursor(true);
  };

  const onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && document.hidden) {
      releaseActivePointer(true);
      clearHoverAndCursor(true);
    }
  };

  const onFocusGateChange = (): void => {
    if (!isFocusActive()) {
      releaseActivePointer(true);
      clearHoverAndCursor(true);
    }
  };

  const unsubStage = useHubStageStore.subscribe(onFocusGateChange);
  const unsubOverlay = useOverlayStore.subscribe(onFocusGateChange);

  dom.addEventListener('pointerdown', onPointerDown);
  dom.addEventListener('pointerleave', onPointerLeave);
  dom.addEventListener('lostpointercapture', onLostPointerCapture);
  dom.addEventListener('wheel', onWheel, { passive: true });
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerCancel);
  window.addEventListener('blur', onBlur);
  const hasDocListener =
    typeof document !== 'undefined' && typeof document.addEventListener === 'function';
  if (hasDocListener) {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  return () => {
    releaseActivePointer(true);
    clearHoverAndCursor(true);
    dom.style.cursor = '';
    unsubStage();
    unsubOverlay();
    dom.removeEventListener('pointerdown', onPointerDown);
    dom.removeEventListener('pointerleave', onPointerLeave);
    dom.removeEventListener('lostpointercapture', onLostPointerCapture);
    dom.removeEventListener('wheel', onWheel);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    window.removeEventListener('blur', onBlur);
    if (hasDocListener) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}

const projScratch = new THREE.Vector3();
const worldScratch = new THREE.Vector3();

function projectWorld(
  worldPos: THREE.Vector3,
  cam: THREE.Camera,
  width: number,
  height: number,
): { readonly x: number; readonly y: number; readonly visible: boolean; readonly depth: number } {
  projScratch.copy(worldPos);
  const dist = cam.position.distanceTo(worldPos);
  projScratch.project(cam);
  const inFront = projScratch.z >= -1 && projScratch.z <= 1;
  return {
    x: (projScratch.x * 0.5 + 0.5) * width,
    y: (-projScratch.y * 0.5 + 0.5) * height,
    visible: inFront,
    depth: dist,
  };
}

function publishWarTableAnchorsFrame(
  cam: THREE.Camera,
  viewportW: number,
  viewportH: number,
  systems: WarTableInteractionSystems,
  focusActive: boolean,
  cache: WarTableFrameCache,
): void {
  if (!focusActive || viewportW <= 0 || viewportH <= 0) {
    if (!cache.anchorsCleared) {
      cache.anchorsCleared = true;
      publishWarTableScreenAnchors({ x: 0, y: 0, visible: false }, []);
    }
    return;
  }
  cache.anchorsCleared = false;

  let deployPad = { x: 0, y: 0, visible: false };
  if (systems.deployPad.getAnchorWorldPos(worldScratch)) {
    const p = projectWorld(worldScratch, cam, viewportW, viewportH);
    deployPad = { x: p.x, y: p.y, visible: p.visible };
  }

  const wt = useWarTableStore.getState();
  const callouts: ProjectedAnchor[] = [];
  if (wt.mode === 'galaxy') {
    for (const planet of wt.intel?.planets ?? []) {
      if (systems.galaxy.getPlanetAnchorWorldPos(planet.scenarioId, worldScratch)) {
        const p = projectWorld(worldScratch, cam, viewportW, viewportH);
        callouts.push({
          id: planet.scenarioId,
          x: p.x,
          y: p.y,
          depth: p.depth,
          visible: p.visible,
        });
      }
    }
  } else {
    for (const poi of wt.intel?.tactical?.pois ?? []) {
      if (systems.holo.getPoiAnchorWorldPos(poi.id, worldScratch)) {
        const p = projectWorld(worldScratch, cam, viewportW, viewportH);
        callouts.push({ id: poi.id, x: p.x, y: p.y, depth: p.depth, visible: p.visible });
      }
    }
  }

  publishWarTableScreenAnchors(deployPad, callouts);
}
