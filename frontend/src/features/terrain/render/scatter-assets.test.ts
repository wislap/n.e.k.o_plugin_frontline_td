import * as THREE from 'three';
import { WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { loadContent } from '../../../content/index';
import { InstanceWriter } from '../../../render/instance-writer';
import { createCoverUniforms } from '../../../render/cover-uniforms';
import { createFogUniforms, FtdStandardNodeMaterial } from '../../../render/shaders';
import {
  applyScatter,
  computeProps,
  createGrassMaterial,
  createPropMaterials,
  createScatterTransitionUniforms,
  ensureScatterInstanceColors,
  propPalette,
  SCATTER_MESH_PREFIX,
  type PropKind,
} from './scatter-assets';
import { selectScatterKinds } from './ScatterLayer';
import { createThemedTerrainMaterial } from './themed-material';
import { VISUAL } from '../../../render/theme/index';
import {
  createGrassGeometry,
  createOreClusterGeometry,
  createShrubGeometry,
} from './scatter-geometries';

const db = loadContent();

function surfIdx(id: string): number {
  const s = db.surfaces.byId(id);
  if (s === undefined) {
    throw new Error(`missing surface ${id}`);
  }
  return s.index;
}

describe('selectScatterKinds', () => {
  it('refreshes a hidden meadow once after a world change with a stationary camera', () => {
    const cache = { cameraCell: 42, density: 1, showGrass: true };
    const frame = (dirty: boolean, visible: boolean) =>
      selectScatterKinds(cache, dirty, visible, 42, 1, true);
    expect(frame(false, true)).toBeNull();
    expect(frame(true, false)).toEqual(['stone', 'ore', 'shrub']);
    expect(frame(false, false)).toBeNull();
    expect(frame(false, true)).toEqual(['grass', 'flower']);
    expect(frame(false, true)).toBeNull();
  });
});

describe('createScatterTransitionUniforms', () => {
  it('initializes scatter transition uniforms to visible 3D state', () => {
    const uniforms = createScatterTransitionUniforms();
    expect(uniforms.presence.value).toBe(1);
    expect('info2d' in uniforms).toBe(false);
  });
});

describe('computeProps & applyScatter across surfaces', () => {
  it('places surface-matched props and suppresses grass/flowers on ore, water, and rock', () => {
    const grid = {
      width: 10,
      height: 1,
      surfaces: new Uint16Array([
        surfIdx('frontline_td:ground'),
        surfIdx('frontline_td:ore_field'),
        surfIdx('frontline_td:shallow_water'),
        surfIdx('frontline_td:deep_water'),
        surfIdx('frontline_td:rock'),
        surfIdx('frontline_td:forest'),
        surfIdx('frontline_td:forest'),
        surfIdx('frontline_td:forest'),
        surfIdx('frontline_td:forest'),
        surfIdx('frontline_td:forest'),
      ]),
    };
    const props = computeProps(1.0, grid, db);

    const oreCells = new Set(props.ore.map((p) => p.cell));
    expect(oreCells).toEqual(new Set([1]));

    const shrubCells = new Set(props.shrub.map((p) => p.cell));
    expect(shrubCells.size).toBeGreaterThan(0);
    for (const c of shrubCells) {
      expect(c).toBeGreaterThanOrEqual(5);
    }

    const grassCells = new Set(props.grass.map((p) => p.cell));
    expect(grassCells.has(1)).toBe(false);
    expect(grassCells.has(2)).toBe(false);
    expect(grassCells.has(3)).toBe(false);
    expect(grassCells.has(4)).toBe(false);

    const flowerCells = new Set(props.flower.map((p) => p.cell));
    for (let c = 1; c <= 9; c++) {
      expect(flowerCells.has(c)).toBe(false);
    }

    // Rock cell (4) always spawns boulders
    expect(props.stone.some((p) => p.cell === 4)).toBe(true);
    // Deep water cell (3) never spawns props
    for (const kind of Object.keys(props) as PropKind[]) {
      expect(props[kind].some((p) => p.cell === 3)).toBe(false);
    }
  });

  it('hides tactical ore in unexplored fog while keeping ambient grass/stone visible', () => {
    const grid = {
      width: 2,
      height: 1,
      surfaces: new Uint16Array([
        surfIdx('frontline_td:ore_field'),
        surfIdx('frontline_td:ore_field'),
      ]),
    };
    const props = computeProps(1.0, grid, db);
    expect(props.ore.length).toBeGreaterThanOrEqual(4);
    expect(props.stone.length).toBeGreaterThanOrEqual(1);

    const group = new THREE.Group();
    const kinds: PropKind[] = ['grass', 'flower', 'stone', 'ore', 'shrub'];
    const geo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
    const mat = new THREE.MeshBasicMaterial();
    for (const kind of kinds) {
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, props[kind].length));
      m.name = `${SCATTER_MESH_PREFIX}${kind}`;
      group.add(m);
    }

    const occupied = new Uint8Array([1, 0]);
    const vision = new Uint8Array([2, 2]);
    const heights = new Uint8Array([0, 0]);
    applyScatter(
      group,
      props,
      occupied,
      vision,
      heights,
      2,
      1,
      new InstanceWriter(),
      new THREE.Color(),
      1,
      null,
      0,
      0,
    );

    const oreMesh = group.getObjectByName(`${SCATTER_MESH_PREFIX}ore`) as THREE.InstancedMesh;
    const stoneMesh = group.getObjectByName(`${SCATTER_MESH_PREFIX}stone`) as THREE.InstancedMesh;
    const expectedCell1OreCount = props.ore.filter((p) => p.cell === 1).length;
    const expectedCell1StoneCount = props.stone.filter((p) => p.cell === 1).length;
    expect(oreMesh.count).toBe(expectedCell1OreCount);

    // Unexplored vision hides tactical ore while preserving ambient stone scatter
    vision[1] = 0;
    applyScatter(
      group,
      props,
      occupied,
      vision,
      heights,
      2,
      1,
      new InstanceWriter(),
      new THREE.Color(),
      1,
      null,
      0,
      0,
    );
    expect(oreMesh.count).toBe(0);
    expect(oreMesh.visible).toBe(false);
    expect(stoneMesh.count).toBe(expectedCell1StoneCount);
    // instanceColor must stay pre-allocated even when count === 0 so WebGPU never locks a color-less pipeline.
    expect(oreMesh.instanceColor).not.toBeNull();

    // Explored gray-fog cells retain full CPU instance tint (fog dimming runs in TSL)
    vision[1] = 2;
    applyScatter(
      group,
      props,
      occupied,
      vision,
      heights,
      2,
      1,
      new InstanceWriter(),
      new THREE.Color(),
      1,
      null,
      0,
      0,
    );
    const visColor = new THREE.Color();
    const seenColor = new THREE.Color();
    oreMesh.getColorAt(0, visColor);

    vision[1] = 1;
    applyScatter(
      group,
      props,
      occupied,
      vision,
      heights,
      2,
      1,
      new InstanceWriter(),
      new THREE.Color(),
      1,
      null,
      0,
      0,
    );
    expect(oreMesh.count).toBe(expectedCell1OreCount);
    oreMesh.getColorAt(0, seenColor);
    expect(seenColor.r).toBeCloseTo(visColor.r, 5);
    expect(seenColor.g).toBeCloseTo(visColor.g, 5);
    expect(seenColor.b).toBeCloseTo(visColor.b, 5);

    geo.dispose();
    mat.dispose();
  });

  it('elevates props on ramp cells via ramps and limits GPU uploads to requested kinds', () => {
    const grid = {
      width: 3,
      height: 1,
      surfaces: new Uint16Array([
        surfIdx('frontline_td:ground'),
        surfIdx('frontline_td:ore_field'),
        surfIdx('frontline_td:ground'),
      ]),
    };
    const props = computeProps(1.0, grid, db);
    expect(props.ore.length).toBeGreaterThan(0);
    const group = new THREE.Group();
    const kinds: PropKind[] = ['grass', 'flower', 'stone', 'ore', 'shrub'];
    const geo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
    const mat = new THREE.MeshBasicMaterial();
    for (const kind of kinds) {
      const m = new THREE.InstancedMesh(geo, mat, Math.max(1, props[kind].length));
      m.name = `${SCATTER_MESH_PREFIX}${kind}`;
      group.add(m);
    }

    const occupied = new Uint8Array(3);
    const vision = new Uint8Array([2, 2, 2]);
    // Cell 0 = height 0, cell 1 = height 0 ramp ascending east to cell 2 = height 2.
    const heights = new Uint8Array([0, 0, 2]);
    const ramps = new Uint8Array([0, 1, 0]);

    applyScatter(
      group,
      props,
      occupied,
      vision,
      heights,
      3,
      1,
      new InstanceWriter(),
      new THREE.Color(),
      1,
      null,
      1.5,
      0.5,
      { ramps },
    );

    const oreMesh = group.getObjectByName(`${SCATTER_MESH_PREFIX}ore`) as THREE.InstancedMesh;
    const m = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    oreMesh.getMatrixAt(0, m);
    pos.setFromMatrixPosition(m);
    // On ramp cell 1 ascending to height 2 (world y = 1.0), prop Y must sit above flat 0.
    expect(pos.y).toBeGreaterThan(0.1);

    // Meadow-only camera-pan refresh must NOT bump static landmark (ore/stone/shrub) versions.
    const oreVerBefore = oreMesh.instanceMatrix.version;
    applyScatter(
      group,
      props,
      occupied,
      vision,
      heights,
      3,
      1,
      new InstanceWriter(),
      new THREE.Color(),
      1,
      null,
      10,
      0.5,
      { ramps, kinds: ['grass', 'flower'] },
    );
    expect(oreMesh.instanceMatrix.version).toBe(oreVerBefore);

    geo.dispose();
    mat.dispose();
  });

  it('builds grass clumps with unit normals and a dark-root to light-tip gradient', () => {
    const grassGeo = createGrassGeometry();
    const normAttr = grassGeo.getAttribute('normal');
    const colAttr = grassGeo.getAttribute('color');
    expect(normAttr.count).toBeGreaterThan(0);
    let minC = Infinity;
    let maxC = -Infinity;
    for (let i = 0; i < normAttr.count; i++) {
      const len = Math.hypot(normAttr.getX(i), normAttr.getY(i), normAttr.getZ(i));
      expect(len).toBeCloseTo(1, 5);
      expect(normAttr.getY(i)).toBeGreaterThanOrEqual(0.9);
      minC = Math.min(minC, colAttr.getX(i));
      maxC = Math.max(maxC, colAttr.getX(i));
    }
    expect(minC).toBeCloseTo(0.4, 4);
    expect(maxC).toBeGreaterThan(1);
    grassGeo.dispose();
  });

  it('builds sculpted ore cluster and shrub geometries with crystal/rock vertex colors under robot height', () => {
    const oreGeo = createOreClusterGeometry();
    oreGeo.computeBoundingBox();
    const posAttr = oreGeo.getAttribute('position');
    const colAttr = oreGeo.getAttribute('color');
    expect(posAttr.count).toBeGreaterThan(0);
    expect(colAttr).toBeDefined();
    expect(colAttr.count).toBe(posAttr.count);
    expect(oreGeo.boundingBox?.max.y ?? Infinity).toBeLessThan(0.5);

    let hasDarkHostRock = false;
    let hasWarmCrystal = false;
    for (let i = 0; i < colAttr.count; i++) {
      const r = colAttr.getX(i);
      const b = colAttr.getZ(i);
      if (r <= b) {
        hasDarkHostRock = true;
      }
      if (r > b + 0.3) {
        hasWarmCrystal = true;
      }
    }
    expect(hasDarkHostRock).toBe(true);
    expect(hasWarmCrystal).toBe(true);
    oreGeo.dispose();

    const shrubGeo = createShrubGeometry();
    shrubGeo.computeBoundingBox();
    expect(shrubGeo.getAttribute('position').count).toBeGreaterThan(0);
    expect(shrubGeo.boundingBox?.max.y ?? Infinity).toBeLessThan(0.5);
    shrubGeo.dispose();
  });

  it('uses a neutral stone palette and scales interior ore outcrops larger than corner cells', () => {
    const stoneColor = new THREE.Color(propPalette(VISUAL).stone);
    const r = Math.round(stoneColor.r * 255);
    const g = Math.round(stoneColor.g * 255);
    const b = Math.round(stoneColor.b * 255);
    expect(Math.abs(r - g)).toBeLessThan(20);
    expect(Math.abs(g - b)).toBeLessThan(20);

    const oreId = surfIdx('frontline_td:ore_field');
    const grid = {
      width: 3,
      height: 3,
      surfaces: new Uint16Array(9).fill(oreId),
    };
    const props = computeProps(1.0, grid, db);
    const maxScaleForCell = (cellIndex: number) =>
      Math.max(...props.ore.filter((p) => p.cell === cellIndex).map((p) => p.scale));

    const centerMax = maxScaleForCell(4);
    const cornerMax = maxScaleForCell(0);
    expect(centerMax).toBeGreaterThan(cornerMax);

    // Irregular 5-cell L-shaped ore vein inside a 4x4 grid: inner elbow (1,2) > outer tip (3,2)
    const groundId = surfIdx('frontline_td:ground');
    const lGrid = {
      width: 4,
      height: 4,
      surfaces: new Uint16Array(16).fill(groundId),
    };
    for (const [lx, ly] of [
      [1, 0],
      [1, 1],
      [1, 2],
      [2, 2],
      [3, 2],
    ]) {
      lGrid.surfaces[(ly ?? 0) * 4 + (lx ?? 0)] = oreId;
    }
    const lProps = computeProps(1.0, lGrid, db);
    const lMaxScale = (cx: number, cy: number) =>
      Math.max(...lProps.ore.filter((p) => p.cell === cy * 4 + cx).map((p) => p.scale));
    expect(lMaxScale(1, 2)).toBeGreaterThan(lMaxScale(3, 2));
  });
});

