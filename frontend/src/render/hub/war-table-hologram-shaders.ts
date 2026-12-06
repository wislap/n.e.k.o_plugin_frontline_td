// Core GLSL shader factories for the War Table holographic projection aperture:
// smoked optical glass compass reticle, volumetric condenser cone, converging
// micro-emitter beams, rising data motes, and orthogonal biome DataTexture
// sculpted terrain diorama shader with uReveal laser materialization sweep.
import * as THREE from 'three';

export const HOLO_CYAN = '#4ee8ff';
export const HOLO_AMBER = '#ffb248';
export const HOLO_MINT = '#4ef5be';
export const HOLO_DANGER = '#ff6b42';
export const HOLO_GOLD = '#ffd166';
export const DIORAMA_BASE_Y = 0.995;

export function setUniformFloat(mat: THREE.ShaderMaterial, name: string, value: number): void {
  const u = mat.uniforms[name] as { value: number } | undefined;
  if (u !== undefined) {
    u.value = value;
  }
}

export function createOpticalGlassReticleMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uCyan: { value: new THREE.Color(HOLO_CYAN) },
      uAmber: { value: new THREE.Color(HOLO_AMBER) },
    },
    vertexShader: `
      varying vec2 vPos;
      void main() {
        vPos = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uCyan;
      uniform vec3 uAmber;
      varying vec2 vPos;

      void main() {
        float r = length(vPos);
        float fwR = max(0.0005, fwidth(r));
        float ringOuter = 1.0 - smoothstep(0.002, 0.002 + fwR * 1.4, abs(r - 1.02));
        float ringMid = 1.0 - smoothstep(0.0014, 0.0014 + fwR * 1.3, abs(r - 0.74));
        float ringInner = 1.0 - smoothstep(0.0014, 0.0014 + fwR * 1.3, abs(r - 0.42));

        float ang = atan(vPos.y, vPos.x);
        float deg72 = ang * (72.0 / 6.2831853);
        float tick72 = 1.0 - smoothstep(0.06, 0.06 + fwidth(deg72) * 1.2, abs(fract(deg72) - 0.5));
        float deg12 = ang * (12.0 / 6.2831853);
        float tick12 = 1.0 - smoothstep(0.045, 0.045 + fwidth(deg12) * 1.2, abs(fract(deg12) - 0.5));
        float card4 = 1.0 - smoothstep(0.03, 0.03 + fwidth(ang * 4.0 / 6.2831853) * 1.2, abs(fract(ang * (4.0 / 6.2831853)) - 0.5));
        float axisX = (1.0 - smoothstep(0.0012, 0.0012 + fwidth(vPos.y) * 1.3, abs(vPos.y))) * step(0.42, r) * step(r, 0.94);
        float axisY = (1.0 - smoothstep(0.0012, 0.0012 + fwidth(vPos.x) * 1.3, abs(vPos.x))) * step(0.42, r) * step(r, 0.94);

        if (r > 1.06) discard;

        vec3 col = vec3(0.008, 0.024, 0.048);
        float alpha = mix(0.46, 0.34, smoothstep(0.18, 1.04, r));

        float minorBand = step(0.955, r) * step(r, 1.005);
        float majorBand = step(0.915, r) * step(r, 1.015);
        float sweepAng = mod(ang - uTime * 0.38, 6.2831853);
        float sweep = exp(-sweepAng * 4.8) * smoothstep(0.24, 0.96, r) * (1.0 - smoothstep(0.96, 1.03, r));

        float lineMask = ringOuter * 0.52 + ringMid * 0.22 + ringInner * 0.24
          + tick72 * minorBand * 0.24 + tick12 * majorBand * 0.48
          + (axisX + axisY) * 0.12;

        col += uCyan * (lineMask * 0.68 + sweep * 0.18);
        float cardMask = card4 * step(0.90, r) * step(r, 1.025);
        col += uAmber * (cardMask * 0.56);

        alpha = clamp(alpha + lineMask * 0.38 + cardMask * 0.32 + sweep * 0.12, 0.0, 0.88);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

export function createProjectionBeamMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uPulse: { value: 0 },
      uColor: { value: new THREE.Color(HOLO_CYAN) },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        vUv = uv;
        vNormal = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uPulse;
      uniform vec3 uColor;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vView;
      void main() {
        float ndotv = abs(dot(normalize(vNormal), normalize(vView)));
        float edgeSoft = pow(ndotv, 1.45);
        float vFade = smoothstep(0.0, 0.22, vUv.y) * (1.0 - smoothstep(0.65, 1.0, vUv.y));
        float scan = 0.74 + 0.26 * sin(vUv.y * 28.0 - uTime * 2.4);
        float ribs = 0.84 + 0.16 * sin(vUv.x * 50.265 + uTime * 0.32);
        float intensity = edgeSoft * vFade * scan * ribs * (0.13 + uPulse * 0.12);
        gl_FragColor = vec4(uColor * intensity, intensity);
      }
    `,
  });
}

