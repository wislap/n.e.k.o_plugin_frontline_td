// Low-orbit space vista outside the panoramic bow window (V1 Golden-Blue
// Terminator): branchless multi-layer starfield dome, domain-warped low-orbit
// planet with golden sunrise terminator & night-side coastal city lights,
// drifting cyclonic cloud shell, Rayleigh/sunset atmosphere halo, and escort frigates.
import * as THREE from 'three';
import {
  cameraPosition,
  clamp,
  dot,
  exp,
  float,
  max,
  mix,
  normalize,
  normalWorldGeometry,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
} from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { createSkyDomeMaterial } from '../theme/atmosphere';
import { createPlanetTextureSuite, type PlanetTexturePalette } from './orbital-planet-textures';

export interface OrbitalSpaceVista {
  readonly group: THREE.Group;
  update(timeSec: number): void;
  dispose(): void;
}

interface TimeMaterialHandle {
  readonly material: MeshBasicNodeMaterial;
  setTime(timeSec: number): void;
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

interface StarfieldMaterialHandle extends TimeMaterialHandle {
  dispose(): void;
}

function buildStarfieldAtlasTexture(software: boolean): THREE.DataTexture {
  const width = software ? 512 : 1024;
  const height = software ? 256 : 512;
  const data = new Uint8Array(width * height * 4);
  const starCount = software ? 950 : 2200;

  let seed = 0x5f3759df;
  const nextRand = (): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let i = 0; i < starCount; i += 1) {
    const u = nextRand();
    // Uniform spherical area distribution: sin(lat) = 2 * rand - 1, avoiding polar clustering.
    const sinLat = nextRand() * 2 - 1;
    const lat = Math.asin(Math.max(-0.992, Math.min(0.992, sinLat)));
    const cosLat = Math.max(0.12, Math.cos(lat));
    const v = lat / Math.PI + 0.5;

    const tierRoll = nextRand();
    const peakLum =
      tierRoll > 0.94
        ? 1.35 + nextRand() * 0.95
        : tierRoll > 0.62
          ? 0.55 + nextRand() * 0.6
          : 0.24 + nextRand() * 0.28;
    const radiusPx = tierRoll > 0.94 ? 1.55 : tierRoll > 0.62 ? 1.2 : 0.95;
    const temp = nextRand();
    const tintR = 0.75 + (1.0 - 0.75) * temp;
    const tintG = 0.86 + (0.91 - 0.86) * temp;
    const tintB = 1.0 + (0.78 - 1.0) * temp;
    const phaseByte = Math.max(1, Math.min(255, Math.round(nextRand() * 255)));

    const cx = u * width;
    const cy = v * height;
    const rx = Math.min(6, Math.ceil(radiusPx / cosLat));
    const ry = Math.ceil(radiusPx);
    const iyMin = Math.max(0, Math.floor(cy - ry));
    const iyMax = Math.min(height - 1, Math.ceil(cy + ry));
    const ixMin = Math.floor(cx - rx);
    const ixMax = Math.ceil(cx + rx);

    for (let iy = iyMin; iy <= iyMax; iy += 1) {
      const dy = (iy + 0.5 - cy) / radiusPx;
      const dy2 = dy * dy;
      if (dy2 >= 1) continue;
      for (let ixRaw = ixMin; ixRaw <= ixMax; ixRaw += 1) {
        const dx = ((ixRaw + 0.5 - cx) * cosLat) / radiusPx;
        const d2 = dx * dx + dy2;
        if (d2 >= 1) continue;
        const falloff = 1 - Math.sqrt(d2);
        const lum = (peakLum * (falloff * falloff * falloff)) / 2.4;
        const ix = ((ixRaw % width) + width) % width;
        const base = (iy * width + ix) * 4;
        const addR = Math.round(tintR * lum * 255);
        const addG = Math.round(tintG * lum * 255);
        const addB = Math.round(tintB * lum * 255);
        if (addR + addG + addB <= 0) continue;
        const prevPeak = Math.max(data[base] ?? 0, data[base + 1] ?? 0, data[base + 2] ?? 0);
        data[base] = Math.min(255, (data[base] ?? 0) + addR);
        data[base + 1] = Math.min(255, (data[base + 1] ?? 0) + addG);
        data[base + 2] = Math.min(255, (data[base + 2] ?? 0) + addB);
        if (Math.max(addR, addG, addB) >= prevPeak) {
          data[base + 3] = phaseByte;
        }
      }
    }
  }

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function createStarfieldMaterial(software: boolean): StarfieldMaterialHandle {
  const uTime = uniform(0);
  const starTex = buildStarfieldAtlasTexture(software);
  const starTexNode = texture(starTex, uv());
  starTexNode.updateMatrix = false;

  const vDir = varying(normalize(positionLocal), 'vVistaDir');
  const dir = normalize(vDir);

  const bandArg = dir.y.mul(0.82).sub(dir.x.mul(0.45)).add(0.12).mul(3.8);
  const band = exp(bandArg.mul(bandArg).negate());
  const baseCol = vec3(0.008, 0.012, 0.022).add(vec3(0.014, 0.022, 0.038).mul(band));

  const phase = starTexNode.a;
  const twinkle = float(0.86).add(
    float(0.14).mul(sin(uTime.mul(float(1.2).add(phase.mul(2.2))).add(phase.mul(40.0)))),
  );
  const starCol = starTexNode.rgb.mul(2.4).mul(twinkle);

  const material = createSkyDomeMaterial(baseCol.add(starCol));

  return {
    material,
    setTime: (timeSec: number) => {
      uTime.value = timeSec;
    },
    dispose: () => {
      starTex.dispose();
      material.dispose();
    },
  };
}

function createTexturedPlanetMaterial(
  albedoMap: THREE.Texture,
  nightLightsMap: THREE.Texture,
  cloudMap: THREE.Texture,
  terminatorHex: string,
  sunDir: THREE.Vector3,
): TimeMaterialHandle {
  const uTime = uniform(0);
  const uTerminator = uniform(new THREE.Color(terminatorHex));
  const uSunDir = uniform(sunDir.clone());

  const n = normalize(normalWorldGeometry);
  const v = normalize(cameraPosition.sub(positionWorld));
  const l = normalize(uSunDir);

  const vUv = uv();
  const surfUv = vec2(vUv.x.add(uTime.mul(0.0012)), vUv.y);
  const cloudShadowUv = vec2(vUv.x.add(uTime.mul(0.0018)).add(0.004), vUv.y);

  const albedo = texture(albedoMap, surfUv).rgb;
  const cityGlow = texture(nightLightsMap, surfUv).rgb;
  const cloudDens = texture(cloudMap, cloudShadowUv).r;

  const ndl = dot(n, l);
  const dayFactor = smoothstep(-0.08, 0.24, ndl);
  const twilightArg = ndl.sub(0.03).mul(10.5);
  const twilightBand = exp(twilightArg.mul(twilightArg).negate());
  const cloudShadow = mix(1.0, 0.48, cloudDens.mul(dayFactor));

  const waterMask = float(1.0).sub(smoothstep(0.05, 0.18, albedo.r.sub(albedo.b.mul(0.55))));
  const h = normalize(l.add(v));
  const oceanSpec = pow(max(dot(n, h), 0.0), 56.0)
    .mul(waterMask)
    .mul(dayFactor)
    .mul(0.65);

  const nightMask = float(1.0).sub(smoothstep(-0.18, 0.05, ndl));
  const lit = albedo
    .mul(float(0.015).add(float(1.18).mul(max(ndl, 0.0))))
    .mul(cloudShadow)
    .add(vec3(oceanSpec));
  const twilightTint = uTerminator.mul(twilightBand).mul(0.42);

  const fresnel = pow(clamp(float(1.0).sub(max(dot(n, v), 0.0)), 0.0, 1.0), 3.8);
  const limbBounce = mix(uTerminator, vec3(0.45, 0.76, 1.0), dayFactor)
    .mul(fresnel)
    .mul(float(0.14).add(float(0.68).mul(dayFactor)));

  const material = new MeshBasicNodeMaterial({
    fog: false,
  });
  material.colorNode = mix(albedo.mul(0.025), lit, dayFactor)
    .add(cityGlow.mul(nightMask).mul(1.45))
    .add(twilightTint)
    .add(limbBounce);

  return {
    material,
    setTime: (timeSec: number) => {
      uTime.value = timeSec;
    },
  };
}

function createCloudShellMaterial(
  cloudMap: THREE.Texture,
  terminatorHex: string,
  sunDir: THREE.Vector3,
): TimeMaterialHandle {
  const uTime = uniform(0);
  const uTerminator = uniform(new THREE.Color(terminatorHex));
  const uSunDir = uniform(sunDir.clone());

  const n = normalize(normalWorldGeometry);
  const vUv = uv();
  const cUv = vec2(vUv.x.add(uTime.mul(0.0018)), vUv.y);
  const dens = texture(cloudMap, cUv).r;
  const ndl = dot(n, normalize(uSunDir));
  const dayFactor = smoothstep(-0.06, 0.25, ndl);
  const twilightArg = ndl.sub(0.02).mul(11.0);
  const twilight = exp(twilightArg.mul(twilightArg).negate());

  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    fog: false,
  });
  material.colorNode = mix(vec3(0.14, 0.18, 0.26), vec3(1.0, 0.99, 0.97), dayFactor).add(
    uTerminator.mul(twilight).mul(0.65),
  );
  material.opacityNode = dens.mul(0.92).mul(float(0.2).add(float(0.8).mul(dayFactor)));

  return {
    material,
    setTime: (timeSec: number) => {
      uTime.value = timeSec;
    },
  };
}

