// Scene lighting + renderer setup: hemisphere fill, shadow-casting sun
// fitted to the map bounds, rim light, PMREM sky
// environment. GPU/state changes are applied in effects.
import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { isCaptureMode } from '../../client/capture-mode';
import { useUiStore } from '../../client/ui-store';
import { cameraTransitionState } from '../camera-transition';
import { stageMaterializeState } from '../stage-transition-state';
import type { SceneLayerProps } from '../scene';
import { getBattleSkyEnvTexture } from './battle-env';
import { isSoftwareRenderer } from './software-gl';
import { TACTICAL_BG } from './ThemeBackground';
import { VISUAL } from './visual';
import type { RenderVisual } from './visual';

const SHADOW_MAP_SIZE = 2048;
const SHADOW_MARGIN = 1.15;

// Renderer/scene mutations live in module-scope helpers: the react-compiler
// lint treats hook-derived objects as immutable, so the writes happen inside
// plain functions whose params are not tracked (same pattern as the fog
// texture upload in FogOfWar).
function applyRendererSettings(gl: THREE.WebGLRenderer, enableShadowMap: boolean): () => void {
  const prev = {
    shadow: gl.shadowMap.enabled,
    shadowType: gl.shadowMap.type,
    shadowAutoUpdate: gl.shadowMap.autoUpdate,
    onShaderError: gl.debug.onShaderError,
  };
  gl.shadowMap.enabled = enableShadowMap;
  gl.shadowMap.type = THREE.PCFShadowMap;
  // One-line shader failure marker: the e2e console listener turns any
  // console.error into a test failure, so a broken program can never ship
  // silently (three's default report is multi-line and buries the cause).
  gl.debug.onShaderError = (
    _ctx: WebGLRenderingContext,
    program: WebGLProgram,
    vertexShader: WebGLShader,
    fragmentShader: WebGLShader,
  ) => {
    const firstLine = (log: string | null): string => (log ?? '').trim().split('\n')[0] ?? '';
    const name = (program as unknown as { name?: string }).name ?? 'unnamed';
    console.error(
      `ShaderCompileError: ${name} | ${firstLine(_ctx.getProgramInfoLog(program))}` +
        ` | vertex: ${firstLine(_ctx.getShaderInfoLog(vertexShader))}` +
        ` | fragment: ${firstLine(_ctx.getShaderInfoLog(fragmentShader))}`,
    );
  };
  return () => {
    gl.shadowMap.enabled = prev.shadow;
    gl.shadowMap.type = prev.shadowType;
    gl.shadowMap.autoUpdate = prev.shadowAutoUpdate;
    gl.debug.onShaderError = prev.onShaderError;
  };
}

function applyPmremEnvironment(
  gl: THREE.WebGLRenderer,
  scene: THREE.Scene,
  theme: RenderVisual,
): () => void {
  const prev = scene.environment;
  const prevIntensity = scene.environmentIntensity;
  scene.environment = getBattleSkyEnvTexture(gl, theme);
  scene.environmentIntensity = 1;
  return () => {
    scene.environment = prev;
    scene.environmentIntensity = prevIntensity;
  };
}

// Per-frame haze gate: the horizon fog is a 3D-spectate effect. At
// tactical height the whole map sits inside the fog range and washes out
// to paper, so near/far are pushed out of range and fog color dims toward
// dark tactical slate as blend approaches 1. During Dolly-Zoom, +extraDist
// cancels the telephoto pullback so fog never washes out mid-transition.
// Module-scope so the react-compiler immutability rule does not track the
// hook-derived scene/renderer.
const TACTICAL_SCENE_FOG_HEX = '#141a18';
const HOLO_VOID_HEX = '#04070d';
let tacticalSceneFogColor: THREE.Color | null = null;
let baseSceneFogColor: THREE.Color | null = null;
let tacticalSceneBgColor: THREE.Color | null = null;
let baseSceneBgColor: THREE.Color | null = null;
let holoVoidColor: THREE.Color | null = null;

function dawnMixFactor(materialize: number): number {
  const t = Math.max(0, Math.min(1, (materialize - 0.18) / (0.82 - 0.18)));
  return t * t * (3 - 2 * t);
}

function updateSceneFog(
  scene: THREE.Scene,
  blend: number,
  extraDist: number,
  diag: number,
  nearF: number,
  farF: number,
  hazeColor: string,
  bottomBgColor: string,
  info2dActive: boolean,
  info2d: number,
): void {
  const voidCol = (holoVoidColor ??= new THREE.Color(HOLO_VOID_HEX));
  const dawn = dawnMixFactor(stageMaterializeState.value);
  if (scene.background instanceof THREE.Color) {
    const baseBg = (baseSceneBgColor ??= new THREE.Color());
    const tacticalBg = (tacticalSceneBgColor ??= new THREE.Color(TACTICAL_BG));
    baseBg.set(bottomBgColor);
    scene.background.copy(baseBg).lerp(tacticalBg, info2dActive ? info2d : 0);
    if (dawn < 0.999) {
      scene.background.lerp(voidCol, 1 - dawn);
    }
  }
  const fog = scene.fog;
  if (fog === null || !(fog instanceof THREE.Fog)) {
    return;
  }
  const inv = 1 / Math.max(0.02, 1 - blend);
  const near = diag * nearF * inv + extraDist;
  const far = diag * farF * inv + extraDist;
  if (Math.abs(fog.near - near) > 1e-3 || Math.abs(fog.far - far) > 1e-3) {
    fog.near = near;
    fog.far = far;
  }
  if (hazeColor !== '') {
    const colorBlend = info2dActive ? Math.min(1, blend * 1.6) : 0;
    const base = (baseSceneFogColor ??= new THREE.Color());
    const tactical = (tacticalSceneFogColor ??= new THREE.Color(TACTICAL_SCENE_FOG_HEX));
    base.set(hazeColor);
    fog.color.copy(base).lerp(tactical, colorBlend);
    if (dawn < 0.999) {
      fog.color.lerp(voidCol, 1 - dawn);
    }
  }
}

