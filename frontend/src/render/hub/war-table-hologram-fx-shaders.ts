// Supplementary FX & sculpted miniature prop shaders for the War Table diorama:
// translucent animated holographic water caustics plane, instancing-capable
// facet-lit hologram prop shader with uReveal laser materialization edge,
// faceted Fresnel crystal shader, flowing tactical trajectory beams, scanner
// sweep sheet, expanding drop-pod touchdown shockwave ring, and collar telemetry.
import * as THREE from 'three';
import { DIORAMA_BASE_Y, HOLO_CYAN } from './war-table-hologram-shaders';

export function createHoloWaterShaderMaterial(): THREE.ShaderMaterial {
  const placeholderTex = new THREE.DataTexture(
    new Uint8Array([0, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
  );
  placeholderTex.needsUpdate = true;

  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uReveal: { value: 1 },
      uSurfaceTex: { value: placeholderTex },
      uCyan: { value: new THREE.Color(HOLO_CYAN) },
    },
    vertexShader: `
      attribute float aWaterDepth;
      varying vec2 vUv;
      varying vec3 vLocal;
      varying float vDepth;
      varying vec3 vView;
      void main() {
        vUv = uv;
        vLocal = position;
        vDepth = aWaterDepth;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uReveal;
      uniform sampler2D uSurfaceTex;
      uniform vec3 uCyan;
      varying vec2 vUv;
      varying vec3 vLocal;
      varying float vDepth;
      varying vec3 vView;

      void main() {
        vec4 surf = texture2D(uSurfaceTex, vUv);
        float w = surf.r;
        float revealCut = mix(-0.095, 0.22, uReveal);
        float buildBand = (1.0 - smoothstep(0.0, 0.024, revealCut - vLocal.y)) * step(uReveal, 0.999);

        float waveA = 0.5 + 0.5 * sin(vLocal.x * 34.0 - vLocal.z * 26.0 - uTime * 3.1);
        float waveB = 0.5 + 0.5 * sin(vLocal.x * 22.0 + vLocal.z * 38.0 + uTime * 2.3);
        float caustic = pow(clamp(waveA * waveB, 0.0, 1.0), 2.1);

        // Shoreline interference ripples hugging water-to-land banks
        float shoreMask = smoothstep(0.05, 0.45, w) * (1.0 - smoothstep(0.55, 0.92, w));
        float shoreRipple = 0.5 + 0.5 * sin(w * 28.0 - uTime * 4.2);

        float fres = pow(clamp(1.0 - abs(normalize(vView).y), 0.0, 1.0), 2.4);
        vec3 deepCol = vec3(0.012, 0.068, 0.165);
        vec3 shallowCol = vec3(0.025, 0.165, 0.275);
        vec3 baseCol = mix(shallowCol, deepCol, clamp(vDepth, 0.0, 1.0));
        vec3 col = baseCol + uCyan * (caustic * 0.28 + shoreMask * shoreRipple * 0.32 + fres * 0.24 + buildBand * 0.55);
        float alpha = clamp((0.36 + vDepth * 0.14 + caustic * 0.14 + shoreMask * 0.2 + buildBand * 0.3) * smoothstep(0.02, 0.14, w + vDepth * 0.25), 0.0, 0.72);

        if (uReveal < 0.999 && vLocal.y > revealCut) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

export function createHoloPropShaderMaterial(
  colorHex: string,
  accentHex: string,
  opacity = 0.92,
  additive = false,
): THREE.ShaderMaterial {
  // Supports both regular Mesh and InstancedMesh (automatically defines USE_INSTANCING).
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: !additive,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uReveal: { value: 1 },
      uBaseColor: { value: new THREE.Color(colorHex) },
      uAccentColor: { value: new THREE.Color(accentHex) },
      uOpacity: { value: opacity },
      uBaseWorldY: { value: DIORAMA_BASE_Y },
    },
    vertexShader: `
      uniform float uBaseWorldY;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vRelY;
      void main() {
        vec4 localPos = vec4(position, 1.0);
        vec3 localN = normal;
        #ifdef USE_INSTANCING
          localPos = instanceMatrix * localPos;
          localN = mat3(instanceMatrix) * localN;
        #endif
        vec4 worldPos = modelMatrix * localPos;
        vRelY = worldPos.y - uBaseWorldY;
        vViewNormal = normalize(normalMatrix * localN);
        vec4 mv = viewMatrix * worldPos;
        vViewDir = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uReveal;
      uniform vec3 uBaseColor;
      uniform vec3 uAccentColor;
      uniform float uOpacity;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vRelY;

      void main() {
        vec3 n = normalize(vViewNormal);
        vec3 v = normalize(vViewDir);
        float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
        float fres = pow(1.0 - ndotv, 2.0);
        float keyLit = 0.42 + 0.58 * max(0.0, dot(n, normalize(vec3(0.45, 0.82, 0.36))));
        float rimUp = max(0.0, n.y) * 0.18;
        float scan = 0.90 + 0.10 * sin(vRelY * 220.0 - uTime * 4.5);

        float revealCut = mix(-0.095, 0.24, uReveal);
        float buildBand = (1.0 - smoothstep(0.0, 0.024, revealCut - vRelY)) * step(uReveal, 0.999);

        vec3 col = (uBaseColor * (0.28 + keyLit * 0.40 + rimUp) + uAccentColor * (fres * 0.52 + buildBand * 0.72)) * scan;
        float alpha = clamp(uOpacity * (0.72 + fres * 0.28) + buildBand * 0.25, 0.0, 0.96);

        if (uReveal < 0.999 && vRelY > revealCut) discard;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

export function createHoloCrystalMaterial(colorHex: string, opacity = 0.9): THREE.ShaderMaterial {
  return createHoloPropShaderMaterial(colorHex, HOLO_CYAN, opacity, false);
}

export function createScannerSheetMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(HOLO_CYAN) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float xFade = smoothstep(0.0, 0.12, vUv.x) * (1.0 - smoothstep(0.88, 1.0, vUv.x));
        float yBot = exp(-vUv.y * 5.2);
        float yTop = 1.0 - smoothstep(0.75, 1.0, vUv.y);
        float laserLine = exp(-vUv.y * 42.0);
        float pulse = 0.8 + 0.2 * sin(uTime * 3.0);
        float alpha = (yBot * 0.16 + laserLine * 0.34) * xFade * yTop * pulse;
        gl_FragColor = vec4(uColor * alpha, clamp(alpha, 0.0, 0.45));
      }
    `,
  });
}

export function createShockwaveRingMaterial(colorHex: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uProgress: { value: 0 },
      uColor: { value: new THREE.Color(colorHex) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uProgress;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        vec2 c = (vUv - 0.5) * 2.0;
        float r = length(c);
        if (r > 1.0) discard;
        float radius = mix(0.12, 0.94, uProgress);
        float ring = exp(-pow((r - radius) * 14.0, 2.0));
        float fade = (1.0 - smoothstep(0.15, 1.0, uProgress)) * step(0.01, uProgress);
        float alpha = ring * fade * 0.88;
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
  });
}

export function createFlowingArcMaterial(
  colorHex: string,
  speed: number,
  dashDensity: number,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(colorHex) },
      uSpeed: { value: speed },
      uDensity: { value: dashDensity },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uSpeed;
      uniform float uDensity;
      varying vec2 vUv;
      void main() {
        float phase = fract(vUv.x * uDensity - uTime * uSpeed);
        float dash = smoothstep(0.10, 0.24, phase) * (1.0 - smoothstep(0.62, 0.78, phase));
        float headPulse = exp(-pow(fract(vUv.x - uTime * (uSpeed * 0.24)) - 0.5, 2.0) * 90.0);
        float endFade = smoothstep(0.0, 0.08, vUv.x) * (1.0 - smoothstep(0.92, 1.0, vUv.x));
        float lum = (0.30 + dash * 0.72 + headPulse * 0.95) * endFade;
        gl_FragColor = vec4(uColor * lum, clamp(lum, 0.0, 0.96));
      }
    `,
  });
}

export function createOrbitalTelemetryRingMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(HOLO_CYAN) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float seg = fract(vUv.x * 4.0 + uTime * 0.025);
        float arcMask = smoothstep(0.04, 0.08, seg) * (1.0 - smoothstep(0.72, 0.78, seg));
        float ticks = 0.60 + 0.40 * step(0.58, fract(vUv.x * 72.0));
        float a = arcMask * ticks * 0.36;
        gl_FragColor = vec4(uColor * a, a);
      }
    `,
  });
}
