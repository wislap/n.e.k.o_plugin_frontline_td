// Detached Deploy-Dive shader pre-compilation for the isolated Level-3 Battle scene:
// compiles the real mounted `battleScene` (with its live SceneLighting lights,
// shadow caster, Fog, and cached PMREM environment) against the active
// RenderPipeline PassNodes (`scenePass` + half-res opaque `normalPre`) while
// still detached during Deploy Dive. The optional tactical warmup after handoff
// only submits visible objects against the color pass.
//
// Temporarily reveals at most ONE representative mesh per unique unseen shader
// pipeline signature across 0-count and mode-hidden layers (`GhostPreview`,
// `CommandOrderLayer`, `LogisticsOverlay`, `SelectionHighlightLayer`,
// `CaptureLayer` arc variant, `MemoryLayer`, `RoadLayer`, `RoadWorksLayer`,
// hidden roof glyphs) — exposing all unique variants on `scenePass` and only
// opaque variants on `normalPre` so prewarm finishes well inside
// `STAGE_COMPILE_SAFETY_CAP_MS` without first-use gameplay shader hitches.
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { prewarmBattleShadows } from './battle-shadow-prewarm';
import { stageCameraOwnerState, type BattlePrewarmResult } from './stage-transition-state';
import { useCameraStore } from '../client/camera-store';
import { useHubStageStore } from '../client/hub-stage-store';
import { getPrewarmPassNodes, getRenderPipeline, getSceneCameras } from './composer-ref';
import {
  compileWithPassNodeAsync,
  getRendererBackendKind,
  isRendererInitialized,
  isRendererContextLost,
  usesSynchronousWebGLLinks,
  type StageRenderer,
} from './stage-renderer';

export interface PrewarmBattleOptions {
  readonly canStart?: (() => boolean) | undefined;
  readonly software: boolean;
  readonly signal?: AbortSignal | undefined;
  readonly includeHiddenLayers?: boolean | undefined;
}

