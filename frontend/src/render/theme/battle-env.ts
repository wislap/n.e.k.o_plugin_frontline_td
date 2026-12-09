// Cached battle sky PMREM environment texture per renderer + palette:
// avoids synchronous PMREMGenerator.fromScene stalls at deploy midpoint and
// lets battle-prewarm share the exact environment texture instance as
// SceneLighting so shader/pipeline cache keys match 100%.
import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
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
  vec3,
} from 'three/tsl';
import {
  generatePmremFromScene,
  subscribeRendererLoss,
  type StagePmremRenderTarget,
  type StageRenderer,
} from '../stage-renderer';
import { evalPhysicalSkyRadiance } from './atmosphere';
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
  return `v6-phys|${theme.background.top}|${theme.background.horizon}|${theme.background.bottom}|${theme.lighting.sunDir.join(',')}|${theme.lighting.sunColor}`;
}

function buildBattleSkyEnvScene(theme: RenderVisual): {
  scene: THREE.Scene;
  dispose: () => void;
} {
  const geo = new THREE.SphereGeometry(50, 48, 24);
  // Dark restrained olive earth bounce keeps underside shadows deep and gives
  // metallic/ceramic surfaces crisp horizon-to-ground tonal separation.
  const uGroundBounce = uniform(new THREE.Color('#3b4534'));
  const uGroundNadir = uniform(new THREE.Color('#232a21'));
  const [sx, sy, sz] = theme.lighting.sunDir;
  const uSunDir = uniform(new THREE.Vector3(sx, sy, sz).normalize());
  const uSunColor = uniform(new THREE.Color(theme.lighting.sunColor));

  const dir = normalize(positionGeometry).toVarying('vBattleSkyDir');
  const h = dir.y;

  // Sun-disc-free physical sky + subtle cloud-bounce luminance lift + tight HDR GGX solar glint.
  const skyPhys = evalPhysicalSkyRadiance(dir, uSunDir, float(0.0));
  const cloudBounceLift = vec3(0.08, 0.1, 0.14).mul(smoothstep(0.04, 0.55, h));
  const mu = max(dot(dir, uSunDir), 1e-5);
  const sunSpecularGlint = uSunColor.mul(pow(mu, 110.0).mul(6.8)).mul(smoothstep(0.0, 0.12, h));
  const upperCol = skyPhys.add(cloudBounceLift).add(sunSpecularGlint);

  const horizonDir = normalize(vec3(dir.x, float(0.0), dir.z));
  const horizonCol = evalPhysicalSkyRadiance(horizonDir, uSunDir, float(0.0));
  const lowerT = clamp(h.negate().mul(2.0), 0.0, 1.0);
  const lowerCol = mix(
    mix(horizonCol.mul(0.68), uGroundBounce, 0.65),
    mix(uGroundBounce, uGroundNadir, 0.7),
    lowerT,
  );
  const col = select(h.greaterThan(0.0), upperCol, lowerCol);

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
