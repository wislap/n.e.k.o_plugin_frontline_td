// Scene lighting + renderer setup: hemisphere fill, camera-fitted texel-snapped
// shadow-casting sun, rim light, and PMREM sky environment.
// GPU/state changes are applied in effects and per-frame hooks.
import { useEffect, useLayoutEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { visibleGroundHeight } from '../../client/camera-math';
import { useCameraStore } from '../../client/camera-store';
import { isCaptureMode } from '../../client/capture-mode';
import { useUiStore } from '../../client/ui-store';
import { cameraTransitionState } from '../camera-transition';
import { activeSceneCameraRef } from '../composer-ref';
import {
  requestShadowRefresh,
  setLightsShadowRefresh,
  type StageRenderer,
} from '../stage-renderer';
import { stageMaterializeState } from '../stage-transition-state';
import type { SceneLayerProps } from '../scene';
import { getBattleSkyEnvTexture } from './battle-env';
import { isSoftwareRenderer } from './software-gl';
import { HUB_SPACE_BG_HEX } from './stage-tone';
import { VISUAL } from './visual';
import type { RenderVisual } from './visual';

const SHADOW_MAP_SIZE = 1536;
const SHADOW_MIN_HALF_EXTENT = 28;
const SHADOW_MAX_DIAG_RATIO = 0.62;
const SHADOW_UPWIND_CASTER_MARGIN = 22;
const SHADOW_TACTICAL_SOFTEN = 0.68;
const MAX_PMREM_ENV_RETRIES = 60;
const CSM_PERSP_MAX_FAR = 165;
const CSM_ORTHO_MAX_FAR = 260;
const CSM_NEAR_CASCADE_RANGE = 44;

// Module-scope scratch vectors for zero-allocation per-frame shadow texel snapping.
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const scratchSunDir = new THREE.Vector3();
const scratchLightRight = new THREE.Vector3();
const scratchLightUp = new THREE.Vector3();
const scratchFocus = new THREE.Vector3();
let holoVoidColor: THREE.Color | null = null;
let tacticalBgColor: THREE.Color | null = null;
const cachedHexColors = new Map<string, THREE.Color>();

function getCachedColor(hex: string): THREE.Color {
  let color = cachedHexColors.get(hex);
  if (color === undefined) {
    color = new THREE.Color(hex);
    cachedHexColors.set(hex, color);
  }
  return color;
}

// Renderer/scene mutations live in module-scope helpers: the react-compiler
// lint treats hook-derived objects as immutable, so the writes happen inside
// plain functions whose params are not tracked (same pattern as the fog
// texture upload in FogOfWar). gl.shadowMap is owned by PersistentStage /
// HubSceneSetup so mounting/unmounting BattleScene never toggles Hub shadows.
function applyPmremEnvironment(
  gl: StageRenderer,
  scene: THREE.Scene,
  theme: RenderVisual,
): (() => void) | null {
  const envTex = getBattleSkyEnvTexture(gl, theme);
  if (envTex === null) {
    return null;
  }
  const prev = scene.environment;
  const prevIntensity = scene.environmentIntensity;
  scene.environment = envTex;
  scene.environmentIntensity = 0.56;
  return () => {
    scene.environment = prev;
    scene.environmentIntensity = prevIntensity;
  };
}

function dawnMixFactor(materialize: number): number {
  const t = Math.max(0, Math.min(1, (materialize - 0.18) / (0.82 - 0.18)));
  return t * t * (3 - 2 * t);
}

function resolveDaylightBgColor(
  bottomBgColor: string,
  horizonBgColor: string,
  out: THREE.Color,
): void {
  const bottom = getCachedColor(bottomBgColor);
  const horizon = getCachedColor(horizonBgColor);
  out.copy(bottom).lerp(horizon, 0.85);
}

function updateSceneBackground(
  scene: THREE.Scene,
  bottomBgColor: string,
  horizonBgColor: string,
): void {
  if (scene.fog !== null) {
    scene.fog = null;
  }
  if (scene.background instanceof THREE.Color) {
    resolveDaylightBgColor(bottomBgColor, horizonBgColor, scene.background);
    const blend = cameraTransitionState.blend;
    if (blend > 0.001) {
      const tacCol = (tacticalBgColor ??= new THREE.Color('#1f2830'));
      scene.background.lerp(tacCol, Math.min(1, blend * 1.35));
    }
    const dawn = dawnMixFactor(stageMaterializeState.value);
    if (dawn < 0.999) {
      const voidCol = (holoVoidColor ??= new THREE.Color(HUB_SPACE_BG_HEX));
      scene.background.lerp(voidCol, 1 - dawn);
    }
  }
}

function computeFittedShadowHalfExtent(diag: number, aspect: number): number {
  const camState = useCameraStore.getState();
  const visibleH = visibleGroundHeight(camState.mode, camState.zoom, camState.pitchOffsetDeg);
  const visibleHalf = visibleH * Math.max(1, aspect) * 0.5;
  const clamped = Math.min(
    diag * SHADOW_MAX_DIAG_RATIO,
    Math.max(SHADOW_MIN_HALF_EXTENT, visibleHalf),
  );
  return clamped + SHADOW_UPWIND_CASTER_MARGIN;
}

function syncFittedShadowBox(
  light: THREE.DirectionalLight | null,
  target: THREE.Object3D,
  sunDir: readonly [number, number, number],
  mapWidth: number,
  mapHeight: number,
  diag: number,
  aspect: number,
): void {
  if (light === null) {
    return;
  }
  const camState = useCameraStore.getState();
  const focusX = Math.min(mapWidth, Math.max(0, camState.center.x));
  const focusZ = Math.min(mapHeight, Math.max(0, camState.center.y));
  const halfExtent = computeFittedShadowHalfExtent(diag, aspect);
  const texelSize = (halfExtent * 2) / SHADOW_MAP_SIZE;

  // Orthonormal light-view basis matching Three.js Matrix4.lookAt(eye, target, WORLD_UP).
  scratchSunDir.set(sunDir[0], sunDir[1], sunDir[2]).normalize();
  scratchLightRight.crossVectors(WORLD_UP, scratchSunDir);
  if (scratchLightRight.lengthSq() < 1e-6) {
    scratchLightRight.set(1, 0, 0);
  } else {
    scratchLightRight.normalize();
  }
  scratchLightUp.crossVectors(scratchSunDir, scratchLightRight).normalize();

  scratchFocus.set(focusX, 0, focusZ);
  const u = scratchFocus.dot(scratchLightRight);
  const v = scratchFocus.dot(scratchLightUp);
  const w = scratchFocus.dot(scratchSunDir);
  const uSnapped = Math.round(u / texelSize) * texelSize;
  const vSnapped = Math.round(v / texelSize) * texelSize;

  target.position
    .set(0, 0, 0)
    .addScaledVector(scratchLightRight, uSnapped)
    .addScaledVector(scratchLightUp, vSnapped)
    .addScaledVector(scratchSunDir, w);
  target.updateMatrixWorld();

  const lightDist = Math.max(60, halfExtent * 2.0);
  light.position.copy(target.position).addScaledVector(scratchSunDir, lightDist);
  light.updateMatrixWorld();

  const shadowCam = light.shadow.camera;
  const near = 2;
  const far = Math.max(120, halfExtent * 4.0);
  if (
    Math.abs(shadowCam.right - halfExtent) > 1e-4 ||
    Math.abs(shadowCam.left + halfExtent) > 1e-4 ||
    Math.abs(shadowCam.top - halfExtent) > 1e-4 ||
    Math.abs(shadowCam.bottom + halfExtent) > 1e-4 ||
    Math.abs(shadowCam.near - near) > 1e-4 ||
    Math.abs(shadowCam.far - far) > 1e-4
  ) {
    shadowCam.left = -halfExtent;
    shadowCam.right = halfExtent;
    shadowCam.top = halfExtent;
    shadowCam.bottom = -halfExtent;
    shadowCam.near = near;
    shadowCam.far = far;
    shadowCam.updateProjectionMatrix();
  }
}

function initSunLightRig(
  light: THREE.DirectionalLight,
  target: THREE.Object3D,
  initialSunPos: readonly [number, number, number],
  initialExtent: number,
  castShadow: boolean,
): void {
  light.castShadow = castShadow;
  light.target = target;
  light.position.set(initialSunPos[0], initialSunPos[1], initialSunPos[2]);
  light.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
  light.shadow.bias = -0.00015;
  light.shadow.normalBias = 0.008;
  light.shadow.camera.left = -initialExtent;
  light.shadow.camera.right = initialExtent;
  light.shadow.camera.top = initialExtent;
  light.shadow.camera.bottom = -initialExtent;
  light.shadow.camera.near = 2;
  light.shadow.camera.far = Math.max(120, initialExtent * 4.0);
  light.shadow.camera.updateProjectionMatrix();
}

function syncSunShadowState(light: THREE.DirectionalLight, castShadow: boolean): void {
  if (light.castShadow !== castShadow) {
    light.castShadow = castShadow;
  }
}

function syncShadowTransition(
  gl: StageRenderer,
  light: THREE.DirectionalLight | null,
  csmNode: CSMShadowNode | null,
  shadowsOn: boolean,
  blend: number,
): void {
  if (light === null) {
    return;
  }
  const targetInt = shadowsOn ? 1 - blend * SHADOW_TACTICAL_SOFTEN : 0;
  if (Math.abs(light.shadow.intensity - targetInt) > 1e-4) {
    light.shadow.intensity = targetInt;
  }
  if (csmNode !== null) {
    const cascadeLights = csmNode.lights;
    for (let i = 0; i < cascadeLights.length; i++) {
      const cl = cascadeLights[i];
      if (cl === undefined || cl.shadow === undefined) continue;
      if (Math.abs(cl.shadow.intensity - targetInt) > 1e-4) {
        cl.shadow.intensity = targetInt;
      }
      if (cl.shadow.autoUpdate !== shadowsOn) {
        cl.shadow.autoUpdate = shadowsOn;
        if (shadowsOn) {
          cl.shadow.needsUpdate = true;
        }
      }
    }
  }
  if (light.shadow.autoUpdate !== shadowsOn) {
    setLightsShadowRefresh([light], { autoUpdate: shadowsOn, needsUpdate: shadowsOn });
    if (shadowsOn) {
      requestShadowRefresh(gl, [light]);
    }
  }
}

interface CsmCamCache {
  cam: THREE.Camera | null;
  near: number;
  far: number;
  fov: number;
  aspect: number;
  isOrtho: boolean;
}

function syncCsmCamera(
  csmNode: CSMShadowNode | null,
  activeCam: THREE.Camera,
  cache: CsmCamCache,
): void {
  // Wait until CSMShadowNode.setup() has run _init(builder) (which requires camera === null
  // on first build); mutating csmNode.camera beforehand skips _init and leaves _shadowNodes empty.
  if (csmNode === null || csmNode.camera === null || csmNode.lights.length === 0) return;
  const isOrtho = activeCam instanceof THREE.OrthographicCamera;
  const near = 'near' in activeCam && typeof activeCam.near === 'number' ? activeCam.near : 0.1;
  const far = 'far' in activeCam && typeof activeCam.far === 'number' ? activeCam.far : 500;
  const fov = activeCam instanceof THREE.PerspectiveCamera ? activeCam.fov : 0;
  const aspect = activeCam instanceof THREE.PerspectiveCamera ? activeCam.aspect : 0;
  const maxFar = isOrtho ? CSM_ORTHO_MAX_FAR : CSM_PERSP_MAX_FAR;
  const camChanged =
    cache.cam !== activeCam ||
    cache.isOrtho !== isOrtho ||
    Math.abs(cache.near - near) > 0.25 ||
    Math.abs(cache.far - far) > 4.0 ||
    Math.abs(cache.fov - fov) > 0.5 ||
    Math.abs(cache.aspect - aspect) > 1e-3;
  if (!camChanged) return;
  cache.cam = activeCam;
  cache.isOrtho = isOrtho;
  cache.near = near;
  cache.far = far;
  cache.fov = fov;
  cache.aspect = aspect;
  csmNode.camera = activeCam;
  csmNode.maxFar = maxFar;
  if (csmNode.frustums.length > 0 || csmNode.mainFrustum !== null) {
    csmNode.updateFrustums();
  }
}

function applySceneBackground(scene: THREE.Scene, bottomBg: string, horizonBg: string): () => void {
  const prev = scene.background;
  const prevFog = scene.fog;
  const dawn = dawnMixFactor(stageMaterializeState.value);
  const bgColor = new THREE.Color();
  resolveDaylightBgColor(bottomBg, horizonBg, bgColor);
  if (dawn < 0.999) {
    bgColor.lerp(new THREE.Color(HUB_SPACE_BG_HEX), 1 - dawn);
  }
  scene.background = bgColor;
  scene.fog = null;
  return () => {
    scene.background = prev;
    scene.fog = prevFog;
  };
}

function attachCsmShadowNode(light: THREE.DirectionalLight, csmNode: CSMShadowNode | null): void {
  if (csmNode !== null) {
    light.shadow.shadowNode = csmNode;
  } else {
    Reflect.deleteProperty(light.shadow, 'shadowNode');
  }
}

function detachCsmShadowNode(light: THREE.DirectionalLight, csmNode: CSMShadowNode | null): void {
  if (light.shadow.shadowNode === csmNode) {
    Reflect.deleteProperty(light.shadow, 'shadowNode');
  }
  csmNode?.dispose();
}

export function SceneLighting({ ctx }: SceneLayerProps) {
  const { width: mapWidth, height: mapHeight } = ctx.map.grid;
  const theme = VISUAL;
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const size = useThree((s) => s.size);
  const { lighting } = theme;
  // Debug-panel render-cost toggle: drops the sun's shadow pass.
  const shadows = useUiStore((s) => s.renderCost.shadows);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);
  const effectiveShadows = lighting.shadow && shadows && !software;

  // PMREM environment from the procedural sky: MeshStandardMaterials pick
  // up ambient/reflection light from scene.environment. Skipped on
  // non-capture software rasterizers to avoid ~40 cubeUV taps per pixel.
  useLayoutEffect(() => {
    if (software) {
      return;
    }
    let cancelled = false;
    let restoreEnv = applyPmremEnvironment(gl, scene, theme);
    if (restoreEnv !== null) {
      return restoreEnv;
    }
    let raf = 0;
    let attempts = 0;
    const retry = (): void => {
      if (cancelled) return;
      restoreEnv = applyPmremEnvironment(gl, scene, theme);
      if (restoreEnv === null && attempts < MAX_PMREM_ENV_RETRIES) {
        attempts += 1;
        raf = requestAnimationFrame(retry);
      }
    };
    raf = requestAnimationFrame(retry);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      restoreEnv?.();
    };
  }, [gl, scene, theme, software]);

  const diag = Math.hypot(mapWidth, mapHeight);
  const aspect = size.height > 0 ? size.width / size.height : 16 / 9;

  useLayoutEffect(() => {
    return applySceneBackground(scene, theme.background.bottom, theme.background.horizon);
  }, [scene, theme.background.bottom, theme.background.horizon]);

  // The light target must live in the scene graph for its matrix to update.
  const target = useMemo(() => new THREE.Object3D(), []);
  const cx = mapWidth / 2;
  const cz = mapHeight / 2;
  const initialTargetPos = useMemo((): [number, number, number] => [cx, 0, cz], [cx, cz]);
  const initialExtent = useMemo(
    () =>
      Math.min(diag * SHADOW_MAX_DIAG_RATIO, Math.max(SHADOW_MIN_HALF_EXTENT, 26)) +
      SHADOW_UPWIND_CASTER_MARGIN,
    [diag],
  );
  const initialSunPos = useMemo((): [number, number, number] => {
    const dir = new THREE.Vector3(
      lighting.sunDir[0],
      lighting.sunDir[1],
      lighting.sunDir[2],
    ).normalize();
    const dist = Math.max(60, initialExtent * 2.0);
    return [cx + dir.x * dist, dir.y * dist, cz + dir.z * dist];
  }, [cx, cz, initialExtent, lighting.sunDir]);
  const rimPos: [number, number, number] = [
    cx + lighting.rimDir[0] * diag,
    lighting.rimDir[1] * diag,
    cz + lighting.rimDir[2] * diag,
  ];

  const sunLight = useMemo(
    () => new THREE.DirectionalLight(lighting.sunColor, lighting.sunIntensity),
    [lighting.sunColor, lighting.sunIntensity],
  );

  // 2-cascade CSM: Cascade 0 delivers crisp near contact shadows (~0..44m),
  // Cascade 1 delivers wide ~165m perspective (~260m ortho) terrain/outpost coverage.
  const csmNode = useMemo(() => {
    if (!effectiveShadows) return null;
    const csm = new CSMShadowNode(sunLight, {
      cascades: 2,
      maxFar: CSM_PERSP_MAX_FAR,
      lightMargin: 90,
      mode: 'custom',
      customSplitsCallback: (_cascades, near, far, breaks) => {
        const span = Math.max(1e-3, far - near);
        if (far > 230) {
          breaks.push(0.5, 1);
          return;
        }
        breaks.push(Math.min(0.45, Math.max(0.15, CSM_NEAR_CASCADE_RANGE / span)), 1);
      },
    });
    csm.fade = true;
    return csm;
  }, [sunLight, effectiveShadows]);

  const csmCache = useMemo<CsmCamCache>(
    () => ({ cam: null, near: 0, far: 0, fov: 0, aspect: 0, isOrtho: false }),
    [],
  );

  useLayoutEffect(() => {
    attachCsmShadowNode(sunLight, csmNode);
    return () => {
      detachCsmShadowNode(sunLight, csmNode);
    };
  }, [sunLight, csmNode]);

  useEffect(() => {
    return () => {
      sunLight.dispose();
    };
  }, [sunLight]);

  useLayoutEffect(() => {
    initSunLightRig(sunLight, target, initialSunPos, initialExtent, effectiveShadows);
    syncFittedShadowBox(sunLight, target, lighting.sunDir, mapWidth, mapHeight, diag, aspect);
  }, [
    sunLight,
    target,
    initialSunPos,
    initialExtent,
    effectiveShadows,
    lighting.sunDir,
    mapWidth,
    mapHeight,
    diag,
    aspect,
  ]);

  // Sync background, fitted texel-snapped shadow box, CSM frustums, and
  // directional shadow intensity/autoUpdate with the per-frame camera state.
  useFrame(({ camera }) => {
    updateSceneBackground(scene, theme.background.bottom, theme.background.horizon);
    syncSunShadowState(sunLight, effectiveShadows);
    syncFittedShadowBox(sunLight, target, lighting.sunDir, mapWidth, mapHeight, diag, aspect);
    syncCsmCamera(csmNode, activeSceneCameraRef.current ?? camera, csmCache);
    syncShadowTransition(gl, sunLight, csmNode, effectiveShadows, cameraTransitionState.blend);
  });

  return (
    <group>
      <primitive object={target} position={initialTargetPos} />
      <hemisphereLight args={[lighting.hemiSky, lighting.hemiGround, lighting.hemiIntensity]} />
      <primitive object={sunLight} />
      <directionalLight
        position={rimPos}
        intensity={lighting.rimIntensity}
        color={lighting.rimColor}
      />
    </group>
  );
}