interface VisibleMaterialLike {
  visible: boolean;
  readonly transparent?: boolean;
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

function geometryLayoutKey(obj: THREE.Object3D): string {
  const geo: unknown = (obj as { readonly geometry?: unknown }).geometry;
  if (!isObjectRecord(geo)) {
    return 'nogeo';
  }
  const hasIdx = geo['index'] != null ? 'i1' : 'i0';
  const attrs: unknown = geo['attributes'];
  if (!isObjectRecord(attrs)) {
    return hasIdx;
  }
  const names = Object.keys(attrs).sort();
  let sig = hasIdx;
  for (const name of names) {
    const attr = attrs[name];
    const size =
      isObjectRecord(attr) && typeof attr['itemSize'] === 'number' ? attr['itemSize'] : 0;
    const inst = isObjectRecord(attr) && attr['isInstancedBufferAttribute'] === true ? 'I' : 'V';
    sig += `,${name}:${size}${inst}`;
  }
  return sig;
}

const NODE_GRAPH_PROPS = [
  'colorNode',
  'opacityNode',
  'outputNode',
  'positionNode',
  'normalNode',
  'roughnessNode',
  'metalnessNode',
  'emissiveNode',
  'aoNode',
  'backdropNode',
  'vertexNode',
  'fragmentNode',
] as const;

function hasCustomTslNodes(mat: Record<string, unknown>): boolean {
  if (mat['isNodeMaterial'] === true) {
    for (const prop of NODE_GRAPH_PROPS) {
      if (mat[prop] != null) {
        return true;
      }
    }
  }
  return false;
}

function materialProgramKey(mat: VisibleMaterialLike): string {
  if (!isObjectRecord(mat)) {
    return 'unknown-mat';
  }
  const type = typeof mat['type'] === 'string' ? mat['type'] : 'Material';
  const customKeyFn = mat['customProgramCacheKey'];
  const customKey =
    typeof customKeyFn === 'function' ? String((customKeyFn as () => unknown).call(mat)) : '';
  const flags =
    `t${mat['transparent'] === true ? 1 : 0}` +
    `:dt${mat['depthTest'] !== false ? 1 : 0}` +
    `:dw${mat['depthWrite'] !== false ? 1 : 0}` +
    `:b${typeof mat['blending'] === 'number' ? mat['blending'] : 1}` +
    `:s${typeof mat['side'] === 'number' ? mat['side'] : 0}` +
    `:vc${mat['vertexColors'] === true ? 1 : 0}` +
    `:tm${mat['toneMapped'] !== false ? 1 : 0}` +
    `:fg${mat['fog'] === true ? 1 : 0}` +
    `:mp${mat['map'] != null ? 1 : 0}`;
  if (customKey.length > 0) {
    return `${type}:${customKey}:${flags}`;
  }
  if (hasCustomTslNodes(mat)) {
    const uuid = typeof mat['uuid'] === 'string' ? mat['uuid'] : 'node-mat';
    return `${type}:uuid:${uuid}:${flags}`;
  }
  return `${type}:std:${flags}`;
}

function meshVariantKey(obj: THREE.Object3D, mat: VisibleMaterialLike): string {
  const rec = obj as unknown as Record<string, unknown>;
  const prim =
    rec['isLineSegments'] === true
      ? 'lineseg'
      : rec['isLine'] === true
        ? 'line'
        : rec['isPoints'] === true
          ? 'pts'
          : rec['isSprite'] === true
            ? 'spr'
            : 'mesh';
  const isInstanced = rec['isInstancedMesh'] === true;
  const hasColor = isInstanced && rec['instanceColor'] != null;
  const recvShadow = obj.receiveShadow;
  return `${prim}:${isInstanced ? (hasColor ? 'ic1' : 'ic0') : 's'}:sh${recvShadow ? 1 : 0}:${geometryLayoutKey(obj)}:${materialProgramKey(mat)}`;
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

function isHeavyHiddenPrewarmMaterial(mat: VisibleMaterialLike): boolean {
  if (!isObjectRecord(mat)) {
    return false;
  }
  return hasCustomTslNodes(mat) || mat['map'] != null;
}

function hasUnseenHeavyHiddenTargets(scene: THREE.Object3D, opaqueOnly: boolean): boolean {
  const seenVariants = new Set<string>();
  const collectVisible = (obj: THREE.Object3D): void => {
    if (!obj.visible || !hasPositionAttribute(obj)) {
      return;
    }
    for (const mat of readObjectMaterials(obj)) {
      if (mat.visible && (!opaqueOnly || mat.transparent !== true)) {
        seenVariants.add(meshVariantKey(obj, mat));
      }
    }
    for (const child of obj.children) {
      collectVisible(child);
    }
  };
  collectVisible(scene);

  const searchHidden = (obj: THREE.Object3D, ancestorHidden: boolean): boolean => {
    if (obj.userData['sceneLayerId'] !== undefined && !obj.visible) {
      return false;
    }
    if (!hasPositionAttribute(obj)) {
      return false;
    }
    const selfHidden = ancestorHidden || !obj.visible;
    for (const mat of readObjectMaterials(obj)) {
      if (opaqueOnly && mat.transparent === true) {
        continue;
      }
      if ((selfHidden || !mat.visible) && isHeavyHiddenPrewarmMaterial(mat)) {
        if (!seenVariants.has(meshVariantKey(obj, mat))) {
          return true;
        }
      }
    }
    for (const child of obj.children) {
      if (searchHidden(child, selfHidden)) {
        return true;
      }
    }
    return false;
  };
  return searchHidden(scene, false);
}

function revealUniqueHiddenBattlePrewarmTargets(
  scene: THREE.Object3D,
  opaqueOnly = false,
): () => void {
  const seenVariants = new Set<string>();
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
      if (mat.visible && (!opaqueOnly || mat.transparent !== true)) {
        seenVariants.add(meshVariantKey(obj, mat));
      }
    }
    for (const child of obj.children) {
      collectVisible(child);
    }
  };
  collectVisible(scene);

