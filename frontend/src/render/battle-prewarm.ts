// Two-phase non-blocking shader pre-compilation for the isolated Level-3 Battle scene:
// 1. `prewarmBattleGroupAsync` (arrival-critical): compiles the visible tick-0
//    `battleScene` (Terrain, Outskirts, Water, FogOfWar, Scatter, Structures,
//    Units, SceneLighting) across `[scenePass, normalPre]` before Deploy Dive
//    crosses midpoint — avoiding priority inversion from mode-gated overlays so
//    normalPre finishes well inside `DIVE_COMPILE_SAFETY_CAP_MS`.
// 2. `prewarmHiddenBattleLayersAsync` (deferred idle): once Battle arrival frames
//    settle, runs a single `includeHiddenLayers: true` pass across `[scenePass,
//    normalPre]` where already-warmed tick-0 pipelines hit cache in O(1) and
//    0-count / mode-hidden layers (`GhostPreview`, `CommandOrderLayer`,
//    `LogisticsOverlay`, `SelectionHighlightLayer`, `CaptureLayer` arc variant,
//    `MemoryLayer`, `RoadWorksLayer`, hidden roof glyphs) compile asynchronously
//    via WebGPURenderer's 4ms-yielding `CompileScheduler`.
import type * as THREE from 'three';
import { getPrewarmPassNodes } from './composer-ref';
import {
  compileWithPassNodeAsync,
  getRendererBackendKind,
  isRendererInitialized,
  isWebGPURenderer,
  type StageRenderer,
} from './stage-renderer';

export interface PrewarmBattleOptions {
  readonly software: boolean;
  readonly signal?: AbortSignal | undefined;
  readonly includeHiddenLayers?: boolean | undefined;
}

