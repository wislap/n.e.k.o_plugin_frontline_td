// Cached battle sky PMREM environment texture per renderer + palette:
// avoids synchronous PMREMGenerator.fromScene stalls at deploy midpoint and
// lets battle-prewarm share the exact environment texture instance as
// SceneLighting so shader/pipeline cache keys match 100%.
import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { max, min, mix, normalize, positionGeometry, pow, select, uniform } from 'three/tsl';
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
  return `${theme.background.top}|${theme.background.horizon}|${theme.background.bottom}`;
}

function buildBattleSkyEnvScene(theme: RenderVisual): {
  scene: THREE.Scene;
  dispose: () => void;
} {
  const geo = new THREE.SphereGeometry(50, 32, 16);
  const uTop = uniform(new THREE.Color(theme.background.top));
  const uHorizon = uniform(new THREE.Color(theme.background.horizon));
  const uBottom = uniform(new THREE.Color(theme.background.bottom));

  const dir = normalize(positionGeometry).toVarying('vBattleSkyDir');
  const h = dir.y;
  // Clamp base of pow strictly > 0 so eager select() evaluation never produces NaN in WGSL.
  const upperT = pow(max(min(h.mul(1.6), 1.0), 1e-5), 0.7);
  const lowerT = min(h.negate().mul(2.5), 1.0);
  const col = select(
    h.greaterThan(0.0),
    mix(uHorizon, uTop, upperT),
    mix(uHorizon, uBottom, lowerT),
  );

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
    rt = generatePmremFromScene(gl, sky.scene, 0.06);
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
