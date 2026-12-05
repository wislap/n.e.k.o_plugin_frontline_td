// Custom WebGL shaders for S1 Holographic Optics command visualization (ADR 0073):
// 1. Dual-casing luminous ribbon shader (charcoal optical backing + travelling velocity pulse core).
// 2. Holographic scanline footprint hull & forward directional feather cone shader.
// 3. Instanced micro-echelon density constellation pip shader.
import * as THREE from 'three';

export interface CommandTimeShaderMaterial extends THREE.ShaderMaterial {
  uniforms: {
    uTime: { value: number };
  };
}

export interface CommandRibbonShaderMaterial extends THREE.ShaderMaterial {
  uniforms: {
    uTime: { value: number };
    // Sim-time clock (seconds of simulated march): frozen while paused, scaled by game speed.
    uMarchTime: { value: number };
  };
}

export function createCommandRibbonMaterial(): CommandRibbonShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uMarchTime: { value: 0 },
    },
    vertexShader: `
      attribute vec2 aUv;
      attribute vec3 aColor;
      attribute vec3 aStyle;
      varying vec2 vUv;
      varying vec3 vColor;
      varying vec3 vStyle;
      void main() {
        vUv = aUv;
        vColor = aColor;
        vStyle = aStyle;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uMarchTime;
      varying vec2 vUv;
      varying vec3 vColor;
      varying vec3 vStyle;
      void main() {
        float baseAlpha = vStyle.x;
        float flowSpeed = vStyle.y;
        float dashMode = vStyle.z;

        float lat = abs(vUv.y);
        float edgeAa = max(fwidth(lat) * 1.4, 0.04);
        float outerMask = 1.0 - smoothstep(1.0 - edgeAa, 1.0, lat);
        if (outerMask < 0.02) discard;

        // Mode 4: file lane — thin hairline + rank dots spaced 2 s of march apart.
        // vUv.x is the shared spine arc, so dots of all files line up into ranks.
        if (dashMode > 3.5) {
          float period = max(1.0, flowSpeed * 2.0);
          float ph = fract((vUv.x - uMarchTime * flowSpeed) / period);
          float d = min(ph, 1.0 - ph) * period;
          float dotAa = max(fwidth(vUv.x) * 1.2, 0.02);
          float dotLong = 1.0 - smoothstep(0.09, 0.09 + dotAa, d);
          float dotLat = 1.0 - smoothstep(0.7, 1.0, lat);
          float rankDot = dotLong * dotLat;
          float hair = 1.0 - smoothstep(0.18, 0.4, lat);
          vec3 col = mix(vColor, vec3(1.0), rankDot * 0.55);
          float a = clamp(baseAlpha * outerMask * (0.42 * hair + 0.95 * rankDot), 0.0, 1.0);
          if (a < 0.015) discard;
          gl_FragColor = vec4(col, a);
          return;
        }

        // Mode 3: crisp luminous vanguard highlight stroke (minimal dark casing).
        if (dashMode > 2.5) {
          float spine = 1.0 - smoothstep(0.0, 0.72, lat);
          vec3 glowCol = mix(vColor, vec3(1.0), 0.34 * spine);
          float a = clamp(baseAlpha * outerMask * (0.65 + 0.45 * spine), 0.0, 1.0);
          if (a < 0.015) discard;
          gl_FragColor = vec4(glowCol, a);
          return;
        }

        // Travelling kinetic pulse packet + forward chevron modulation along +arc (disabled when flowSpeed == 0).
        float kinetic = step(0.05, flowSpeed);
        float pulsePhase = fract((vUv.x - uTime * flowSpeed * 1.35) * 0.2);
        float packet = kinetic * exp(-pow(pulsePhase - 0.5, 2.0) * 28.0);
        float chevPhase = fract((vUv.x - lat * 0.28 - uTime * flowSpeed) * 0.48);
        float chev = kinetic * smoothstep(0.68, 0.88, chevPhase) * (1.0 - smoothstep(0.88, 1.0, chevPhase));

        float coreMask = 1.0 - smoothstep(0.34, 0.56, lat);
        float spine = 1.0 - smoothstep(0.0, 0.4, lat);
        vec3 coreCol = mix(vColor, vec3(1.0), 0.24 * spine + 0.52 * packet + 0.16 * chev);
        vec3 casingCol = mix(vec3(0.025, 0.04, 0.065), vColor * 0.22, 0.25);

        float dashMask = 1.0;
        if (dashMode > 0.5 && dashMode < 1.5) {
          float dPhase = fract((vUv.x - uTime * flowSpeed * 0.52) * 0.44);
          float daa = max(fwidth(dPhase) * 1.5, 0.03);
          dashMask = smoothstep(0.62 + daa, 0.62 - daa, dPhase);
        } else if (dashMode >= 1.5) {
          float dPhase = fract(vUv.x * 1.15);
          dashMask = step(dPhase, 0.46);
        }
        if (dashMask < 0.04) discard;

        float casingAlpha = (dashMode > 1.5) ? 0.0 : 0.72 * baseAlpha;
        float coreAlpha = baseAlpha * (0.86 + 0.24 * packet + 0.1 * chev);
        vec3 outCol = mix(casingCol, coreCol, coreMask);
        float outAlpha = clamp(outerMask * dashMask * mix(casingAlpha, coreAlpha, coreMask), 0.0, 1.0);
        if (outAlpha < 0.015) discard;
        gl_FragColor = vec4(outCol, outAlpha);
      }
    `,
  }) as CommandRibbonShaderMaterial;
}

