// Seamless spherical equirectangular planet texture generator for the low-orbit
// vista: domain-warped continents, coastal shelf shading, dendritic night-side
// metropolitan lights + highway filaments, and wispy cyclonic cloud bands.
import * as THREE from 'three';

export interface PlanetTextureSuite {
  readonly albedoMap: THREE.CanvasTexture;
  readonly nightLightsMap: THREE.CanvasTexture;
  readonly cloudMap: THREE.CanvasTexture;
  dispose(): void;
}

export interface PlanetTexturePalette {
  readonly oceanDeep: readonly [number, number, number];
  readonly oceanShallow: readonly [number, number, number];
  readonly landLow: readonly [number, number, number];
  readonly landHigh: readonly [number, number, number];
  readonly cityAmber: readonly [number, number, number];
}

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('2D canvas context unavailable');
  }
  return [canvas, ctx];
}

function detRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const PERM = new Uint8Array(512);
const HASH_LUT = new Float32Array(256);

(() => {
  let s = 2463534242 >>> 0;
  const nextU32 = (): number => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s;
  };
  const base = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    base[i] = i;
    HASH_LUT[i] = nextU32() / 4294967296;
  }
  for (let i = 255; i > 0; i -= 1) {
    const j = nextU32() % (i + 1);
    const tmp = base[i] ?? 0;
    base[i] = base[j] ?? 0;
    base[j] = tmp;
  }
  for (let i = 0; i < 512; i += 1) {
    PERM[i] = base[i & 255] ?? 0;
  }
})();

function hash3(ix: number, iy: number, iz: number): number {
  const px = PERM[ix & 255] ?? 0;
  const pxy = PERM[(px + (iy & 255)) & 255] ?? 0;
  return HASH_LUT[(pxy + (iz & 255)) & 255] ?? 0;
}

function noise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = hash3(ix, iy, iz);
  const n100 = hash3(ix + 1, iy, iz);
  const n010 = hash3(ix, iy + 1, iz);
  const n110 = hash3(ix + 1, iy + 1, iz);
  const n001 = hash3(ix, iy, iz + 1);
  const n101 = hash3(ix + 1, iy, iz + 1);
  const n011 = hash3(ix, iy + 1, iz + 1);
  const n111 = hash3(ix + 1, iy + 1, iz + 1);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;
  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return nxy0 + (nxy1 - nxy0) * uz;
}

function fbm3(x: number, y: number, z: number, octaves: number): number {
  let v = 0;
  let a = 0.5;
  let px = x;
  let py = y;
  let pz = z;
  for (let i = 0; i < octaves; i += 1) {
    v += a * noise3(px, py, pz);
    px = px * 2.05 + 11.3;
    py = py * 2.05 + 7.1;
    pz = pz * 2.05 + 5.7;
    a *= 0.5;
  }
  return v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function lerpChannel(a: number, b: number, t: number): number {
  return Math.round(a + (b - a) * t);
}

function wrapPlanetTexture(
  canvas: HTMLCanvasElement,
  srgb: boolean,
  anisotropy: number,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = anisotropy;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function paintNightCityLights(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  landMask: Uint8Array,
  cityAmber: readonly [number, number, number],
): void {
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, w, h);
  const rand = detRand(9907);
  const [cr, cg, cb] = cityAmber;
  const scale = w / 1536;

  const hubs: { x: number; y: number }[] = [];
  for (let attempt = 0; attempt < 1600 && hubs.length < 210; attempt += 1) {
    const px = Math.floor(rand() * w);
    const py = Math.floor((0.12 + rand() * 0.76) * h);
    if (landMask[py * w + px] !== 1) continue;
    const coastStep = Math.max(4, Math.round(14 * scale));
    const nearCoast =
      landMask[py * w + ((px + coastStep) % w)] === 0 ||
      landMask[py * w + ((px - coastStep + w) % w)] === 0 ||
      landMask[Math.min(h - 1, py + coastStep) * w + px] === 0;
    if (nearCoast || rand() < 0.28) {
      hubs.push({ x: px, y: py });
    }
  }

  ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, 0.24)`;
  ctx.lineWidth = Math.max(0.7, 0.85 * scale);
  const maxLinkSq = 3200 * scale * scale;
  for (let i = 0; i < hubs.length; i += 1) {
    const a = hubs[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < hubs.length; j += 1) {
      const b = hubs[j];
      if (b === undefined) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      if (dx * dx + dy * dy < maxLinkSq && rand() < 0.45) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }
  }

  for (const hub of hubs) {
    const subCount = 14 + Math.floor(rand() * 24);
    for (let k = 0; k < subCount; k += 1) {
      const ang = rand() * Math.PI * 2;
      const dist = Math.pow(rand(), 1.3) * 22 * scale;
      const sx = Math.floor((hub.x + Math.cos(ang) * dist + w) % w);
      const sy = Math.max(0, Math.min(h - 1, Math.floor(hub.y + Math.sin(ang) * dist * 0.7)));
      if (landMask[sy * w + sx] !== 1) continue;
      const r = (k === 0 ? 1.35 : 0.7 + rand() * 0.5) * Math.max(0.75, scale);
      const alpha = k === 0 ? 0.9 : 0.3 + rand() * 0.46;
      ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha})`;
      ctx.fillRect(sx, sy, r, r);
    }
  }
}

