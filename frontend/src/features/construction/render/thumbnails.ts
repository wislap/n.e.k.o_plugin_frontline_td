// Pure-TypeScript 2x-SSAA Z-buffered studio thumbnail rasterizer for BuildMenu:
// renders each buildable structure's chamfered silhouette + foundation plinth
// under 4-slot PBR Hemisphere/Directional lighting and AgX tone mapping into a
// 2D <canvas> (`72x72` PNG data URL) without instantiating a separate
// `THREE.WebGLRenderer` or `THREE.MeshStandardMaterial` (eliminating legacy
// GLSL ShaderLib bundle bloat and synchronous WebGL context/readback stalls).
import * as THREE from 'three';
import type { ContentDb } from '../../../content/index';
import { VISUAL } from '../../../render/theme/index';
import { STRUCTURE_SILHOUETTES, type StructureSilhouette } from '../content';
import { buildSilhouetteGeometryData, type SilhouetteGeometryData } from './structure-geometries';

const THUMB_SIZE = 72;
const SS_FACTOR = 2;
const SS_SIZE = THUMB_SIZE * SS_FACTOR;
const STUDIO_FOV_DEG = 30;
const TAN_HALF_FOV = Math.tan((STUDIO_FOV_DEG * Math.PI) / 360);
const FOCAL = 1 / TAN_HALF_FOV;
const NEAR_Z = 0.1;

const THUMB_TONE_EXPOSURE = 1.08;
const THUMB_ACCENT_HEX = '#46b8ff';
const THUMB_EMISSIVE_HEX = '#ffb347';
const STRUCT_ROUGHNESS = 0.42;
const STRUCT_METALNESS = 0.14;

// Studio lighting rig matching the calibrated Hemisphere + Directional key setup.
const HEMI_SKY = new THREE.Color('#cfe2f5').multiplyScalar(1.1);
const HEMI_GROUND = new THREE.Color('#4a5240').multiplyScalar(1.1);
const SUN_COLOR = new THREE.Color('#fff4dd').multiplyScalar(2.4);
const SUN_LEN = Math.hypot(3, 5, 2.5);
const SUN_DIR_X = 3 / SUN_LEN;
const SUN_DIR_Y = 5 / SUN_LEN;
const SUN_DIR_Z = 2.5 / SUN_LEN;

interface BakedMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly slots: Float32Array;
  readonly indices: Uint16Array;
  readonly halfX: number;
  readonly halfY: number;
  readonly halfZ: number;
  readonly centerY: number;
}

const PLINTH_BOX: SilhouetteGeometryData = (() => {
  // 6 outward-wound CCW faces of a unit box [-0.5, 0.5]^3.
  const quads: ReadonlyArray<{
    readonly n: readonly [number, number, number];
    readonly v: ReadonlyArray<readonly [number, number, number]>;
  }> = [
    {
      n: [0, 1, 0],
      v: [
        [-0.5, 0.5, -0.5],
        [-0.5, 0.5, 0.5],
        [0.5, 0.5, 0.5],
        [0.5, 0.5, -0.5],
      ],
    },
    {
      n: [0, -1, 0],
      v: [
        [-0.5, -0.5, -0.5],
        [0.5, -0.5, -0.5],
        [0.5, -0.5, 0.5],
        [-0.5, -0.5, 0.5],
      ],
    },
    {
      n: [0, 0, 1],
      v: [
        [-0.5, -0.5, 0.5],
        [0.5, -0.5, 0.5],
        [0.5, 0.5, 0.5],
        [-0.5, 0.5, 0.5],
      ],
    },
    {
      n: [0, 0, -1],
      v: [
        [0.5, -0.5, -0.5],
        [-0.5, -0.5, -0.5],
        [-0.5, 0.5, -0.5],
        [0.5, 0.5, -0.5],
      ],
    },
    {
      n: [1, 0, 0],
      v: [
        [0.5, -0.5, 0.5],
        [0.5, -0.5, -0.5],
        [0.5, 0.5, -0.5],
        [0.5, 0.5, 0.5],
      ],
    },
    {
      n: [-1, 0, 0],
      v: [
        [-0.5, -0.5, -0.5],
        [-0.5, -0.5, 0.5],
        [-0.5, 0.5, 0.5],
        [-0.5, 0.5, -0.5],
      ],
    },
  ];
  const positions = new Float32Array(24 * 3);
  const normals = new Float32Array(24 * 3);
  const colors = new Float32Array(24 * 3);
  const slots = new Float32Array(24);
  const indices = new Uint16Array(36);
  const padCol = new THREE.Color(VISUAL.pad.color);
  let vi = 0;
  let ii = 0;
  for (const q of quads) {
    const base = vi;
    for (const p of q.v) {
      positions[vi * 3] = p[0];
      positions[vi * 3 + 1] = p[1];
      positions[vi * 3 + 2] = p[2];
      normals[vi * 3] = q.n[0];
      normals[vi * 3 + 1] = q.n[1];
      normals[vi * 3 + 2] = q.n[2];
      colors[vi * 3] = padCol.r;
      colors[vi * 3 + 1] = padCol.g;
      colors[vi * 3 + 2] = padCol.b;
      vi += 1;
    }
    indices[ii] = base;
    indices[ii + 1] = base + 1;
    indices[ii + 2] = base + 2;
    indices[ii + 3] = base;
    indices[ii + 4] = base + 2;
    indices[ii + 5] = base + 3;
    ii += 6;
  }
  return { positions, normals, colors, slots, indices };
})();

