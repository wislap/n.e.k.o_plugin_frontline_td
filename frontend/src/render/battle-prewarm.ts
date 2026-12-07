// Non-blocking shader pre-compilation for Level-3 Battle layers:
// synthesizes a lightweight targetScene whose shader-affecting state (lights,
// shadow count, fog, cached PMREM environment, and active RenderPipeline
// scenePass renderTarget + MRT + contextNode) matches SceneLighting +
// PostEffects, then runs gl.compileAsync(...) while the battle group is still
// hidden during Deploy Dive.
import * as THREE from 'three';
import { renderPipelineRef } from './composer-ref';
import {
  compileWithPassNodeAsync,
  getRendererBackendKind,
  isRendererInitialized,
  isWebGPURenderer,
  subscribeRendererLoss,
  type StageRenderer,
} from './stage-renderer';
import { getBattleSkyEnvTexture } from './theme/battle-env';
import type { RenderVisual } from './theme/visual';

export interface PrewarmBattleOptions {
  readonly theme: RenderVisual;
  readonly shadows: boolean;
  readonly software: boolean;
  readonly signal?: AbortSignal | undefined;
}

interface CachedTargetScene {
  readonly scene: THREE.Scene;
  readonly sun: THREE.DirectionalLight;
}

const targetSceneByRenderer = new WeakMap<StageRenderer, CachedTargetScene>();
const contextLossBound = new WeakSet<StageRenderer>();

export function buildBattlePrewarmTargetScene(
  gl: StageRenderer,
  theme: RenderVisual,
  effectiveShadows: boolean,
): THREE.Scene {
  const existing = targetSceneByRenderer.get(gl);
  if (existing !== undefined) {
    existing.sun.castShadow = effectiveShadows;
    existing.scene.environment = getBattleSkyEnvTexture(gl, theme);
    return existing.scene;
  }

  const scene = new THREE.Scene();
  const { lighting, background } = theme;
  if (background.haze !== '') {
    scene.fog = new THREE.Fog(new THREE.Color(background.haze), 10, 100);
  }
  scene.environment = getBattleSkyEnvTexture(gl, theme);
  scene.environmentIntensity = 1;

  const hemi = new THREE.HemisphereLight(
    lighting.hemiSky,
    lighting.hemiGround,
    lighting.hemiIntensity,
  );
  const sun = new THREE.DirectionalLight(lighting.sunColor, lighting.sunIntensity);
  sun.position.set(lighting.sunDir[0] * 40, lighting.sunDir[1] * 40, lighting.sunDir[2] * 40);
  sun.castShadow = effectiveShadows;
  sun.shadow.mapSize.set(2048, 2048);

  const rim = new THREE.DirectionalLight(lighting.rimColor, lighting.rimIntensity);
  rim.position.set(lighting.rimDir[0] * 40, lighting.rimDir[1] * 40, lighting.rimDir[2] * 40);

  scene.add(hemi, sun, rim);

  targetSceneByRenderer.set(gl, { scene, sun });

  if (!contextLossBound.has(gl)) {
    contextLossBound.add(gl);
    subscribeRendererLoss(gl, {
      onLost: () => {
        targetSceneByRenderer.delete(gl);
      },
    });
  }

  return scene;
}

function collectShadowWarmupGroup(battleGroup: THREE.Object3D): {
  group: THREE.Group;
  dispose: () => void;
} {
  const group = new THREE.Group();
  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];

  const unitGeo = new THREE.BoxGeometry(1, 1, 1);
  disposableGeos.push(unitGeo);
  const baseDepthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  disposableMats.push(baseDepthMat);

  group.add(new THREE.Mesh(unitGeo, baseDepthMat));
  group.add(new THREE.InstancedMesh(unitGeo, baseDepthMat, 1));

  const seenCustomDepth = new Set<THREE.Material>();
  battleGroup.traverse((obj) => {
    const customMat = obj.customDepthMaterial;
    if (customMat !== undefined && !seenCustomDepth.has(customMat)) {
      seenCustomDepth.add(customMat);
      if (obj instanceof THREE.InstancedMesh) {
        group.add(new THREE.InstancedMesh(unitGeo, customMat, 1));
      } else {
        group.add(new THREE.Mesh(unitGeo, customMat));
      }
    }
  });

  return {
    group,
    dispose: () => {
      for (const geo of disposableGeos) geo.dispose();
      for (const mat of disposableMats) mat.dispose();
    },
  };
}