function syncShadowTransition(
  gl: THREE.WebGLRenderer,
  light: THREE.DirectionalLight | null,
  shadowsOn: boolean,
  blend: number,
): void {
  if (light !== null) {
    const targetInt = shadowsOn ? 1 - blend : 0;
    if (Math.abs(light.shadow.intensity - targetInt) > 1e-4) {
      light.shadow.intensity = targetInt;
    }
  }
  const auto = shadowsOn && (blend < 1 || light?.shadow.map === null);
  if (gl.shadowMap.autoUpdate !== auto) {
    gl.shadowMap.autoUpdate = auto;
    if (auto) {
      gl.shadowMap.needsUpdate = true;
    }
  }
}

function applySceneBackground(
  scene: THREE.Scene,
  haze: string,
  bottomBg: string,
  extent: number,
): () => void {
  const prev = scene.background;
  const prevFog = scene.fog;
  const dawn = dawnMixFactor(stageMaterializeState.value);
  const voidCol = new THREE.Color(HOLO_VOID_HEX);
  const bgColor = new THREE.Color(bottomBg);
  if (dawn < 0.999) {
    bgColor.lerp(voidCol, 1 - dawn);
  }
  scene.background = bgColor;
  if (haze !== '') {
    const fogColor = new THREE.Color(haze);
    if (dawn < 0.999) {
      fogColor.lerp(voidCol, 1 - dawn);
    }
    scene.fog = new THREE.Fog(fogColor, extent * 0.9, extent * 2.6);
  }
  return () => {
    scene.background = prev;
    scene.fog = prevFog;
  };
}

export function SceneLighting({ ctx }: SceneLayerProps) {
  const { width: mapWidth, height: mapHeight } = ctx.map.grid;
  const theme = VISUAL;
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const { lighting } = theme;
  // Debug-panel render-cost toggle: drops the sun's shadow pass.
  const shadows = useUiStore((s) => s.renderCost.shadows);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl.getContext()), [gl]);
  const effectiveShadows = lighting.shadow && shadows && !software;
  const sunRef = useRef<THREE.DirectionalLight>(null);

  useEffect(() => {
    return applyRendererSettings(gl, !software);
  }, [gl, software]);

  // PMREM environment from the procedural sky: MeshStandardMaterials pick
  // up ambient/reflection light from scene.environment. Skipped on
  // non-capture software rasterizers to avoid ~40 cubeUV taps per pixel.
  useEffect(() => {
    if (software) {
      return;
    }
    return applyPmremEnvironment(gl, scene, theme);
  }, [gl, scene, theme, software]);

  const diag = Math.hypot(mapWidth, mapHeight);

  useEffect(() => {
    return applySceneBackground(scene, theme.background.haze, theme.background.bottom, diag * 0.5);
  }, [scene, theme.background.haze, theme.background.bottom, diag]);

  // Sync fog range, fog tint, and directional shadow intensity/autoUpdate with
  // the per-frame camera transition state without toggling castShadow.
  useFrame(() => {
    updateSceneFog(
      scene,
      cameraTransitionState.blend,
      cameraTransitionState.extraDist,
      diag,
      theme.hazeNear,
      theme.hazeFar,
      theme.background.haze,
      theme.background.bottom,
      theme.info2d && useUiStore.getState().info2d,
      cameraTransitionState.info2d,
    );
    syncShadowTransition(gl, sunRef.current, effectiveShadows, cameraTransitionState.blend);
  });
  const cx = mapWidth / 2;
  const cz = mapHeight / 2;
  const sunPos: [number, number, number] = [
    cx + lighting.sunDir[0] * diag,
    lighting.sunDir[1] * diag,
    cz + lighting.sunDir[2] * diag,
  ];
  const rimPos: [number, number, number] = [
    cx + lighting.rimDir[0] * diag,
    lighting.rimDir[1] * diag,
    cz + lighting.rimDir[2] * diag,
  ];
  const extent = (diag / 2) * SHADOW_MARGIN;
  // The light target must live in the scene graph for its matrix to update.
  const target = useMemo(() => new THREE.Object3D(), []);

  return (
    <group>
      <primitive object={target} position={[cx, 0, cz]} />
      <hemisphereLight args={[lighting.hemiSky, lighting.hemiGround, lighting.hemiIntensity]} />
      <directionalLight
        ref={sunRef}
        position={sunPos}
        intensity={lighting.sunIntensity}
        color={lighting.sunColor}
        castShadow={effectiveShadows}
        target={target}
        shadow-mapSize={[SHADOW_MAP_SIZE, SHADOW_MAP_SIZE]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
        shadow-camera-left={-extent}
        shadow-camera-right={extent}
        shadow-camera-top={extent}
        shadow-camera-bottom={-extent}
        shadow-camera-near={1}
        shadow-camera-far={diag * 3}
      />
      <directionalLight
        position={rimPos}
        intensity={lighting.rimIntensity}
        color={lighting.rimColor}
      />
    </group>
  );
}