export function bakeThumbnailSlotColors(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const cloned = source.clone();
  if (!cloned.hasAttribute('position')) {
    return cloned;
  }
  const count = cloned.getAttribute('position').count;
  const slotAttr = cloned.hasAttribute('aSlot') ? cloned.getAttribute('aSlot') : null;
  const shadeAttr = cloned.hasAttribute('color') ? cloned.getAttribute('color') : null;

  const bodyCol = new THREE.Color(VISUAL.materials.structureBody);
  const trimCol = new THREE.Color(VISUAL.materials.structureTrim);
  const accentCol = new THREE.Color(THUMB_ACCENT_HEX);
  const emissiveCol = new THREE.Color(THUMB_EMISSIVE_HEX);
  const colors = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const slot = slotAttr !== null ? Math.round(slotAttr.getX(i)) : 0;
    const shade = shadeAttr !== null ? shadeAttr.getX(i) : 1;
    const base = i * 3;
    if (slot === 1) {
      colors[base] = trimCol.r * shade;
      colors[base + 1] = trimCol.g * shade;
      colors[base + 2] = trimCol.b * shade;
    } else if (slot === 2) {
      colors[base] = accentCol.r * shade;
      colors[base + 1] = accentCol.g * shade;
      colors[base + 2] = accentCol.b * shade;
    } else if (slot === 3) {
      colors[base] = emissiveCol.r;
      colors[base + 1] = emissiveCol.g;
      colors[base + 2] = emissiveCol.b;
    } else {
      colors[base] = bodyCol.r * shade;
      colors[base + 1] = bodyCol.g * shade;
      colors[base + 2] = bodyCol.b * shade;
    }
  }
  cloned.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return cloned;
}

function bakeSilhouetteMesh(data: SilhouetteGeometryData): BakedMesh {
  const vertCount = data.positions.length / 3;
  const bodyCol = new THREE.Color(VISUAL.materials.structureBody);
  const trimCol = new THREE.Color(VISUAL.materials.structureTrim);
  const accentCol = new THREE.Color(THUMB_ACCENT_HEX);
  const emissiveCol = new THREE.Color(THUMB_EMISSIVE_HEX);
  const colors = new Float32Array(vertCount * 3);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < vertCount; i++) {
    const base = i * 3;
    const px = data.positions[base] ?? 0;
    const py = data.positions[base + 1] ?? 0;
    const pz = data.positions[base + 2] ?? 0;
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (pz < minZ) minZ = pz;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
    if (pz > maxZ) maxZ = pz;

    const slot = Math.round(data.slots[i] ?? 0);
    const shade = data.colors[base] ?? 1;
    if (slot === 1) {
      colors[base] = trimCol.r * shade;
      colors[base + 1] = trimCol.g * shade;
      colors[base + 2] = trimCol.b * shade;
    } else if (slot === 2) {
      colors[base] = accentCol.r * shade;
      colors[base + 1] = accentCol.g * shade;
      colors[base + 2] = accentCol.b * shade;
    } else if (slot === 3) {
      colors[base] = emissiveCol.r;
      colors[base + 1] = emissiveCol.g;
      colors[base + 2] = emissiveCol.b;
    } else {
      colors[base] = bodyCol.r * shade;
      colors[base + 1] = bodyCol.g * shade;
      colors[base + 2] = bodyCol.b * shade;
    }
  }

  const hasBounds = Number.isFinite(minX);
  const halfX = hasBounds ? (maxX - minX) * 0.5 : 0.5;
  const halfY = hasBounds ? (maxY - minY) * 0.5 : 0.5;
  const halfZ = hasBounds ? (maxZ - minZ) * 0.5 : 0.5;
  const centerY = hasBounds ? (minY + maxY) * 0.5 : 0.5;

  return {
    positions: data.positions,
    normals: data.normals,
    colors,
    slots: data.slots,
    indices: data.indices,
    halfX,
    halfY,
    halfZ,
    centerY,
  };
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function agxCurve(ev01: number): number {
  const x = clamp01(ev01);
  const x2 = x * x;
  const x4 = x2 * x2;
  return (
    15.5 * x4 * x2 -
    40.14 * x4 * x +
    31.96 * x4 -
    6.868 * x2 * x +
    0.4298 * x2 +
    0.1191 * x -
    0.00232
  );
}

