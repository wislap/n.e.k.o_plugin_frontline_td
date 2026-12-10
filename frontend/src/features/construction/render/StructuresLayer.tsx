// Structure/salvage rendering (ADR 0050): procedural multi-part
// silhouettes with vertex shading, roof tactical glyph badges (camera
// mode-responsive opacity), separated blueprint vs pulsing-waiting layers,
// rising construction sites, darkened demolishing structures, low-rubble
// ruins, and salvage crates. Reads snapshot channels in useFrame; no
// per-tick state in React. GPU assets and frame helpers live in
// structure-gpu.ts.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { cameraTransitionState } from '../../../render/camera-transition';
import { activeSceneCameraRef } from '../../../render/composer-ref';
import type { SceneLayerProps } from '../../../render/scene';
import { VISUAL } from '../../../render/theme/index';
import { useGpuResource } from '../../../render/use-gpu-resource';
import { InstanceWriter } from '../../../render/instance-writer';
import { visibleGroundHeight } from '../../../client/camera-math';
import { useCameraStore } from '../../../client/camera-store';
import { STRUCTURE_SILHOUETTES, type StructureSilhouette } from '../content';
import { SalvageChannel, StructuresChannel } from '../protocol';
import { createPadMaterial, createPadSkirtMaterial } from './pad-material';
import { createThemedStructureMaterial } from './themed-structure-material';
import { ACTIVE_STRUCTURE_GLYPHS, disposeGlyphMaterials } from './structure-glyphs';
import {
  bindGpuToMeshes,
  ensureDimAttrs,
  ensureGpuAssets,
  ensureStructureInstanceColors,
  hasNonZeroGlyphs,
  hideAllStructureMeshes,
  makeCrateCache,
  makeGlyphCounts,
  makeSilhouetteCounts,
  makeStructCache,
  rebuildStructuresFull,
  resolveGlyphOpacity,
  SALVAGE_COLOR,
  setWaitingOpacity,
  STATUS_COLOR,
  updateCrates,
  updateGlyphOpacity,
  updateStructureYawOnly,
  type ActiveGlyph,
  type CrateCache,
  type StructCache,
  type StructureGpuAssets,
} from './structure-gpu';
import { disposeSilhouetteGeometries } from './structure-geometries';
import { CombatDied, type DiedPayload } from '../../combat/protocol';
import { renderNowMs } from '../../../client/capture-mode';
import { useInteractionStore } from '../../../client/interaction-store';
import { readChannel } from '../../../core/index';
import {
  DemolishBurstTracker,
  makeDemolishOverlayCache,
  updateDemolishOverlays,
  type DemolishOverlayCache,
} from './demolish-visuals';

const ATTACH_MATERIAL = 'material';
const YAW_EPSILON = 1e-4;
const DEMOLISH_BAR_BG_COLOR = VISUAL.materials.structureTrim;
const DEMOLISH_BAR_FILL_COLOR = VISUAL.markers.danger;

