// Detached Deploy-Dive shader pre-compilation for the isolated Level-3 Battle scene:
// compiles the real mounted `battleScene` (with its live SceneLighting lights,
// shadow caster, Fog, and cached PMREM environment) against the active
// RenderPipeline PassNodes (`scenePass` + half-res opaque `normalPre`) while
// still detached during Deploy Dive — never running `compileAsync` concurrently
// against an actively-rendered live `battleScene`.
//
// On `scenePass`, temporarily reveals at most ONE representative mesh per unique
// unseen `(material, isInstancedMesh, hasInstanceColor)` variant across 0-count
// and mode-hidden layers (`GhostPreview`, `CommandOrderLayer`, `LogisticsOverlay`,
// `SelectionHighlightLayer`, `CaptureLayer` arc variant, `MemoryLayer`,
// `RoadWorksLayer`, hidden roof glyphs), while keeping `normalPre` strictly to
// tick-0 visible opaque meshes so prewarm finishes well inside `DIVE_COMPILE_SAFETY_CAP_MS`.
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

function meshVariantKey(obj: THREE.Object3D, mat: VisibleMaterialLike): object | string {
  const isInstanced = (obj as { readonly isInstancedMesh?: unknown }).isInstancedMesh === true;
  if (!isInstanced) {
    return mat;
  }
  const hasColor = (obj as { readonly instanceColor?: unknown }).instanceColor != null;
  const matId =
    isObjectRecord(mat) && typeof mat['uuid'] === 'string' ? mat['uuid'] : 'instanced-mat';
  return `${matId}:inst:${hasColor ? 'c1' : 'c0'}`;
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

function revealUniqueHiddenBattlePrewarmTargets(scene: THREE.Object3D): () => void {
  const seenVariants = new Set<object | string>();
  const hiddenObjects: THREE.Object3D[] = [];
  const hiddenObjectSet = new Set<THREE.Object3D>();
  const suppressedSiblings: THREE.Object3D[] = [];
  const culledObjects: THREE.Object3D[] = [];
  const hiddenMaterials: VisibleMaterialLike[] = [];
  const hiddenMaterialSet = new Set<VisibleMaterialLike>();

  // 1. Disable frustum culling on already-visible tick-0 meshes and record their warm variants.
  const collectVisible = (obj: THREE.Object3D): void => {
    if (!obj.visible || !hasPositionAttribute(obj)) {
      return;
    }
    if (obj.frustumCulled) {
      culledObjects.push(obj);
      obj.frustumCulled = false;
    }
    for (const mat of readObjectMaterials(obj)) {
      if (mat.visible) {
        seenVariants.add(meshVariantKey(obj, mat));
      }
    }
    for (const child of obj.children) {
      collectVisible(child);
    }
  };
  collectVisible(scene);

  // 2. Select at most ONE representative hidden mesh per unseen variant, skipping
  //    debug-hidden `sceneLayerId` layers and empty geometries, and keeping sibling
  //    duplicate-variant hidden meshes un-revealed so only the minimal subtree opens.
  const selectedHiddenMeshes: THREE.Object3D[] = [];
  const collectCandidates = (obj: THREE.Object3D, ancestorHidden: boolean): void => {
    if (obj.userData['sceneLayerId'] !== undefined && !obj.visible) {
      return;
    }
    if (!hasPositionAttribute(obj)) {
      return;
    }
    const selfHidden = ancestorHidden || !obj.visible;
    const mats = readObjectMaterials(obj);
    if (mats.length > 0) {
      let selected = false;
      for (const mat of mats) {
        if (selfHidden || !mat.visible) {
          const key = meshVariantKey(obj, mat);
          if (!seenVariants.has(key)) {
            seenVariants.add(key);
            selected = true;
          }
        }
      }
      if (selected) {
        selectedHiddenMeshes.push(obj);
      }
    }
    for (const child of obj.children) {
      collectCandidates(child, selfHidden);
    }
  };
  collectCandidates(scene, false);

  if (selectedHiddenMeshes.length > 0) {
    const allowedChain = new Set<THREE.Object3D>();
    for (const mesh of selectedHiddenMeshes) {
      let cur: THREE.Object3D | null = mesh;
      while (cur !== null && cur !== scene) {
        allowedChain.add(cur);
        cur = cur.parent;
      }
    }

    // Hide any unselected sibling inside an ancestor group we are about to open
    // so opening a parent group only exposes the selected representative mesh.
    const isolateSiblings = (parent: THREE.Object3D, parentWasHidden: boolean): void => {
      for (const child of parent.children) {
        if (allowedChain.has(child)) {
          const childWasHidden = !child.visible;
          if (childWasHidden && !hiddenObjectSet.has(child)) {
            hiddenObjectSet.add(child);
            hiddenObjects.push(child);
            child.visible = true;
          }
          isolateSiblings(child, parentWasHidden || childWasHidden);
        } else if (parentWasHidden && child.visible) {
          suppressedSiblings.push(child);
          child.visible = false;
        }
      }
    };
    isolateSiblings(scene, false);

    for (const mesh of selectedHiddenMeshes) {
      if (!mesh.visible && !hiddenObjectSet.has(mesh)) {
        hiddenObjectSet.add(mesh);
        hiddenObjects.push(mesh);
        mesh.visible = true;
      }
      if (mesh.frustumCulled) {
        culledObjects.push(mesh);
        mesh.frustumCulled = false;
      }
      for (const mat of readObjectMaterials(mesh)) {
        if (!mat.visible && !hiddenMaterialSet.has(mat)) {
          hiddenMaterialSet.add(mat);
          hiddenMaterials.push(mat);
          mat.visible = true;
        }
      }
    }
  }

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
    for (let i = suppressedSiblings.length - 1; i >= 0; i -= 1) {
      const obj = suppressedSiblings[i];
      if (obj !== undefined) {
        obj.visible = true;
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

function isSignalAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

export async function prewarmBattleGroupAsync(
  gl: StageRenderer,
  battleScene: THREE.Scene,
  camera: THREE.Camera,
  options: PrewarmBattleOptions,
): Promise<void> {
  if (options.software || isSignalAborted(options.signal)) {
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

  // Default to arrival-critical tick-0 visible meshes (`includeHiddenLayers === true`
  // opts into revealing deduplicated 0-count / mode-hidden variants on `scenePass`) so
  // Deploy Dive compiles only the 26 arrival-critical pipelines (`58` shaders) without
  // blowing past `DIVE_COMPILE_SAFETY_CAP_MS` or starving concurrent D3D12 queues.
  const includeHidden = options.includeHiddenLayers === true;
  const targets = getPrewarmPassNodes();
  const passes = targets.length > 0 ? targets : [null];
  const restoreRef: { fn: (() => void) | null } = { fn: null };
  const restoreNow = (): void => {
    const fn = restoreRef.fn;
    restoreRef.fn = null;
    fn?.();
  };
  for (const passNode of passes) {
    if (isSignalAborted(options.signal)) {
      return;
    }
    const revealHiddenForPass = includeHidden && (passNode === null || passNode.transparent);
    try {
      await compileWithPassNodeAsync(gl, battleScene, camera, null, passNode, {
        signal: options.signal,
        beforeSyncCompile: () => {
          restoreRef.fn = revealHiddenForPass
            ? revealUniqueHiddenBattlePrewarmTargets(battleScene)
            : disableVisibleFrustumCulling(battleScene);
        },
        afterSyncCompile: restoreNow,
      });
    } finally {
      restoreNow();
    }
  }
}