function linearToSrgbByte(lin: number): number {
  const c = clamp01(lin);
  const srgb = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(clamp01(srgb) * 255);
}

// Three.js r187 AgX display transform (Linear sRGB -> Rec.2020 -> AgX Inset ->
// log2 EV polynomial -> AgX Outset -> Linear sRGB -> sRGB byte).
function agxTonemapToSrgb(
  hdrR: number,
  hdrG: number,
  hdrB: number,
  outRgba: Uint8ClampedArray,
  byteOffset: number,
): void {
  const er = Math.max(0, hdrR * THUMB_TONE_EXPOSURE);
  const eg = Math.max(0, hdrG * THUMB_TONE_EXPOSURE);
  const eb = Math.max(0, hdrB * THUMB_TONE_EXPOSURE);

  const recR = 0.6274 * er + 0.3293 * eg + 0.0433 * eb;
  const recG = 0.0691 * er + 0.9195 * eg + 0.0113 * eb;
  const recB = 0.0164 * er + 0.088 * eg + 0.8956 * eb;

  const inR = 0.8566271533 * recR + 0.0951212405 * recG + 0.0482516061 * recB;
  const inG = 0.1373189729 * recR + 0.7612419906 * recG + 0.1014390365 * recB;
  const inB = 0.111898213 * recR + 0.0767994186 * recG + 0.8113023684 * recB;

  const minEv = -12.47393;
  const spanEv = 4.026069 - minEv;
  const dR = agxCurve((Math.log2(Math.max(inR, 1e-10)) - minEv) / spanEv);
  const dG = agxCurve((Math.log2(Math.max(inG, 1e-10)) - minEv) / spanEv);
  const dB = agxCurve((Math.log2(Math.max(inB, 1e-10)) - minEv) / spanEv);

  const outR = Math.pow(
    Math.max(0, 1.1271005818 * dR - 0.1106066431 * dG - 0.0164939387 * dB),
    2.2,
  );
  const outG = Math.pow(
    Math.max(0, -0.1413297635 * dR + 1.1578237022 * dG - 0.0164939387 * dB),
    2.2,
  );
  const outB = Math.pow(
    Math.max(0, -0.1413297635 * dR - 0.1106066431 * dG + 1.2519364066 * dB),
    2.2,
  );

  const linR = 1.6605 * outR - 0.5876 * outG - 0.0728 * outB;
  const linG = -0.1246 * outR + 1.1329 * outG - 0.0083 * outB;
  const linB = -0.0182 * outR - 0.1006 * outG + 1.1187 * outB;

  outRgba[byteOffset] = linearToSrgbByte(linR);
  outRgba[byteOffset + 1] = linearToSrgbByte(linG);
  outRgba[byteOffset + 2] = linearToSrgbByte(linB);
}

interface RasterTarget {
  readonly zbuf: Float32Array;
  readonly rbuf: Float32Array;
  readonly gbuf: Float32Array;
  readonly bbuf: Float32Array;
  readonly abuf: Uint8Array;
  readonly vScreenX: Float32Array;
  readonly vScreenY: Float32Array;
  readonly vInvZ: Float32Array;
  readonly vR: Float32Array;
  readonly vG: Float32Array;
  readonly vB: Float32Array;
}