type LegacyCompileRenderer = THREE.WebGLRenderer & {
  compileAsync?: (
    scene: THREE.Object3D,
    camera: THREE.Camera,
    targetScene?: THREE.Scene,
  ) => Promise<unknown>;
  compile?: (scene: THREE.Object3D, camera: THREE.Camera, targetScene?: THREE.Scene) => void;
};

function startLegacyCompile(
  gl: LegacyCompileRenderer,
  scene: THREE.Object3D,
  camera: THREE.Camera,
  targetScene: THREE.Scene,
): Promise<unknown> | null {
  if (typeof gl.compileAsync === 'function') {
    return gl.compileAsync(scene, camera, targetScene);
  }
  if (typeof gl.compile === 'function') {
    gl.compile(scene, camera, targetScene);
  }
  return null;
}

export async function prewarmBattleGroupAsync(
  gl: StageRenderer,
  battleGroup: THREE.Object3D,
  camera: THREE.Camera,
  options: PrewarmBattleOptions,
): Promise<void> {
  if (options.software || options.signal?.aborted === true) {
    return;
  }

  if (isWebGPURenderer(gl)) {
    // WebGLBackend fallback compiles GLSL synchronously against a synthetic
    // targetScene missing live scene lights/prePass, freezing Deploy Dive for >3s.
    if (!isRendererInitialized(gl) || getRendererBackendKind(gl) === 'webgl-fallback') {
      return;
    }
    const effectiveShadows = options.theme.lighting.shadow && options.shadows && !options.software;
    const targetScene = buildBattlePrewarmTargetScene(gl, options.theme, effectiveShadows);
    // WebGPURenderer uses ShadowNode (never MeshDepthMaterial) and requires matching
    // PassNode MRT/contextNode alongside renderTarget during pipeline pre-compilation.
    const scenePass = renderPipelineRef.current?.scenePass ?? null;
    await compileWithPassNodeAsync(gl, battleGroup, camera, targetScene, scenePass);
    return;
  }

  const legacy: LegacyCompileRenderer = gl;
  if (typeof legacy.compileAsync !== 'function' && typeof legacy.compile !== 'function') {
    return;
  }

  const effectiveShadows = options.theme.lighting.shadow && options.shadows && !options.software;
  const targetScene = buildBattlePrewarmTargetScene(gl, options.theme, effectiveShadows);
  const shadowWarmup = effectiveShadows ? collectShadowWarmupGroup(battleGroup) : null;
  const rawTarget = renderPipelineRef.current?.scenePass.renderTarget ?? null;
  const legacyTarget = rawTarget instanceof THREE.WebGLRenderTarget ? rawTarget : null;
  const prevRt = gl.getRenderTarget();
  const promises: Promise<unknown>[] = [];

  try {
    if (legacyTarget !== null) {
      gl.setRenderTarget(legacyTarget);
    }
    const mainPromise = startLegacyCompile(legacy, battleGroup, camera, targetScene);
    if (mainPromise !== null) promises.push(mainPromise);

    if (shadowWarmup !== null) {
      // Shadow depth renders to a dedicated shadow target rather than the main scene target.
      gl.setRenderTarget(prevRt);
      const shadowPromise = startLegacyCompile(legacy, shadowWarmup.group, camera, targetScene);
      if (shadowPromise !== null) promises.push(shadowPromise);
    }
  } finally {
    gl.setRenderTarget(prevRt);
  }

  try {
    if (promises.length > 0) {
      await Promise.all(promises);
    }
  } finally {
    shadowWarmup?.dispose();
  }
}
