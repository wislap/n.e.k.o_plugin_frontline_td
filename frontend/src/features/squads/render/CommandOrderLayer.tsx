// Tactical command trajectory, holographic squad footprint, forward directional
// feather cone, micro-echelon density pips, and offset badge scene layer (ADR 0073).
// Mounted in command mode only; dirty-gated so steady frames advance only shader uTime.
import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { useBoxStore } from '../../../client/box-store';
import { renderNowMs } from '../../../client/capture-mode';
import { cursorState } from '../../../client/cursor';
import { useInspectorStore } from '../../../client/inspector-store';
import { useInteractionStore } from '../../../client/interaction-store';
import { ChannelPositionInterpolator, interpAlpha } from '../../../client/interpolate';
import { useRuntimeStore } from '../../../client/runtime-store';
import { useSelectionStore } from '../../../client/selection-store';
import { terrainY } from '../../../client/world';
import { InstanceWriter } from '../../../render/instance-writer';
import { OVERLAY_Y } from '../../../render/overlay-elevation';
import type { SceneLayerProps } from '../../../render/scene';
import { useGpuResource } from '../../../render/use-gpu-resource';
import { usePausePlanStore } from '../../construction/ui/index';
import { DenseUnitsChannel } from '../../units/protocol';
import { usePauseCommandStore } from '../ui/index';
import {
  collectCommandOverlay,
  createCommandRouteCache,
  type CommandHoloFillMesh,
  type CommandRibbonPolyline,
  type CommandWorldLabel,
} from './command-order-geometry';
import { selectionKey } from './command-order-route';
import {
  createCommandHoloFillMaterial,
  createCommandPipMaterial,
  createCommandRibbonMaterial,
} from './command-route-shader';

const INITIAL_PIP_CAP = 64;
const LOCK_DURATION_MS = 360;
const LABEL_W = 128;
const LABEL_H = 44;

interface LabelEntry {
  sprite: THREE.Sprite;
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  sig: string;
}

function makeLabel(): LabelEntry {
  const canvas = document.createElement('canvas');
  canvas.width = LABEL_W;
  canvas.height = LABEL_H;
  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(material);
  sprite.frustumCulled = false;
  sprite.scale.set(1.55, (1.55 * LABEL_H) / LABEL_W, 1);
  return { sprite, canvas, texture, sig: '' };
}

function drawLabel(
  entry: LabelEntry,
  text: string,
  color: string,
  tone: CommandWorldLabel['tone'],
): void {
  const c = entry.canvas.getContext('2d');
  if (c === null) {
    return;
  }
  c.clearRect(0, 0, LABEL_W, LABEL_H);
  c.font = tone === 'node' ? '600 22px monospace' : '600 20px system-ui, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';

  // Sleek dark-glass micro-pill with hairline border for crisp legibility over sunlit grass or grids.
  const metrics = c.measureText(text);
  const pillW = Math.min(LABEL_W - 8, Math.max(26, metrics.width + 14));
  const pillH = 26;
  const px = (LABEL_W - pillW) * 0.5;
  const py = (LABEL_H - pillH) * 0.5;
  c.fillStyle = 'rgba(7, 11, 16, 0.72)';
  c.beginPath();
  c.roundRect(px, py, pillW, pillH, 6);
  c.fill();
  c.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  c.lineWidth = 1;
  c.stroke();

  c.fillStyle = color;
  c.fillText(text, LABEL_W * 0.5, LABEL_H * 0.5 + 1);
  entry.texture.needsUpdate = true;
}

