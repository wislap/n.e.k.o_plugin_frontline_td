// Stylized 60fps high-altitude morning sea of clouds outside the panoramic
// -Z glass wall: warm dawn sky dome, 3 parallax vertex-displaced cloud decks,
// and 3 soft AdditiveBlending volumetric morning sunbeam cones.
import * as THREE from 'three';

export interface MorningCloudSeaResources {
  readonly group: THREE.Group;
  update(timeSeconds: number): void;
  dispose(): void;
}

const SKY_DOME_RADIUS = 240;
const SUN_DIRECTION = new THREE.Vector3(0.42, 0.24, -0.87).normalize();

function createSkyDomeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uZenith: { value: new THREE.Color('#7cb0e8') },
      uMidSky: { value: new THREE.Color('#dceeff') },
      uHorizon: { value: new THREE.Color('#ffe4c4') },
      uTrough: { value: new THREE.Color('#89a8c8') },
      uSunGlow: { value: new THREE.Color('#fff5e6') },
      uSunDir: { value: SUN_DIRECTION.clone() },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uZenith;
      uniform vec3 uMidSky;
      uniform vec3 uHorizon;
      uniform vec3 uTrough;
      uniform vec3 uSunGlow;
      uniform vec3 uSunDir;
      varying vec3 vDir;

      void main() {
        float h = vDir.y;
        vec3 upper = mix(uMidSky, uZenith, smoothstep(0.06, 0.65, h));
        vec3 sky = mix(uHorizon, upper, smoothstep(-0.04, 0.22, h));
        vec3 col = h < -0.02 ? mix(uHorizon, uTrough, smoothstep(-0.02, -0.35, h)) : sky;

        float sunDot = max(dot(normalize(vDir), uSunDir), 0.0);
        float halo = pow(sunDot, 10.0) * 0.35 + pow(sunDot, 96.0) * 0.55;
        col = mix(col, uSunGlow, clamp(halo, 0.0, 0.85));

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

interface CloudLayerConfig {
  readonly y: number;
  readonly zCenter: number;
  readonly width: number;
  readonly depth: number;
  readonly scale: number;
  readonly amplitude: number;
  readonly speedX: number;
  readonly speedZ: number;
  readonly opacity: number;
  readonly phase: number;
  readonly renderOrder: number;
}

const CLOUD_LAYERS: readonly CloudLayerConfig[] = [
  {
    y: -2.4,
    zCenter: -84,
    width: 320,
    depth: 170,
    scale: 0.032,
    amplitude: 1.35,
    speedX: 0.018,
    speedZ: 0.012,
    opacity: 0.94,
    phase: 0.0,
    renderOrder: -12,
  },
  {
    y: -5.2,
    zCenter: -102,
    width: 360,
    depth: 210,
    scale: 0.022,
    amplitude: 1.85,
    speedX: -0.012,
    speedZ: 0.008,
    opacity: 0.88,
    phase: 13.7,
    renderOrder: -14,
  },
  {
    y: -8.6,
    zCenter: -122,
    width: 400,
    depth: 240,
    scale: 0.016,
    amplitude: 2.25,
    speedX: 0.007,
    speedZ: 0.005,
    opacity: 0.82,
    phase: 29.4,
    renderOrder: -16,
  },
];

function createCloudLayerMaterial(cfg: CloudLayerConfig): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: cfg.scale },
      uAmplitude: { value: cfg.amplitude },
      uSpeed: { value: new THREE.Vector2(cfg.speedX, cfg.speedZ) },
      uPhase: { value: cfg.phase },
      uOpacity: { value: cfg.opacity },
      uHighlight: { value: new THREE.Color('#fff5e6') },
      uMidtone: { value: new THREE.Color('#c7ddf2') },
      uTrough: { value: new THREE.Color('#89a8c8') },
      uHorizonHaze: { value: new THREE.Color('#ffe4c4') },
      uSunDir: { value: SUN_DIRECTION.clone() },
    },
    vertexShader: `
      uniform float uTime;
      uniform float uScale;
      uniform float uAmplitude;
      uniform vec2 uSpeed;
      uniform float uPhase;

      varying float vCrest;
      varying float vDist;
      varying float vSunFacing;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float noise2d(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
      }

      float fbm2(vec2 p) {
        float v = 0.0;
        v += 0.65 * noise2d(p);
        v += 0.35 * noise2d(p * 2.13 + vec2(7.1, 3.4));
        return v;
      }

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vec2 sampleUv = worldPos.xz * uScale + uSpeed * uTime + vec2(uPhase, uPhase * 0.6);
        float n = fbm2(sampleUv);
        float nx = fbm2(sampleUv + vec2(0.18, 0.0));
        float nz = fbm2(sampleUv + vec2(0.0, 0.18));

        float billow = smoothstep(0.18, 0.88, n);
        worldPos.y += billow * uAmplitude;

        vec3 approxNormal = normalize(vec3((n - nx) * 2.2, 0.65, (n - nz) * 2.2));
        vSunFacing = clamp(dot(approxNormal, normalize(vec3(0.42, 0.35, -0.85))), 0.0, 1.0);
        vCrest = billow;
        vDist = length(worldPos.xz);

        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: `
      uniform float uOpacity;
      uniform vec3 uHighlight;
      uniform vec3 uMidtone;
      uniform vec3 uTrough;
      uniform vec3 uHorizonHaze;

      varying float vCrest;
      varying float vDist;
      varying float vSunFacing;

      void main() {
        vec3 base = mix(uTrough, uMidtone, smoothstep(0.05, 0.55, vCrest));
        float crestWarmth = smoothstep(0.42, 0.92, vCrest) * (0.65 + 0.35 * vSunFacing);
        vec3 col = mix(base, uHighlight, crestWarmth);

        float farHaze = smoothstep(75.0, 195.0, vDist);
        col = mix(col, uHorizonHaze, farHaze * 0.72);

        float edgeAlpha = (1.0 - smoothstep(145.0, 215.0, vDist)) * smoothstep(0.02, 0.25, vCrest + 0.12);
        gl_FragColor = vec4(col, uOpacity * edgeAlpha);
      }
    `,
  });
}

interface SunbeamConfig {
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number];
  readonly topRadius: number;
  readonly bottomRadius: number;
  readonly length: number;
  readonly intensity: number;
}

const SUNBEAM_CONFIGS: readonly SunbeamConfig[] = [
  {
    position: [-2.4, 2.65, -2.7],
    rotation: [0.58, 0.06, -0.34],
    topRadius: 0.55,
    bottomRadius: 1.35,
    length: 7.4,
    intensity: 0.065,
  },
  {
    position: [1.1, 2.75, -2.55],
    rotation: [0.6, 0.04, -0.32],
    topRadius: 0.65,
    bottomRadius: 1.5,
    length: 7.8,
    intensity: 0.08,
  },
  {
    position: [4.5, 2.65, -2.75],
    rotation: [0.57, 0.05, -0.35],
    topRadius: 0.5,
    bottomRadius: 1.25,
    length: 7.2,
    intensity: 0.06,
  },
];

function createSunbeamMaterial(intensity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: {
      uColor: { value: new THREE.Color('#fff0d2') },
      uIntensity: { value: intensity },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vNormal = normalize(normalMatrix * normal);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uIntensity;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        float fresnel = pow(abs(dot(normalize(vNormal), normalize(vViewDir))), 1.75);
        float axial = smoothstep(0.05, 0.48, vUv.y) * smoothstep(1.0, 0.72, vUv.y);
        float shimmer = 0.92 + 0.08 * sin(uTime * 0.45 + vUv.x * 6.28318);
        float alpha = fresnel * axial * shimmer * uIntensity;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });
}

export function createMorningCloudSea(): MorningCloudSeaResources {
  const group = new THREE.Group();
  group.name = 'MorningCloudSea';

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const animatedMaterials: THREE.ShaderMaterial[] = [];

  const skyGeo = new THREE.SphereGeometry(SKY_DOME_RADIUS, 32, 20);
  const skyMat = createSkyDomeMaterial();
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.name = 'DawnSkyDome';
  skyMesh.renderOrder = -20;
  skyMesh.frustumCulled = false;
  geometries.push(skyGeo);
  materials.push(skyMat);
  group.add(skyMesh);

  for (let i = 0; i < CLOUD_LAYERS.length; i++) {
    const cfg = CLOUD_LAYERS[i];
    if (cfg === undefined) {
      continue;
    }
    const geo = new THREE.PlaneGeometry(cfg.width, cfg.depth, 72, 48);
    const mat = createCloudLayerMaterial(cfg);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `CloudLayer_${i}`;
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(0, cfg.y, cfg.zCenter);
    mesh.renderOrder = cfg.renderOrder;
    mesh.frustumCulled = false;
    geometries.push(geo);
    materials.push(mat);
    animatedMaterials.push(mat);
    group.add(mesh);
  }

  for (let i = 0; i < SUNBEAM_CONFIGS.length; i++) {
    const beam = SUNBEAM_CONFIGS[i];
    if (beam === undefined) {
      continue;
    }
    const geo = new THREE.CylinderGeometry(
      beam.topRadius,
      beam.bottomRadius,
      beam.length,
      20,
      1,
      true,
    );
    const mat = createSunbeamMaterial(beam.intensity);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `MorningSunbeam_${i}`;
    mesh.position.set(beam.position[0], beam.position[1], beam.position[2]);
    mesh.rotation.set(beam.rotation[0], beam.rotation[1], beam.rotation[2]);
    mesh.renderOrder = 4;
    geometries.push(geo);
    materials.push(mat);
    animatedMaterials.push(mat);
    group.add(mesh);
  }

  return {
    group,
    update(timeSeconds: number): void {
      for (const mat of animatedMaterials) {
        const uTime = mat.uniforms['uTime'] as { value: number } | undefined;
        if (uTime !== undefined) {
          uTime.value = timeSeconds;
        }
      }
    },
    dispose(): void {
      for (const geo of geometries) {
        geo.dispose();
      }
      for (const mat of materials) {
        mat.dispose();
      }
    },
  };
}
