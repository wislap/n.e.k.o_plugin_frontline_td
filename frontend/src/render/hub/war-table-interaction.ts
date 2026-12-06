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
  type ProjectedAnchor,
} from '../../client/war-table-store';
import type { ContentId } from '../../core/index';
import type { WarTableDeployPad } from './war-table-deploy-pad';
import type { WarTableGalaxySystem } from './war-table-galaxy';
import type { WarTableHologramSystem } from './war-table-hologram';
import { azimuthFacingLocalPoint } from './war-table-orbit';
import type { SpatialHudTranslateFn, WarTableSpatialHudSystem } from './war-table-spatial-hud';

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

const frameCacheBySystems = new WeakMap<WarTableInteractionSystems, WarTableFrameCache>();

function getFrameCache(systems: WarTableInteractionSystems): WarTableFrameCache {
  let cache = frameCacheBySystems.get(systems);
  if (cache === undefined) {
    cache = {
      lastIntel: undefined,
      lastHighlightPlanet: null,
      lastHoveredPlanet: null,
      anchorsCleared: false,
    };
    frameCacheBySystems.set(systems, cache);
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
    );
  }
  systems.spatialHud.update(timeSec, dt, wt.orbitAzimuth, inFocus, wt.mode);

  const activeScenarioId = wt.selectedPlanetId ?? wt.intel?.tactical?.scenarioId ?? null;
  const activePlanet = wt.intel?.planets.find((p) => p.scenarioId === activeScenarioId);
  const canDeploy = activePlanet?.status === 'available' || activePlanet?.status === 'conquered';
  systems.deployPad.update(
    timeSec,
    dt,
    wt.orbitAzimuth,
    inFocus,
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
  let downX = 0;
  let downY = 0;

  const pickHit = (clientX: number, clientY: number): HitPayload | null => {
    const cam = cameraRef.current;
    if (cam === null || !isFocusActive()) return null;
    const rect = dom.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ndc, cam);

    const wt = useWarTableStore.getState();
    const targets: THREE.Object3D[] = [systems.deployPad.getHitMesh()];
    if (wt.mode === 'galaxy') targets.push(...systems.galaxy.getRaycastTargets());
    else targets.push(...systems.holo.getRaycastTargets());

    const hits = raycaster.intersectObjects(targets, false);
    const first = hits[0];
    return first !== undefined ? readHitPayload(first.object) : null;
  };

  const onPointerDown = (ev: PointerEvent): void => {
    downX = ev.clientX;
    downY = ev.clientY;
  };

  const onPointerMove = (ev: PointerEvent): void => {
    if (!isFocusActive()) return;
    const hit = pickHit(ev.clientX, ev.clientY);
    const wt = useWarTableStore.getState();
    wt.setDeployHovered(hit?.kind === 'deploy');
    wt.setHoveredPlanet(hit?.kind === 'planet' ? hit.id : null);
    wt.setHoveredPoi(hit?.kind === 'poi' ? hit.id : null);
    dom.style.cursor = hit !== null ? 'pointer' : '';
  };

  const onPointerUp = (ev: PointerEvent): void => {
    if (ev.button !== 0 || !isFocusActive()) return;
    const distSq = (ev.clientX - downX) ** 2 + (ev.clientY - downY) ** 2;
    if (distSq > 25) return;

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

  dom.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  return () => {
    dom.style.cursor = '';
    dom.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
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