function buildRibbonMeshData(
  ribbons: readonly CommandRibbonPolyline[],
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  mapWidth: number,
  mapHeight: number,
  tempColor: THREE.Color,
): {
  pos: Float32Array;
  uv: Float32Array;
  col: Float32Array;
  style: Float32Array;
  idx: Uint32Array;
} {
  let vertTotal = 0;
  let idxTotal = 0;
  for (const r of ribbons) {
    if (r.points.length >= 2) {
      vertTotal += r.points.length * 2;
      idxTotal += (r.points.length - 1) * 6;
    }
  }
  const pos = new Float32Array(vertTotal * 3);
  const uv = new Float32Array(vertTotal * 2);
  const col = new Float32Array(vertTotal * 3);
  const style = new Float32Array(vertTotal * 3);
  const idx = new Uint32Array(idxTotal);

  let vCursor = 0;
  let iCursor = 0;
  for (const r of ribbons) {
    if (r.points.length < 2) {
      continue;
    }
    tempColor.set(r.color);
    const cr = tempColor.r;
    const cg = tempColor.g;
    const cb = tempColor.b;
    const baseVert = vCursor;

    for (let k = 0; k < r.points.length; k++) {
      const p = r.points[k];
      if (p === undefined) {
        continue;
      }
      const nx = -p.ty;
      const ny = p.tx;
      const lx = p.x - nx * r.halfWidth;
      const lz = p.y - ny * r.halfWidth;
      const rx = p.x + nx * r.halfWidth;
      const rz = p.y + ny * r.halfWidth;
      const ly = terrainY(heights, mapWidth, mapHeight, lx, lz, ramps) + OVERLAY_Y.commandRibbon;
      const ry = terrainY(heights, mapWidth, mapHeight, rx, rz, ramps) + OVERLAY_Y.commandRibbon;

      const v0 = vCursor;
      const v1 = vCursor + 1;
      pos[v0 * 3] = lx;
      pos[v0 * 3 + 1] = ly;
      pos[v0 * 3 + 2] = lz;
      pos[v1 * 3] = rx;
      pos[v1 * 3 + 1] = ry;
      pos[v1 * 3 + 2] = rz;

      uv[v0 * 2] = p.arc;
      uv[v0 * 2 + 1] = -1;
      uv[v1 * 2] = p.arc;
      uv[v1 * 2 + 1] = 1;

      col[v0 * 3] = cr;
      col[v0 * 3 + 1] = cg;
      col[v0 * 3 + 2] = cb;
      col[v1 * 3] = cr;
      col[v1 * 3 + 1] = cg;
      col[v1 * 3 + 2] = cb;

      style[v0 * 3] = r.opacity;
      style[v0 * 3 + 1] = r.flowSpeed;
      style[v0 * 3 + 2] = r.dashMode;
      style[v1 * 3] = r.opacity;
      style[v1 * 3 + 1] = r.flowSpeed;
      style[v1 * 3 + 2] = r.dashMode;

      if (k > 0) {
        const p0 = baseVert + (k - 1) * 2;
        const p1 = p0 + 1;
        idx[iCursor++] = p0;
        idx[iCursor++] = p1;
        idx[iCursor++] = v0;
        idx[iCursor++] = p1;
        idx[iCursor++] = v1;
        idx[iCursor++] = v0;
      }
      vCursor += 2;
    }
  }
  return { pos, uv, col, style, idx };
}

function buildHoloFillMeshData(
  fills: readonly CommandHoloFillMesh[],
  heights: ArrayLike<number>,
  ramps: ArrayLike<number>,
  mapWidth: number,
  mapHeight: number,
  tempColor: THREE.Color,
): {
  pos: Float32Array;
  local: Float32Array;
  edge: Float32Array;
  col: Float32Array;
  op: Float32Array;
  mode: Float32Array;
  idx: Uint32Array;
} {
  let vertTotal = 0;
  let idxTotal = 0;
  for (const f of fills) {
    vertTotal += f.verts.length;
    idxTotal += f.indices.length;
  }
  const pos = new Float32Array(vertTotal * 3);
  const local = new Float32Array(vertTotal * 2);
  const edge = new Float32Array(vertTotal);
  const col = new Float32Array(vertTotal * 3);
  const op = new Float32Array(vertTotal);
  const mode = new Float32Array(vertTotal);
  const idx = new Uint32Array(idxTotal);

  let vCursor = 0;
  let iCursor = 0;
  for (const f of fills) {
    tempColor.set(f.color);
    const cr = tempColor.r;
    const cg = tempColor.g;
    const cb = tempColor.b;
    const baseVert = vCursor;
    for (const v of f.verts) {
      const y = terrainY(heights, mapWidth, mapHeight, v.x, v.y, ramps) + OVERLAY_Y.commandSwath;
      pos[vCursor * 3] = v.x;
      pos[vCursor * 3 + 1] = y;
      pos[vCursor * 3 + 2] = v.y;
      local[vCursor * 2] = v.localX;
      local[vCursor * 2 + 1] = v.localY;
      edge[vCursor] = v.edge;
      col[vCursor * 3] = cr;
      col[vCursor * 3 + 1] = cg;
      col[vCursor * 3 + 2] = cb;
      op[vCursor] = f.opacity;
      mode[vCursor] = f.mode;
      vCursor += 1;
    }
    for (const ii of f.indices) {
      idx[iCursor++] = baseVert + ii;
    }
  }
  return { pos, local, edge, col, op, mode, idx };
}

