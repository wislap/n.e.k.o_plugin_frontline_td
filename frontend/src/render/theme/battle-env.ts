// Cached battle sky PMREM environment texture per renderer + palette:
// avoids synchronous PMREMGenerator.fromScene stalls at deploy midpoint and
// lets battle-prewarm share the exact environment texture instance as
// SceneLighting so shader/pipeline cache keys match 100%.
import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  clamp,
  dot,
  exp,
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
import { ftdValueNoise } from '../shaders';
import {
  generatePmremFromScene,
  subscribeRendererLoss,
  type StagePmremRenderTarget,
  type StageRenderer,
} from '../stage-renderer';
import type { RenderVisual } from './visual';

interface CachedBattleEnv {
  readonly key: string;
  readonly rt: StagePmremRenderTarget;
  readonly unsubLoss: () => void;
}

const envCacheByRenderer = new WeakMap<StageRenderer, CachedBattleEnv>();

export function disposeBattleSkyEnvTexture(gl: StageRenderer): void {
  const cached = envCacheByRenderer.get(gl);
  if (cached === undefined) {
    return;
  }
  envCacheByRenderer.delete(gl);
  cached.unsubLoss();
  cached.rt.dispose();
}

function themeEnvKey(theme: RenderVisual): string {
  return `v5|${theme.background.top}|${theme.background.horizon}|${theme.background.bottom}|${theme.lighting.sunDir.join(',')}|${theme.lighting.sunColor}`;
}

function buildBattleSkyEnvScene(theme: RenderVisual): {
  scene: THREE.Scene;
  dispose: () => void;
} {
  const geo = new THREE.SphereGeometry(50, 48, 24);
  const uTop = uniform(new THREE.Color('#194c9e'));
  const uMidSky = uniform(new THREE.Color('#4787d4'));
  const uHorizon = uniform(new THREE.Color(theme.background.horizon));
  // Dark restrained olive earth bounce keeps underside shadows deep and gives
  // metallic/ceramic surfaces crisp horizon-to-ground tonal separation.
  const uGroundBounce = uniform(new THREE.Color('#3b4534'));
  const uGroundNadir = uniform(new THREE.Color('#232a21'));
  const [sx, sy, sz] = theme.lighting.sunDir;
  const uSunDir = uniform(new THREE.Vector3(sx, sy, sz).normalize());
  const uSunColor = uniform(new THREE.Color(theme.lighting.sunColor));

  const dir = normalize(positionGeometry).toVarying('vBattleSkyDir');
  const h = dir.y;
  // Deep cobalt zenith -> cerulean mid-sky -> bright horizon band.
  const zenithT = pow(clamp(h, 1e-5, 1.0), 0.52);
  const upperBase = mix(
    mix(uHorizon, uMidSky, smoothstep(0.0, 0.36, zenithT)),
    uTop,
    smoothstep(0.28, 0.96, zenithT),
  );
  const rayleighGlow = uHorizon.mul(exp(h.mul(h).negate().mul(22.0)).mul(0.24));

  // High-contrast sunlit cumulus cloud strips for crisp specular IBL sweeps across
  // metals, ceramic panels, and water without flooding diffuse shadow cavities.
  const projScale = float(1.0).div(max(h.add(0.14), 0.14));
  const cloudP = dir.xz.mul(projScale).mul(vec2(0.45, 0.65)).add(vec2(3.1, 7.4));
  const cloudFbm = ftdValueNoise(cloudP)
    .mul(0.58)
    .add(ftdValueNoise(cloudP.mul(2.1).add(11.3)).mul(0.28))
    .add(ftdValueNoise(cloudP.mul(4.3).add(37.9)).mul(0.14));
  const cloudSun = ftdValueNoise(cloudP.add(uSunDir.xz.mul(0.22)));
  const cloudBand = smoothstep(0.03, 0.14, h).mul(float(1.0).sub(smoothstep(0.46, 0.85, h)));
  const cloudAlpha = smoothstep(0.48, 0.76, cloudFbm).mul(cloudBand).mul(0.92);
  const cloudCol = mix(
    vec3(0.48, 0.62, 0.82),
    vec3(1.85, 1.82, 1.72),
    smoothstep(0.36, 0.72, cloudSun),
  );

  // Tight HDR solar specular glint lobe (<0.5% solid angle -> minimal diffuse leak, sharp GGX catchlights).
  const mu = max(dot(dir, uSunDir), 1e-5);
  const skyScatter = uSunColor.mul(pow(mu, 10.0).mul(0.12)).mul(smoothstep(-0.04, 0.25, h));
  const sunSpecularGlint = uSunColor.mul(pow(mu, 110.0).mul(6.8)).mul(smoothstep(0.0, 0.12, h));

  const upperSky = mix(upperBase.add(rayleighGlow).add(skyScatter), cloudCol, cloudAlpha).add(
    sunSpecularGlint,
  );

  const lowerT = clamp(h.negate().mul(2.0), 0.0, 1.0);
  const lowerCol = mix(
    mix(uHorizon.mul(0.68), uGroundBounce, 0.65),
    mix(uGroundBounce, uGroundNadir, 0.7),
    lowerT,
  );
  const col = select(h.greaterThan(0.0), upperSky, lowerCol);

  const mat = new MeshBasicNodeMaterial({
    name: 'PMREM_BattleSkyEnv',
    side: THREE.BackSide,
    fog: false,
    colorNode: col,
  });

  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(geo, mat));
  return {
    scene,
    dispose: () => {
      geo.dispose();
      mat.dispose();
    },
  };
}

export function getBattleSkyEnvTexture(
  gl: StageRenderer,
  theme: RenderVisual,
): THREE.Texture | null {
  const key = themeEnvKey(theme);
  const existing = envCacheByRenderer.get(gl);
  if (existing !== undefined) {
    if (existing.key === key) {
      return existing.rt.texture;
    }
    disposeBattleSkyEnvTexture(gl);
  }

  const sky = buildBattleSkyEnvScene(theme);
  let rt: StagePmremRenderTarget | null;
  try {
    rt = generatePmremFromScene(gl, sky.scene, 0.035);
  } finally {
    sky.dispose();
  }
  if (rt === null) {
    return null;
  }
  const unsubLoss = subscribeRendererLoss(gl, {
    onLost: () => {
      disposeBattleSkyEnvTexture(gl);
    },
  });
  envCacheByRenderer.set(gl, { key, rt, unsubLoss });

  return rt.texture;
}
