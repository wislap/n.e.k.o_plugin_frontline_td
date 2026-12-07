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
  readonly hemi: THREE.HemisphereLight;
  readonly sun: THREE.DirectionalLight;
  readonly rim: THREE.DirectionalLight;
}

const targetSceneByRenderer = new WeakMap<StageRenderer, CachedTargetScene>();
const lossUnsubByRenderer = new WeakMap<StageRenderer, () => void>();

function disposeCachedTargetScene(cached: CachedTargetScene): void {
  cached.hemi.dispose();
  cached.sun.dispose();
  cached.rim.dispose();
  cached.scene.environment = null;
  cached.scene.clear();
}

export function disposeBattlePrewarmTargetScene(gl: StageRenderer): void {
  const cached = targetSceneByRenderer.get(gl);
  if (cached !== undefined) {
    disposeCachedTargetScene(cached);
    targetSceneByRenderer.delete(gl);
  }
  const unsubLoss = lossUnsubByRenderer.get(gl);
  if (unsubLoss !== undefined) {
    lossUnsubByRenderer.delete(gl);
    unsubLoss();
  }
}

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
  scene.environmentIntensity = 0.5;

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

  targetSceneByRenderer.set(gl, { scene, hemi, sun, rim });

  if (!lossUnsubByRenderer.has(gl)) {
    const unsubLoss = subscribeRendererLoss(gl, {
      onLost: () => {
        const cached = targetSceneByRenderer.get(gl);
        if (cached !== undefined) {
          disposeCachedTargetScene(cached);
          targetSceneByRenderer.delete(gl);
        }
      },
    });
    lossUnsubByRenderer.set(gl, unsubLoss);
  }

  return scene;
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

  if (!isWebGPURenderer(gl)) {
    return;
  }

  // WebGLBackend fallback compiles GLSL synchronously against a synthetic
  // targetScene missing live scene lights/prePass, freezing Deploy Dive for >3s.
  if (!isRendererInitialized(gl) || getRendererBackendKind(gl) === 'webgl-fallback') {
    return;
  }
  const effectiveShadows = options.theme.lighting.shadow && options.shadows && !options.software;
  const targetScene = buildBattlePrewarmTargetScene(gl, options.theme, effectiveShadows);
  // WebGPURenderer uses ShadowNode (never MeshDepthMaterial) and requires matching
  // PassNode MRT/contextNode alongside renderTarget during pipeline pre-compilation.
  // compileWithPassNodeAsync serializes per-renderer calls and temporarily reveals
  // hidden subtrees synchronously during DrawingPipeline.project() without presenting.
  const scenePass = renderPipelineRef.current?.scenePass ?? null;
  await compileWithPassNodeAsync(gl, battleGroup, camera, targetScene, scenePass, {
    signal: options.signal,
  });
}