export function createPlanetTextureSuite(
  pal: PlanetTexturePalette,
  software = false,
): PlanetTextureSuite {
  const w = software ? 256 : 384;
  const h = software ? 128 : 192;
  const [albedoCanvas, aCtx] = makeCanvas(w, h);
  const [nightCanvas, nCtx] = makeCanvas(w, h);
  const [cloudCanvas, cCtx] = makeCanvas(w, h);

  const aImg = aCtx.createImageData(w, h);
  const cImg = cCtx.createImageData(w, h);
  const landMask = new Uint8Array(w * h);

  const cosTheta = new Float32Array(w);
  const sinTheta = new Float32Array(w);
  for (let px = 0; px < w; px += 1) {
    const theta = (px / w) * Math.PI * 2;
    cosTheta[px] = Math.cos(theta);
    sinTheta[px] = Math.sin(theta);
  }

  const warpOct = 2;
  const contOct = software ? 3 : 4;
  const fineOct = 2;
  const cloudOct = 3;

  for (let py = 0; py < h; py += 1) {
    const phi = (py / (h - 1) - 0.5) * Math.PI;
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);

    for (let px = 0; px < w; px += 1) {
      const sx = cosPhi * (cosTheta[px] ?? 1);
      const sy = sinPhi;
      const sz = cosPhi * (sinTheta[px] ?? 0);

      const wx = fbm3(sx * 2.2 + 1.1, sy * 2.2 + 3.4, sz * 2.2 + 0.7, warpOct) - 0.5;
      const wy = fbm3(sx * 2.2 + 5.2, sy * 2.2 + 1.8, sz * 2.2 + 4.3, warpOct) - 0.5;
      const wz = fbm3(sx * 2.2 + 2.9, sy * 2.2 + 7.4, sz * 2.2 + 2.1, warpOct) - 0.5;

      const cont = fbm3(sx * 3.4 + wx * 1.35, sy * 3.4 + wy * 1.35, sz * 3.4 + wz * 1.35, contOct);
      const fine = fbm3(sx * 17.0, sy * 17.0, sz * 17.0, fineOct);
      const elev = cont + (fine - 0.5) * 0.18;

      const isLand = elev > 0.502;
      const idx = py * w + px;
      landMask[idx] = isLand ? 1 : 0;

      const off = idx * 4;
      if (!isLand) {
        const shelf = smoothstep(0.42, 0.502, elev);
        aImg.data[off] = lerpChannel(pal.oceanDeep[0], pal.oceanShallow[0], shelf);
        aImg.data[off + 1] = lerpChannel(pal.oceanDeep[1], pal.oceanShallow[1], shelf);
        aImg.data[off + 2] = lerpChannel(pal.oceanDeep[2], pal.oceanShallow[2], shelf);
      } else {
        const ridge = smoothstep(0.505, 0.72, elev);
        aImg.data[off] = lerpChannel(pal.landLow[0], pal.landHigh[0], ridge);
        aImg.data[off + 1] = lerpChannel(pal.landLow[1], pal.landHigh[1], ridge);
        aImg.data[off + 2] = lerpChannel(pal.landLow[2], pal.landHigh[2], ridge);
      }
      aImg.data[off + 3] = 255;

      const swirl = Math.sin(sy * 9.5 + sx * 3.2) * 0.34;
      const cWarp = fbm3(sx * 4.5 + swirl, sy * 6.0, sz * 4.5 - swirl, 3) - 0.5;
      const cVal = fbm3(sx * 7.8 + cWarp * 1.85, sy * 10.5, sz * 7.8 - cWarp * 1.85, cloudOct);
      const cAlpha = Math.round(smoothstep(0.45, 0.67, cVal) * 255);
      cImg.data[off] = cAlpha;
      cImg.data[off + 1] = cAlpha;
      cImg.data[off + 2] = cAlpha;
      cImg.data[off + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  cCtx.putImageData(cImg, 0, 0);
  paintNightCityLights(nCtx, w, h, landMask, pal.cityAmber);

  const aniso = software ? 1 : 16;
  const albedoMap = wrapPlanetTexture(albedoCanvas, true, aniso);
  const nightLightsMap = wrapPlanetTexture(nightCanvas, true, aniso);
  const cloudMap = wrapPlanetTexture(cloudCanvas, false, aniso);

  return {
    albedoMap,
    nightLightsMap,
    cloudMap,
    dispose: () => {
      albedoMap.dispose();
      nightLightsMap.dispose();
      cloudMap.dispose();
    },
  };
}
