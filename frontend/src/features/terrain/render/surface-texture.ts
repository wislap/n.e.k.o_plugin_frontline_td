// Texture wrappers belong to one terrain mount. Only static CPU fields can
// be shared across matches, even when the renderer itself survives a restart.
import * as THREE from 'three';
import type { SecondaryTool } from '../../../client/interaction-store';
import type { ContentDb } from '../../../content/index';
import type { SurfaceFields } from './surface-fields';
import type { OutskirtsFields } from './outskirts-bake';

export function buildDepositMask(
  surfaces: ArrayLike<number>,
  width: number,
  height: number,
  db: ContentDb,
  cargoIndex: number,
): Uint8Array {
  const cells = width * height;
  const out = new Uint8Array(cells);
  for (let i = 0; i < cells; i++) {
    const surf = db.surfaces.byIndex(surfaces[i] ?? 0);
    out[i] = surf?.deposit === cargoIndex ? 255 : 0;
  }
  return out;
}

export function resolveRequiredDepositCargo(tool: SecondaryTool, db: ContentDb): number | null {
  if (tool.kind !== 'place') {
    return null;
  }
  const st = db.structures.byId(tool.structureKindId);
  if (st?.requiresDeposit === undefined || st.requiresDeposit < 0) {
    return null;
  }
  return st.requiresDeposit;
}

export function createRedDepositTexture(width: number, height: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array(width * height),
    width,
    height,
    THREE.RedFormat,
    THREE.UnsignedByteType,
  );
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

export function createRampMaskTexture(
  ramps: ArrayLike<number>,
  width: number,
  height: number,
): THREE.DataTexture {
  const data = new Uint8Array(width * height);
  for (let i = 0; i < data.length; i++) {
    data[i] = (ramps[i] ?? 0) === 1 ? 255 : 0;
  }
  const tex = new THREE.DataTexture(data, width, height, THREE.RedFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function createClampedLinearRgbaTexture(
  data: Uint8Array,
  width: number,
  height: number,
): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

export function createSurfaceTextures({ biome, geo, macro }: SurfaceFields) {
  return {
    biomeTex: createClampedLinearRgbaTexture(biome.data, biome.width, biome.height),
    geoFieldTex: createClampedLinearRgbaTexture(geo.data, geo.width, geo.height),
    macroFieldTex: createClampedLinearRgbaTexture(macro.data, macro.width, macro.height),
  };
}

export function createOutskirtsTextures({
  geoBytes,
  biomeBytes,
  size,
  bounds,
  isOceanMap,
}: OutskirtsFields) {
  const geoTex = createClampedLinearRgbaTexture(geoBytes, size, size);
  const biomeTex = createClampedLinearRgbaTexture(biomeBytes, size, size);
  return {
    geoTex,
    biomeTex,
    bounds,
    isOceanMap,
    dispose: () => {
      geoTex.dispose();
      biomeTex.dispose();
    },
  };
}

export type OutskirtsTextures = ReturnType<typeof createOutskirtsTextures>;
