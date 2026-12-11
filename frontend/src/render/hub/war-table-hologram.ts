// Commercial-grade living tactical hologram system for the War Table:
// orchestrates the optical glass compass reticle, volumetric condenser cone,
// 2x-subdivided terrain relief, animated water caustics plane, instanced ore &
// forest props, sector switch laser reveal sweep, retro-braking drop-pod arc,
// touchdown shockwave ring, patrolling CAP craft, enemy gunships, and scanner.
import * as THREE from 'three';
import type { WarTableLayer, WarTablePoiIntel } from '../../client/war-table-store';
import { commitInstancedMesh } from '../instanced-mesh';
import type { HoloPropsLibrary } from './holo-props-glb';
import {
  buildCornerBracketFrame,
  buildInstancedClusterMesh,
  buildSectorLandmarks,
  rebuildPoiAnchorsMesh,
  resolveSectorMarkers,
  type MovingArcActor,
  type PoiAnchorEntry,
  type SpinNode,
} from './war-table-hologram-actors';
import {
  createFlowingArcMaterial,
  createHoloCrystalMaterial,
  createHoloPropShaderMaterial,
  createHoloWaterShaderMaterial,
  createOrbitalTelemetryRingMaterial,
  createScannerSheetMaterial,
  createShockwaveRingMaterial,
} from './war-table-hologram-fx-shaders';
import {
  buildFallbackSpireGeometry,
  buildHoloDioramaGeometries,
  type HoloDioramaLayout,
  type HoloPropInstance,
  type HubTacticalMarker,
  type HubTerrainData,
} from './war-table-hologram-geo';
import {
  HOLO_AMBER,
  HOLO_CYAN,
  HOLO_DANGER,
  HOLO_GOLD,
  HOLO_MINT,
  HOLO_RENDER_ORDER,
  createMicroEmitterBeamMaterial,
  createOpticalGlassReticleMaterial,
  createProjectionBeamMaterial,
  createRisingMotesSystem,
  createTerrainHoloShaderMaterial,
  setUniformFloat,
  setUniformTexture,
  setUniformVec2,
} from './war-table-hologram-shaders';

export interface WarTableHologramSystem {
  readonly group: THREE.Group;
  setTerrainData(terrainData: HubTerrainData | null): void;
  setPropsLibrary(lib: HoloPropsLibrary | null): void;
  setTacticalVisible(visible: boolean): void;
  setLayerMode(layer: WarTableLayer): void;
  syncTacticalPois(pois: readonly WarTablePoiIntel[]): void;
  setFocusedPoi(poiId: string | null): void;
  getRaycastTargets(): readonly THREE.Object3D[];
  getPoiLocalCoords(poiId: string): readonly [number, number] | null;
  getPoiAnchorWorldPos(poiId: string, out: THREE.Vector3): boolean;
  update(timeSec: number): void;
  dispose(): void;
}