export function createCommandHoloFillMaterial(): CommandTimeShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
    },
    vertexShader: `
      attribute vec2 aLocal;
      attribute float aEdge;
      attribute vec3 aColor;
      attribute float aOpacity;
      attribute float aMode;
      varying vec2 vWorldXZ;
      varying vec2 vLocal;
      varying float vEdge;
      varying vec3 vColor;
      varying float vOpacity;
      varying float vMode;
      void main() {
        vLocal = aLocal;
        vEdge = aEdge;
        vColor = aColor;
        vOpacity = aOpacity;
        vMode = aMode;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldXZ = wp.xz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec2 vWorldXZ;
      varying vec2 vLocal;
      varying float vEdge;
      varying vec3 vColor;
      varying float vOpacity;
      varying float vMode;
      void main() {
        if (vMode < 0.5) {
          // Mode 0: Holographic squad footprint (45-deg scanlines + Fresnel rim + front gradient).
          float scan = 0.78 + 0.22 * sin((vWorldXZ.x + vWorldXZ.y) * 11.5 - uTime * 2.2);
          float fresnel = smoothstep(0.5, 1.0, clamp(vEdge, 0.0, 1.0));
          float fwdGrad = 0.42 + 0.58 * smoothstep(-1.0, 1.0, vLocal.x);
          vec3 col = mix(vColor, vec3(1.0), fresnel * 0.24);
          float a = clamp(vOpacity * fwdGrad * scan * (0.34 + 0.94 * fresnel), 0.0, 0.75);
          if (a < 0.01) discard;
          gl_FragColor = vec4(col, a);
          return;
        }
        // Mode 1: Soft directional forward facing feather cone.
        float radFade = pow(clamp(1.0 - vEdge, 0.0, 1.0), 1.45);
        float angFade = clamp(cos(clamp(vLocal.y, -1.0, 1.0) * 1.570796), 0.0, 1.0);
        float sweep = 0.8 + 0.2 * sin(vEdge * 9.0 - uTime * 3.0);
        vec3 col = mix(vColor, vec3(1.0), (1.0 - vEdge) * 0.28);
        float a = clamp(vOpacity * radFade * angFade * sweep, 0.0, 0.7);
        if (a < 0.01) discard;
        gl_FragColor = vec4(col, a);
      }
    `,
  }) as CommandTimeShaderMaterial;
}

export function createCommandPipMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {},
    vertexShader: `
      attribute vec2 aStyle;
      varying vec2 vUv;
      varying vec3 vCol;
      varying vec2 vStyle;
      void main() {
        vUv = (uv - 0.5) * 2.0;
        vStyle = aStyle;
        vCol = vec3(1.0);
        #ifdef USE_INSTANCING_COLOR
          vCol = instanceColor;
        #endif
        vec4 mvPos = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          mvPos = instanceMatrix * mvPos;
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * mvPos;
      }
    `,
    fragmentShader: `
      varying vec2 vUv;
      varying vec3 vCol;
      varying vec2 vStyle;
      void main() {
        float baseAlpha = vStyle.x;
        float shapeMix = vStyle.y;
        float dCirc = length(vUv);
        float dDiam = abs(vUv.x) + abs(vUv.y);
        float dSq = max(abs(vUv.x), abs(vUv.y)) * 0.82 + dDiam * 0.18;
        float tDiam = clamp(shapeMix, 0.0, 1.0);
        float tSq = clamp(shapeMix - 1.0, 0.0, 1.0);
        float d = mix(mix(dCirc, dDiam, tDiam), dSq, tSq);
        float aa = max(fwidth(d) * 1.4, 0.05);
        float outerMask = 1.0 - smoothstep(1.0 - aa, 1.0, d);
        if (outerMask < 0.02) discard;

        float coreMask = 1.0 - smoothstep(0.42, 0.66, d);
        vec3 coreCol = mix(vCol, vec3(1.0), 0.35);
        vec3 casingCol = vec3(0.025, 0.04, 0.065);
        vec3 outCol = mix(casingCol, coreCol, coreMask);
        float a = outerMask * mix(0.75 * baseAlpha, baseAlpha, coreMask);
        if (a < 0.02) discard;
        gl_FragColor = vec4(outCol, a);
      }
    `,
  });
}
