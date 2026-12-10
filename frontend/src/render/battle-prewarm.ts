// Non-blocking shader pre-compilation for the isolated Level-3 Battle scene:
// compiles the real mounted `battleScene` (with its live SceneLighting lights,
// shadow caster, Fog, and cached PMREM environment) against the active
// RenderPipeline scenePass RT/MRT/contextNode while still detached during
// Deploy Dive — eliminating synthetic targetScene drift.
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

// 0-count InstancedMeshes, mode-gated groups/meshes (GhostPreview, CommandOrderLayer,
// LogisticsOverlay, SelectionHighlightLayer, CaptureLayer arc variant, MemoryLayer,
// RoadWorksLayer), and opacity-0 roof glyph materials start hidden at mount and are
// skipped by WebGPURenderer's DrawingPipeline.project() unless temporarily revealed
// inside the synchronous compileAsync projection window.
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
    if ('material' in obj) {
      const rawMat: unknown = (obj as { readonly material?: unknown }).material;
      const mats: readonly unknown[] = Array.isArray(rawMat) ? rawMat : [rawMat];
      for (const m of mats) {
        if (isVisibleMaterialLike(m) && !m.visible && !seenMaterials.has(m)) {
          seenMaterials.add(m);
          hiddenMaterials.push(m);
          m.visible = true;
        }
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

export async function prewarmBattleGroupAsync(
  gl: StageRenderer,
  battleScene: THREE.Scene,
  camera: THREE.Camera,
  options: PrewarmBattleOptions,
): Promise<void> {
  if (options.software || options.signal?.aborted === true) {
    return;
  }

  if (!isWebGPURenderer(gl)) {
    return;
  }

  // WebGLBackend fallback compiles GLSL synchronously against a detached scene
  // missing live prePass state, freezing Deploy Dive for >3s.
  if (!isRendererInitialized(gl) || getRendererBackendKind(gl) === 'webgl-fallback') {
    return;
  }

  // WebGPURenderer uses ShadowNode (never MeshDepthMaterial) and requires matching
  // PassNode MRT/contextNode/transparent alongside renderTarget during pipeline pre-compilation.
  // Prewarm every stage pass target (scenePass + half-res opaque normalPre) while
  // temporarily revealing 0-count / mode-hidden layers synchronously during projection.
  const targets = getPrewarmPassNodes();
  const passes = targets.length > 0 ? targets : [null];
  const restoreRef: { fn: (() => void) | null } = { fn: null };
  const restoreNow = (): void => {
    const fn = restoreRef.fn;
    restoreRef.fn = null;
    fn?.();
  };
  for (const passNode of passes) {
    try {
      await compileWithPassNodeAsync(gl, battleScene, camera, null, passNode, {
        signal: options.signal,
        beforeSyncCompile: () => {
          restoreRef.fn = revealHiddenBattlePrewarmTargets(battleScene);
        },
        afterSyncCompile: restoreNow,
      });
    } finally {
      restoreNow();
    }
  }
}