export function StructuresLayer({ ctx }: SceneLayerProps) {
  const { client, db, heights, isHostile, fog } = ctx;
  const { width: mapWidth, height: mapHeight, ramps } = ctx.map.grid;
  const [capacity, setCapacity] = useState(64);
  const theme = VISUAL;
  const silRefs = useRef<Partial<Record<StructureSilhouette, THREE.InstancedMesh | null>>>({});
  const glyphRefs = useRef<Partial<Record<ActiveGlyph, THREE.InstancedMesh | null>>>({});
  const blueprintRef = useRef<THREE.InstancedMesh>(null);
  const waitingRef = useRef<THREE.InstancedMesh>(null);
  const crateRef = useRef<THREE.InstancedMesh>(null);
  const statusRef = useRef<THREE.InstancedMesh>(null);
  const padRef = useRef<THREE.InstancedMesh>(null);
  const skirtRef = useRef<THREE.InstancedMesh>(null);
  const demolishBoxRef = useRef<THREE.InstancedMesh>(null);
  const demolishBarBgRef = useRef<THREE.InstancedMesh>(null);
  const demolishBarFillRef = useRef<THREE.InstancedMesh>(null);
  const demolishBurstRef = useRef<THREE.InstancedMesh>(null);
  const burstTrackerRef = useRef<DemolishBurstTracker | null>(null);
  const demolishCacheRef = useRef<DemolishOverlayCache | null>(null);
  const diedCursorRef = useRef<number | null>(null);
  const diedHandlesRef = useRef(new Set<number>());
  // Per-silhouette aDim instanced attributes (body/trim dim factor for the
  // themed material; legacy ignores them).
  const dimAttrsRef = useRef<Partial<Record<StructureSilhouette, THREE.InstancedBufferAttribute>>>(
    {},
  );

  const themedMat = useMemo(() => createThemedStructureMaterial(theme, fog), [theme, fog]);
  useGpuResource(themedMat);

  // Foundation pads: machined slate-concrete plinth with steel curb under each
  // structure — what separates industry from nature.
  const padMat = useMemo(() => createPadMaterial(theme, fog), [theme, fog]);
  useGpuResource(padMat);

  const skirtMat = useMemo(() => createPadSkirtMaterial(fog), [fog]);
  useGpuResource(skirtMat);

  const skirtGeo = useMemo(() => {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    return geo;
  }, []);
  useGpuResource(skirtGeo);

  const gpuRef = useRef<StructureGpuAssets | null>(null);
  const silCountsRef = useRef<Record<StructureSilhouette, number> | null>(null);
  const glyphCountsRef = useRef<Record<ActiveGlyph, number> | null>(null);
  const writerRef = useRef<InstanceWriter | null>(null);
  const colorRef = useRef<THREE.Color | null>(null);
  const structCacheRef = useRef<StructCache | null>(null);
  const crateCacheRef = useRef<CrateCache | null>(null);

  useLayoutEffect(() => {
    const gpu = ensureGpuAssets(gpuRef, theme.geometry.bevel);
    bindGpuToMeshes(silRefs.current, glyphRefs.current, gpu);
    ensureDimAttrs(silRefs.current, dimAttrsRef.current, capacity);
    ensureStructureInstanceColors(silRefs.current, glyphRefs.current, [
      blueprintRef.current,
      waitingRef.current,
      demolishBoxRef.current,
      demolishBurstRef.current,
    ]);
  }, [capacity, theme.geometry.bevel]);

  useEffect(() => {
    diedCursorRef.current = client.eventsSince(Number.MAX_SAFE_INTEGER).cursor;
    diedHandlesRef.current.clear();
    burstTrackerRef.current?.reset();
    demolishCacheRef.current = null;
  }, [client]);

  useEffect(() => {
    return () => {
      const gpu = gpuRef.current;
      if (gpu !== null) {
        disposeSilhouetteGeometries(gpu.geos);
        disposeGlyphMaterials(gpu.glyphs);
        gpu.roofGeo.dispose();
        gpuRef.current = null;
      }
    };
  }, []);

  useFrame(({ camera }) => {
    const bpMesh = blueprintRef.current;
    const waitMesh = waitingRef.current;
    const crates = crateRef.current;
    const statusMesh = statusRef.current;
    const padMesh = padRef.current;
    if (bpMesh === null || waitMesh === null || crates === null) {
      return;
    }

    const gpu = ensureGpuAssets(gpuRef, theme.geometry.bevel);
    if (!bindGpuToMeshes(silRefs.current, glyphRefs.current, gpu)) {
      return;
    }
    ensureDimAttrs(silRefs.current, dimAttrsRef.current, capacity);

    silCountsRef.current ??= makeSilhouetteCounts();
    glyphCountsRef.current ??= makeGlyphCounts();
    writerRef.current ??= new InstanceWriter();
    colorRef.current ??= new THREE.Color();
    structCacheRef.current ??= makeStructCache();
    crateCacheRef.current ??= makeCrateCache();

    const pair = client.snapshots();
    const latest = pair.latest;
    const channel = readChannel(latest, StructuresChannel) ?? undefined;
    const salvage = readChannel(latest, SalvageChannel) ?? undefined;
    const localFaction = latest?.observer ?? null;

    const n = channel?.handles.length ?? 0;
    const cratesN = salvage?.handles.length ?? 0;
    if (n + cratesN > capacity) {
      hideAllStructureMeshes(
        silRefs.current,
        glyphRefs.current,
        bpMesh,
        waitMesh,
        crates,
        statusMesh,
        padMesh,
        [
          skirtRef.current,
          demolishBoxRef.current,
          demolishBarBgRef.current,
          demolishBarFillRef.current,
          demolishBurstRef.current,
        ],
      );
      setCapacity((n + cratesN) * 2);
      return;
    }

    const structCache = structCacheRef.current;
    if (gpu.bevel !== structCache.bevel) {
      structCache.glyphOpacity = -1;
    }
    const camState = useCameraStore.getState();
    const visibleExtent = visibleGroundHeight(
      camState.mode,
      camState.zoom,
      camState.pitchOffsetDeg,
    );
    const opacity = resolveGlyphOpacity(cameraTransitionState.blend, visibleExtent);
    if (opacity !== structCache.glyphOpacity) {
      updateGlyphOpacity(gpu.glyphs, opacity);
      structCache.glyphOpacity = opacity;
    }

    updateCrates(
      crates,
      salvage,
      heights,
      mapWidth,
      mapHeight,
      capacity,
      writerRef.current,
      crateCacheRef.current,
      ramps,
    );

    const activeCamera = activeSceneCameraRef.current ?? camera;
    const glyphYawRot = activeCamera.rotation.y;
    if (
      channel !== structCache.channel ||
      localFaction !== structCache.localFaction ||
      heights !== structCache.heights ||
      isHostile !== structCache.isHostile ||
      capacity !== structCache.capacity ||
      gpu.bevel !== structCache.bevel
    ) {
      rebuildStructuresFull(
        channel,
        localFaction,
        heights,
        mapWidth,
        mapHeight,
        db,
        isHostile,
        capacity,
        gpu.bevel,
        theme.pad.margin,
        theme.pad.height,
        theme.materials.emissiveBoost,
        glyphYawRot,
        silRefs.current,
        glyphRefs.current,
        dimAttrsRef.current,
        bpMesh,
        waitMesh,
        statusMesh,
        padMesh,
        silCountsRef.current,
        glyphCountsRef.current,
        writerRef.current,
        colorRef.current,
        structCache,
        skirtRef.current,
        ramps,
      );
    } else if (
      Math.abs(glyphYawRot - structCache.yaw) > YAW_EPSILON &&
      (structCache.statusCount > 0 || hasNonZeroGlyphs(structCache.glyphCounts))
    ) {
      updateStructureYawOnly(
        channel,
        heights,
        mapWidth,
        mapHeight,
        db,
        capacity,
        glyphYawRot,
        glyphRefs.current,
        statusMesh,
        glyphCountsRef.current,
        writerRef.current,
        structCache,
        ramps,
      );
    }

    const nowMs = renderNowMs();
    if (waitMesh.visible) {
      const pulse = 0.38 + 0.3 * (0.5 + 0.5 * Math.sin(nowMs / 180));
      setWaitingOpacity(waitMesh, pulse);
    }

    burstTrackerRef.current ??= new DemolishBurstTracker();
    demolishCacheRef.current ??= makeDemolishOverlayCache();
    const demolishCache = demolishCacheRef.current;
    const diedHandles = diedHandlesRef.current;
    if (channel !== demolishCache.channel) {
      diedHandles.clear();
      diedCursorRef.current ??= client.eventsSince(Number.MAX_SAFE_INTEGER).cursor;
      const delivered = client.eventsSince(diedCursorRef.current);
      diedCursorRef.current = delivered.cursor;
      for (const ev of delivered.events) {
        if (ev.type === CombatDied.type) {
          diedHandles.add((ev.payload as DiedPayload).handle);
        }
      }
    }
    const interaction = useInteractionStore.getState();
    const hoveredHandle =
      interaction.tool.kind === 'demolish' ? (interaction.demolishHover?.handle ?? null) : null;
    updateDemolishOverlays(
      {
        boxMesh: demolishBoxRef.current,
        barBgMesh: demolishBarBgRef.current,
        barFillMesh: demolishBarFillRef.current,
        burstMesh: demolishBurstRef.current,
      },
      burstTrackerRef.current,
      demolishCache,
      channel,
      heights,
      ramps,
      mapWidth,
      mapHeight,
      db,
      capacity,
      activeCamera.quaternion,
      nowMs,
      hoveredHandle,
      localFaction,
      diedHandles,
      writerRef.current,
    );
  });

  return (
    <group>
      {STRUCTURE_SILHOUETTES.map((s) => (
        <instancedMesh
          key={`sil-${s}-${capacity}`}
          ref={(m) => {
            silRefs.current[s] = m;
          }}
          args={[undefined, undefined, capacity]}
          visible={false}
          frustumCulled={false}
          castShadow
          receiveShadow
        >
          <primitive object={themedMat} attach={ATTACH_MATERIAL} />
        </instancedMesh>
      ))}
      {ACTIVE_STRUCTURE_GLYPHS.map((g) => (
        <instancedMesh
          key={`gly-${g}-${capacity}`}
          ref={(m) => {
            glyphRefs.current[g] = m;
          }}
          args={[undefined, undefined, capacity]}
          visible={false}
          frustumCulled={false}
          renderOrder={1}
        />
      ))}
      <instancedMesh
        key={`bp-${capacity}`}
        ref={blueprintRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
      >
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial transparent opacity={0.28} depthWrite={false} />
      </instancedMesh>
      <instancedMesh
        key={`wait-${capacity}`}
        ref={waitingRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
      >
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial transparent opacity={0.5} depthWrite={false} />
      </instancedMesh>
      <instancedMesh
        key={`c-${capacity}`}
        ref={crateRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
      >
        <boxGeometry args={[1, 1, 1]} />
        <meshLambertMaterial color={SALVAGE_COLOR} />
      </instancedMesh>
      <instancedMesh
        key={`status-${capacity}`}
        ref={statusRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
      >
        <octahedronGeometry args={[0.16, 0]} />
        <meshBasicMaterial color={STATUS_COLOR} toneMapped={false} />
      </instancedMesh>
      <instancedMesh
        key={`pad-${capacity}`}
        ref={padRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
        receiveShadow
      >
        <boxGeometry args={[1, 1, 1]} />
        <primitive object={padMat} attach={ATTACH_MATERIAL} />
      </instancedMesh>
      <instancedMesh
        key={`skirt-${capacity}`}
        ref={skirtRef}
        args={[skirtGeo, undefined, capacity]}
        visible={false}
        frustumCulled={false}
        receiveShadow
      >
        <primitive object={skirtMat} attach={ATTACH_MATERIAL} />
      </instancedMesh>
      <instancedMesh
        key={`demolish-box-${capacity}`}
        ref={demolishBoxRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
        renderOrder={2}
      >
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial transparent opacity={0.3} depthWrite={false} toneMapped={false} />
      </instancedMesh>
      <instancedMesh
        key={`demolish-bar-bg-${capacity}`}
        ref={demolishBarBgRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
        renderOrder={3}
      >
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial color={DEMOLISH_BAR_BG_COLOR} depthWrite={false} />
      </instancedMesh>
      <instancedMesh
        key={`demolish-bar-fill-${capacity}`}
        ref={demolishBarFillRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
        renderOrder={4}
      >
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial color={DEMOLISH_BAR_FILL_COLOR} toneMapped={false} depthWrite={false} />
      </instancedMesh>
      <instancedMesh
        key={`demolish-burst-${capacity}`}
        ref={demolishBurstRef}
        args={[undefined, undefined, capacity]}
        visible={false}
        frustumCulled={false}
        renderOrder={2}
      >
        <ringGeometry args={[0.7, 1, 24]} />
        <meshBasicMaterial
          color={0xffffff}
          transparent
          opacity={0.82}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          side={THREE.DoubleSide}
          toneMapped={false}
        />
      </instancedMesh>
    </group>
  );
}
