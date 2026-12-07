// Background: a sky dome (vertical gradient) plus a far ground platform
// fading out radially toward the map edge. GPU objects are memoized and
// disposed on unmount (ADR 0050).
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { MeshBasicNodeMaterial, type UniformNode } from 'three/webgpu';
import {
  exp,
  float,
  length,
  max,
  mix,
  normalize,
  positionGeometry,
  positionWorld,
  smoothstep,
  uniform,
} from 'three/tsl';
import { useFrame } from '@react-three/fiber';
import { cameraTransitionState } from '../camera-transition';
import { stageMaterializeState } from '../stage-transition-state';
import type { SceneLayerProps } from '../scene';
import { useGpuResource } from '../use-gpu-resource';
import { HUB_SPACE_BG_HEX } from './stage-tone';
import { VISUAL } from './visual';
import type { RenderVisual } from './visual';

export const DOME_RADIUS = 380;
export const TACTICAL_BG = '#0c0f11';

interface TransitionUniforms {
  readonly uInfo2D: UniformNode<'float', number>;
  readonly uMaterialize: UniformNode<'float', number>;
}

interface DomeMaterial extends MeshBasicNodeMaterial {
  readonly uniforms: TransitionUniforms;
}

interface PlatformMaterial extends MeshBasicNodeMaterial {
  readonly uniforms: TransitionUniforms & {
    readonly uCenter: UniformNode<'vec2', THREE.Vector2>;
    readonly uRadius: UniformNode<'float', number>;
  };
}

function buildDomeMaterial(theme: RenderVisual): DomeMaterial {
  const bg = theme.background;
  const uTop = uniform(new THREE.Color(bg.top));
  const uHorizon = uniform(new THREE.Color(bg.horizon));
  const uBottom = uniform(new THREE.Color(bg.bottom));
  const uTacticalBg = uniform(new THREE.Color(TACTICAL_BG));
  const uHoloBg = uniform(new THREE.Color(HUB_SPACE_BG_HEX));
  const uInfo2D = uniform(0);
  const uMaterialize = uniform(1);

  const vDir = normalize(positionGeometry).toVarying('vDomeDir');
  const h = vDir.y;
  // Smooth three-stop gradient: a continuous bottom->top ramp plus a
  // wide gaussian horizon glow.
  const baseCol = mix(uBottom, uTop, smoothstep(-0.55, 0.8, h));
  const horizonCol = mix(baseCol, uHorizon, exp(h.mul(h).negate().mul(5.0)).mul(0.42));
  const tacticalCol = mix(horizonCol, uTacticalBg, uInfo2D);
  const colorNode = mix(uHoloBg, tacticalCol, smoothstep(0.18, 0.82, uMaterialize));

  const mat = new MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    colorNode,
  });

  return Object.assign(mat, { uniforms: { uInfo2D, uMaterialize } });
}

function buildPlatformMaterial(
  theme: RenderVisual,
  mapWidth: number,
  mapHeight: number,
): PlatformMaterial {
  const bg = theme.background;
  const uColor = uniform(new THREE.Color(bg.platform));
  const uFadeStart = uniform(bg.platformFadeStart);
  const uFadeEnd = uniform(bg.platformFadeEnd);
  const uCenter = uniform(new THREE.Vector2(0, 0));
  const uRadius = uniform(1);
  const uMapSize = uniform(new THREE.Vector2(mapWidth, mapHeight));
  const uSkirtCells = uniform(theme.terrain.skirtCells);
  const uTacticalBg = uniform(new THREE.Color(TACTICAL_BG));
  const uHoloBg = uniform(new THREE.Color(HUB_SPACE_BG_HEX));
  const uInfo2D = uniform(0);
  const uMaterialize = uniform(1);

  // The outskirts skirt mesh covers the whole ring within uSkirtCells
  // of the map rect; the platform must not exist underneath it --
  // noise dips in the skirt would otherwise expose unlit platform
  // patches (same distOutside metric as buildOutskirtsGeometry).
  const distOutside = max(
    max(positionWorld.x.negate(), positionWorld.x.sub(uMapSize.x)),
    max(positionWorld.z.negate(), positionWorld.z.sub(uMapSize.y)),
  );
  const d = length(positionWorld.xz.sub(uCenter)).div(uRadius);
  const alpha = float(1.0).sub(smoothstep(uFadeStart, uFadeEnd, d));
  const baseCol = mix(uColor, uTacticalBg, uInfo2D);
  const colorNode = mix(uHoloBg, baseCol, smoothstep(0.18, 0.82, uMaterialize));

  const mat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    maskNode: distOutside.greaterThanEqual(uSkirtCells),
    colorNode,
    opacityNode: alpha.mul(float(1.0).sub(uInfo2D)),
  });

  return Object.assign(mat, {
    uniforms: { uInfo2D, uMaterialize, uCenter, uRadius },
  });
}

function syncBackgroundTransition(
  domeMat: DomeMaterial,
  platformMat: PlatformMaterial,
  themeInfo: boolean,
): void {
  const info = themeInfo ? cameraTransitionState.info2d : 0;
  domeMat.uniforms.uInfo2D.value = info;
  platformMat.uniforms.uInfo2D.value = info;
  domeMat.uniforms.uMaterialize.value = stageMaterializeState.value;
  platformMat.uniforms.uMaterialize.value = stageMaterializeState.value;
}

export function ThemeBackground({ ctx }: SceneLayerProps) {
  const { width: mapWidth, height: mapHeight } = ctx.map.grid;
  const theme = VISUAL;
  const domeRef = useRef<THREE.Mesh>(null);

  const dome = useMemo(() => {
    const geo = new THREE.SphereGeometry(DOME_RADIUS, 32, 16);
    const mat = buildDomeMaterial(theme);
    return { geo, mat };
  }, [theme]);

  const platform = useMemo(() => {
    const radius = DOME_RADIUS * 0.98;
    const geo = new THREE.PlaneGeometry(radius * 2, radius * 2);
    const mat = buildPlatformMaterial(theme, mapWidth, mapHeight);
    const uRadius = mat.uniforms['uRadius'] as { value: number } | undefined;
    const uCenter = mat.uniforms['uCenter'] as { value: THREE.Vector2 } | undefined;
    if (uRadius !== undefined) {
      uRadius.value = radius;
    }
    uCenter?.value.set(mapWidth / 2, mapHeight / 2);
    return { geo, mat };
  }, [theme, mapWidth, mapHeight]);

  // Skybox-style: the dome follows the camera so its far limb can never
  // expose the clear color — before, at max zoom-out the camera sat
  // outside the map-centered sphere and the void showed through.
  useFrame(({ camera }) => {
    domeRef.current?.position.copy(camera.position);
    syncBackgroundTransition(dome.mat, platform.mat, theme.info2d);
  });

  useGpuResource(dome);
  useGpuResource(platform);

  return (
    <group>
      <mesh
        ref={domeRef}
        geometry={dome.geo}
        material={dome.mat}
        position={[mapWidth / 2, 0, mapHeight / 2]}
        renderOrder={-10}
        frustumCulled={false}
      />
      <mesh
        geometry={platform.geo}
        material={platform.mat}
        position={[mapWidth / 2, -0.4, mapHeight / 2]}
        rotation={[-Math.PI / 2, 0, 0]}
        renderOrder={-9}
        frustumCulled={false}
      />
    </group>
  );
}
