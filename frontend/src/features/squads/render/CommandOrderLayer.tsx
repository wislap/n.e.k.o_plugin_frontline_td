// Tactical command trajectory, holographic squad footprint, forward directional
// feather cone, micro-echelon density pips, and offset badge scene layer (ADR 0073).
// Mounted in command mode only; dirty-gated so steady frames advance only shader uTime.
import { useFrame } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as THREE from 'three';
import { useBoxStore } from '../../../client/box-store';
import { isCaptureMode, renderNowMs } from '../../../client/capture-mode';
import { cursorState } from '../../../client/cursor';
import { useInspectorStore } from '../../../client/inspector-store';
import { useInteractionStore } from '../../../client/interaction-store';
import { ChannelPositionInterpolator, interpAlpha } from '../../../client/interpolate';
import { usePauseCommandStore } from '../../../client/pause-command-store';
import { usePausePlanStore } from '../../../client/pause-plan-store';
import { useRuntimeStore } from '../../../client/runtime-store';
import { useSelectionStore } from '../../../client/selection-store';
import { terrainY } from '../../../client/world';
import { SPEED_STEPS } from '../../../protocol/index';
import {
  commitInstancedAttr,
  commitInstancedMesh,
  ensureInstanceColor,
} from '../../../render/instanced-mesh';
import { InstanceWriter } from '../../../render/instance-writer';
import { OVERLAY_Y } from '../../../render/overlay-elevation';
import type { SceneLayerProps } from '../../../render/scene';
import { useGpuResource } from '../../../render/use-gpu-resource';
import { DenseUnitsChannel } from '../../units/protocol';
import {
  collectCommandOverlay,
  createCommandRouteCache,
  selectionKey,
  type CommandWorldLabel,
} from '../rules/index';
import {
  bindHoloMeshBuffer,
  bindRibbonMeshBuffer,
  createHoloMeshBuffer,
  createRibbonMeshBuffer,
  writeHoloMeshBuffer,
  writeRibbonMeshBuffer,
  type HoloMeshBuffer,
  type RibbonMeshBuffer,
} from './command-order-buffers';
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
    // StaticDrawUsage so WebGPURenderer r187 only uploads on needsUpdate (version bump),
    // not every steady frame (Attributes.update unconditionally re-uploads DynamicDrawUsage).
    styleAttr.setUsage(THREE.StaticDrawUsage);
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
  const holoBufRef = useRef<HoloMeshBuffer | null>(null);
  const ribbonBufRef = useRef<RibbonMeshBuffer | null>(null);
  const labelsRef = useRef(new Map<string, LabelEntry>());
  const routeCacheRef = useRef(createCommandRouteCache());
  const writerRef = useRef(new InstanceWriter());
  const tempColorRef = useRef(new THREE.Color());
  const unitInterpRef = useRef(new ChannelPositionInterpolator(DenseUnitsChannel));
  const unitPosMapRef = useRef(new Map<number, { x: number; y: number }>());
  const seenLabelsRef = useRef(new Set<string>());
  const cacheKeyRef = useRef('');
  const lastLatestRef = useRef<unknown>(null);
  const lastHeightsRef = useRef<ArrayLike<number> | null>(null);
  const orderSigRef = useRef('');
  const lockStartMsRef = useRef(-1000);
  const marchSecRef = useRef(0);
  const lastFrameMsRef = useRef(renderNowMs());

  useLayoutEffect(() => {
    if (holoMeshRef.current !== null) {
      holoBufRef.current ??= createHoloMeshBuffer();
      bindHoloMeshBuffer(holoMeshRef.current, holoBufRef.current);
    }
    if (ribbonMeshRef.current !== null) {
      ribbonBufRef.current ??= createRibbonMeshBuffer();
      bindRibbonMeshBuffer(ribbonMeshRef.current, ribbonBufRef.current);
    }
    if (pipsRef.current !== null) {
      ensureInstanceColor(pipsRef.current);
    }
  }, [pipCap]);

  useEffect(() => {
    const group = groupRef.current;
    const labelMap = labelsRef.current;
    return () => {
      holoBufRef.current?.geometry.dispose();
      holoBufRef.current = null;
      ribbonBufRef.current?.geometry.dispose();
      ribbonBufRef.current = null;
      for (const entry of labelMap.values()) {
        group?.remove(entry.sprite);
        entry.sprite.material.dispose();
        entry.texture.dispose();
      }
      labelMap.clear();
    };
  }, []);

  useFrame(({ gl }) => {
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
    const speedMul =
      simStats === null ? 1 : simStats.paused ? 0 : (SPEED_STEPS[simStats.speedIndex] ?? 1);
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
      if (gl.domElement.hasAttribute('data-route-nodes')) {
        gl.domElement.setAttribute('data-route-indices', '0');
        gl.domElement.removeAttribute('data-route-preview');
        gl.domElement.setAttribute('data-route-nodes', '0');
      }
      cacheKeyRef.current = '';
      return;
    }

    const selected = useSelectionStore.getState().selected;
    const hovered = useInspectorStore.getState().hovered;
    const isBoxing = useBoxStore.getState().box !== null;
    const cmdPlans = usePauseCommandStore.getState();
    const buildPlan = usePausePlanStore.getState();
    const buildPlacements = buildPlan.placements;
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

    const captureMode = isCaptureMode();
    const alpha = interpAlpha(nowMs, pair.receivedAt, pair.intervalMs);
    const lockElapsed = nowMs - lockStartMsRef.current;
    const lockStep =
      !captureMode && lockElapsed >= 0 && lockElapsed < LOCK_DURATION_MS + 16
        ? Math.floor(lockElapsed / 16)
        : -1;
    const dragKey = facingDrag.active
      ? `${facingDrag.anchorX.toFixed(1)},${facingDrag.anchorY.toFixed(1)},${facingDrag.hx.toFixed(2)},${facingDrag.hy.toFixed(2)},${facingDrag.guard ? 1 : 0},${facingDrag.append ? 1 : 0}`
      : '0';
    const dirtyKey =
      `${latest.tick}:${latest.observer}:${alpha.toFixed(2)}:${selectionKey(selected)}:${hovered?.kind ?? 'none'}:${hoveredId}:` +
      `${cmdPlans.revision}:${buildPlan.revision}:${shiftHeld ? 1 : 0}:${hoverPreviewAllowed ? 1 : 0}:` +
      `${cursorCellX},${cursorCellY}:${dragKey}:${i18n.language}:${pipCap}:${lockStep}`;

    // Hoist dirty-gate before rebuilding unitPosMap so steady/paused frames do zero map churn.
    if (
      cacheKeyRef.current === dirtyKey &&
      lastLatestRef.current === latest &&
      lastHeightsRef.current === heights
    ) {
      return;
    }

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

    const lockProgress =
      !captureMode && lockElapsed >= 0 && lockElapsed < LOCK_DURATION_MS
        ? lockElapsed / LOCK_DURATION_MS
        : 1;
    const collectInput = {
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
    };
    let out = collectCommandOverlay(collectInput);

    if (out.orderSig !== orderSigRef.current) {
      orderSigRef.current = out.orderSig;
      if (!captureMode && out.orderSig.length > 0) {
        lockStartMsRef.current = nowMs;
        if (lockProgress >= 1) {
          // Re-collect at lockProgress01=0 so the first frame of a new order
          // starts the lock-in smoothly instead of popping from 1 -> 0.
          out = collectCommandOverlay({ ...collectInput, lockProgress01: 0 });
        }
      }
    }

    if (out.pips.length > pipCap) {
      pipsMesh.count = 0;
      pipsMesh.visible = false;
      setPipCap(Math.max(pipCap * 2, out.pips.length));
      cacheKeyRef.current = '';
      return;
    }

    const tempColor = tempColorRef.current;

    // 1. Holographic squad footprint hulls & forward directional feather cones
    holoBufRef.current ??= createHoloMeshBuffer();
    const holoBuf = holoBufRef.current;
    const holoIdxCount = writeHoloMeshBuffer(
      holoBuf,
      out.fills,
      heights,
      ramps,
      mapWidth,
      mapHeight,
      tempColor,
    );
    bindHoloMeshBuffer(holoMesh, holoBuf);
    holoMesh.visible = holoIdxCount > 0;

    // 2. Dual-casing velocity-pulse ribbons, choke rails, guard rings & hull borders
    ribbonBufRef.current ??= createRibbonMeshBuffer();
    const ribbonBuf = ribbonBufRef.current;
    const ribbonIdxCount = writeRibbonMeshBuffer(
      ribbonBuf,
      out.ribbons,
      heights,
      ramps,
      mapWidth,
      mapHeight,
      tempColor,
    );
    bindRibbonMeshBuffer(ribbonMesh, ribbonBuf);
    ribbonMesh.visible = ribbonIdxCount > 0;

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
      commitInstancedMesh(pipsMesh, out.pips.length, { color: true });
      commitInstancedAttr(aPipStyle, out.pips.length);
    } else {
      commitInstancedMesh(pipsMesh, 0);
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

    if (gl.domElement.hasAttribute('data-route-nodes')) {
      const nodes = out.labels.filter((label) => label.tone === 'node').length;
      const preview = out.labels.find((label) => label.tone === 'eta_delta');
      const indices = ribbonMesh.visible && group.visible ? ribbonMesh.geometry.drawRange.count : 0;
      gl.domElement.setAttribute('data-route-nodes', String(nodes));
      gl.domElement.setAttribute('data-route-indices', String(indices));
      if (preview) gl.domElement.setAttribute('data-route-preview', `${preview.x},${preview.y}`);
      else gl.domElement.removeAttribute('data-route-preview');
    }
    cacheKeyRef.current = dirtyKey;
    lastLatestRef.current = latest;
    lastHeightsRef.current = heights;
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