export function createWarTableHologramSystem(software: boolean): WarTableHologramSystem {
  const group = new THREE.Group();
  group.name = 'WarTableHologramSystem';
  const staticDisposables: { dispose(): void }[] = [];

  const glassGeo = new THREE.CircleGeometry(1.06, software ? 36 : 64);
  const glassMat = createOpticalGlassReticleMaterial();
  const glassMesh = new THREE.Mesh(glassGeo, glassMat);
  glassMesh.rotation.x = -Math.PI / 2;
  glassMesh.position.y = 0.792;
  glassMesh.renderOrder = HOLO_RENDER_ORDER.GLASS;
  staticDisposables.push(glassGeo, glassMat);
  group.add(glassMesh);

  const coneGeo = new THREE.CylinderGeometry(0.84, 0.22, 0.26, software ? 24 : 48, 1, true);
  const coneMat = createProjectionBeamMaterial();
  const coneMesh = new THREE.Mesh(coneGeo, coneMat);
  coneMesh.position.y = 0.855;
  coneMesh.renderOrder = HOLO_RENDER_ORDER.BEAM;
  staticDisposables.push(coneGeo, coneMat);
  group.add(coneMesh);

  // Merge all 8 static rim micro-emitter beams into 1 single draw call instead of 8.
  const baseBeamGeo = new THREE.CylinderGeometry(0.08, 0.013, 0.76, 10, 1, true);
  baseBeamGeo.translate(0, 0.38, 0);
  const basePos = baseBeamGeo.getAttribute('position') as THREE.BufferAttribute;
  const baseUv = baseBeamGeo.getAttribute('uv') as THREE.BufferAttribute;
  const baseIdx = baseBeamGeo.getIndex();
  const vPerBeam = basePos.count;
  const iPerBeam = baseIdx !== null ? baseIdx.count : 0;
  const mergedPos = new Float32Array(vPerBeam * 8 * 3);
  const mergedUv = new Float32Array(vPerBeam * 8 * 2);
  const mergedIndices = new Uint16Array(iPerBeam * 8);
  const targetCenter = new THREE.Vector3(0, 1.03, 0);
  const upVec = new THREE.Vector3(0, 1, 0);
  const beamMat4 = new THREE.Matrix4();
  const beamQuat = new THREE.Quaternion();
  const beamScale = new THREE.Vector3(1, 1, 1);
  const vTmp = new THREE.Vector3();
  for (let i = 0; i < 8; i += 1) {
    const ang = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const origin = new THREE.Vector3(Math.cos(ang) * 0.916, 0.851, Math.sin(ang) * 0.916);
    const dir = targetCenter.clone().sub(origin).normalize();
    beamQuat.setFromUnitVectors(upVec, dir);
    beamMat4.compose(origin, beamQuat, beamScale);
    const vOff = i * vPerBeam;
    for (let v = 0; v < vPerBeam; v += 1) {
      vTmp.fromBufferAttribute(basePos, v).applyMatrix4(beamMat4);
      mergedPos[(vOff + v) * 3] = vTmp.x;
      mergedPos[(vOff + v) * 3 + 1] = vTmp.y;
      mergedPos[(vOff + v) * 3 + 2] = vTmp.z;
      mergedUv[(vOff + v) * 2] = baseUv.getX(v);
      mergedUv[(vOff + v) * 2 + 1] = baseUv.getY(v);
    }
    if (baseIdx !== null) {
      const iOff = i * iPerBeam;
      for (let k = 0; k < iPerBeam; k += 1) {
        mergedIndices[iOff + k] = vOff + baseIdx.getX(k);
      }
    }
  }
  baseBeamGeo.dispose();
  const microBeamGeo = new THREE.BufferGeometry();
  microBeamGeo.setAttribute('position', new THREE.BufferAttribute(mergedPos, 3));
  microBeamGeo.setAttribute('uv', new THREE.BufferAttribute(mergedUv, 2));
  if (iPerBeam > 0) {
    microBeamGeo.setIndex(new THREE.BufferAttribute(mergedIndices, 1));
  }
  const microBeamMat = createMicroEmitterBeamMaterial();
  staticDisposables.push(microBeamGeo, microBeamMat);
  const mergedBeamsMesh = new THREE.Mesh(microBeamGeo, microBeamMat);
  mergedBeamsMesh.renderOrder = HOLO_RENDER_ORDER.BEAM;
  group.add(mergedBeamsMesh);

  const motes = createRisingMotesSystem(software);
  staticDisposables.push(motes.points, motes.geometry, motes.material);
  group.add(motes.points);

  const orbitRingGeo = new THREE.TorusGeometry(0.955, 0.0032, 6, software ? 64 : 112);
  const orbitRingMat = createOrbitalTelemetryRingMaterial();
  const orbitRing = new THREE.Mesh(orbitRingGeo, orbitRingMat);
  orbitRing.position.y = 1.045;
  orbitRing.rotation.set(Math.PI * 0.475, 0.14, 0);
  orbitRing.renderOrder = HOLO_RENDER_ORDER.PROPS;
  staticDisposables.push(orbitRingGeo, orbitRingMat);
  group.add(orbitRing);

  const terrainMat = createTerrainHoloShaderMaterial();
  const waterMat = createHoloWaterShaderMaterial();

  const addBasic = (color: string, opacity: number) =>
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

  const oreCrystalMat = createHoloCrystalMaterial(HOLO_AMBER, 0.92);
  const forestSpireMat = createHoloCrystalMaterial('#26d09c', 0.78);
  const hqMat = createHoloPropShaderMaterial(HOLO_MINT, HOLO_CYAN, 0.94);
  const hqShieldMat = createHoloPropShaderMaterial(HOLO_MINT, HOLO_CYAN, 0.24, true, true);
  const enemyMat = createHoloPropShaderMaterial(HOLO_DANGER, HOLO_AMBER, 0.95);
  const outpostMat = createHoloPropShaderMaterial('#6ad6f5', HOLO_CYAN, 0.9);
  const ruinMat = createHoloPropShaderMaterial(HOLO_GOLD, HOLO_AMBER, 0.92);
  const dropPodMat = createHoloPropShaderMaterial(HOLO_AMBER, HOLO_GOLD, 0.95);
  const craftAllyMat = createHoloPropShaderMaterial(HOLO_CYAN, HOLO_MINT, 0.95);
  const craftEnemyMat = createHoloPropShaderMaterial(HOLO_DANGER, HOLO_AMBER, 0.95);
  const thrusterMat = addBasic(HOLO_AMBER, 0);
  const bracketMat = addBasic(HOLO_CYAN, 0.68);
  const markerRingMat = addBasic(HOLO_MINT, 0.78);
  const enemyRingMat = addBasic(HOLO_DANGER, 0.82);
  const ruinRingMat = addBasic(HOLO_GOLD, 0.78);
  const threatArcMat = createFlowingArcMaterial(HOLO_DANGER, 0.85, 5.5);
  const dropArcMat = createFlowingArcMaterial(HOLO_AMBER, 0.55, 3.2);
  const scannerMat = createScannerSheetMaterial();
  const shockwaveMat = createShockwaveRingMaterial(HOLO_CYAN);

  const revealMaterials = [
    terrainMat,
    waterMat,
    oreCrystalMat,
    forestSpireMat,
    hqMat,
    hqShieldMat,
    enemyMat,
    outpostMat,
    ruinMat,
    dropPodMat,
    craftAllyMat,
    craftEnemyMat,
  ] as const;

  staticDisposables.push(
    ...revealMaterials,
    thrusterMat,
    bracketMat,
    markerRingMat,
    enemyRingMat,
    ruinRingMat,
    threatArcMat,
    dropArcMat,
    scannerMat,
    shockwaveMat,
  );

  const sectorGroup = new THREE.Group();
  sectorGroup.name = 'WarTableSectorDiorama';
  group.add(sectorGroup);

  // Split terrain/water/frame (rebuilt only on setTerrainData) from dynamic
  // props/landmarks (swapped cleanly when holo-props.glb finishes streaming) so
  // cold boot never builds the 2x subdivided terrain twice.
  const terrainLayerGroup = new THREE.Group();
  terrainLayerGroup.name = 'WarTableTerrainLayer';
  const propsLayerGroup = new THREE.Group();
  propsLayerGroup.name = 'WarTablePropsLayer';
  sectorGroup.add(terrainLayerGroup, propsLayerGroup);

  interface CachedTerrainLayer {
    readonly layout: HoloDioramaLayout;
    readonly oreInstances: readonly HoloPropInstance[];
    readonly forestInstances: readonly HoloPropInstance[];
    readonly markers: readonly HubTacticalMarker[];
    readonly hqLocal: readonly [number, number, number];
  }

  let currentTerrainData: HubTerrainData | null = null;
  let cachedTerrain: CachedTerrainLayer | null = null;
  let propsLib: HoloPropsLibrary | null = null;
  let lastCellToLocal: ((gx: number, gy: number) => readonly [number, number, number]) | null =
    null;
  let currentPois: readonly WarTablePoiIntel[] = [];
  let lastLayerMode: WarTableLayer | null = null;
  let lastFocusedPoiId: string | null | undefined = undefined;
  let poiAnchorMap = new Map<string, PoiAnchorEntry>();
  const poiGroup = new THREE.Group();
  sectorGroup.add(poiGroup);
  const poiStemGeo = new THREE.CylinderGeometry(0.0018, 0.0018, 1, 6);
  const poiHitGeo = new THREE.CylinderGeometry(0.085, 0.085, 0.16, 10);
  const poiHitMat = new THREE.MeshBasicMaterial({
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  const focusRingGeo = new THREE.RingGeometry(0.095, 0.116, 36);
  const focusRingMat = new THREE.MeshBasicMaterial({
    color: HOLO_CYAN,
    transparent: true,
    opacity: 0.9,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const focusRingMesh = new THREE.Mesh(focusRingGeo, focusRingMat);
  focusRingMesh.rotation.x = -Math.PI / 2;
  focusRingMesh.visible = false;
  focusRingMesh.renderOrder = HOLO_RENDER_ORDER.OVERLAY;
  sectorGroup.add(focusRingMesh);
  staticDisposables.push(poiStemGeo, poiHitGeo, poiHitMat, focusRingGeo, focusRingMat);

  let poiDisposables: { dispose(): void }[] = [];
  let terrainDisposables: { dispose(): void }[] = [];
  let propsDisposables: { dispose(): void }[] = [];
  let spinNodes: readonly SpinNode[] = [];
  let allyActors: readonly MovingArcActor[] = [];
  let enemyActors: readonly MovingArcActor[] = [];
  let allyCraftInst: THREE.InstancedMesh | null = null;
  let enemyCraftInst: THREE.InstancedMesh | null = null;
  let hqRingMesh: THREE.Mesh | null = null;
  let hqInnerRingMesh: THREE.Mesh | null = null;
  let dropPodGroup: THREE.Group | null = null;
  let dropThrusterMesh: THREE.Mesh | null = null;
  let shockwaveMesh: THREE.Mesh | null = null;
  let scannerSheetMesh: THREE.Mesh | null = null;
  let scannerAmplitude = 0.45;
  let activeDropCurve: THREE.CatmullRomCurve3 | null = null;
  let revealProgress = 1;
  let lastUpdateSec: number | null = null;

  const rebuildPoiAnchors = (): void => {
    poiAnchorMap = rebuildPoiAnchorsMesh(
      poiGroup,
      currentPois,
      lastCellToLocal,
      poiStemGeo,
      poiHitGeo,
      poiHitMat,
      poiDisposables,
      { mint: HOLO_MINT, danger: HOLO_DANGER, gold: HOLO_GOLD, cyan: HOLO_CYAN },
    );
  };

  const clearPropsLayer = (): void => {
    propsLayerGroup.clear();
    for (const d of propsDisposables) d.dispose();
    propsDisposables = [];
    spinNodes = [];
    allyActors = [];
    enemyActors = [];
    allyCraftInst = null;
    enemyCraftInst = null;
    hqRingMesh = null;
    hqInnerRingMesh = null;
    dropPodGroup = null;
    dropThrusterMesh = null;
    shockwaveMesh = null;
    activeDropCurve = null;
  };

  const clearTerrainLayer = (): void => {
    terrainLayerGroup.clear();
    for (const d of terrainDisposables) d.dispose();
    terrainDisposables = [];
    scannerSheetMesh = null;
    cachedTerrain = null;
  };

  const rebuildPropsLayer = (): void => {
    clearPropsLayer();
    if (cachedTerrain === null) {
      return;
    }
    const { layout, oreInstances, forestInstances, markers, hqLocal } = cachedTerrain;

    if (propsLib !== null && oreInstances.length > 0) {
      propsLayerGroup.add(
        buildInstancedClusterMesh(
          propsLib.oreCluster,
          oreCrystalMat,
          oreInstances,
          propsDisposables,
        ),
      );
    } else if (propsLib === null) {
      const oreSpireGeo = buildFallbackSpireGeometry(oreInstances, 'ore');
      if (oreSpireGeo !== null) {
        propsDisposables.push(oreSpireGeo);
        const oreMesh = new THREE.Mesh(oreSpireGeo, oreCrystalMat);
        oreMesh.renderOrder = HOLO_RENDER_ORDER.PROPS;
        propsLayerGroup.add(oreMesh);
      }
    }

    if (propsLib !== null && forestInstances.length > 0) {
      propsLayerGroup.add(
        buildInstancedClusterMesh(
          propsLib.forestGrove,
          forestSpireMat,
          forestInstances,
          propsDisposables,
        ),
      );
    } else if (propsLib === null) {
      const forestSpireGeo = buildFallbackSpireGeometry(forestInstances, 'forest');
      if (forestSpireGeo !== null) {
        propsDisposables.push(forestSpireGeo);
        const forestMesh = new THREE.Mesh(forestSpireGeo, forestSpireMat);
        forestMesh.renderOrder = HOLO_RENDER_ORDER.PROPS;
        propsLayerGroup.add(forestMesh);
      }
    }

    const built = buildSectorLandmarks(
      propsLayerGroup,
      markers,
      layout.cellToLocal,
      hqLocal,
      propsLib,
      {
        hqMat,
        hqShieldMat,
        enemyMat,
        outpostMat,
        ruinMat,
        dropPodMat,
        thrusterMat,
        bracketMat,
        markerRingMat,
        enemyRingMat,
        ruinRingMat,
        threatArcMat,
        dropArcMat,
        shockwaveMat,
        craftAllyMat,
        craftEnemyMat,
      },
      propsDisposables,
    );
    spinNodes = built.spinNodes;
    allyActors = built.allyActors;
    enemyActors = built.enemyActors;
    allyCraftInst = built.allyCraftInst;
    enemyCraftInst = built.enemyCraftInst;
    hqRingMesh = built.hqRingMesh;
    hqInnerRingMesh = built.hqInnerRingMesh;
    dropPodGroup = built.dropPodGroup;
    dropThrusterMesh = built.dropThrusterMesh;
    shockwaveMesh = built.shockwaveMesh;
    activeDropCurve = built.dropCurve;
  };

  const rebuildTerrainLayer = (animateSweep: boolean): void => {
    clearTerrainLayer();
    revealProgress = animateSweep ? 0 : 1;
    // Never build fallback spire geometries eagerly here; rebuildPropsLayer()
    // constructs them lazily ONLY when propsLib === null.
    const diorama = buildHoloDioramaGeometries(currentTerrainData, software, {
      includeFallbackSpires: false,
    });
    const { layout } = diorama;
    lastCellToLocal = layout.cellToLocal;
    sectorGroup.position.y = layout.baseY;

    setUniformTexture(terrainMat, 'uSurfaceTex', diorama.surfaceTex);
    setUniformTexture(waterMat, 'uSurfaceTex', diorama.surfaceTex);
    terrainDisposables.push(diorama.terrainGeo, diorama.surfaceTex);

    const terrainMesh = new THREE.Mesh(diorama.terrainGeo, terrainMat);
    terrainMesh.renderOrder = HOLO_RENDER_ORDER.TERRAIN;
    terrainLayerGroup.add(terrainMesh);

    if (diorama.waterGeo !== null) {
      terrainDisposables.push(diorama.waterGeo);
      const waterMesh = new THREE.Mesh(diorama.waterGeo, waterMat);
      waterMesh.renderOrder = HOLO_RENDER_ORDER.WATER;
      terrainLayerGroup.add(waterMesh);
    }

    terrainLayerGroup.add(
      buildCornerBracketFrame(
        layout.worldW,
        layout.worldD,
        layout.datumY,
        bracketMat,
        terrainDisposables,
      ),
    );

    scannerAmplitude = layout.worldD * 0.46;
    const scannerGeo = new THREE.PlaneGeometry(layout.worldW * 0.98, 0.2);
    scannerGeo.translate(0, 0.04, 0);
    terrainDisposables.push(scannerGeo);
    const scannerMesh = new THREE.Mesh(scannerGeo, scannerMat);
    scannerMesh.renderOrder = HOLO_RENDER_ORDER.SCANNER;
    terrainLayerGroup.add(scannerMesh);
    scannerSheetMesh = scannerMesh;

    const markers = resolveSectorMarkers(
      currentTerrainData?.markers,
      currentTerrainData?.width ?? 48,
      currentTerrainData?.height ?? 32,
    );
    const hqMarker = markers.find((m) => m.kind === 'hq');
    const hqLocal: readonly [number, number, number] =
      hqMarker !== undefined ? layout.cellToLocal(hqMarker.x, hqMarker.y) : [-0.5, 0.07, 0.3];

    setUniformVec2(terrainMat, 'uHqLocal', hqLocal[0], hqLocal[2]);

    cachedTerrain = {
      layout,
      oreInstances: diorama.oreInstances,
      forestInstances: diorama.forestInstances,
      markers,
      hqLocal,
    };
    lastFocusedPoiId = undefined;
  };

  const setTerrainData = (terrainData: HubTerrainData | null): void => {
    currentTerrainData = terrainData;
    rebuildTerrainLayer(true);
    rebuildPropsLayer();
    rebuildPoiAnchors();
  };

  const setPropsLibrary = (lib: HoloPropsLibrary | null): void => {
    if (propsLib === lib) return;
    propsLib = lib;
    if (lib === null) {
      // Detach meshes referencing propsLib geometries without synchronously
      // rebuilding a throwaway fallback diorama during unmount cleanup.
      clearPropsLayer();
      return;
    }
    if (cachedTerrain !== null) {
      rebuildPropsLayer();
    }
  };

  const setTacticalVisible = (visible: boolean): void => {
    if (sectorGroup.visible !== visible) sectorGroup.visible = visible;
  };
  const setLayerMode = (layer: WarTableLayer): void => {
    if (layer === lastLayerMode) return;
    lastLayerMode = layer;
    setUniformFloat(
      terrainMat,
      'uLayerMode',
      layer === 'elevation' ? 1 : layer === 'threat' ? 2 : layer === 'resources' ? 3 : 0,
    );
    threatArcMat.opacity = layer === 'threat' ? 1.0 : 0.85;
  };
  const syncTacticalPois = (pois: readonly WarTablePoiIntel[]): void => {
    if (pois === currentPois) return;
    let same = pois.length === currentPois.length;
    for (let i = 0; same && i < pois.length; i += 1) {
      same =
        pois[i]?.id === currentPois[i]?.id &&
        pois[i]?.x === currentPois[i]?.x &&
        pois[i]?.y === currentPois[i]?.y;
    }
    currentPois = pois;
    if (same) return;
    lastFocusedPoiId = undefined;
    rebuildPoiAnchors();
  };

  const setFocusedPoi = (poiId: string | null): void => {
    if (poiId === lastFocusedPoiId) return;
    lastFocusedPoiId = poiId;
    for (const [id, entry] of poiAnchorMap.entries()) {
      entry.stemMat.opacity = id === poiId ? 0.92 : 0.42;
    }
    const target = poiId !== null ? poiAnchorMap.get(poiId) : undefined;
    if (target === undefined) {
      setUniformFloat(terrainMat, 'uFocusStrength', 0);
      focusRingMesh.visible = false;
      return;
    }
    setUniformVec2(terrainMat, 'uFocusLocal', target.localX, target.localZ);
    setUniformFloat(terrainMat, 'uFocusStrength', 1);
    focusRingMesh.position.set(target.localX, target.anchorLocalY - 0.12, target.localZ);
    focusRingMesh.visible = true;
  };

  const dropPosScratch = new THREE.Vector3();
  const dropTanScratch = new THREE.Vector3();
  const downVec = new THREE.Vector3(0, -1, 0);
  const craftDummy = new THREE.Object3D();
  const craftPosScratch = new THREE.Vector3();
  const craftTanScratch = new THREE.Vector3();
  const craftNextTanScratch = new THREE.Vector3();

  const updateActorsInstanced = (
    inst: THREE.InstancedMesh | null,
    actors: readonly MovingArcActor[],
    timeSec: number,
  ): void => {
    if (inst === null) return;
    for (let i = 0; i < actors.length; i += 1) {
      const a = actors[i];
      if (a === undefined) continue;
      const u = (timeSec * a.speed + a.offset) % 1;
      a.curve.getPointAt(u, craftPosScratch);
      a.curve.getTangentAt(u, craftTanScratch).normalize();
      a.curve.getTangentAt((u + 0.02) % 1, craftNextTanScratch);
      craftDummy.position.copy(craftPosScratch);
      // Orient +Z nose along flight tangent with world +Y up (avoids 180-deg roll
      // inversion from setFromUnitVectors when heading due north along -Z).
      craftDummy.up.set(0, 1, 0);
      craftDummy.lookAt(
        craftPosScratch.x + craftTanScratch.x,
        craftPosScratch.y + craftTanScratch.y,
        craftPosScratch.z + craftTanScratch.z,
      );
      const bank =
        (craftTanScratch.x * craftNextTanScratch.z - craftTanScratch.z * craftNextTanScratch.x) *
        4.5;
      craftDummy.rotateZ(Math.max(-0.45, Math.min(0.45, bank)));
      craftDummy.scale.setScalar(a.scale);
      craftDummy.updateMatrix();
      inst.setMatrixAt(i, craftDummy.matrix);
    }
    commitInstancedMesh(inst, actors.length, { color: false });
  };

  return {
    group,
    setTerrainData,
    setPropsLibrary,
    setTacticalVisible,
    setLayerMode,
    syncTacticalPois,
    setFocusedPoi,
    getRaycastTargets: () => Array.from(poiAnchorMap.values()).map((e) => e.hitMesh),
    getPoiLocalCoords: (poiId) => {
      const entry = poiAnchorMap.get(poiId);
      return entry !== undefined ? [entry.localX, entry.localZ] : null;
    },
    getPoiAnchorWorldPos: (poiId, out) => {
      const entry = poiAnchorMap.get(poiId);
      if (entry === undefined) return false;
      out.set(entry.localX, sectorGroup.position.y + entry.anchorLocalY, entry.localZ);
      sectorGroup.parent?.localToWorld(out);
      return true;
    },
    update: (timeSec: number) => {
      const dt =
        lastUpdateSec === null ? 0.016 : Math.min(0.05, Math.max(0, timeSec - lastUpdateSec));
      lastUpdateSec = timeSec;

      setUniformFloat(glassMat, 'uTime', timeSec);
      setUniformFloat(coneMat, 'uTime', timeSec);
      setUniformFloat(microBeamMat, 'uTime', timeSec);
      setUniformFloat(motes.material, 'uTime', timeSec);
      setUniformFloat(orbitRingMat, 'uTime', timeSec);
      orbitRing.rotation.z = timeSec * 0.14;
      if (!sectorGroup.visible) return;
      if (revealProgress < 1) revealProgress = Math.min(1, revealProgress + dt / 1.05);
      const easedReveal = revealProgress * revealProgress * (3 - 2 * revealProgress);
      const revealPulse = Math.sin(easedReveal * Math.PI) * (1 - easedReveal);

      setUniformFloat(coneMat, 'uPulse', revealPulse);
      setUniformFloat(threatArcMat, 'uTime', timeSec);
      setUniformFloat(dropArcMat, 'uTime', timeSec);
      setUniformFloat(scannerMat, 'uTime', timeSec);
      for (const m of revealMaterials) {
        setUniformFloat(m, 'uTime', timeSec);
        setUniformFloat(m, 'uReveal', easedReveal);
      }

      if (hqRingMesh !== null) {
        const pulse = 1.0 + 0.06 * Math.sin(timeSec * 2.5);
        hqRingMesh.scale.set(pulse, pulse, 1);
      }
      if (hqInnerRingMesh !== null) hqInnerRingMesh.rotation.z = -timeSec * 0.7;
      if (scannerSheetMesh !== null) {
        scannerSheetMesh.position.z = Math.sin(timeSec * 0.55) * scannerAmplitude;
      }

      if (dropPodGroup !== null && activeDropCurve !== null) {
        const phase = (timeSec * 0.24) % 1;
        const descentRatio = Math.min(1, phase / 0.78);
        const u = 1 - Math.pow(1 - descentRatio, 1.45);
        activeDropCurve.getPointAt(u, dropPosScratch);
        activeDropCurve.getTangentAt(u, dropTanScratch);
        dropPodGroup.position.copy(dropPosScratch);
        dropPodGroup.quaternion.setFromUnitVectors(downVec, dropTanScratch.normalize());
        dropPodGroup.scale.setScalar(phase > 0.88 ? Math.max(0, 1 - (phase - 0.88) / 0.12) : 1);
        if (dropThrusterMesh !== null) {
          const braking =
            phase > 0.44 && phase < 0.79 ? Math.sin(((phase - 0.44) / 0.35) * Math.PI) : 0;
          thrusterMat.opacity = braking * 0.85;
          dropThrusterMesh.scale.set(1, 0.7 + braking * 0.9, 1);
        }
        if (shockwaveMesh !== null) {
          setUniformFloat(shockwaveMat, 'uProgress', phase >= 0.76 ? (phase - 0.76) / 0.24 : 0);
        }
      }

      for (const node of spinNodes) {
        node.obj.rotation.y = timeSec * node.spinY + node.phase;
        if (node.spinX !== 0) node.obj.rotation.x = timeSec * node.spinX;
        if (node.bobAmp > 0) {
          node.obj.position.y = node.baseY + Math.sin(timeSec * 2.4 + node.phase) * node.bobAmp;
        }
      }

      updateActorsInstanced(allyCraftInst, allyActors, timeSec);
      updateActorsInstanced(enemyCraftInst, enemyActors, timeSec);
    },
    dispose: () => {
      clearPropsLayer();
      clearTerrainLayer();
      for (const d of poiDisposables) d.dispose();
      poiDisposables = [];
      for (const d of staticDisposables) d.dispose();
    },
  };
}