describe('createGrassMaterial & TSL terrain/prop materials', () => {
  it('binds shared uTime UniformNode, zero unlit emissive, and compiles instance-root wind sway WGSL', () => {
    const transition = createScatterTransitionUniforms();
    const { material: mat, uTime } = createGrassMaterial(
      '#7da85c',
      createFogUniforms(),
      transition,
    );
    expect(mat).toBeInstanceOf(FtdStandardNodeMaterial);
    expect(mat.positionNode).not.toBeNull();
    expect(mat.emissiveIntensity).toBe(0);
    expect(mat.emissiveNode).toBeNull();
    expect(mat.preFogOutput).toBeNull();
    expect(mat.outputNode).not.toBeNull();
    expect(uTime.value).toBeTypeOf('number');
    expect(mat.userData['uTime']).toBeUndefined();

    uTime.value = 42.5;
    expect(uTime.value).toBe(42.5);

    const renderer = new WebGPURenderer({
      canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
    });
    Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
    renderer.hasFeature = () => false;
    const geo = createGrassGeometry();
    const mesh = new THREE.InstancedMesh(geo, mat, 2);
    mesh.setColorAt(0, new THREE.Color('#7da85c'));
    const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as {
      camera: THREE.Camera;
      scene: THREE.Scene;
      build(): void;
      readonly vertexShader: string;
      readonly fragmentShader: string;
    };
    builder.camera = new THREE.PerspectiveCamera();
    builder.scene = new THREE.Scene();
    builder.build();
    expect(builder.vertexShader).toContain('vec4<f32>( 0.0, 0.0, 0.0, 1.0 )');
    expect(builder.vertexShader).toContain('2.31');
    expect(builder.fragmentShader.length).toBeGreaterThan(0);

    geo.dispose();
    mat.dispose();
  });

  it('builds TSL prop materials with PBR crystal roughness/metalness/emissive nodes for ore', () => {
    const transition = createScatterTransitionUniforms();
    const mats = createPropMaterials(propPalette(VISUAL), createFogUniforms(), transition);
    for (const key of ['stone', 'flower', 'ore', 'shrub'] as const) {
      expect(mats[key]).toBeInstanceOf(FtdStandardNodeMaterial);
      expect(mats[key].preFogOutput).toBeNull();
      expect(mats[key].outputNode).not.toBeNull();
    }
    expect(mats.ore.roughnessNode).not.toBeNull();
    expect(mats.ore.metalnessNode).not.toBeNull();
    expect(mats.ore.emissiveNode).not.toBeNull();
    expect(mats.stone.roughnessNode).toBeNull();
    for (const mat of Object.values(mats)) {
      mat.dispose();
    }
  });

  it('builds themed terrain TSL material with normalNode, roughnessNode, preFogOutput, and post-fog outputNode', () => {
    const { material, uniforms } = createThemedTerrainMaterial(VISUAL, {
      heightMin: 0,
      heightMax: 3,
      mapWidth: 16,
      mapHeight: 16,
      fog: createFogUniforms(),
      cover: createCoverUniforms(),
    });
    expect(material).toBeInstanceOf(FtdStandardNodeMaterial);
    expect(material.colorNode).not.toBeNull();
    expect(material.normalNode).not.toBeNull();
    expect(material.roughnessNode).not.toBeNull();
    expect(material.preFogOutput).not.toBeNull();
    expect(material.outputNode).not.toBeNull();
    expect(uniforms.materialize.value).toBe(1);
    expect(uniforms.uTacticalBlend.value).toBe(0);
    expect(uniforms.uTacticalGridOpacity.value).toBe(0);
    expect(uniforms.uCursorGridStrength.value).toBe(0);
    material.dispose();
  });

  it('builds themed terrain TSL material with surfaceMap and depositMap', () => {
    const surfaceMap = new THREE.DataTexture(new Uint8Array(4 * 4), 2, 2);
    const depositMap = new THREE.DataTexture(new Uint8Array(4), 2, 2, THREE.RedFormat);
    const { material } = createThemedTerrainMaterial(VISUAL, {
      heightMin: 0,
      heightMax: 3,
      mapWidth: 2,
      mapHeight: 2,
      fog: createFogUniforms(),
      cover: createCoverUniforms(),
      surfaceMap,
      depositMap,
    });
    expect(material.roughnessNode).not.toBeNull();
    expect(material.normalNode).not.toBeNull();
    expect(material.preFogOutput).not.toBeNull();
    expect(material.outputNode).not.toBeNull();

    // Verify WGSL compilation: named ftdHash/ftdValueNoise functions via setLayout(),
    // fwidth() hoisted before conditional branches, and textureSampleLevel (.level(0)) early-out.
    const renderer = new WebGPURenderer({
      canvas: { width: 1, height: 1, style: {} } as unknown as HTMLCanvasElement,
    });
    Reflect.set(renderer, '_bindings', { getSharedBindGroup: (g: unknown) => g });
    renderer.hasFeature = () => false;
    const geo = new THREE.PlaneGeometry(2, 2);
    const mesh = new THREE.Mesh(geo, material);
    const builder = new WGSLNodeBuilder(mesh, renderer) as unknown as {
      camera: THREE.Camera;
      scene: THREE.Scene;
      build(): void;
      readonly fragmentShader: string;
    };
    builder.camera = new THREE.PerspectiveCamera();
    builder.scene = new THREE.Scene();
    builder.build();
    expect(builder.fragmentShader).toMatch(/\bfn ftdHash\s*\(/);
    expect(builder.fragmentShader).toMatch(/\bfn ftdValueNoise\s*\(/);
    expect(builder.fragmentShader).toContain('textureSampleLevel(');

    geo.dispose();
    material.dispose();
    surfaceMap.dispose();
    depositMap.dispose();
  });

  it('exposes distinct type/customProgramCacheKey, decorative vs landmark presence, SSS keys, and pre-allocated instanceColor', () => {
    const transition = createScatterTransitionUniforms();
    const fog = createFogUniforms();
    const { material: grassMat } = createGrassMaterial('#7da85c', fog, transition);
    const mats = createPropMaterials(propPalette(VISUAL), fog, transition);

    expect(FtdStandardNodeMaterial.type).toBe('FtdStandardNodeMaterial');
    expect(mats.ore.type).toBe('ScatterStandardNodeMaterial');
    expect(mats.ore.customProgramCacheKey()).not.toBe(mats.flower.customProgramCacheKey());
    expect(mats.flower.customProgramCacheKey()).toContain('|preInst:1');
    expect(mats.ore.customProgramCacheKey()).toContain('|preInst:0');
    expect(mats.stone.customProgramCacheKey()).toContain('|preInst:0');
    expect(mats.shrub.customProgramCacheKey()).toContain('|preInst:0');
    expect(grassMat.customProgramCacheKey()).toContain('|sss:1');
    expect(mats.shrub.customProgramCacheKey()).toContain('|sss:1');
    expect(mats.stone.customProgramCacheKey()).toContain('|sss:0');
    expect(mats.flower.customProgramCacheKey()).toContain('|sss:0');
    expect(mats.ore.customProgramCacheKey()).toContain('|sss:0');

    const group = new THREE.Group();
    const geo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
    const oreMesh = new THREE.InstancedMesh(geo, mats.ore, 4);
    oreMesh.name = `${SCATTER_MESH_PREFIX}ore`;
    group.add(oreMesh);
    expect(oreMesh.instanceColor).toBeNull();
    ensureScatterInstanceColors(group);
    expect(oreMesh.instanceColor).not.toBeNull();
    expect(oreMesh.instanceColor?.count).toBe(4);

    geo.dispose();
    grassMat.dispose();
    for (const mat of Object.values(mats)) {
      mat.dispose();
    }
  });
});
