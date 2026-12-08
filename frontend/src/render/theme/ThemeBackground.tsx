// Background: pure blue-and-white daylight sky dome with high-altitude
// sunlit cirrus/cumulus cloud layers and solar Mie glow. Continuous 340m
// progressive outskirts terrain covers the ground hemisphere directly
// without a flat platform disc. GPU objects are memoized and disposed on unmount.
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { MeshBasicNodeMaterial, type UniformNode } from 'three/webgpu';
import {
  clamp,
  dot,
  float,
  max,
  mix,
  normalize,
  positionGeometry,
  pow,
  select,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { useFrame } from '@react-three/fiber';
import { renderNowMs } from '../../client/capture-mode';
import { ftdValueNoise } from '../shaders';
import { stageMaterializeState } from '../stage-transition-state';
import type { SceneLayerProps } from '../scene';
import { useGpuResource } from '../use-gpu-resource';
import { HUB_SPACE_BG_HEX } from './stage-tone';
import { VISUAL } from './visual';
import type { RenderVisual } from './visual';

export const DOME_RADIUS = 380;

interface DomeUniforms {
  readonly uMaterialize: UniformNode<'float', number>;
  readonly uTime: UniformNode<'float', number>;
}

interface DomeMaterial extends MeshBasicNodeMaterial {
  readonly uniforms: DomeUniforms;
}

function buildDomeMaterial(theme: RenderVisual): DomeMaterial {
  const bg = theme.background;
  const uTop = uniform(new THREE.Color(bg.top));
  const uMid = uniform(new THREE.Color('#6db3f2'));
  const uHorizon = uniform(new THREE.Color(bg.horizon));
  const uBottom = uniform(new THREE.Color(bg.bottom));
  const uHoloBg = uniform(new THREE.Color(HUB_SPACE_BG_HEX));
  const [sx, sy, sz] = theme.lighting.sunDir;
  const uSunDir = uniform(new THREE.Vector3(sx, sy, sz).normalize());
  const uMaterialize = uniform(1);
  const uTime = uniform(renderNowMs() / 1000);

  const vDir = normalize(positionGeometry).toVarying('vDomeDir');
  const h = vDir.y;

  // Pure blue-and-white sky dome gradient (zero green below or above horizon).
  const skyT = pow(clamp(h, 1e-5, 1.0), 0.55);
  const upperBase = mix(
    mix(uHorizon, uMid, smoothstep(0.0, 0.34, skyT)),
    uTop,
    smoothstep(0.22, 0.95, skyT),
  );

  // Warm solar Mie atmospheric scattering halo near the key light azimuth.
  const sunMu = max(dot(vDir, uSunDir), 1e-4);
  const sunHalo = vec3(1.0, 0.97, 0.91)
    .mul(pow(sunMu, 5.0).mul(0.1).add(pow(sunMu, 24.0).mul(0.16)))
    .mul(smoothstep(-0.05, 0.45, h));

  // Perspective-projected high-altitude sunlit cloud decks with cool undersides.
  const projScale = float(1.0).div(max(h.add(0.13), 0.13));
  const cloudP = vDir.xz
    .mul(projScale)
    .mul(vec2(0.42, 0.62))
    .add(vec2(uTime.mul(0.005), uTime.mul(0.003)));
  const fbm = ftdValueNoise(cloudP)
    .mul(0.55)
    .add(ftdValueNoise(cloudP.mul(2.15).add(13.7)).mul(0.3))
    .add(ftdValueNoise(cloudP.mul(4.4).add(41.2)).mul(0.15));
  const nLight = ftdValueNoise(cloudP.add(uSunDir.xz.mul(0.18)));
  const cloudCol = mix(vec3(0.77, 0.86, 0.96), vec3(1.0, 1.0, 1.0), smoothstep(0.38, 0.72, nLight));
  const cloudBand = smoothstep(0.015, 0.12, h).mul(
    float(1.0).sub(smoothstep(0.55, 0.92, h).mul(0.55)),
  );
  const cloudAlpha = smoothstep(0.5, 0.78, fbm).mul(cloudBand).mul(0.68);
  const upperSky = mix(upperBase.add(sunHalo), cloudCol, cloudAlpha);

  const lowerSky = mix(uHorizon, uBottom, smoothstep(0.0, 0.25, h.negate()));
  const skyCol = select(h.greaterThanEqual(0.0), upperSky, lowerSky);
  const colorNode = mix(uHoloBg, skyCol, smoothstep(0.18, 0.82, uMaterialize));

  const mat = new MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    colorNode,
  });

  return Object.assign(mat, { uniforms: { uMaterialize, uTime } });
}

function syncBackgroundTransition(domeMat: DomeMaterial): void {
  domeMat.uniforms.uMaterialize.value = stageMaterializeState.value;
  domeMat.uniforms.uTime.value = renderNowMs() / 1000;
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

  // Skybox-style: the dome follows the camera so its far limb can never
  // expose the clear color.
  useFrame(({ camera }) => {
    domeRef.current?.position.copy(camera.position);
    syncBackgroundTransition(dome.mat);
  });

  useGpuResource(dome);

  return (
    <mesh
      ref={domeRef}
      geometry={dome.geo}
      material={dome.mat}
      position={[mapWidth / 2, 0, mapHeight / 2]}
      renderOrder={-10}
      frustumCulled={false}
    />
  );
}