function createRasterTarget(maxVerts: number): RasterTarget {
  const pixels = SS_SIZE * SS_SIZE;
  return {
    zbuf: new Float32Array(pixels),
    rbuf: new Float32Array(pixels),
    gbuf: new Float32Array(pixels),
    bbuf: new Float32Array(pixels),
    abuf: new Uint8Array(pixels),
    vScreenX: new Float32Array(maxVerts),
    vScreenY: new Float32Array(maxVerts),
    vInvZ: new Float32Array(maxVerts),
    vR: new Float32Array(maxVerts),
    vG: new Float32Array(maxVerts),
    vB: new Float32Array(maxVerts),
  };
}

interface CameraBasis {
  readonly eyeX: number;
  readonly eyeY: number;
  readonly eyeZ: number;
  readonly rightX: number;
  readonly rightY: number;
  readonly rightZ: number;
  readonly upX: number;
  readonly upY: number;
  readonly upZ: number;
  readonly fwdX: number;
  readonly fwdY: number;
  readonly fwdZ: number;
}

function computeCameraBasis(eyeX: number, eyeY: number, eyeZ: number, lookY: number): CameraBasis {
  let fwdX = -eyeX;
  let fwdY = lookY - eyeY;
  let fwdZ = -eyeZ;
  const fLen = Math.hypot(fwdX, fwdY, fwdZ) || 1;
  fwdX /= fLen;
  fwdY /= fLen;
  fwdZ /= fLen;

  // right = normalize(cross(fwd, worldUp=(0,1,0))) = (-fwdZ, 0, fwdX)
  let rightX = -fwdZ;
  const rightY = 0;
  let rightZ = fwdX;
  const rLen = Math.hypot(rightX, rightZ) || 1;
  rightX /= rLen;
  rightZ /= rLen;

  // up = cross(right, fwd)
  const upX = rightY * fwdZ - rightZ * fwdY;
  const upY = rightZ * fwdX - rightX * fwdZ;
  const upZ = rightX * fwdY - rightY * fwdX;

  return { eyeX, eyeY, eyeZ, rightX, rightY, rightZ, upX, upY, upZ, fwdX, fwdY, fwdZ };
}