export function CommandOrderLayer({ ctx }: SceneLayerProps) {
  const { client, db, heights } = ctx;
  const { width: mapWidth, height: mapHeight, ramps } = ctx.map.grid;
  const { i18n } = useTranslation();
  const [pipCap, setPipCap] = useState(INITIAL_PIP_CAP);

  const ribbonMat = useMemo(() => createCommandRibbonMaterial(), []);
  useGpuResource(ribbonMat);
  const holoMat = useMemo(() => createCommandHoloFillMaterial(), []);
  useGpuResource(holoMat);
  const pipMat = useMemo(() => createCommandPipMaterial(), []);
  useGpuResource(pipMat);

  const pipGeo = useMemo(() => {
    const geo = new THREE.PlaneGeometry(1, 1);
    const styleAttr = new THREE.InstancedBufferAttribute(new Float32Array(pipCap * 2), 2);
    styleAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aStyle', styleAttr);
    return geo;
  }, [pipCap]);
  useGpuResource(pipGeo);

  const ribbonMatRef = useRef(ribbonMat);
  const holoMatRef = useRef(holoMat);

  const groupRef = useRef<THREE.Group>(null);
  const holoMeshRef = useRef<THREE.Mesh>(null);
  const ribbonMeshRef = useRef<THREE.Mesh>(null);
  const pipsRef = useRef<THREE.InstancedMesh>(null);
  const holoGeoRef = useRef<THREE.BufferGeometry | null>(null);
  const ribbonGeoRef = useRef<THREE.BufferGeometry | null>(null);
  const labelsRef = useRef(new Map<string, LabelEntry>());
  const routeCacheRef = useRef(createCommandRouteCache());
  const writerRef = useRef(new InstanceWriter());
  const tempColorRef = useRef(new THREE.Color());
  const unitInterpRef = useRef(new ChannelPositionInterpolator(DenseUnitsChannel));
  const unitPosMapRef = useRef(new Map<number, { x: number; y: number }>());
  const seenLabelsRef = useRef(new Set<string>());
  const cacheKeyRef = useRef('');
  const orderSigRef = useRef('');
  const lockStartMsRef = useRef(-1000);
  const marchSecRef = useRef(0);
  const lastFrameMsRef = useRef(renderNowMs());

  useEffect(() => {
    const group = groupRef.current;
    const labelMap = labelsRef.current;
    return () => {
      holoGeoRef.current?.dispose();
      holoGeoRef.current = null;
      ribbonGeoRef.current?.dispose();
      ribbonGeoRef.current = null;
      for (const entry of labelMap.values()) {
        group?.remove(entry.sprite);
        entry.sprite.material.dispose();
        entry.texture.dispose();
      }
      labelMap.clear();
    };
  }, []);

  useFrame(() => {
    const group = groupRef.current;
    const holoMesh = holoMeshRef.current;
    const ribbonMesh = ribbonMeshRef.current;
    const pipsMesh = pipsRef.current;
    if (group === null || holoMesh === null || ribbonMesh === null || pipsMesh === null) {
      return;
    }

    const nowMs = renderNowMs();
    ribbonMatRef.current.uniforms.uTime.value = nowMs / 1000;
    holoMatRef.current.uniforms.uTime.value = nowMs / 1000;
    // Sim-time march clock for file-lane rank dots: frozen while paused, scaled by game speed.
    const simStats = useRuntimeStore.getState().stats;
    const speedMul = simStats === null ? 1 : simStats.paused ? 0 : Math.max(1, simStats.speedIndex);
    const frameDt = Math.max(0, Math.min(0.25, (nowMs - lastFrameMsRef.current) / 1000));
    lastFrameMsRef.current = nowMs;
    marchSecRef.current += frameDt * speedMul;
    ribbonMatRef.current.uniforms.uMarchTime.value = marchSecRef.current;

    const pair = client.snapshots();
    const latest = pair.latest;
    const interaction = useInteractionStore.getState();
    const mode = interaction.mode;
    if (latest === null || mode !== 'command') {
      holoMesh.visible = false;
      ribbonMesh.visible = false;
      pipsMesh.count = 0;
      pipsMesh.visible = false;
      for (const entry of labelsRef.current.values()) {
        entry.sprite.visible = false;
      }
      cacheKeyRef.current = '';
      return;
    }

    const selected = useSelectionStore.getState().selected;
    const hovered = useInspectorStore.getState().hovered;
    const isBoxing = useBoxStore.getState().box !== null;
    const cmdPlans = usePauseCommandStore.getState();
    const buildPlacements = usePausePlanStore.getState().placements;
    const shiftHeld = cursorState.shift();
    const g = cursorState.ground();
    const facingDrag = cursorState.facingDrag();
    const hoverBlocksPreview =
      hovered !== null &&
      (hovered.kind === 'own_unit' ||
        hovered.kind === 'own_structure' ||
        hovered.kind === 'paused_placement');
    const hoverPreviewAllowed =
      interaction.tool.kind === 'none' &&
      !isBoxing &&
      !hoverBlocksPreview &&
      selected.size > 0 &&
      g.valid;
    const cursorCellX = g.valid ? Math.floor(g.x) : -1;
    const cursorCellY = g.valid ? Math.floor(g.y) : -1;
    const hoveredId = hovered !== null && 'handle' in hovered ? hovered.handle : 0;

    const alpha = interpAlpha(nowMs, pair.receivedAt, pair.intervalMs);
    const dense = unitInterpRef.current.update(pair);
    const unitPosMap = unitPosMapRef.current;
    unitPosMap.clear();
    if (dense !== null) {
      for (let i = 0; i < dense.handles.length; i++) {
        if ((dense.faction[i] ?? -1) !== latest.observer) {
          continue;
        }
        const h = dense.handles[i] ?? 0;
        const p = unitInterpRef.current.interpolated(dense, i, alpha);
        unitPosMap.set(h, p);
      }
    }

    const lockElapsed = nowMs - lockStartMsRef.current;
    const lockStep =
      lockElapsed >= 0 && lockElapsed < LOCK_DURATION_MS + 16 ? Math.floor(lockElapsed / 16) : -1;
    const dragKey = facingDrag.active
      ? `${facingDrag.anchorX.toFixed(1)},${facingDrag.anchorY.toFixed(1)},${facingDrag.hx.toFixed(2)},${facingDrag.hy.toFixed(2)},${facingDrag.guard ? 1 : 0},${facingDrag.append ? 1 : 0}`
      : '0';
    const dirtyKey =
      `${latest.tick}:${alpha.toFixed(2)}:${selectionKey(selected)}:${hovered?.kind ?? 'none'}:${hoveredId}:` +
      `${cmdPlans.squadPlans.length}:${cmdPlans.unitPlans.length}:${cmdPlans.history.length}:` +
      `${buildPlacements.length}:${shiftHeld ? 1 : 0}:${hoverPreviewAllowed ? 1 : 0}:` +
      `${cursorCellX},${cursorCellY}:${dragKey}:${i18n.language}:${pipCap}:${lockStep}`;

    if (cacheKeyRef.current === dirtyKey) {
      return;
    }

    const lockProgress =
      lockElapsed >= 0 && lockElapsed < LOCK_DURATION_MS ? lockElapsed / LOCK_DURATION_MS : 1;
    const out = collectCommandOverlay({
      db,
      map: ctx.map,
      snapshot: latest,
      unitPositions: unitPosMap,
      observer: latest.observer,
      mode,
      selected,
      hovered,
      pausedSquadPlans: cmdPlans.squadPlans,
      pausedUnitPlans: cmdPlans.unitPlans,
      pausedBuildPlacements: buildPlacements,
      shiftHeld,
      cursorGround: g.valid ? { x: g.x, y: g.y } : null,
      facingDrag: facingDrag.active ? facingDrag : null,
      cache: routeCacheRef.current,
      lockProgress01: lockProgress,
      hoverPreviewAllowed,
    });

    if (out.orderSig !== orderSigRef.current) {
      orderSigRef.current = out.orderSig;
      if (out.orderSig.length > 0) {
        lockStartMsRef.current = nowMs;
      }
    }

    if (out.pips.length > pipCap) {
      setPipCap(Math.max(pipCap * 2, out.pips.length));
      cacheKeyRef.current = '';
      return;
    }

    const tempColor = tempColorRef.current;

    // 1. Holographic squad footprint hulls & forward directional feather cones
    const holoData = buildHoloFillMeshData(
      out.fills,
      heights,
      ramps,
      mapWidth,
      mapHeight,
      tempColor,
    );
    holoGeoRef.current?.dispose();
    if (holoData.idx.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(holoData.pos, 3));
      geo.setAttribute('aLocal', new THREE.BufferAttribute(holoData.local, 2));
      geo.setAttribute('aEdge', new THREE.BufferAttribute(holoData.edge, 1));
      geo.setAttribute('aColor', new THREE.BufferAttribute(holoData.col, 3));
      geo.setAttribute('aOpacity', new THREE.BufferAttribute(holoData.op, 1));
      geo.setAttribute('aMode', new THREE.BufferAttribute(holoData.mode, 1));
      geo.setIndex(new THREE.BufferAttribute(holoData.idx, 1));
      holoMesh.geometry = geo;
      holoGeoRef.current = geo;
      holoMesh.visible = true;
    } else {
      holoGeoRef.current = null;
      holoMesh.visible = false;
    }

    // 2. Dual-casing velocity-pulse ribbons, choke rails, guard rings & hull borders
    const ribbonData = buildRibbonMeshData(
      out.ribbons,
      heights,
      ramps,
      mapWidth,
      mapHeight,
      tempColor,
    );
    ribbonGeoRef.current?.dispose();
    if (ribbonData.idx.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(ribbonData.pos, 3));
      geo.setAttribute('aUv', new THREE.BufferAttribute(ribbonData.uv, 2));
      geo.setAttribute('aColor', new THREE.BufferAttribute(ribbonData.col, 3));
      geo.setAttribute('aStyle', new THREE.BufferAttribute(ribbonData.style, 3));
      geo.setIndex(new THREE.BufferAttribute(ribbonData.idx, 1));
      ribbonMesh.geometry = geo;
      ribbonGeoRef.current = geo;
      ribbonMesh.visible = true;
    } else {
      ribbonGeoRef.current = null;
      ribbonMesh.visible = false;
    }

    // 3. Instanced micro-echelon density constellation pips
    const aPipStyle = pipsMesh.geometry.getAttribute('aStyle');
    if (out.pips.length > 0 && aPipStyle instanceof THREE.InstancedBufferAttribute) {
      const writer = writerRef.current;
      for (let i = 0; i < out.pips.length; i++) {
        const p = out.pips[i];
        if (p === undefined) {
          continue;
        }
        const y = terrainY(heights, mapWidth, mapHeight, p.x, p.y, ramps) + OVERLAY_Y.commandNode;
        writer.setFlat(pipsMesh, i, p.x, y, p.y, p.radius * 2, p.radius * 2);
        tempColor.set(p.color);
        pipsMesh.setColorAt(i, tempColor);
        aPipStyle.setXY(i, p.opacity, p.diamond);
      }
      pipsMesh.count = out.pips.length;
      pipsMesh.visible = true;
      pipsMesh.instanceMatrix.needsUpdate = true;
      if (pipsMesh.instanceColor !== null) {
        pipsMesh.instanceColor.needsUpdate = true;
      }
      aPipStyle.needsUpdate = true;
    } else {
      pipsMesh.count = 0;
      pipsMesh.visible = false;
    }

    // 4. Offset waypoint number & ETA micro-badges
    const seen = seenLabelsRef.current;
    seen.clear();
    for (const lbl of out.labels) {
      seen.add(lbl.key);
      let entry = labelsRef.current.get(lbl.key);
      if (entry === undefined) {
        entry = makeLabel();
        labelsRef.current.set(lbl.key, entry);
        group.add(entry.sprite);
      }
      const displayText =
        lbl.tone === 'eta' && lbl.seconds !== undefined
          ? i18n.t('squad.eta_sec', { seconds: lbl.seconds })
          : lbl.tone === 'eta_delta' && lbl.seconds !== undefined
            ? i18n.t('squad.eta_delta_sec', { seconds: lbl.seconds })
            : lbl.text;
      const sig = `${displayText}|${lbl.color}|${lbl.tone}`;
      if (entry.sig !== sig) {
        entry.sig = sig;
        drawLabel(entry, displayText, lbl.color, lbl.tone);
      }
      const gy = terrainY(heights, mapWidth, mapHeight, lbl.x, lbl.y, ramps);
      entry.sprite.position.set(lbl.x, gy + 0.55, lbl.y);
      entry.sprite.visible = true;
    }
    for (const [key, entry] of labelsRef.current) {
      if (!seen.has(key)) {
        group.remove(entry.sprite);
        entry.sprite.material.dispose();
        entry.texture.dispose();
        labelsRef.current.delete(key);
      }
    }

    cacheKeyRef.current = dirtyKey;
  });

  return (
    <group ref={groupRef}>
      <mesh
        ref={holoMeshRef}
        material={holoMat}
        visible={false}
        renderOrder={4}
        frustumCulled={false}
      />
      <mesh
        ref={ribbonMeshRef}
        material={ribbonMat}
        visible={false}
        renderOrder={5}
        frustumCulled={false}
      />
      <instancedMesh
        key={pipCap}
        ref={pipsRef}
        args={[pipGeo, pipMat, pipCap]}
        visible={false}
        renderOrder={6}
        frustumCulled={false}
      />
    </group>
  );
}
