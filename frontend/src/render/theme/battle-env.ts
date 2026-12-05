// Cached battle sky PMREM environment texture per renderer + palette:
// avoids synchronous PMREMGenerator.fromScene stalls at deploy midpoint and
// lets battle-prewarm share the exact environment texture instance as
// SceneLighting so WebGLPrograms cache keys match 100%.
import * as THREE from 'three';
import type { RenderVisual } from './visual';

interface CachedBattleEnv {
  readonly key: string;
  readonly rt: THREE.WebGLRenderTarget;
}

const envCacheByRenderer = new WeakMap<THREE.WebGLRenderer, CachedBattleEnv>();
const contextLossBound = new WeakSet<THREE.WebGLRenderer>();

function themeEnvKey(theme: RenderVisual): string {
  return `${theme.background.top}|${theme.background.horizon}|${theme.background.bottom}`;
}

function buildBattleSkyEnvScene(theme: RenderVisual): {
  scene: THREE.Scene;
  dispose: () => void;
} {
  const geo = new THREE.SphereGeometry(50, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uTop: { value: new THREE.Color(theme.background.top) },
      uHorizon: { value: new THREE.Color(theme.background.horizon) },
      uBottom: { value: new THREE.Color(theme.background.bottom) },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uHorizon;
      uniform vec3 uBottom;
      varying vec3 vDir;
      void main() {
        float h = vDir.y;
        vec3 col = h > 0.0
          ? mix(uHorizon, uTop, pow(min(h * 1.6, 1.0), 0.7))
          : mix(uHorizon, uBottom, min(-h * 2.5, 1.0));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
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
  gl: THREE.WebGLRenderer,
  theme: RenderVisual,
): THREE.Texture {
  const key = themeEnvKey(theme);
  const existing = envCacheByRenderer.get(gl);
  if (existing !== undefined) {
    if (existing.key === key) {
      return existing.rt.texture;
    }
    existing.rt.dispose();
    envCacheByRenderer.delete(gl);
  }

  const sky = buildBattleSkyEnvScene(theme);
  const pmrem = new THREE.PMREMGenerator(gl);
  const rt = pmrem.fromScene(sky.scene, 0.06);
  pmrem.dispose();
  sky.dispose();
  envCacheByRenderer.set(gl, { key, rt });

  if (!contextLossBound.has(gl)) {
    contextLossBound.add(gl);
    const canvas = gl.domElement as HTMLCanvasElement | null | undefined;
    if (canvas !== null && canvas !== undefined) {
      canvas.addEventListener(
        'webglcontextlost',
        () => {
          const cached = envCacheByRenderer.get(gl);
          if (cached !== undefined) {
            cached.rt.dispose();
            envCacheByRenderer.delete(gl);
          }
        },
        { once: true },
      );
    }
  }

  return rt.texture;
}