function rasterizeScaledMesh(
  rt: RasterTarget,
  geo: {
    readonly positions: Float32Array;
    readonly normals: Float32Array;
    readonly colors: Float32Array;
    readonly slots: Float32Array;
    readonly indices: Uint16Array;
  },
  sx: number,
  sy: number,
  sz: number,
  oy: number,
  roughness: number,
  metalness: number,
  cam: CameraBasis,
  nearZ: number,
): void {
  const vertCount = geo.positions.length / 3;
  const invSx = 1 / Math.max(sx, 1e-5);
  const invSy = 1 / Math.max(sy, 1e-5);
  const invSz = 1 / Math.max(sz, 1e-5);
  const alpha = roughness * roughness;
  const alpha2 = alpha * alpha;
  const kVis = ((roughness + 1) * (roughness + 1)) / 8;

  for (let i = 0; i < vertCount; i++) {
    const b = i * 3;
    const wx = (geo.positions[b] ?? 0) * sx;
    const wy = (geo.positions[b + 1] ?? 0) * sy + oy;
    const wz = (geo.positions[b + 2] ?? 0) * sz;

    const dx = wx - cam.eyeX;
    const dy = wy - cam.eyeY;
    const dz = wz - cam.eyeZ;
    const vz = dx * cam.fwdX + dy * cam.fwdY + dz * cam.fwdZ;
    if (vz <= nearZ) {
      rt.vInvZ[i] = -1;
      continue;
    }
    const vx = dx * cam.rightX + dy * cam.rightY + dz * cam.rightZ;
    const vy = dx * cam.upX + dy * cam.upY + dz * cam.upZ;
    const invZ = 1 / vz;
    rt.vInvZ[i] = invZ;
    rt.vScreenX[i] = (vx * FOCAL * invZ * 0.5 + 0.5) * SS_SIZE;
    rt.vScreenY[i] = (0.5 - vy * FOCAL * invZ * 0.5) * SS_SIZE;

    // World normal under non-uniform scale (inverse-transpose).
    let nx = (geo.normals[b] ?? 0) * invSx;
    let ny = (geo.normals[b + 1] ?? 1) * invSy;
    let nz = (geo.normals[b + 2] ?? 0) * invSz;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;

    const cr = geo.colors[b] ?? 0.5;
    const cg = geo.colors[b + 1] ?? 0.5;
    const cb = geo.colors[b + 2] ?? 0.5;
    const isEmissive = Math.round(geo.slots[i] ?? 0) === 3;

    const diffR = cr * (1 - metalness);
    const diffG = cg * (1 - metalness);
    const diffB = cb * (1 - metalness);
    const f0R = 0.04 * (1 - metalness) + cr * metalness;
    const f0G = 0.04 * (1 - metalness) + cg * metalness;
    const f0B = 0.04 * (1 - metalness) + cb * metalness;

    // Hemisphere indirect diffuse.
    const hemiW = clamp01(ny * 0.5 + 0.5);
    const irrR = HEMI_GROUND.r + (HEMI_SKY.r - HEMI_GROUND.r) * hemiW;
    const irrG = HEMI_GROUND.g + (HEMI_SKY.g - HEMI_GROUND.g) * hemiW;
    const irrB = HEMI_GROUND.b + (HEMI_SKY.b - HEMI_GROUND.b) * hemiW;

    let litR = diffR * irrR;
    let litG = diffG * irrG;
    let litB = diffB * irrB;

    // Directional key light (Lambert + Cook-Torrance GGX specular).
    const nDotL = Math.max(0, nx * SUN_DIR_X + ny * SUN_DIR_Y + nz * SUN_DIR_Z);
    if (nDotL > 0) {
      let viewX = -dx;
      let viewY = -dy;
      let viewZ = -dz;
      const vLen = Math.hypot(viewX, viewY, viewZ) || 1;
      viewX /= vLen;
      viewY /= vLen;
      viewZ /= vLen;

      const nDotV = Math.max(1e-4, nx * viewX + ny * viewY + nz * viewZ);
      let hx = SUN_DIR_X + viewX;
      let hy = SUN_DIR_Y + viewY;
      let hz = SUN_DIR_Z + viewZ;
      const hLen = Math.hypot(hx, hy, hz) || 1;
      hx /= hLen;
      hy /= hLen;
      hz /= hLen;

      const nDotH = Math.max(0, nx * hx + ny * hy + nz * hz);
      const vDotH = Math.max(0, viewX * hx + viewY * hy + viewZ * hz);
      const denom = nDotH * nDotH * (alpha2 - 1) + 1;
      const dTerm = alpha2 / (Math.PI * denom * denom);
      const gTerm = (nDotL / (nDotL * (1 - kVis) + kVis)) * (nDotV / (nDotV * (1 - kVis) + kVis));
      const fres = Math.pow(1 - vDotH, 5);
      const specScale = (dTerm * gTerm) / Math.max(4 * nDotL * nDotV, 1e-4);
      const fR = f0R + (1 - f0R) * fres;
      const fG = f0G + (1 - f0G) * fres;
      const fB = f0B + (1 - f0B) * fres;

      const invPi = 1 / Math.PI;
      litR += (diffR * invPi + fR * specScale) * SUN_COLOR.r * nDotL;
      litG += (diffG * invPi + fG * specScale) * SUN_COLOR.g * nDotL;
      litB += (diffB * invPi + fB * specScale) * SUN_COLOR.b * nDotL;
    }

    if (isEmissive) {
      litR += cr * 0.38;
      litG += cg * 0.38;
      litB += cb * 0.38;
    }

    // Store perspective-divided radiance for perspective-correct interpolation.
    rt.vR[i] = litR * invZ;
    rt.vG[i] = litG * invZ;
    rt.vB[i] = litB * invZ;
  }

  const triCount = geo.indices.length / 3;
  for (let t = 0; t < triCount; t++) {
    const ia = geo.indices[t * 3] ?? 0;
    const ib = geo.indices[t * 3 + 1] ?? 0;
    const ic = geo.indices[t * 3 + 2] ?? 0;
    const izA = rt.vInvZ[ia] ?? -1;
    const izB = rt.vInvZ[ib] ?? -1;
    const izC = rt.vInvZ[ic] ?? -1;
    if (izA <= 0 || izB <= 0 || izC <= 0) {
      continue;
    }

    const ax = rt.vScreenX[ia] ?? 0;
    const ay = rt.vScreenY[ia] ?? 0;
    const bx = rt.vScreenX[ib] ?? 0;
    const by = rt.vScreenY[ib] ?? 0;
    const cx = rt.vScreenX[ic] ?? 0;
    const cy = rt.vScreenY[ic] ?? 0;

    // Positive area2 corresponds to outward CCW winding in top-down screen coords.
    const area2 = (cx - ax) * (by - ay) - (cy - ay) * (bx - ax);
    if (area2 <= 1e-6) {
      continue;
    }
    const invArea2 = 1 / area2;

    const minPx = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const maxPx = Math.min(SS_SIZE - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minPy = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const maxPy = Math.min(SS_SIZE - 1, Math.ceil(Math.max(ay, by, cy)));
    if (minPx > maxPx || minPy > maxPy) {
      continue;
    }

    const rA = rt.vR[ia] ?? 0;
    const gA = rt.vG[ia] ?? 0;
    const bA = rt.vB[ia] ?? 0;
    const rB = rt.vR[ib] ?? 0;
    const gB = rt.vG[ib] ?? 0;
    const bB = rt.vB[ib] ?? 0;
    const rC = rt.vR[ic] ?? 0;
    const gC = rt.vG[ic] ?? 0;
    const bC = rt.vB[ic] ?? 0;

    const dCxAx = cx - ax;
    const dCyAy = cy - ay;
    const dBxAx = bx - ax;
    const dByAy = by - ay;

    for (let py = minPy; py <= maxPy; py++) {
      const sySample = py + 0.5 - ay;
      const rowOffset = py * SS_SIZE;
      for (let px = minPx; px <= maxPx; px++) {
        const sxSample = px + 0.5 - ax;
        const wB = (dCxAx * sySample - dCyAy * sxSample) * invArea2;
        if (wB < 0) continue;
        const wC = (sxSample * dByAy - sySample * dBxAx) * invArea2;
        if (wC < 0) continue;
        const wA = 1 - wB - wC;
        if (wA < 0) continue;

        const invZ = wA * izA + wB * izB + wC * izC;
        const idx = rowOffset + px;
        if (invZ > (rt.zbuf[idx] ?? 0)) {
          rt.zbuf[idx] = invZ;
          const z = 1 / invZ;
          rt.rbuf[idx] = (wA * rA + wB * rB + wC * rC) * z;
          rt.gbuf[idx] = (wA * gA + wB * gB + wC * gC) * z;
          rt.bbuf[idx] = (wA * bA + wB * bB + wC * bC) * z;
          rt.abuf[idx] = 1;
        }
      }
    }
  }
}

function resolveSupersampledImage(rt: RasterTarget, outRgba: Uint8ClampedArray): void {
  outRgba.fill(0);
  for (let y = 0; y < THUMB_SIZE; y++) {
    const sy0 = y * 2;
    const sy1 = sy0 + 1;
    for (let x = 0; x < THUMB_SIZE; x++) {
      const sx0 = x * 2;
      const sx1 = sx0 + 1;
      const i00 = sy0 * SS_SIZE + sx0;
      const i10 = sy0 * SS_SIZE + sx1;
      const i01 = sy1 * SS_SIZE + sx0;
      const i11 = sy1 * SS_SIZE + sx1;
      const cov =
        (rt.abuf[i00] ?? 0) + (rt.abuf[i10] ?? 0) + (rt.abuf[i01] ?? 0) + (rt.abuf[i11] ?? 0);
      if (cov === 0) {
        continue;
      }
      const invCov = 1 / cov;
      const linR =
        ((rt.rbuf[i00] ?? 0) + (rt.rbuf[i10] ?? 0) + (rt.rbuf[i01] ?? 0) + (rt.rbuf[i11] ?? 0)) *
        invCov;
      const linG =
        ((rt.gbuf[i00] ?? 0) + (rt.gbuf[i10] ?? 0) + (rt.gbuf[i01] ?? 0) + (rt.gbuf[i11] ?? 0)) *
        invCov;
      const linB =
        ((rt.bbuf[i00] ?? 0) + (rt.bbuf[i10] ?? 0) + (rt.bbuf[i01] ?? 0) + (rt.bbuf[i11] ?? 0)) *
        invCov;
      const dst = (y * THUMB_SIZE + x) * 4;
      agxTonemapToSrgb(linR, linG, linB, outRgba, dst);
      outRgba[dst + 3] = Math.round((cov * 255) / 4);
    }
  }
}

export function renderStructureThumbnails(
  db: ContentDb,
  bevel: number = VISUAL.geometry.bevel,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  let canvas: HTMLCanvasElement | null = null;

  try {
    canvas = document.createElement('canvas');
    canvas.width = THUMB_SIZE;
    canvas.height = THUMB_SIZE;
    const ctx2d = canvas.getContext('2d');
    if (ctx2d === null) {
      return out;
    }

    const bakedBySilhouette = new Map<StructureSilhouette, BakedMesh>();
    let maxVerts = PLINTH_BOX.positions.length / 3;
    for (const silhouette of STRUCTURE_SILHOUETTES) {
      const baked = bakeSilhouetteMesh(buildSilhouetteGeometryData(silhouette, bevel));
      bakedBySilhouette.set(silhouette, baked);
      const verts = baked.positions.length / 3;
      if (verts > maxVerts) {
        maxVerts = verts;
      }
    }

    const rt = createRasterTarget(maxVerts);
    const outRgba = new Uint8ClampedArray(THUMB_SIZE * THUMB_SIZE * 4);

    for (const kind of db.structures.list) {
      if (kind.build === undefined) {
        continue;
      }
      const baked = bakedBySilhouette.get(kind.visual.silhouette);
      if (baked === undefined) {
        continue;
      }

      // Scale unit-box silhouette by true footprint & visual height, then
      // normalize so the largest axis fits cleanly inside the studio frustum
      // (including tiny <0.5m and extreme aspect-ratio custom footprints).
      const rawW = Math.max(kind.footprint.w, 1e-3);
      const rawH = Math.max(kind.footprint.h, 1e-3);
      const rawHgt = Math.max(kind.visual.height, 1e-3);
      const maxDim = Math.max(rawW, rawH, rawHgt);
      const scale = 1 / maxDim;
      const sx = rawW * scale;
      const sy = rawHgt * scale;
      const sz = rawH * scale;

      const padScale = Math.min(1, maxDim);
      const plinthH = Math.max(0.03, VISUAL.pad.height * padScale * scale);
      const plinthW = Math.max(0.1, (rawW + VISUAL.pad.margin * padScale * 2) * scale);
      const plinthD = Math.max(0.1, (rawH + VISUAL.pad.margin * padScale * 2) * scale);

      const lookY = baked.centerY * sy * 0.4;
      const plinthHalfDiag = Math.hypot(
        plinthW * 0.5,
        Math.max(Math.abs(lookY), Math.abs(lookY + plinthH)),
        plinthD * 0.5,
      );
      // Fit frustum radius from true baked vertex extents (`halfX/Y/Z`, since spires and
      // dishes protrude past the nominal [-0.5, 0.5] unit box) and clamp `nearZ <= d * 0.1`
      // so tiny `<0.5m` footprints never clip against the camera near plane.
      const scaledRadius = Math.hypot(baked.halfX * sx, baked.halfY * sy, baked.halfZ * sz);
      const radius = Math.max(scaledRadius, plinthHalfDiag * 0.82, 0.001);
      const d = radius / TAN_HALF_FOV;
      const nearZ = Math.min(NEAR_Z, d * 0.1);
      const cam = computeCameraBasis(d * 0.95, lookY + d * 0.8, d * 0.95, lookY);

      rt.zbuf.fill(0);
      rt.rbuf.fill(0);
      rt.gbuf.fill(0);
      rt.bbuf.fill(0);
      rt.abuf.fill(0);

      rasterizeScaledMesh(
        rt,
        PLINTH_BOX,
        plinthW,
        plinthH,
        plinthD,
        -plinthH * 0.5,
        VISUAL.pad.roughness,
        VISUAL.pad.metalness,
        cam,
        nearZ,
      );
      rasterizeScaledMesh(rt, baked, sx, sy, sz, 0, STRUCT_ROUGHNESS, STRUCT_METALNESS, cam, nearZ);

      resolveSupersampledImage(rt, outRgba);
      const img =
        typeof ctx2d.createImageData === 'function'
          ? ctx2d.createImageData(THUMB_SIZE, THUMB_SIZE)
          : { data: outRgba, width: THUMB_SIZE, height: THUMB_SIZE };
      if (img.data !== outRgba) {
        img.data.set(outRgba);
      }
      ctx2d.putImageData(img as ImageData, 0, 0);
      out.set(kind.id, canvas.toDataURL('image/png'));
    }
  } catch {
    out.clear();
    return out;
  } finally {
    if (canvas !== null) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
  return out;
}
