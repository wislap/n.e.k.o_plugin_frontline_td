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
  floor,
  Fn,
  fract,
  length,
  max,
  mix,
  normalize,
  normalWorldGeometry,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
} from 'three/tsl';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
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

const hash31 = Fn(([pIn]: [Node<'vec3'>]) => {
  const p = fract(pIn.mul(vec3(443.897, 441.423, 437.195)));
  const q = p.add(dot(p, p.yzx.add(19.19)));
  return fract(q.x.add(q.y).mul(q.z));
});

function createStarfieldMaterial(): TimeMaterialHandle {
  const uTime = uniform(0);
  const vDir = varying(normalize(positionLocal), 'vVistaDir');
  const dir = normalize(vDir);

  const starLayer = (scale: number, threshold: number, sharpness: number): Node<'float'> => {
    const p = dir.mul(scale);
    const cell = floor(p);
    const f = fract(p).sub(0.5);
    const h = hash31(cell);
    const mask = step(threshold, h);
    const offset = vec3(hash31(cell.add(1.1)), hash31(cell.add(2.3)), hash31(cell.add(3.7)))
      .sub(0.5)
      .mul(0.55);
    const d = length(f.sub(offset));
    const twinkle = float(0.85).add(
      float(0.15).mul(sin(uTime.mul(float(1.2).add(h.mul(2.4))).add(h.mul(40.0)))),
    );
    const falloff = max(0.0, float(1.0).sub(d.mul(sharpness)));
    return mask.mul(falloff.mul(falloff).mul(falloff)).mul(twinkle);
  };

  const bandArg = dir.y.mul(0.82).sub(dir.x.mul(0.45)).add(0.12).mul(3.8);
  const band = exp(bandArg.mul(bandArg).negate());
  const s1 = starLayer(145.0, 0.964, 5.2);
  const s2 = starLayer(260.0, 0.946, 5.8).mul(0.55);
  const s3 = starLayer(72.0, 0.991, 4.6).mul(1.45);
  const temp = hash31(floor(dir.mul(145.0)).add(9.4));
  const starTint = mix(vec3(0.75, 0.86, 1.0), vec3(1.0, 0.91, 0.78), temp);
  const baseCol = vec3(0.008, 0.012, 0.022).add(vec3(0.014, 0.022, 0.038).mul(band));
  const starLum = s1.mul(1.1).add(s2.mul(0.75)).add(s3.mul(1.6));

  const material = new MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  material.colorNode = baseCol.add(starTint.mul(starLum));

  return {
    material,
    setTime: (timeSec: number) => {
      uTime.value = timeSec;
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
  const starMat = createStarfieldMaterial();
  const starMesh = new THREE.Mesh(starGeo, starMat.material);
  starMesh.renderOrder = -30;
  starMesh.frustumCulled = false;
  disposables.push(starGeo, starMat.material);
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
