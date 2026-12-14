import * as THREE from 'three';
import { WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { createCoverUniforms } from '../../../render/cover-uniforms';
import { createFogUniforms } from '../../../render/shaders';
import { VISUAL } from '../../../render/theme/index';
import { createOutskirtsField, OUTSKIRTS_TEX_SIZE, OUTSKIRTS_WATER_LEVEL } from './outskirts-field';
import { createOutskirtsTerrainMaterial } from './outskirts-shading';
import { createOutskirtsTextures, createSurfaceTextures } from './surface-texture';
import { buildSurfaceFields } from './surface-fields';
import { getTerrainPbrAtlas } from './terrain-pbr-atlas';
import { createThemedTerrainMaterial } from './themed-material';

function makeFlatMap(width: number, height: number) {
  return {
    heights: new Uint8Array(width * height),
    ramps: new Uint8Array(width * height),
    surface: new Uint8Array(width * height * 4),
  };
}

function paintCell(
  surface: Uint8Array,
  width: number,
  x: number,
  y: number,
  rgba: readonly [number, number, number, number],
): void {
  const base = (y * width + x) * 4;
  surface[base] = rgba[0];
  surface[base + 1] = rgba[1];
  surface[base + 2] = rgba[2];
  surface[base + 3] = rgba[3];
}

describe('createOutskirtsField', () => {
  it('detects ocean perimeters and extends continuous open sea aligned to water elevation', () => {
    const w = 32;
    const h = 32;
    const { heights, ramps, surface } = makeFlatMap(w, h);
    for (let x = 0; x < w; x++) {
      paintCell(surface, w, x, 0, [0, 255, 0, 0]);
      paintCell(surface, w, x, h - 1, [0, 255, 0, 0]);
    }
    for (let y = 0; y < h; y++) {
      paintCell(surface, w, 0, y, [0, 255, 0, 0]);
      paintCell(surface, w, w - 1, y, [0, 255, 0, 0]);
    }

    const field = createOutskirtsField(w, h, heights, ramps, 340, surface);
    expect(field.isOceanMap).toBe(true);
    expect(Math.abs(field.sampleHeight(w * 0.5, -15) - OUTSKIRTS_WATER_LEVEL)).toBeLessThan(0.05);
    expect(Math.abs(field.sampleHeight(-20, h * 0.5) - OUTSKIRTS_WATER_LEVEL)).toBeLessThan(0.05);

    const fields = field.bakeFields([-0.58, 0.54, -0.44], 128);
    const initial = createOutskirtsTextures(fields);
    initial.dispose();
    const baked = createOutskirtsTextures(fields);
    expect(baked.geoTex).not.toBe(initial.geoTex);
    expect(baked.biomeTex.image.data).toBe(initial.biomeTex.image.data);
    try {
      expect(baked.isOceanMap).toBe(true);
      expect(baked.geoTex.image.width).toBe(128);
      expect(baked.geoTex.image.height).toBe(128);
      const biome = baked.biomeTex.image.data as Uint8Array;
      let oceanTexels = 0;
      let islandTexels = 0;
      for (let i = 0; i < 128 * 128; i++) {
        const water = biome[i * 4] ?? 0;
        const elev = biome[i * 4 + 3] ?? 0;
        if (water > 180) oceanTexels += 1;
        if (elev > 12) islandTexels += 1;
      }
      expect(oceanTexels).toBeGreaterThan(128 * 128 * 0.55);
      expect(islandTexels).toBeGreaterThan(10);
    } finally {
      baked.dispose();
    }
  });

  it('traces river exits across the border and carves a continuous valley corridor', () => {
    const w = 32;
    const h = 32;
    const { heights, ramps, surface } = makeFlatMap(w, h);
    for (let y = 0; y < 12; y++) {
      for (let x = 14; x <= 17; x++) {
        paintCell(surface, w, x, y, [0, 255, 0, 0]);
      }
    }

    const field = createOutskirtsField(w, h, heights, ramps, 340, surface);
    expect(field.isOceanMap).toBe(false);
    expect(field.sampleHeight(16, -8)).toBeLessThan(0.2);
    expect(field.sampleWater(16, -0.5)).toBeGreaterThan(0.8);
    expect(field.sampleWater(4, -8)).toBeLessThan(0.05);

    const baked = createOutskirtsTextures(field.bakeFields([-0.58, 0.54, -0.44], 256));
    try {
      const biome = baked.biomeTex.image.data as Uint8Array;
      const u = (16 - baked.bounds.minX) / baked.bounds.spanX;
      const v = (-10 - baked.bounds.minZ) / baked.bounds.spanZ;
      const ix = Math.round(u * 255);
      const iz = Math.round(v * 255);
      let maxWaterAtExit = 0;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const val = biome[((iz + dz) * 256 + (ix + dx)) * 4] ?? 0;
          if (val > maxWaterAtExit) maxWaterAtExit = val;
        }
      }
      expect(maxWaterAtExit).toBeGreaterThan(150);
    } finally {
      baked.dispose();
    }
  });

  it('bakes valid 512x512 geological normals, sun self-shadows, and valley AO', () => {
    const w = 16;
    const h = 16;
    const { heights, ramps } = makeFlatMap(w, h);

    const field = createOutskirtsField(w, h, heights, ramps, 240);
    const baked = createOutskirtsTextures(field.bakeFields([-0.58, 0.54, -0.44]));
    try {
      const geo = baked.geoTex.image.data as Uint8Array;
      const total = OUTSKIRTS_TEX_SIZE * OUTSKIRTS_TEX_SIZE;
      let maxNormalHorizSq = 0;
      let minShadow = 255;
      let maxShadow = 0;
      let minAo = 255;
      let maxAo = 0;
      for (let i = 0; i < total; i++) {
        const nx = ((geo[i * 4] ?? 128) / 255) * 2 - 1;
        const nz = ((geo[i * 4 + 1] ?? 128) / 255) * 2 - 1;
        const shadow = geo[i * 4 + 2] ?? 255;
        const ao = geo[i * 4 + 3] ?? 255;
        const horizSq = nx * nx + nz * nz;
        if (horizSq > maxNormalHorizSq) maxNormalHorizSq = horizSq;
        if (shadow < minShadow) minShadow = shadow;
        if (shadow > maxShadow) maxShadow = shadow;
        if (ao < minAo) minAo = ao;
        if (ao > maxAo) maxAo = ao;
      }
      expect(maxNormalHorizSq).toBeLessThanOrEqual(1.04);
      expect(maxShadow).toBeGreaterThan(240);
      expect(minShadow).toBeLessThan(120);
      expect(maxAo).toBeGreaterThan(240);
      expect(minAo).toBeLessThan(200);
    } finally {
      baked.dispose();
    }
  });

  it('handles degenerate zero sunDir and zero skirtCells without NaNs', () => {
    const w = 16;
    const h = 16;
    const { heights, ramps } = makeFlatMap(w, h);
    const field = createOutskirtsField(w, h, heights, ramps, 0);
    expect(Number.isFinite(field.sampleHeight(4, 4))).toBe(true);
    const degBaked = createOutskirtsTextures(field.bakeFields([0, 0, 0], 64));
    try {
      const geo = degBaked.geoTex.image.data as Uint8Array;
      expect(geo[0]).toBeGreaterThanOrEqual(0);
      expect(geo[0]).toBeLessThanOrEqual(255);
    } finally {
      degBaked.dispose();
    }
  });

  it('compiles playfield and outskirts materials within WebGPU 16-location and 16-texture caps', async () => {
    const w = 16;
    const h = 16;
    const { heights, ramps } = makeFlatMap(w, h);
    const {
      biomeTex: surfaceTex,
      geoFieldTex: geoTex,
      macroFieldTex: macroTex,
    } = createSurfaceTextures(
      buildSurfaceFields({
        width: w,
        height: h,
        heights,
        ramps,
        surfaceRgba: new Uint8Array(w * h * 4),
      }),
    );
    const rampTex = new THREE.DataTexture(
      new Uint8Array(w * h),
      w,
      h,
      THREE.RedFormat,
      THREE.UnsignedByteType,
    );
    rampTex.needsUpdate = true;
    const depositTex = new THREE.DataTexture(
      new Uint8Array(w * h),
      w,
      h,
      THREE.RedFormat,
      THREE.UnsignedByteType,
    );
    depositTex.needsUpdate = true;

    const field = createOutskirtsField(w, h, heights, ramps, 120);
    const outskirts = createOutskirtsTextures(field.bakeFields(VISUAL.lighting.sunDir, 64));
    const fog = createFogUniforms();
    const cover = createCoverUniforms();
    const atlas = await getTerrainPbrAtlas();
    const playfieldMat = createThemedTerrainMaterial(VISUAL, {
      atlas,
      heightMin: 0,
      heightMax: 1.5,
      mapWidth: w,
      mapHeight: h,
      fog,
      cover,
      surfaceMap: surfaceTex,
      geoFieldMap: geoTex,
      macroFieldMap: macroTex,
      rampMap: rampTex,
      depositMap: depositTex,
    }).material;
    const outskirtsMat = createOutskirtsTerrainMaterial(VISUAL, {
      atlas,
      heightMin: 0,
      heightMax: 1.5,
      mapWidth: w,
      mapHeight: h,
      fog,
      outskirts,
    }).material;

    const renderer = new WebGPURenderer({
      canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
    });
    Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
    Reflect.set(renderer, 'hasFeature', () => false);
    renderer.shadowMap.enabled = true;

    const checkMat = (material: THREE.Material, receiveShadow: boolean) => {
      const geo = new THREE.BoxGeometry(1, 1, 1);
      const mesh = new THREE.Mesh(geo, material);
      mesh.receiveShadow = receiveShadow;
      const scene = new THREE.Scene();
      scene.add(mesh);
      const sun = new THREE.DirectionalLight('#ffe7bf', 3.7);
      sun.castShadow = true;
      scene.add(sun);

      const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as {
        camera: THREE.Camera;
        scene: THREE.Scene;
        build(): void;
        readonly vertexShader: string;
        readonly fragmentShader: string;
      };
      builder.camera = new THREE.PerspectiveCamera();
      builder.scene = scene;
      builder.build();
      geo.dispose();
      const varyingsMatch = builder.vertexShader.match(/struct\s+VaryingsStruct\s*\{[\s\S]*?\};/);
      const locationMatches = [
        ...(varyingsMatch?.[0] ?? '').matchAll(/@location\(\s*\d+\s*\)\s+(\w+)\s*:/g),
      ];
      const fragTextures = builder.fragmentShader.match(/var\s+\w+\s*:\s*texture_[^\n;]+/g) ?? [];
      return {
        vertexShader: builder.vertexShader,
        fragmentShader: builder.fragmentShader,
        locationCount: locationMatches.length,
        fragTextureCount: fragTextures.length,
      };
    };

    try {
      const pf = checkMat(playfieldMat, true);
      expect(pf.fragmentShader).toContain('@fragment');
      expect(pf.vertexShader).not.toContain('NaN');
      expect(pf.fragmentShader).not.toContain('NaN');
      expect(pf.locationCount).toBeLessThanOrEqual(15);
      expect(pf.fragTextureCount).toBeLessThanOrEqual(16);

      const out = checkMat(outskirtsMat, false);
      expect(out.fragmentShader).toContain('@fragment');
      expect(out.vertexShader).not.toContain('NaN');
      expect(out.fragmentShader).not.toContain('NaN');
      expect(out.fragmentShader).toMatch(/fn evalPhysicalSkyRadiance\s*\(/);
      expect(out.fragmentShader).toMatch(/fn evalAnalyticalHeightFog\s*\(/);
      // Outskirts shader must never bind playfield 5-layer DataArrayTexture splats
      // or inject legacy double-counted Blinn-Phong water sunSparkle (`220.0`).
      expect(out.fragmentShader).not.toContain('texture_2d_array');
      expect(out.fragmentShader).not.toContain('220.0');
      expect(out.locationCount).toBeLessThanOrEqual(15);
      expect(out.fragTextureCount).toBeLessThanOrEqual(8);
    } finally {
      playfieldMat.dispose();
      outskirtsMat.dispose();
      outskirts.dispose();
      surfaceTex.dispose();
      geoTex.dispose();
      macroTex.dispose();
      rampTex.dispose();
      depositTex.dispose();
    }
  });
});
