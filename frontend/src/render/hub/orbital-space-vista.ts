// Low-orbit space vista outside the panoramic bow window (V1 Golden-Blue
// Terminator): branchless multi-layer starfield dome, domain-warped low-orbit
// planet with golden sunrise terminator & night-side coastal city lights,
// drifting cyclonic cloud shell, Rayleigh/sunset atmosphere halo, and escort frigates.
import * as THREE from 'three';
import { createPlanetTextureSuite, type PlanetTexturePalette } from './orbital-planet-textures';

export interface OrbitalSpaceVista {
  readonly group: THREE.Group;
  update(timeSec: number): void;
  dispose(): void;
}

const V1_SUN_DIRECTION: readonly [number, number, number] = [0.68, 0.14, -0.62];
const V1_TERMINATOR_HEX = '#ff8a3a';
const V1_ATMOS_DAY_HEX = '#62b8ff';
const V1_ATMOS_TERMINATOR_HEX = '#ff7024';
const V1_PLANET_OFFSET: readonly [number, number, number] = [-10, -56, -86];
const V1_PLANET_PALETTE: PlanetTexturePalette = {
  oceanDeep: [7, 19, 36],
  oceanShallow: [18, 56, 94],
  landLow: [96, 82, 68],
  landHigh: [176, 152, 128],
  cityAmber: [255, 192, 92],
};

function createStarfieldMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      varying vec3 vDir;

      float hash31(vec3 p) {
        p = fract(p * vec3(443.897, 441.423, 437.195));
        p += dot(p, p.yzx + 19.19);
        return fract((p.x + p.y) * p.z);
      }

      float starLayer(vec3 dir, float scale, float threshold, float sharpness) {
        vec3 p = dir * scale;
        vec3 cell = floor(p);
        vec3 f = fract(p) - 0.5;
        float h = hash31(cell);
        float mask = step(threshold, h);
        vec3 offset = (vec3(hash31(cell + 1.1), hash31(cell + 2.3), hash31(cell + 3.7)) - 0.5) * 0.55;
        float d = length(f - offset);
        float twinkle = 0.85 + 0.15 * sin(uTime * (1.2 + h * 2.4) + h * 40.0);
        return mask * pow(max(0.0, 1.0 - d * sharpness), 3.0) * twinkle;
      }

      void main() {
        vec3 dir = normalize(vDir);
        float band = exp(-pow((dir.y * 0.82 - dir.x * 0.45 + 0.12) * 3.8, 2.0));
        vec3 col = vec3(0.008, 0.012, 0.022) + vec3(0.014, 0.022, 0.038) * band;

        float s1 = starLayer(dir, 145.0, 0.964, 5.2);
        float s2 = starLayer(dir, 260.0, 0.946, 5.8) * 0.55;
        float s3 = starLayer(dir, 72.0, 0.991, 4.6) * 1.45;

        float temp = hash31(floor(dir * 145.0) + 9.4);
        vec3 starTint = mix(vec3(0.75, 0.86, 1.0), vec3(1.0, 0.91, 0.78), temp);
        col += starTint * (s1 * 1.1 + s2 * 0.75 + s3 * 1.6);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createTexturedPlanetMaterial(
  albedoMap: THREE.Texture,
  nightLightsMap: THREE.Texture,
  cloudMap: THREE.Texture,
  terminatorHex: string,
  sunDir: THREE.Vector3,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    fog: false,
    uniforms: {
      uAlbedo: { value: albedoMap },
      uNightLights: { value: nightLightsMap },
      uClouds: { value: cloudMap },
      uTerminator: { value: new THREE.Color(terminatorHex) },
      uSunDir: { value: sunDir.clone() },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform sampler2D uAlbedo;
      uniform sampler2D uNightLights;
      uniform sampler2D uClouds;
      uniform vec3 uTerminator;
      uniform vec3 uSunDir;
      uniform float uTime;

      varying vec2 vUv;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);

        vec2 surfUv = vec2(vUv.x + uTime * 0.0012, vUv.y);
        vec2 cloudShadowUv = vec2(vUv.x + uTime * 0.0018 + 0.004, vUv.y);

        vec3 albedo = texture2D(uAlbedo, surfUv).rgb;
        vec3 cityGlow = texture2D(uNightLights, surfUv).rgb;
        float cloudDens = texture2D(uClouds, cloudShadowUv).r;

        float ndl = dot(N, L);
        float dayFactor = smoothstep(-0.08, 0.24, ndl);
        float twilightBand = exp(-pow((ndl - 0.03) * 10.5, 2.0));
        float cloudShadow = mix(1.0, 0.48, cloudDens * dayFactor);

        float waterMask = smoothstep(0.18, 0.05, albedo.r - albedo.b * 0.55);
        vec3 H = normalize(L + V);
        float oceanSpec = pow(max(dot(N, H), 0.0), 56.0) * waterMask * dayFactor * 0.65;

        float nightMask = smoothstep(0.05, -0.18, ndl);
        vec3 lit = albedo * (0.015 + 1.18 * max(ndl, 0.0)) * cloudShadow + vec3(oceanSpec);
        vec3 twilightTint = uTerminator * twilightBand * 0.42;

        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.8);
        vec3 limbBounce = mix(uTerminator, vec3(0.45, 0.76, 1.0), dayFactor) * fresnel * (0.14 + 0.68 * dayFactor);

        vec3 col = mix(albedo * 0.025, lit, dayFactor)
          + cityGlow * nightMask * 1.45
          + twilightTint
          + limbBounce;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

function createCloudShellMaterial(
  cloudMap: THREE.Texture,
  terminatorHex: string,
  sunDir: THREE.Vector3,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
    uniforms: {
      uClouds: { value: cloudMap },
      uTerminator: { value: new THREE.Color(terminatorHex) },
      uSunDir: { value: sunDir.clone() },
      uTime: { value: 0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uClouds;
      uniform vec3 uTerminator;
      uniform vec3 uSunDir;
      uniform float uTime;
      varying vec2 vUv;
      varying vec3 vWorldNormal;

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec2 cUv = vec2(vUv.x + uTime * 0.0018, vUv.y);
        float dens = texture2D(uClouds, cUv).r;
        float ndl = dot(N, normalize(uSunDir));
        float dayFactor = smoothstep(-0.06, 0.25, ndl);
        float twilight = exp(-pow((ndl - 0.02) * 11.0, 2.0));
        vec3 col = mix(vec3(0.14, 0.18, 0.26), vec3(1.0, 0.99, 0.97), dayFactor) + uTerminator * twilight * 0.65;
        gl_FragColor = vec4(col, dens * 0.92 * (0.20 + 0.80 * dayFactor));
      }
    `,
  });
}

function createAtmosphereMaterial(
  atmosDayHex: string,
  atmosTerminatorHex: string,
  sunDir: THREE.Vector3,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
    uniforms: {
      uSunDir: { value: sunDir.clone() },
      uDayColor: { value: new THREE.Color(atmosDayHex) },
      uTerminatorColor: { value: new THREE.Color(atmosTerminatorHex) },
    },
    vertexShader: `
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uDayColor;
      uniform vec3 uTerminatorColor;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;

      void main() {
        vec3 N = normalize(vWorldNormal);
        vec3 V = normalize(cameraPosition - vWorldPos);
        float limb = pow(clamp(0.68 - dot(N, V), 0.0, 1.0), 4.2);
        float ndl = dot(N, normalize(uSunDir));
        float dayWeight = smoothstep(-0.18, 0.32, ndl);
        float sunsetGlow = exp(-pow((ndl + 0.02) * 7.0, 2.0));
        vec3 atmosCol = mix(uTerminatorColor, uDayColor, dayWeight);
        float intensity = limb * (0.08 + 1.48 * dayWeight + 0.90 * sunsetGlow);
        gl_FragColor = vec4(atmosCol * intensity, clamp(intensity, 0.0, 1.0));
      }
    `,
  });
}

function buildEscortFrigate(accentHex: string): {
  readonly group: THREE.Group;
  dispose(): void;
} {
  const g = new THREE.Group();
  const bodyGeo = new THREE.BoxGeometry(2.6, 0.42, 0.72);
  const prowGeo = new THREE.ConeGeometry(0.42, 1.1, 4);
  const engineGeo = new THREE.SphereGeometry(0.14, 8, 8);
  const hullMat = new THREE.MeshStandardMaterial({
    color: '#202834',
    roughness: 0.45,
    metalness: 0.7,
  });
  const engineMat = new THREE.MeshBasicMaterial({ color: accentHex });

  const hull = new THREE.Mesh(bodyGeo, hullMat);
  const prow = new THREE.Mesh(prowGeo, hullMat);
  prow.rotation.z = -Math.PI / 2;
  prow.rotation.x = Math.PI / 4;
  prow.position.set(1.8, 0, 0);

  const eng1 = new THREE.Mesh(engineGeo, engineMat);
  eng1.position.set(-1.35, 0.08, -0.18);
  const eng2 = new THREE.Mesh(engineGeo, engineMat);
  eng2.position.set(-1.35, 0.08, 0.18);

  g.add(hull, prow, eng1, eng2);
  return {
    group: g,
    dispose: () => {
      bodyGeo.dispose();
      prowGeo.dispose();
      engineGeo.dispose();
      hullMat.dispose();
      engineMat.dispose();
    },
  };
}

function setTimeUniform(mat: THREE.ShaderMaterial, timeSec: number): void {
  const uTime = mat.uniforms['uTime'] as { value: number } | undefined;
  if (uTime !== undefined) {
    uTime.value = timeSec;
  }
}

export function createOrbitalSpaceVista(software = false): OrbitalSpaceVista {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];
  const sunDir = new THREE.Vector3(...V1_SUN_DIRECTION).normalize();

  const starGeo = new THREE.SphereGeometry(260, 32, 20);
  const starMat = createStarfieldMaterial();
  const starMesh = new THREE.Mesh(starGeo, starMat);
  starMesh.renderOrder = -30;
  starMesh.frustumCulled = false;
  disposables.push(starGeo, starMat);
  group.add(starMesh);

  const planetSuite = createPlanetTextureSuite(V1_PLANET_PALETTE, software);
  disposables.push(planetSuite);

  const planetGroup = new THREE.Group();
  planetGroup.position.set(...V1_PLANET_OFFSET);
  group.add(planetGroup);

  const planetRadius = 74;
  const segsW = software ? 48 : 96;
  const segsH = software ? 32 : 64;
  const planetGeo = new THREE.SphereGeometry(planetRadius, segsW, segsH);
  const planetMat = createTexturedPlanetMaterial(
    planetSuite.albedoMap,
    planetSuite.nightLightsMap,
    planetSuite.cloudMap,
    V1_TERMINATOR_HEX,
    sunDir,
  );
  const planetMesh = new THREE.Mesh(planetGeo, planetMat);
  planetMesh.rotation.y = -Math.PI * 0.45;
  planetMesh.renderOrder = -20;
  disposables.push(planetGeo, planetMat);
  planetGroup.add(planetMesh);

  const cloudGeo = new THREE.SphereGeometry(
    planetRadius + 0.55,
    software ? 36 : 72,
    software ? 24 : 48,
  );
  const cloudMat = createCloudShellMaterial(planetSuite.cloudMap, V1_TERMINATOR_HEX, sunDir);
  const cloudMesh = new THREE.Mesh(cloudGeo, cloudMat);
  cloudMesh.rotation.y = -Math.PI * 0.45;
  cloudMesh.renderOrder = -18;
  disposables.push(cloudGeo, cloudMat);
  planetGroup.add(cloudMesh);

  const atmosGeo = new THREE.SphereGeometry(
    planetRadius + 2.6,
    software ? 36 : 72,
    software ? 24 : 48,
  );
  const atmosMat = createAtmosphereMaterial(V1_ATMOS_DAY_HEX, V1_ATMOS_TERMINATOR_HEX, sunDir);
  const atmosMesh = new THREE.Mesh(atmosGeo, atmosMat);
  atmosMesh.renderOrder = -16;
  disposables.push(atmosGeo, atmosMat);
  planetGroup.add(atmosMesh);

  const frigates: { root: THREE.Group; baseX: number; speed: number }[] = [];
  const fleetPlacements = [
    { pos: [-18, 4.6, -42] as const, scale: 0.78, rotY: 0.2, speed: 0.14 },
    { pos: [21, 7.2, -52] as const, scale: 0.6, rotY: 0.12, speed: 0.09 },
    { pos: [-8.5, 9.8, -60] as const, scale: 0.45, rotY: 0.18, speed: 0.06 },
  ];
  for (const fp of fleetPlacements) {
    const f = buildEscortFrigate(V1_ATMOS_DAY_HEX);
    f.group.position.set(fp.pos[0], fp.pos[1], fp.pos[2]);
    f.group.scale.setScalar(fp.scale);
    f.group.rotation.set(0.05, fp.rotY, 0.02);
    disposables.push(f);
    group.add(f.group);
    frigates.push({ root: f.group, baseX: fp.pos[0], speed: fp.speed });
  }

  return {
    group,
    update: (timeSec: number) => {
      setTimeUniform(starMat, timeSec);
      setTimeUniform(planetMat, timeSec);
      setTimeUniform(cloudMat, timeSec);
      for (let i = 0; i < frigates.length; i += 1) {
        const f = frigates[i];
        if (f !== undefined) {
          f.root.position.x = f.baseX + Math.sin(timeSec * f.speed + i * 2.1) * 0.9;
        }
      }
    },
    dispose: () => {
      for (const d of disposables) {
        d.dispose();
      }
    },
  };
}