export function createMicroEmitterBeamMaterial(): THREE.ShaderMaterial {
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
        float along = smoothstep(0.0, 0.14, vUv.y) * (1.0 - smoothstep(0.35, 1.0, vUv.y));
        float pulse = 0.74 + 0.26 * sin(vUv.y * 18.0 - uTime * 3.2);
        float alpha = along * pulse * 0.14;
        gl_FragColor = vec4(uColor * alpha, alpha);
      }
    `,
  });
}

export function createRisingMotesSystem(software: boolean): {
  readonly points: THREE.Points;
  readonly material: THREE.ShaderMaterial;
  readonly geometry: THREE.BufferGeometry;
} {
  const count = software ? 44 : 112;
  const seeds = new Float32Array(count * 3);
  const pos = new Float32Array(count * 3);
  let s = 91731;
  const rand = (): number => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < count; i += 1) {
    const rad = Math.sqrt(rand()) * 0.88;
    const ang = rand() * Math.PI * 2;
    pos[i * 3] = Math.cos(ang) * rad;
    pos[i * 3 + 1] = 0.78;
    pos[i * 3 + 2] = Math.sin(ang) * rad;
    seeds[i * 3] = rand();
    seeds[i * 3 + 1] = 0.25 + rand() * 0.5;
    seeds[i * 3 + 2] = rand();
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uCyan: { value: new THREE.Color(HOLO_CYAN) },
      uAmber: { value: new THREE.Color(HOLO_AMBER) },
    },
    vertexShader: `
      attribute vec3 aSeed;
      uniform float uTime;
      varying float vLife;
      varying float vHue;
      void main() {
        float life = fract(aSeed.x + uTime * aSeed.y * 0.17);
        vLife = life;
        vHue = aSeed.z;
        vec3 p = position;
        p.y += life * 0.52;
        p.x += sin(uTime * 0.8 + aSeed.x * 12.0) * 0.016;
        p.z += cos(uTime * 0.7 + aSeed.y * 10.0) * 0.016;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = clamp((15.0 + aSeed.y * 9.0) / max(0.8, -mv.z), 1.5, 5.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform vec3 uCyan;
      uniform vec3 uAmber;
      varying float vLife;
      varying float vHue;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float d = length(c) * 2.0;
        if (d > 1.0) discard;
        float glow = exp(-d * d * 4.4);
        float fade = smoothstep(0.0, 0.18, vLife) * (1.0 - smoothstep(0.72, 1.0, vLife));
        vec3 col = vHue > 0.84 ? uAmber : uCyan;
        float a = glow * fade * 0.46;
        gl_FragColor = vec4(col * a, a);
      }
    `,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  return { points, material, geometry };
}

export function createTerrainHoloShaderMaterial(): THREE.ShaderMaterial {
  const placeholderTex = new THREE.DataTexture(
    new Uint8Array([0, 0, 0, 0]),
    1,
    1,
    THREE.RGBAFormat,
  );
  placeholderTex.needsUpdate = true;

  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uReveal: { value: 1 },
      uLayerMode: { value: 0 },
      uFocusLocal: { value: new THREE.Vector2(0, 0) },
      uFocusStrength: { value: 0 },
      uHqLocal: { value: new THREE.Vector2(-0.52, 0.3) },
      uSurfaceTex: { value: placeholderTex },
      uCyan: { value: new THREE.Color(HOLO_CYAN) },
      uAmber: { value: new THREE.Color(HOLO_AMBER) },
      uMint: { value: new THREE.Color(HOLO_MINT) },
    },
    vertexShader: `
      attribute float aElev;
      attribute float aSkirt;
      varying vec2 vUv;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vElev;
      varying float vSkirt;
      void main() {
        vUv = uv;
        vLocal = position;
        vElev = aElev;
        vSkirt = aSkirt;
        vNormal = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uReveal;
      uniform float uLayerMode;
      uniform vec2 uFocusLocal;
      uniform float uFocusStrength;
      uniform vec2 uHqLocal;
      uniform sampler2D uSurfaceTex;
      uniform vec3 uCyan;
      uniform vec3 uAmber;
      uniform vec3 uMint;
      varying vec2 vUv;
      varying vec3 vLocal;
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vElev;
      varying float vSkirt;

      void main() {
        // Compute all screen-space derivatives unconditionally at top (D3D11 warning X3595 safe)
        float strata = vLocal.y * 48.0;
        float sLine = 1.0 - smoothstep(0.0, 1.35, abs(fract(strata - 0.5) - 0.5) / max(0.0001, fwidth(strata)));
        float cVal = vElev * 52.0;
        float rawContour = 1.0 - smoothstep(0.0, 1.25, abs(fract(cVal - 0.5) - 0.5) / max(0.0001, fwidth(cVal)));
        vec2 gCoord = vLocal.xz * 12.0;
        vec2 gDist = abs(fract(gCoord - 0.5) - 0.5) / max(vec2(0.0001), fwidth(gCoord));
        float gridLine = 1.0 - min(smoothstep(0.0, 1.15, gDist.x), smoothstep(0.0, 1.15, gDist.y));
        vec2 mgCoord = vLocal.xz * 3.0;
        vec2 mgDist = abs(fract(mgCoord - 0.5) - 0.5) / max(vec2(0.0001), fwidth(mgCoord));
        float majorGrid = 1.0 - min(smoothstep(0.0, 1.25, mgDist.x), smoothstep(0.0, 1.25, mgDist.y));

        vec3 n = normalize(vNormal);
        vec3 v = normalize(vView);
        float fres = pow(clamp(1.0 - abs(dot(n, v)), 0.0, 1.0), 2.0);
        float revealCut = mix(-0.095, 0.22, uReveal);
        float buildBand = (1.0 - smoothstep(0.0, 0.024, revealCut - vLocal.y)) * step(uReveal, 0.999);

        vec4 outCol;
        if (vSkirt > 0.5) {
          float bottomRim = 1.0 - smoothstep(0.0, 0.009, abs(vLocal.y - (-0.082)));
          float vGrad = smoothstep(-0.082, 0.03, vLocal.y);
          vec3 sCol = vec3(0.012, 0.068, 0.128) * (0.52 + 0.48 * vGrad)
            + uCyan * (sLine * 0.16 + bottomRim * 0.78 + fres * 0.16 + buildBand * 0.65)
            + uAmber * (buildBand * 0.28);
          float sAlpha = clamp(0.42 + sLine * 0.16 + bottomRim * 0.44 + buildBand * 0.3, 0.0, 0.92);
          outCol = vec4(sCol, sAlpha);
        } else {
          vec4 surf = texture2D(uSurfaceTex, vUv);
          float waterVal = surf.r;
          float isForest = smoothstep(0.25, 0.75, surf.g);
          float isRock = smoothstep(0.25, 0.75, surf.b);
          float isOre = smoothstep(0.25, 0.75, surf.a);

          float waterMask = smoothstep(0.08, 0.42, waterVal);
          float deepMask = smoothstep(0.65, 0.92, waterVal);
          float shoreline = smoothstep(0.04, 0.34, waterVal) * (1.0 - smoothstep(0.44, 0.82, waterVal));

          float reliefMask = smoothstep(0.008, 0.028, abs(vElev));
          float contour = rawContour * (0.12 + 0.88 * reliefMask);
          float slope = clamp(1.0 - abs(n.y), 0.0, 1.0);

          float tier1 = smoothstep(0.024, 0.060, vElev);
          float tier2 = smoothstep(0.088, 0.122, vElev);
          vec3 baseCol = mix(vec3(0.016, 0.088, 0.155), vec3(0.048, 0.210, 0.305), tier1);
          baseCol = mix(baseCol, vec3(0.095, 0.330, 0.445), tier2 * (1.0 - isRock));

          // Submerged seabed strata beneath translucent floating water layer
          vec3 bedCol = mix(vec3(0.010, 0.055, 0.125), vec3(0.005, 0.026, 0.082), deepMask);
          baseCol = mix(baseCol, bedCol, waterMask);
          baseCol = mix(baseCol, vec3(0.018, 0.175, 0.142), isForest * 0.82);

          float rockCrest = smoothstep(0.052, 0.118, vElev);
          vec3 rockCol = mix(vec3(0.016, 0.064, 0.118), vec3(0.052, 0.165, 0.255), rockCrest);
          baseCol = mix(baseCol, rockCol, isRock * 0.94);

          float orePulse = 0.86 + 0.14 * sin(uTime * 2.6 + vLocal.x * 12.0);
          baseCol = mix(baseCol, uAmber * (0.46 * orePulse), isOre * 0.85);

          float hqDist = length(vLocal.xz - uHqLocal);
          float sweepPhase = fract(hqDist * 0.62 - uTime * 0.20);
          float radarWave = exp(-pow((sweepPhase - 0.5) * 14.0, 2.0)) * smoothstep(1.35, 0.15, hqDist);
          float holoScan = 0.95 + 0.05 * sin(vLocal.y * 180.0 - uTime * 3.5);

          float rockEdgeBoost = isRock * (rockCrest * 0.06 + slope * 0.08);
          vec3 litCol = (baseCol
            + uCyan * (contour * 0.28 + gridLine * 0.065 + majorGrid * 0.13 + slope * 0.24 + fres * 0.16 + radarWave * 0.20 + shoreline * 0.38 + rockEdgeBoost)
            + uAmber * (isOre * (0.16 + fres * 0.14))
            + uMint * (isForest * contour * 0.15)) * holoScan;

          // Interactive tactical holo-layers (1=elevation/ramps, 2=threat, 3=resources)
          if (uLayerMode > 0.5 && uLayerMode < 1.5) {
            float elevNorm = smoothstep(0.015, 0.115, vElev);
            litCol = mix(litCol * 0.35, vec3(0.05, 0.28, 0.42) + uCyan * (contour * 0.65 + slope * 0.45), elevNorm + slope * 0.7);
          } else if (uLayerMode >= 1.5 && uLayerMode < 2.5) {
            float threatPulse = 0.5 + 0.5 * sin(uTime * 3.6 - length(vLocal.xz - uHqLocal) * 14.0);
            litCol = litCol * 0.46 + vec3(0.28, 0.06, 0.04) * (threatPulse * 0.36 + slope * 0.35);
          } else if (uLayerMode >= 2.5) {
            float resHighlight = clamp(isOre + isForest * 0.72, 0.0, 1.0);
            litCol = mix(litCol * 0.42, litCol * 1.25 + uAmber * (isOre * 0.45) + uMint * (isForest * 0.25), resHighlight);
          }

          if (uFocusStrength > 0.01) {
            float fDist = length(vLocal.xz - uFocusLocal);
            float fRing = exp(-pow((fDist - 0.13) * 42.0, 2.0));
            float fGlow = exp(-fDist * fDist * 45.0) * 0.22;
            litCol += uCyan * ((fRing * 0.75 + fGlow) * uFocusStrength);
          }

          vec3 col = min(litCol, vec3(0.76, 0.84, 0.90)) + (uCyan * 0.90 + uAmber * 0.38) * buildBand;

          float alpha = clamp(0.76 + contour * 0.12 + slope * 0.12 + isRock * 0.08 + isOre * 0.12 + shoreline * 0.12 + buildBand * 0.22, 0.0, 0.96);
          outCol = vec4(col, alpha);
        }

        if (uReveal < 0.999 && vLocal.y > revealCut) discard;
        gl_FragColor = outCol;
      }
    `,
  });
}