interface VisibleMaterialLike {
  visible: boolean;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isVisibleMaterialLike(value: unknown): value is VisibleMaterialLike {
  return (
    isObjectRecord(value) && value['isMaterial'] === true && typeof value['visible'] === 'boolean'
  );
}

function hasPositionAttribute(obj: THREE.Object3D): boolean {
  if (!('geometry' in obj)) {
    return true;
  }
  const geo: unknown = (obj as { readonly geometry?: unknown }).geometry;
  if (!isObjectRecord(geo) || typeof geo['getAttribute'] !== 'function') {
    return true;
  }
  const getAttribute = geo['getAttribute'] as (name: string) => unknown;
  return getAttribute.call(geo, 'position') !== undefined;
}

function readObjectMaterials(obj: THREE.Object3D): readonly VisibleMaterialLike[] {
  if (!('material' in obj)) {
    return [];
  }
  const rawMat: unknown = (obj as { readonly material?: unknown }).material;
  const mats: readonly unknown[] = Array.isArray(rawMat) ? rawMat : [rawMat];
  const out: VisibleMaterialLike[] = [];
  for (const m of mats) {
    if (isVisibleMaterialLike(m)) {
      out.push(m);
    }
  }
  return out;
}

function disableVisibleFrustumCulling(scene: THREE.Object3D): () => void {
  const culledObjects: THREE.Object3D[] = [];
  const visit = (obj: THREE.Object3D): void => {
    if (!obj.visible || !hasPositionAttribute(obj)) {
      return;
    }
    if (obj.frustumCulled) {
      culledObjects.push(obj);
      obj.frustumCulled = false;
    }
    for (const child of obj.children) {
      visit(child);
    }
  };
  visit(scene);
  return () => {
    for (let i = culledObjects.length - 1; i >= 0; i -= 1) {
      const obj = culledObjects[i];
      if (obj !== undefined) {
        obj.frustumCulled = true;
      }
    }
  };
}

function revealHiddenBattlePrewarmTargets(scene: THREE.Object3D): () => void {
  const hiddenObjects: THREE.Object3D[] = [];
  const culledObjects: THREE.Object3D[] = [];
  const hiddenMaterials: VisibleMaterialLike[] = [];
  const seenMaterials = new Set<VisibleMaterialLike>();

  const visit = (obj: THREE.Object3D): void => {
    // Respect debug-panel explicit layer hides (`hiddenSceneLayers`).
    if (obj.userData['sceneLayerId'] !== undefined && !obj.visible) {
      return;
    }
    if (!hasPositionAttribute(obj)) {
      return;
    }
    if (!obj.visible) {
      hiddenObjects.push(obj);
      obj.visible = true;
    }
    if (obj.frustumCulled) {
      culledObjects.push(obj);
      obj.frustumCulled = false;
    }
    for (const m of readObjectMaterials(obj)) {
      if (!m.visible && !seenMaterials.has(m)) {
        seenMaterials.add(m);
        hiddenMaterials.push(m);
        m.visible = true;
      }
    }
    for (const child of obj.children) {
      visit(child);
    }
  };

  visit(scene);

  return () => {
    for (let i = hiddenMaterials.length - 1; i >= 0; i -= 1) {
      const mat = hiddenMaterials[i];
      if (mat !== undefined) {
        mat.visible = false;
      }
    }
    for (let i = culledObjects.length - 1; i >= 0; i -= 1) {
      const obj = culledObjects[i];
      if (obj !== undefined) {
        obj.frustumCulled = true;
      }
    }
    for (let i = hiddenObjects.length - 1; i >= 0; i -= 1) {
      const obj = hiddenObjects[i];
      if (obj !== undefined) {
        obj.visible = false;
      }
    }
  };
}

function canRunWebGpuBattlePrewarm(
  gl: StageRenderer,
  options: Pick<PrewarmBattleOptions, 'software' | 'signal'>,
): gl is StageRenderer & Parameters<typeof compileWithPassNodeAsync>[0] {
  if (options.software || options.signal?.aborted === true) {
    return false;
  }
  if (!isWebGPURenderer(gl)) {
    return false;
  }
  // WebGLBackend fallback compiles GLSL synchronously against a detached scene
  // missing live prePass state, freezing Deploy Dive for >3s.
  if (!isRendererInitialized(gl) || getRendererBackendKind(gl) === 'webgl-fallback') {
    return false;
  }
  return true;
}

export async function prewarmBattleGroupAsync(
  gl: StageRenderer,
  battleScene: THREE.Scene,
  camera: THREE.Camera,
  options: PrewarmBattleOptions,
): Promise<void> {
  if (!canRunWebGpuBattlePrewarm(gl, options)) {
    return;
  }

  const targets = getPrewarmPassNodes();
  const passes = targets.length > 0 ? targets : [null];
  const prepareSync =
    options.includeHiddenLayers === true
      ? () => revealHiddenBattlePrewarmTargets(battleScene)
      : () => disableVisibleFrustumCulling(battleScene);
  const restoreRef: { fn: (() => void) | null } = { fn: null };
  const restoreNow = (): void => {
    const fn = restoreRef.fn;
    restoreRef.fn = null;
    fn?.();
  };
  for (const passNode of passes) {
    if (options.signal?.aborted === true) {
      return;
    }
    try {
      await compileWithPassNodeAsync(gl, battleScene, camera, null, passNode, {
        signal: options.signal,
        beforeSyncCompile: () => {
          restoreRef.fn = prepareSync();
        },
        afterSyncCompile: restoreNow,
      });
    } finally {
      restoreNow();
    }
  }
}

export async function prewarmHiddenBattleLayersAsync(
  gl: StageRenderer,
  battleScene: THREE.Scene,
  camera: THREE.Camera,
  options: Omit<PrewarmBattleOptions, 'includeHiddenLayers'>,
): Promise<void> {
  await prewarmBattleGroupAsync(gl, battleScene, camera, {
    ...options,
    includeHiddenLayers: true,
  });
}