  // 2. Select at most ONE representative hidden mesh per unseen heavy shader variant
  //    (custom TSL NodeMaterial graphs and textured glyph materials), skipping trivial
  //    flat unlit primitives, debug-hidden `sceneLayerId` layers, and empty geometries.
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
        if (opaqueOnly && mat.transparent === true) {
          continue;
        }
        if (!isHeavyHiddenPrewarmMaterial(mat)) {
          continue;
        }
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
        if (opaqueOnly && mat.transparent === true) {
          continue;
        }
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

function canWarmBattle(gl: StageRenderer): gl is WebGPURenderer {
  const kind = getRendererBackendKind(gl);
  return kind === 'webgpu' || (kind === 'webgl-fallback' && usesSynchronousWebGLLinks(gl));
}

export async function prewarmBattleGroupAsync(
  gl: StageRenderer,
  battleScene: THREE.Scene,
  camera: THREE.Camera,
  options: PrewarmBattleOptions,
): Promise<BattlePrewarmResult> {
  const cancelled = (): boolean =>
    options.signal?.aborted === true || options.canStart?.() === false || isRendererContextLost(gl);
  if (cancelled()) return 'cancelled';
  if (options.software) return 'skipped-software';
  if (!canWarmBattle(gl)) return 'skipped-webgl';
  if (!isRendererInitialized(gl)) return 'degraded';

  // The bridge camera can hide every landmark while the battle is detached.
  // Submit their canvas copies before the first shadow passes fill the queue.
  const maps = new Set<THREE.Texture>();
  battleScene.traverse((object) => {
    if (object instanceof THREE.Sprite && object.material.map instanceof THREE.CanvasTexture) {
      maps.add(object.material.map);
    }
  });
  for (const map of maps) gl.initTexture(map);

  // Two-phase priority prewarm during Deploy Dive:
  // 1. Always compile all tick-0 arrival-critical visible meshes across BOTH
  //    `[scenePass, normalPre]` FIRST so `normalPre` (`ScatterStandard` / `FtdStandard`)
  //    never gets starved behind hidden overlays or cut off by `STAGE_COMPILE_SAFETY_CAP_MS`.
  // 2. On native WebGPU, unless disabled, compile one deduplicated
  //    representative per unseen heavy hidden variant (custom TSL `NodeMaterial`s and
  //    textured glyph materials across `GhostPreview`, `CommandOrderLayer`,
  //    `LogisticsOverlay`, `SelectionHighlightLayer`, `CaptureLayer` arc, `MemoryLayer`,
  //    `RoadLayer`, `RoadWorksLayer`, and roof glyphs).
  // The r187 scheduler yields between programs, even on hardware WebGL2
  // with synchronous links. Limit that path to visible arrival materials.
  const native = getRendererBackendKind(gl) === 'webgpu';
  const includeHidden = native && options.includeHiddenLayers !== false;
  const scenePass = getRenderPipeline(gl)?.scenePass;
  const targets = getPrewarmPassNodes(gl);
  const passes = targets.length > 0 ? targets : [null];
  for (const hidden of includeHidden ? [false, true] : [false]) {
    for (const passNode of passes) {
      if (cancelled()) return 'cancelled';
      const opaqueOnly = passNode !== null && !passNode.transparent;
      if (hidden && !hasUnseenHeavyHiddenTargets(battleScene, opaqueOnly)) continue;
      let restore: (() => void) | undefined;
      const compiled = await compileWithPassNodeAsync(gl, battleScene, camera, null, passNode, {
        signal: options.signal,
        canStart: options.canStart,
        beforeSyncCompile: () => {
          restore = hidden
            ? revealUniqueHiddenBattlePrewarmTargets(battleScene, opaqueOnly)
            : disableVisibleFrustumCulling(battleScene);
        },
        afterSyncCompile: () => restore?.(),
      });
      if (cancelled()) return 'cancelled';
      if (!compiled) return 'degraded';
    }
    if (!hidden && native && scenePass) {
      await prewarmBattleShadows(gl, battleScene, scenePass, cancelled, options.signal);
      if (cancelled()) return 'cancelled';
    }
  }
  return 'compiled';
}

// Tactical view skips the normal pre-pass. Compile its visible color variants
// off the input path, without ever revealing hidden overlays in the live scene.
export function scheduleTacticalPrewarm(
  gl: StageRenderer,
  scene: THREE.Scene,
): (() => void) | undefined {
  if (!canWarmBattle(gl) || typeof requestIdleCallback !== 'function') return;

  const abort = new AbortController();
  const canStart = (): boolean => {
    const stage = useHubStageStore.getState();
    const landed = stage.screen === 'match' && stage.transition.kind === 'idle';
    const arriving =
      stage.transition.kind === 'deploy-dive' && stageCameraOwnerState.owner === 'battle';
    return (
      !abort.signal.aborted && (landed || arriving) && useCameraStore.getState().mode === 'spectate'
    );
  };
  const idle = requestIdleCallback(() => {
    const pass = getRenderPipeline(gl)?.scenePass;
    if (!canStart() || !pass || pass.scene !== scene) return;
    let restore: (() => void) | undefined;
    void compileWithPassNodeAsync(gl, scene, getSceneCameras(gl).ortho, null, pass, {
      signal: abort.signal,
      canStart: () =>
        canStart() && getRenderPipeline(gl)?.scenePass === pass && pass.scene === scene,
      beforeSyncCompile: () => {
        restore = disableVisibleFrustumCulling(scene);
      },
      afterSyncCompile: () => restore?.(),
    }).catch(() => {
      // Optional variants can still compile on their first draw.
    });
  });
  return () => {
    abort.abort();
    cancelIdleCallback(idle);
  };
}
