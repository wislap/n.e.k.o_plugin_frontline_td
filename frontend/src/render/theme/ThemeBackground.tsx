// Background: pure-code physical Rayleigh + Ozone + Mie daylight sky dome with
// curved spherical Perlin-Worley cumulus & cirrus cloud layers, synced to the
// exact same atmosphere radiance function used by PMREM IBL and terrain aerial fog.
// GPU objects are memoized and disposed on unmount.
import { useMemo, useRef } from 'react';
import * as THREE from 'three';
import type { MeshBasicNodeMaterial, UniformNode } from 'three/webgpu';
import {
  float,
  mix,
  normalize,
  positionGeometry,
  select,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl';
import { useFrame, useThree } from '@react-three/fiber';
import { isCaptureMode, renderNowMs } from '../../client/capture-mode';
import { cameraTransitionState } from '../camera-transition';
import { stageMaterializeState } from '../stage-transition-state';
import type { SceneLayerProps } from '../scene';
import { useGpuResource } from '../use-gpu-resource';
import { createSkyDomeMaterial, evalCurvedSkyClouds, evalPhysicalSkyRadiance } from './atmosphere';
import { isSoftwareRenderer } from './software-gl';
import { HUB_SPACE_BG_HEX } from './stage-tone';
import { VISUAL } from './visual';
import type { RenderVisual } from './visual';

export const DOME_RADIUS = 380;
const TACTICAL_DOME_HEX = '#1f2830';

interface DomeUniforms {
  readonly uMaterialize: UniformNode<'float', number>;
  readonly uTacticalBlend: UniformNode<'float', number>;
  readonly uTime: UniformNode<'float', number>;
}

interface DomeMaterial extends MeshBasicNodeMaterial {
  readonly uniforms: DomeUniforms;
}

function buildDomeMaterial(theme: RenderVisual, software: boolean): DomeMaterial {
  const uHoloBg = uniform(new THREE.Color(HUB_SPACE_BG_HEX));
  const uTacticalBg = uniform(new THREE.Color(TACTICAL_DOME_HEX));
  const [sx, sy, sz] = theme.lighting.sunDir;
  const uSunDir = uniform(new THREE.Vector3(sx, sy, sz).normalize());
  const uMaterialize = uniform(1);
  const uTacticalBlend = uniform(0);
  const uTime = uniform(renderNowMs() / 1000);

  const vDir = normalize(positionGeometry).toVarying('vDomeDir');
  const h = vDir.y;

  // Unified physical Rayleigh + Ozone + Mie sky with curved cumulus & cirrus shells.
  // Interactive software rasterizers (CI SwiftShader) skip procedural Perlin-Worley clouds
  // and shade the below-horizon hemisphere dark slate since 340m outskirts are omitted there.
  const skyBase = evalPhysicalSkyRadiance(vDir, uSunDir, float(1.0));
  const upperSky = software ? skyBase : evalCurvedSkyClouds(vDir, uSunDir, skyBase, uTime);

  // Below geometric horizon (-0.012 depression): hold azimuth-matched horizon air radiance
  // (or fade smoothly into shrouded slate on software rasterizers without outskirts mesh).
  const horizonDir = normalize(vec3(vDir.x, float(0.0), vDir.z));
  const horizonBase = evalPhysicalSkyRadiance(horizonDir, uSunDir, float(0.0));
  const lowerSky = software
    ? mix(horizonBase, uTacticalBg, smoothstep(0.012, 0.09, h.negate()))
    : mix(
        horizonBase,
        horizonBase.mul(vec3(0.84, 0.88, 0.94)),
        smoothstep(0.012, 0.28, h.negate()),
      );

  const daylightSky = select(h.greaterThanEqual(-0.012), upperSky, lowerSky);
  // Converge sky dome smoothly into dark architectural tactical slate during 3D <-> 2D Dolly-Zoom
  // so no mid-transition frame flashes bright horizon sky.
  const skyCol = mix(daylightSky, uTacticalBg, smoothstep(0.06, 0.78, uTacticalBlend));
  const colorNode = mix(uHoloBg, skyCol, smoothstep(0.18, 0.82, uMaterialize));
  const mat = createSkyDomeMaterial(colorNode);

  return Object.assign(mat, { uniforms: { uMaterialize, uTacticalBlend, uTime } });
}

function syncBackgroundTransition(domeMat: DomeMaterial): void {
  domeMat.uniforms.uMaterialize.value = stageMaterializeState.value;
  domeMat.uniforms.uTacticalBlend.value = cameraTransitionState.blend;
  domeMat.uniforms.uTime.value = renderNowMs() / 1000;
}

export function ThemeBackground({ ctx }: SceneLayerProps) {
  const { width: mapWidth, height: mapHeight } = ctx.map.grid;
  const theme = VISUAL;
  const domeRef = useRef<THREE.Mesh>(null);

  const gl = useThree((s) => s.gl);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl), [gl]);
  const dome = useMemo(() => {
    const geo = new THREE.SphereGeometry(DOME_RADIUS, software ? 24 : 48, software ? 12 : 24);
    const mat = buildDomeMaterial(theme, software);
    return { geo, mat };
  }, [software, theme]);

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
