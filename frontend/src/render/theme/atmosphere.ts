// Single-source pure-code physical atmosphere, pre-baked tileable Perlin-Worley
// cloud atlas, curved spherical cloud shell, synchronized ground cloud shadows,
// and analytical exponential height fog. Shared across ThemeBackground (sky dome),
// battle-env (PMREM IBL), shaders.ts (aerial perspective + sunlit cloud-shadow rhythm),
// and fog-of-war.tsx (horizon cloud-sea edge matching).
import * as THREE from 'three';
import {
  abs,
  clamp,
  dot,
  exp,
  float,
  Fn,
  max,
  mix,
  normalize,
  pow,
  select,
  smoothstep,
  sqrt,
  texture,
  vec2,
  vec3,
} from 'three/tsl';
import { MeshBasicNodeMaterial, type Node, type TextureNode } from 'three/webgpu';

const CLOUD_ATLAS_SIZE = 256;

function hashPeriodic2D(ix: number, iy: number, period: number, seed: number): number {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let h =
    Math.imul(wx, 374761393) ^ Math.imul(wy, 668265263) ^ Math.imul(seed, 1442695041) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function periodicValueNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hashPeriodic2D(ix, iy, period, seed);
  const b = hashPeriodic2D(ix + 1, iy, period, seed);
  const c = hashPeriodic2D(ix, iy + 1, period, seed);
  const d = hashPeriodic2D(ix + 1, iy + 1, period, seed);
  return a + (b - a) * sx + (c - a + (a - b - c + d) * sx) * sy;
}

function buildPeriodicWorleyGrid(period: number, seed: number): Float32Array {
  const pts = new Float32Array(period * period * 2);
  for (let cy = 0; cy < period; cy++) {
    for (let cx = 0; cx < period; cx++) {
      const base = (cy * period + cx) * 2;
      pts[base] = 0.08 + hashPeriodic2D(cx, cy, period, seed) * 0.84;
      pts[base + 1] = 0.08 + hashPeriodic2D(cx, cy, period, seed + 97) * 0.84;
    }
  }
  return pts;
}

function samplePeriodicWorley(u: number, v: number, period: number, pts: Float32Array): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  let baseIx = ix % period;
  if (baseIx < 0) baseIx += period;
  let baseIy = iy % period;
  if (baseIy < 0) baseIy += period;
  let bestD2 = 4.0;
  for (let dy = -1; dy <= 1; dy++) {
    let cy = baseIy + dy;
    if (cy < 0) cy += period;
    else if (cy >= period) cy -= period;
    const row = cy * period;
    for (let dx = -1; dx <= 1; dx++) {
      let cx = baseIx + dx;
      if (cx < 0) cx += period;
      else if (cx >= period) cx -= period;
      const base = (row + cx) * 2;
      const px = dx + (pts[base] ?? 0.5) - fx;
      const py = dy + (pts[base + 1] ?? 0.5) - fy;
      const d2 = px * px + py * py;
      if (d2 < bestD2) {
        bestD2 = d2;
      }
    }
  }
  return bestD2 >= 1.0 ? 1.0 : Math.sqrt(bestD2);
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

/**
 * Pure-code deterministic tileable 256x256 RGBA Perlin-Worley cloud atlas:
 *   R = 4-octave periodic macro FBM cloud mass
 *   G = 4-octave periodic inverted Worley cumulus cauliflower billow
 *   B = periodic domain-warp X
 *   A = periodic domain-warp Y
 * Pre-baked once with hardware mipmaps so sky clouds and ground cloud shadows
 * render crisply without per-pixel Worley loops.
 */