function createAtmosphereMaterial(
  atmosDayHex: string,
  atmosTerminatorHex: string,
  sunDir: THREE.Vector3,
): MeshBasicNodeMaterial {
  const uSunDir = uniform(sunDir.clone());
  const uDayColor = uniform(new THREE.Color(atmosDayHex));
  const uTerminatorColor = uniform(new THREE.Color(atmosTerminatorHex));

  // Use un-negated outward geometry normal on BackSide to match mat3(modelMatrix) * normal.
  const n = normalize(normalWorldGeometry);
  const v = normalize(cameraPosition.sub(positionWorld));
  const limb = pow(clamp(float(0.68).sub(dot(n, v)), 0.0, 1.0), 4.2);
  const ndl = dot(n, normalize(uSunDir));
  const dayWeight = smoothstep(-0.18, 0.32, ndl);
  const sunsetArg = ndl.add(0.02).mul(7.0);
  const sunsetGlow = exp(sunsetArg.mul(sunsetArg).negate());
  const atmosCol = mix(uTerminatorColor, uDayColor, dayWeight);
  const intensity = limb.mul(
    float(0.08).add(float(1.48).mul(dayWeight)).add(float(0.9).mul(sunsetGlow)),
  );

  const material = new MeshBasicNodeMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  material.colorNode = atmosCol.mul(intensity);
  material.opacityNode = clamp(intensity, 0.0, 1.0);
  return material;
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

export function createOrbitalSpaceVista(software = false): OrbitalSpaceVista {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];
  const sunDir = new THREE.Vector3(...V1_SUN_DIRECTION).normalize();

  const starGeo = new THREE.SphereGeometry(260, 32, 20);
  const starMat = createStarfieldMaterial(software);
  const starMesh = new THREE.Mesh(starGeo, starMat.material);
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
  const planetMesh = new THREE.Mesh(planetGeo, planetMat.material);
  planetMesh.rotation.y = -Math.PI * 0.45;
  planetMesh.renderOrder = -20;
  disposables.push(planetGeo, planetMat.material);
  planetGroup.add(planetMesh);

  const cloudGeo = new THREE.SphereGeometry(
    planetRadius + 0.55,
    software ? 36 : 72,
    software ? 24 : 48,
  );
  const cloudMat = createCloudShellMaterial(planetSuite.cloudMap, V1_TERMINATOR_HEX, sunDir);
  const cloudMesh = new THREE.Mesh(cloudGeo, cloudMat.material);
  cloudMesh.rotation.y = -Math.PI * 0.45;
  cloudMesh.renderOrder = -18;
  disposables.push(cloudGeo, cloudMat.material);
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
      starMat.setTime(timeSec);
      planetMat.setTime(timeSec);
      cloudMat.setTime(timeSec);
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
