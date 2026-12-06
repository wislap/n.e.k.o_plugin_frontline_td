// Non-blocking WebGL shader pre-compilation for Level-3 Battle layers:
// synthesizes a lightweight targetScene whose shader-affecting state (lights,
// shadow count, fog, cached PMREM environment, and active EffectComposer render
// target) matches SceneLighting + PostEffects, then runs gl.compileAsync(...)
// while the battle group is still hidden during the Deploy Dive animation.
import * as THREE from 'three';
import { effectComposerRef } from './composer-ref';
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

const targetSceneByRenderer = new WeakMap<THREE.WebGLRenderer, CachedTargetScene>();
const contextLossBound = new WeakSet<THREE.WebGLRenderer>();

export function buildBattlePrewarmTargetScene(
  gl: THREE.WebGLRenderer,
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
    const canvas = gl.domElement as HTMLCanvasElement | null | undefined;
    if (canvas !== null && canvas !== undefined) {
      canvas.addEventListener(
        'webglcontextlost',
        () => {
          targetSceneByRenderer.delete(gl);
        },
        { once: true },
      );
    }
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

type RendererWithCompile = THREE.WebGLRenderer & {
  compileAsync?: (
    scene: THREE.Object3D,
    camera: THREE.Camera,
    targetScene?: THREE.Scene,
  ) => Promise<THREE.Object3D>;
  compile?: (scene: THREE.Object3D, camera: THREE.Camera, targetScene?: THREE.Scene) => void;
};

export async function prewarmBattleGroupAsync(
  gl: THREE.WebGLRenderer,
  battleGroup: THREE.Object3D,
  camera: THREE.Camera,
  options: PrewarmBattleOptions,
): Promise<void> {
  const renderer = gl as RendererWithCompile;
  const compileAsyncFn =
    typeof renderer.compileAsync === 'function' ? renderer.compileAsync.bind(renderer) : null;
  const compileSyncFn =
    typeof renderer.compile === 'function' ? renderer.compile.bind(renderer) : null;
  if (
    options.software ||
    options.signal?.aborted === true ||
    (compileAsyncFn === null && compileSyncFn === null)
  ) {
    return;
  }

  const effectiveShadows = options.theme.lighting.shadow && options.shadows && !options.software;
  const targetScene = buildBattlePrewarmTargetScene(gl, options.theme, effectiveShadows);
  const shadowWarmup = effectiveShadows ? collectShadowWarmupGroup(battleGroup) : null;

  const prevRt = gl.getRenderTarget();
  const composerRt = effectComposerRef.current?.inputBuffer ?? null;
  const promises: Promise<unknown>[] = [];

  try {
    if (composerRt !== null) {
      gl.setRenderTarget(composerRt);
    }
    if (compileAsyncFn !== null) {
      promises.push(compileAsyncFn(battleGroup, camera, targetScene));
    } else if (compileSyncFn !== null) {
      compileSyncFn(battleGroup, camera, targetScene);
    }
    if (shadowWarmup !== null) {
      // Shadow depth renders to a dedicated WebGLRenderTarget (not composer inputBuffer).
      gl.setRenderTarget(prevRt);
      if (compileAsyncFn !== null) {
        promises.push(compileAsyncFn(shadowWarmup.group, camera, targetScene));
      } else if (compileSyncFn !== null) {
        compileSyncFn(shadowWarmup.group, camera, targetScene);
      }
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