function createCloudNoiseAtlas(): THREE.DataTexture {
  const N = CLOUD_ATLAS_SIZE;
  const data = new Uint8Array(N * N * 4);
  const wGrid6 = buildPeriodicWorleyGrid(6, 131);
  const wGrid12 = buildPeriodicWorleyGrid(12, 257);
  const wGrid24 = buildPeriodicWorleyGrid(24, 521);
  const wGrid48 = buildPeriodicWorleyGrid(48, 823);

  for (let iy = 0; iy < N; iy++) {
    const v = iy / N;
    for (let ix = 0; ix < N; ix++) {
      const u = ix / N;
      const warpX = periodicValueNoise(u, v, 4, 17) * 0.65 + periodicValueNoise(u, v, 8, 37) * 0.35;
      const warpY = periodicValueNoise(u, v, 4, 59) * 0.65 + periodicValueNoise(u, v, 8, 83) * 0.35;

      const wu = u + (warpX - 0.5) * 0.085;
      const wv = v + (warpY - 0.5) * 0.085;
      const fbm =
        periodicValueNoise(wu, wv, 4, 101) * 0.44 +
        periodicValueNoise(wu, wv, 8, 149) * 0.27 +
        periodicValueNoise(wu, wv, 16, 211) * 0.17 +
        periodicValueNoise(wu, wv, 32, 307) * 0.12;

      const b0 = Math.pow(Math.max(0, 1.0 - samplePeriodicWorley(wu, wv, 6, wGrid6)), 0.78);
      const b1 = Math.pow(Math.max(0, 1.0 - samplePeriodicWorley(wu, wv, 12, wGrid12)), 0.8);
      const b2 = Math.pow(Math.max(0, 1.0 - samplePeriodicWorley(wu, wv, 24, wGrid24)), 0.82);
      const b3 = Math.pow(Math.max(0, 1.0 - samplePeriodicWorley(wu, wv, 48, wGrid48)), 0.85);
      const worleyBillow = b0 * 0.44 + b1 * 0.27 + b2 * 0.18 + b3 * 0.11;

      const idx = (iy * N + ix) * 4;
      data[idx] = clampByte(fbm * 255);
      data[idx + 1] = clampByte(worleyBillow * 255);
      data[idx + 2] = clampByte(warpX * 255);
      data[idx + 3] = clampByte(warpY * 255);
    }
  }

  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

let cachedCloudAtlas: THREE.DataTexture | null = null;

function getCloudNoiseAtlasTexture(): THREE.DataTexture {
  cachedCloudAtlas ??= createCloudNoiseAtlas();
  return cachedCloudAtlas;
}

function createCloudAtlasSamplerNode(): TextureNode {
  const node = texture(getCloudNoiseAtlasTexture());
  node.updateMatrix = false;
  return node;
}

/**
 * Pure-code physical Rayleigh + Ozone (Chappuis band) + dual-lobe Mie
 * atmospheric sky radiance in linear HDR space, calibrated for Battle's
 * Zero-Toe Khronos PBR Neutral display transform.
 */
export const evalPhysicalSkyRadiance = Fn(
  ([viewDirRaw, sunDirRaw, includeSunDisc]: [
    Node<'vec3'>,
    Node<'vec3'>,
    Node<'float'>,
  ]): Node<'vec3'> => {
    const viewDir = normalize(viewDirRaw);
    const sunDir = normalize(sunDirRaw);
    const h = max(viewDir.y.add(0.01), 0.0);
    const mu = dot(viewDir, sunDir);
    const muPos = max(mu, 0.0);

    // Smooth optical airmass (~0.9 at zenith, ~28 at horizon).
    const airMass = float(1.0).div(h.add(float(0.105).mul(pow(h.add(0.055), 0.42))));

    // Rayleigh lambda^-4 scattering + Ozone Chappuis green/orange absorption (eliminates cyan/green cast).
    const betaR = vec3(0.054, 0.132, 0.345);
    const singleR = vec3(1.0).sub(exp(betaR.mul(airMass).negate()));
    const o3Mass = clamp(airMass.mul(0.32), 0.25, 3.8);
    const o3Trans = exp(vec3(-0.044, -0.078, -0.004).mul(o3Mass));
    const rayleighPhase = float(0.76).add(mu.mul(mu).mul(0.24));

    const horizonMist = exp(h.mul(-15.5));
    const midSkyLift = exp(h.mul(-3.9));
    const zenithDeep = vec3(0.024, 0.088, 0.305);
    const rayleighSky = zenithDeep
      .add(singleR.mul(o3Trans).mul(vec3(0.27, 0.44, 0.79)))
      .mul(rayleighPhase);
    const ceruleanBand = vec3(0.145, 0.38, 0.77);
    const horizonAir = vec3(0.55, 0.73, 0.93);

    let skyBase: Node<'vec3'> = mix(rayleighSky, ceruleanBand, midSkyLift.mul(0.46));
    skyBase = mix(skyBase, horizonAir, horizonMist.mul(0.85));

    // Dual-lobe Henyey-Greenstein Mie forward scattering.
    const g1 = float(0.58);
    const g1Sq = g1.mul(g1);
    const hg1 = float(1.0)
      .sub(g1Sq)
      .div(pow(max(float(1.0).add(g1Sq).sub(g1.mul(2.0).mul(mu)), 0.025), 1.5))
      .mul(0.064);
    const g2 = float(0.88);
    const g2Sq = g2.mul(g2);
    const hg2 = float(1.0)
      .sub(g2Sq)
      .div(pow(max(float(1.0).add(g2Sq).sub(g2.mul(2.0).mul(mu)), 0.009), 1.5))
      .mul(0.017);
    const aerosolHeight = float(0.32).add(exp(h.mul(-4.8)).mul(0.68));
    const mieWarm = vec3(1.0, 0.9, 0.73).mul(hg1.add(hg2)).mul(aerosolHeight);

    const sunDisc = smoothstep(0.999, 0.99972, muPos)
      .mul(smoothstep(-0.01, 0.04, viewDir.y))
      .mul(includeSunDisc);
    const discCol = vec3(3.6, 3.1, 2.4).mul(sunDisc);

    return max(skyBase.add(mieWarm).add(discCol), vec3(0.0));
  },
).setLayout({
  name: 'evalPhysicalSkyRadiance',
  type: 'vec3',
  inputs: [
    { name: 'viewDirRaw', type: 'vec3' },
    { name: 'sunDirRaw', type: 'vec3' },
    { name: 'includeSunDisc', type: 'float' },
  ],
});

/**
 * Dual-altitude curved planetary cloud shells (sculpted 2-slice parallax Perlin-Worley
 * cumulus + wispy cirrus) backed by the pre-baked tileable 256x256 Perlin-Worley atlas,
 * with 3-step directional sun light march, Beer-Lambert transmittance, Schneider powder
 * edge-glow, Henyey-Greenstein silver lining, and horizon aerial dissolution.
 */
export const evalCurvedSkyClouds = Fn(
  ([viewDirRaw, sunDirRaw, skyCol, uTime]: [
    Node<'vec3'>,
    Node<'vec3'>,
    Node<'vec3'>,
    Node<'float'>,
  ]): Node<'vec3'> => {
    const atlas = createCloudAtlasSamplerNode();
    const viewDir = normalize(viewDirRaw);
    const sunDir = normalize(sunDirRaw);
    const h = max(viewDir.y, 0.0);
    const mu = dot(viewDir, sunDir);
    const wind = vec2(uTime.mul(0.00055), uTime.mul(0.00032));

    const rE = float(520.0);
    const bTerm = rE.mul(h);

    const hBase = float(11.0);
    const tBase = sqrt(bTerm.mul(bTerm).add(rE.mul(2.0).mul(hBase)).add(hBase.mul(hBase))).sub(
      bTerm,
    );
    const hTop = float(16.0);
    const tTop = sqrt(bTerm.mul(bTerm).add(rE.mul(2.0).mul(hTop)).add(hTop.mul(hTop))).sub(bTerm);

    const uvScale = float(0.0044);
    const uvBase = viewDir.xz.mul(tBase.mul(uvScale)).add(wind);
    const uvTop = viewDir.xz.mul(tTop.mul(uvScale)).add(wind).add(vec2(0.014, 0.009));

    const cloudLod = clamp(tBase.sub(36.0).mul(0.014), 0.0, 1.85).toVar('vCloudLod');
    const fineLod = clamp(tBase.sub(26.0).mul(0.017), 0.0, 2.25).toVar('vCloudFineLod');

    const sampleBase = atlas.sample(uvBase).level(cloudLod).toVar('vCloudBase');
    const sampleTop = atlas.sample(uvTop).level(cloudLod).toVar('vCloudTop');
    const fineUv = uvTop.mul(2.85).add(sampleTop.zw.sub(0.5).mul(0.16)).add(vec2(0.31, 0.17));
    const fineDetail = atlas.sample(fineUv).level(fineLod).toVar('vCloudFine');
    const microDetail = atlas
      .sample(fineUv.mul(2.25).add(fineDetail.zw.sub(0.5).mul(0.11)).add(vec2(0.63, 0.41)))
      .level(fineLod)
      .toVar('vCloudMicro');

    const fineErode = float(1.0)
      .sub(fineDetail.g)
      .mul(0.28)
      .add(float(1.0).sub(microDetail.g).mul(0.15));
    const rawBase = sampleBase.r
      .mul(0.6)
      .add(sampleBase.g.mul(0.52))
      .sub(float(1.0).sub(fineDetail.g).mul(0.22))
      .sub(0.03);
    const rawTop = sampleTop.r.mul(0.58).add(sampleTop.g.mul(0.54)).sub(fineErode);
    const densBase = smoothstep(0.45, 0.56, rawBase);
    const densTop = smoothstep(0.43, 0.54, rawTop);
    const dens = clamp(max(densBase, densTop.mul(0.96)), 0.0, 1.0);

    const crownMask = clamp(densTop.sub(densBase.mul(0.58)).add(0.24), 0.0, 1.0);

    const sunStep = normalize(sunDir.xz.add(vec2(1e-4, 0.0))).mul(0.028);
    const m1 = atlas.sample(uvTop.add(sunStep.mul(0.85))).level(cloudLod);
    const m2 = atlas.sample(uvTop.add(sunStep.mul(2.15))).level(cloudLod);
    const m3 = atlas.sample(uvBase.add(sunStep.mul(3.9))).level(cloudLod);
    const s1 = smoothstep(0.42, 0.64, m1.r.mul(0.58).add(m1.g.mul(0.42)));
    const s2 = smoothstep(0.42, 0.64, m2.r.mul(0.58).add(m2.g.mul(0.42)));
    const s3 = smoothstep(0.42, 0.64, m3.r.mul(0.58).add(m3.g.mul(0.42)));
    const tauSun = s1.mul(0.54).add(s2.mul(0.36)).add(s3.mul(0.28)).mul(4.1);

    const beer = exp(tauSun.negate());
    const powder = float(1.0)
      .sub(exp(dens.mul(-5.2)))
      .mul(0.46)
      .add(0.54);
    const silverRim = pow(max(mu, 1e-5), 6.0)
      .mul(float(1.0).sub(dens.mul(0.58)))
      .mul(1.1);
    const hgForward = float(0.92)
      .add(pow(max(mu, 1e-5), 4.0).mul(0.56))
      .add(silverRim);

    const sunTopCol = vec3(1.68, 1.58, 1.41).mul(powder).mul(hgForward);
    const skyUnderCol = mix(vec3(0.16, 0.3, 0.56), vec3(0.36, 0.52, 0.77), crownMask.mul(0.52));
    const litFrac = clamp(
      beer.mul(0.68).add(crownMask.mul(0.42)).sub(float(1.0).sub(fineDetail.g).mul(0.12)),
      0.0,
      1.0,
    );
    const cumulusCol = mix(skyUnderCol, sunTopCol, smoothstep(0.16, 0.84, litFrac));

    const hCir = float(29.0);
    const tCir = sqrt(bTerm.mul(bTerm).add(rE.mul(2.0).mul(hCir)).add(hCir.mul(hCir))).sub(bTerm);
    const cirLod = clamp(tCir.sub(60.0).mul(0.01), 0.0, 1.5);
    const cirUv = viewDir.xz
      .mul(tCir.mul(vec2(0.0019, 0.0086)))
      .add(wind.mul(1.8))
      .add(vec2(0.27, 0.61));
    const cirWarp = atlas.sample(cirUv.mul(0.65)).level(cirLod).zw.sub(0.5).mul(vec2(0.16, 0.055));
    const cirSample = atlas.sample(cirUv.add(cirWarp)).level(cirLod);
    const cirStreak = atlas.sample(cirUv.mul(vec2(3.1, 1.65)).add(cirWarp)).level(cirLod);
    const cirMask = smoothstep(
      0.55,
      0.74,
      cirSample.r.mul(0.52).add(cirStreak.r.mul(0.3)).add(cirStreak.g.mul(0.18)),
    )
      .mul(smoothstep(0.016, 0.075, h))
      .mul(exp(max(tCir.sub(110.0), 0.0).mul(-0.0068)))
      .mul(0.42);
    const afterCirrus = mix(skyCol, vec3(1.24, 1.25, 1.29), cirMask);

    const cumBand = smoothstep(0.003, 0.02, h);
    const aerialFade = exp(max(tBase.sub(88.0), 0.0).mul(-0.0092));
    const cumAlpha = clamp(dens.mul(0.97).mul(cumBand).mul(aerialFade), 0.0, 0.98);
    const cumFinalCol = mix(skyCol, cumulusCol, clamp(aerialFade.mul(0.86).add(0.14), 0.0, 1.0));

    return mix(afterCirrus, cumFinalCol, cumAlpha);
  },
);

/**
 * Synchronized macro drifting ground cloud-shadow factor in [0, 1]
 * (0 = soft cool-sky cloud shadow, 1 = clear sunlit ground).
 * Samples the same tileable Perlin-Worley cloud atlas in a single hardware-filtered tap.
 */
export const evalGroundCloudShadow = Fn(
  ([worldXZ, sunDirRaw, uTime]: [Node<'vec2'>, Node<'vec3'>, Node<'float'>]): Node<'float'> => {
    const atlas = createCloudAtlasSamplerNode();
    const sunDir = normalize(sunDirRaw);
    const wind = vec2(uTime.mul(0.00055), uTime.mul(0.00032));
    const projShift = sunDir.xz.div(max(sunDir.y, 0.28)).mul(0.022);
    const uv = worldXZ.mul(0.0215).add(projShift).add(wind).add(vec2(0.41, 0.29));
    const s = atlas.sample(uv);
    const cloudCover = smoothstep(0.42, 0.66, s.r.mul(0.68).add(s.g.mul(0.32)));
    return float(1.0).sub(cloudCover);
  },
);

/**
 * Closed-form analytical exponential height fog optical attenuation (in-scatter
 * fraction in [0, 1]) along the camera-to-world ray. Near/mid battlefield stays
 * razor-sharp, while distant foothills and alpine peaks step cleanly into
 * physical sky radiance matching the sky dome seamlessly.
 */
export const evalAnalyticalHeightFog = Fn(
  ([camY, worldY, baseY, effDist, focusDist, outDist]: [
    Node<'float'>,
    Node<'float'>,
    Node<'float'>,
    Node<'float'>,
    Node<'float'>,
    Node<'float'>,
  ]): Node<'float'> => {
    const fogStart = max(float(72.0), focusDist.mul(1.26));
    const fogDist = max(float(0.0), effDist.sub(fogStart));

    const b = float(0.026);
    const ya = max(float(0.0), camY.sub(baseY));
    const yb = max(float(0.0), worldY.sub(baseY));
    const x = b.mul(yb.sub(ya));
    const absX = abs(x);
    const safeX = select(absX.lessThan(1e-3), float(1e-3), x);
    const integ = select(
      absX.lessThan(1e-3),
      float(1.0).sub(x.mul(0.5)),
      float(1.0).sub(exp(safeX.negate())).div(safeX),
    );
    const heightTerm = clamp(exp(b.mul(ya).negate()).mul(integ), 0.22, 1.32);

    const opticalDepth = fogDist.mul(0.0029).mul(heightTerm);
    const aerialFog = float(1.0).sub(exp(opticalDepth.negate()));

    const rimFade = smoothstep(268.0, 338.0, outDist);
    const farClipFade = smoothstep(382.0, 464.0, effDist);
    return clamp(max(aerialFog, max(rimFade, farClipFade)), 0.0, 1.0);
  },
).setLayout({
  name: 'evalAnalyticalHeightFog',
  type: 'float',
  inputs: [
    { name: 'camY', type: 'float' },
    { name: 'worldY', type: 'float' },
    { name: 'baseY', type: 'float' },
    { name: 'effDist', type: 'float' },
    { name: 'focusDist', type: 'float' },
    { name: 'outDist', type: 'float' },
  ],
});

/**
 * Shared BackSide unlit sky-dome NodeMaterial factory used by both the visual
 * daylight sky dome (`ThemeBackground`) and the PMREM IBL bake dome (`battle-env`).
 */
export function createSkyDomeMaterial(
  colorNode: Node<'vec3'>,
  name?: string,
): MeshBasicNodeMaterial {
  return new MeshBasicNodeMaterial({
    ...(name !== undefined ? { name } : {}),
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    colorNode,
  });
}
