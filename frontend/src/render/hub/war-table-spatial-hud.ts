// Z2 Floating Volumetric Curved Spatial Holo-Screens behind the War Table:
// twin curved CylinderGeometry displays + base telemetry emitter ring that glide
// behind the 360-degree camera azimuth and render crisp CanvasTexture intel
// (enemy unit breakdown, air/armor alerts, terrain metrics, KPIs, drop stock).
import * as THREE from 'three';
import {
  abs,
  clamp,
  dot,
  float,
  max,
  min,
  normalize,
  normalViewGeometry,
  positionViewDirection,
  pow,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
} from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type {
  WarTableIntel,
  WarTableMode,
  WarTableProjectBrief,
  WarTableSectorBrief,
} from '../../client/war-table-store';
import type { ContentId } from '../../core/index';
import { shortestAngleDelta } from './character-controller';
import { WAR_TABLE_CENTER } from './room-layout';
import { HOLO_CYAN, HOLO_RENDER_ORDER } from './war-table-hologram-shaders';
import {
  SPATIAL_HUD_CANVAS_H,
  SPATIAL_HUD_CANVAS_W,
  drawLogisticsRightPanel,
  drawThreatLeftPanel,
  type SpatialHudTranslateFn,
} from './war-table-spatial-hud-draw';

export type { SpatialHudTranslateFn } from './war-table-spatial-hud-draw';

interface CurvedHoloMaterialHandle {
  readonly material: MeshBasicNodeMaterial;
  setTime(timeSec: number): void;
  setOpacity(opacity: number): void;
}

const ARC_RADIUS = 1.26;
const ARC_HEIGHT = 0.78;
const ARC_SPAN = 0.96;
const PANEL_YAW_OFFSET = 0.52;
const PANEL_CENTER_Y_GALAXY = WAR_TABLE_CENTER[1] + 0.55;
const PANEL_CENTER_Y_TACTICAL = WAR_TABLE_CENTER[1] + 0.42;
const TACTICAL_SCALE_Y = 0.9;

function createCurvedHoloMat(tex: THREE.CanvasTexture): CurvedHoloMaterialHandle {
  const uTime = uniform(0);
  const uOpacity = uniform(0);
  const uCyan = uniform(new THREE.Color(HOLO_CYAN));

  // Inner concave wall reads left-to-right when U is mirrored.
  const vUv = uv();
  const suv = vec2(float(1.0).sub(vUv.x), vUv.y);
  const src = texture(tex, suv);
  const scan = float(0.96).add(float(0.04).mul(sin(suv.y.mul(160.0).sub(uTime.mul(3.0)))));
  const edgeX = float(1.0).sub(smoothstep(0.012, 0.036, min(suv.x, float(1.0).sub(suv.x))));
  const edgeY = float(1.0).sub(smoothstep(0.018, 0.045, min(suv.y, float(1.0).sub(suv.y))));
  const frame = max(edgeX.mul(0.45), edgeY.mul(0.65));
  const ndotv = clamp(
    abs(dot(normalize(normalViewGeometry), normalize(positionViewDirection))),
    0.0,
    1.0,
  );
  const fres = pow(float(1.0).sub(ndotv), 2.2);

  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
  });
  material.colorNode = src.rgb.mul(scan).add(uCyan.mul(frame.mul(0.32).add(fres.mul(0.14))));
  material.opacityNode = clamp(src.a.add(frame.mul(0.22)).mul(uOpacity), 0.0, 0.97);

  return {
    material,
    setTime: (timeSec: number) => {
      uTime.value = timeSec;
    },
    setOpacity: (opacity: number) => {
      uOpacity.value = opacity;
    },
  };
}

function makePanelTexture(): {
  readonly canvas: HTMLCanvasElement | null;
  readonly ctx: CanvasRenderingContext2D | null;
  readonly tex: THREE.CanvasTexture;
} {
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(
      new Uint8Array([0, 0, 0, 0]),
      1,
      1,
      THREE.RGBAFormat,
    ) as unknown as THREE.CanvasTexture;
    return { canvas: null, ctx: null, tex };
  }
  const canvas = document.createElement('canvas');
  canvas.width = SPATIAL_HUD_CANVAS_W;
  canvas.height = SPATIAL_HUD_CANVAS_H;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return { canvas, ctx, tex };
}

export function buildSpatialHudSignature(
  mode: WarTableMode,
  intel: WarTableIntel | null,
  activeProject: WarTableProjectBrief | null,
  selectedSector: WarTableSectorBrief | null,
  selectedPlanetId: ContentId | null,
  language: string,
): string {
  const effectivePlanet =
    intel?.planets.find((p) => p.scenarioId === selectedPlanetId) ?? intel?.planets[0] ?? null;
  const stockSig =
    intel?.tactical?.allyStock.map((s) => `${s.cargoLocal}:${s.amount}`).join(',') ?? '';
  const kpiSig =
    activeProject?.kpis
      .map(
        (k) => `${k.id}:${k.threshold}:${k.rewardCredits}:${k.rewardResearch}:${k.rewardPractice}`,
      )
      .join(',') ?? '';
  return [
    language,
    mode,
    selectedPlanetId ?? '',
    effectivePlanet?.scenarioId ?? '',
    effectivePlanet?.status ?? '',
    intel?.tactical?.scenarioId ?? '',
    stockSig,
    activeProject?.projectId ?? '',
    activeProject?.conqueredCount ?? 0,
    kpiSig,
    selectedSector?.borderBonuses.length ?? 0,
  ].join('|');
}

