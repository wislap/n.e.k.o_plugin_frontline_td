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
  max,
  mix,
  normalize,
  positionGeometry,
  pow,
  select,
  smoothstep,
  uniform,
} from 'three/tsl';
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
  return `${theme.background.top}|${theme.background.horizon}|${theme.background.bottom}|${theme.lighting.sunDir.join(',')}|${theme.lighting.sunColor}`;
}

function buildBattleSkyEnvScene(theme: RenderVisual): {
  scene: THREE.Scene;
  dispose: () => void;
} {
  const geo = new THREE.SphereGeometry(50, 32, 16);
  const uTop = uniform(new THREE.Color(theme.background.top));
  const uHorizon = uniform(new THREE.Color(theme.background.horizon));
  const uBottom = uniform(new THREE.Color(theme.background.bottom));
  const [sx, sy, sz] = theme.lighting.sunDir;
  const uSunDir = uniform(new THREE.Vector3(sx, sy, sz).normalize());
  const uSunColor = uniform(new THREE.Color(theme.lighting.sunColor));

  const dir = normalize(positionGeometry).toVarying('vBattleSkyDir');
  const h = dir.y;
  // Clamp base of pow strictly > 0 so eager select() evaluation never produces NaN in WGSL.
  const zenithT = pow(clamp(h, 1e-5, 1.0), 0.55);
  const upperBase = mix(uHorizon, uTop, zenithT);
  const rayleighGlow = uHorizon.mul(exp(h.mul(h).negate().mul(14.0)).mul(0.35));
  const lowerT = clamp(h.negate().mul(2.2), 0.0, 1.0);
  const lowerCol = mix(uHorizon, uBottom, lowerT);
  const baseSky = select(h.greaterThan(0.0), upperBase, lowerCol).add(rayleighGlow);

  // HDR Solar Disc + Mie lobe around normalized sunDir for crisp specular reflections.
  const mu = max(dot(dir, uSunDir), 1e-5);
  const mieBroad = pow(mu, 16.0).mul(0.85);
  const mieTight = pow(mu, 180.0).mul(7.5);
  const solarDisc = smoothstep(0.9982, 0.9995, mu).mul(20.0);
  const sunGate = smoothstep(-0.1, 0.08, h);
  const sunLobe = uSunColor.mul(mieBroad.add(mieTight).add(solarDisc)).mul(sunGate);
  const col = baseSky.add(sunLobe);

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