export interface WarTableSpatialHudSystem {
  readonly group: THREE.Group;
  syncData(
    mode: WarTableMode,
    intel: WarTableIntel | null,
    activeProject: WarTableProjectBrief | null,
    selectedSector: WarTableSectorBrief | null,
    selectedPlanetId: ContentId | null,
    t: SpatialHudTranslateFn,
    language?: string,
  ): void;
  update(
    timeSec: number,
    dt: number,
    camAzimuth: number,
    visible: boolean,
    mode: WarTableMode,
  ): void;
  dispose(): void;
}

export function createWarTableSpatialHudSystem(): WarTableSpatialHudSystem {
  const group = new THREE.Group();
  group.name = 'WarTableSpatialHoloHud';

  const leftCanvas = makePanelTexture();
  const rightCanvas = makePanelTexture();

  const arcGeo = new THREE.CylinderGeometry(
    ARC_RADIUS,
    ARC_RADIUS,
    ARC_HEIGHT,
    36,
    1,
    true,
    -ARC_SPAN * 0.5,
    ARC_SPAN,
  );
  const leftHolo = createCurvedHoloMat(leftCanvas.tex);
  const rightHolo = createCurvedHoloMat(rightCanvas.tex);
  const leftMesh = new THREE.Mesh(arcGeo, leftHolo.material);
  const rightMesh = new THREE.Mesh(arcGeo, rightHolo.material);
  leftMesh.position.set(WAR_TABLE_CENTER[0], PANEL_CENTER_Y_GALAXY, WAR_TABLE_CENTER[2]);
  rightMesh.position.set(WAR_TABLE_CENTER[0], PANEL_CENTER_Y_GALAXY, WAR_TABLE_CENTER[2]);
  leftMesh.renderOrder = HOLO_RENDER_ORDER.HUD_PANEL;
  rightMesh.renderOrder = HOLO_RENDER_ORDER.HUD_PANEL;

  // Lower emitter halo rim beneath the twin curved displays
  const haloGeo = new THREE.RingGeometry(1.24, 1.256, 72);
  const haloMat = new THREE.MeshBasicMaterial({
    color: HOLO_CYAN,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.rotation.x = -Math.PI / 2;
  haloMesh.position.set(
    WAR_TABLE_CENTER[0],
    PANEL_CENTER_Y_GALAXY - ARC_HEIGHT * 0.5 - 0.025,
    WAR_TABLE_CENTER[2],
  );
  haloMesh.renderOrder = HOLO_RENDER_ORDER.HUD_HALO;

  group.add(leftMesh, rightMesh, haloMesh);

  let followAzimuth = -0.78;
  let fadeOpacity = 0;
  let currentPanelY = PANEL_CENTER_Y_GALAXY;
  let currentScaleY = 1;
  let lastSig = '';

  return {
    group,
    syncData: (mode, intel, activeProject, selectedSector, selectedPlanetId, t, language = '') => {
      const sig = buildSpatialHudSignature(
        mode,
        intel,
        activeProject,
        selectedSector,
        selectedPlanetId,
        language,
      );
      if (sig === lastSig) return;
      lastSig = sig;
      if (leftCanvas.ctx !== null) {
        drawThreatLeftPanel(leftCanvas.ctx, mode, intel, selectedPlanetId, t);
        leftCanvas.tex.needsUpdate = true;
      }
      if (rightCanvas.ctx !== null) {
        drawLogisticsRightPanel(rightCanvas.ctx, mode, intel, activeProject, selectedSector, t);
        rightCanvas.tex.needsUpdate = true;
      }
    },
    update: (timeSec, dt, camAzimuth, visible, mode) => {
      const targetOpacity = visible ? 0.97 : 0;
      fadeOpacity += (targetOpacity - fadeOpacity) * (1 - Math.exp(-dt * 9.5));
      group.visible = fadeOpacity > 0.015;
      if (!group.visible) return;

      followAzimuth += shortestAngleDelta(followAzimuth, camAzimuth) * (1 - Math.exp(-dt * 7.2));
      const targetY = mode === 'tactical' ? PANEL_CENTER_Y_TACTICAL : PANEL_CENTER_Y_GALAXY;
      const targetScaleY = mode === 'tactical' ? TACTICAL_SCALE_Y : 1;
      const blendY = 1 - Math.exp(-dt * 8.5);
      currentPanelY += (targetY - currentPanelY) * blendY;
      currentScaleY += (targetScaleY - currentScaleY) * blendY;
      const floatBob = Math.sin(timeSec * 1.4) * 0.006;
      // Camera sits at +followAzimuth; curved backdrops sit directly across at +PI ± PANEL_YAW_OFFSET
      leftMesh.rotation.y = followAzimuth + Math.PI + PANEL_YAW_OFFSET;
      rightMesh.rotation.y = followAzimuth + Math.PI - PANEL_YAW_OFFSET;
      leftMesh.position.y = currentPanelY + floatBob;
      rightMesh.position.y = currentPanelY - floatBob * 0.7;
      leftMesh.scale.y = currentScaleY;
      rightMesh.scale.y = currentScaleY;
      haloMesh.position.y = currentPanelY - ARC_HEIGHT * currentScaleY * 0.5 - 0.025;

      leftHolo.setTime(timeSec);
      leftHolo.setOpacity(fadeOpacity);
      rightHolo.setTime(timeSec);
      rightHolo.setOpacity(fadeOpacity);
      haloMesh.rotation.z = -timeSec * 0.12;
      haloMat.opacity = fadeOpacity * 0.16;
    },
    dispose: () => {
      arcGeo.dispose();
      leftHolo.material.dispose();
      rightHolo.material.dispose();
      leftCanvas.tex.dispose();
      rightCanvas.tex.dispose();
      haloGeo.dispose();
      haloMat.dispose();
    },
  };
}
