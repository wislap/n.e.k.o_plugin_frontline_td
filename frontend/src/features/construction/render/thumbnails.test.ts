import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { loadContent } from '../../../content/index';
import { VISUAL } from '../../../render/theme/index';
import { STRUCTURE_SILHOUETTES } from '../content';

const spyState = {
  throwInRenderer: false,
  throwInRender: false,
  throwInGeometries: false,
  rendererDispose: vi.fn(),
  rendererForceContextLoss: vi.fn(),
  rendererSetSize: vi.fn(),
  rendererRender: vi.fn(),
  lastToneMapping: null as number | null,
  lastToneMappingExposure: null as number | null,
  lastOutputColorSpace: null as string | null,
  materialDispose: vi.fn(),
  boxGeoDispose: vi.fn(),
  geoDispose: vi.fn(),
  lightDispose: vi.fn(),
  sceneRemove: vi.fn(),
  meshScaleSet: vi.fn(),
  meshPositionSet: vi.fn(),
  cameraLookAt: vi.fn(),
};

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>();
  class MockWebGLRenderer {
    private _toneMapping = 0;
    private _toneMappingExposure = 1;
    private _outputColorSpace = '';
    constructor() {
      if (spyState.throwInRenderer) {
        throw new Error('webgl context unavailable');
      }
    }
    get toneMapping() {
      return this._toneMapping;
    }
    set toneMapping(v: number) {
      this._toneMapping = v;
      spyState.lastToneMapping = v;
    }
    get toneMappingExposure() {
      return this._toneMappingExposure;
    }
    set toneMappingExposure(v: number) {
      this._toneMappingExposure = v;
      spyState.lastToneMappingExposure = v;
    }
    get outputColorSpace() {
      return this._outputColorSpace;
    }
    set outputColorSpace(v: string) {
      this._outputColorSpace = v;
      spyState.lastOutputColorSpace = v;
    }
    domElement = { toDataURL: () => 'data:image/png;base64,mock' };
    setSize = spyState.rendererSetSize;
    render(...args: unknown[]) {
      spyState.rendererRender(...args);
      if (spyState.throwInRender) {
        throw new Error('render failed');
      }
    }
    dispose = spyState.rendererDispose;
    forceContextLoss = spyState.rendererForceContextLoss;
  }
  class MockScene {
    add = vi.fn();
    remove = spyState.sceneRemove;
  }
  class MockHemisphereLight {
    isHemisphereLight = true;
    dispose = spyState.lightDispose;
  }
  class MockDirectionalLight {
    position = { set: vi.fn() };
    dispose = spyState.lightDispose;
  }
  class MockPerspectiveCamera {
    fov = 30;
    position = { set: vi.fn() };
    lookAt = spyState.cameraLookAt;
  }
  class MockMeshStandardMaterial {
    dispose = spyState.materialDispose;
  }
  class MockBoxGeometry {
    dispose = spyState.boxGeoDispose;
  }
  class MockSphere {
    center = { x: 0, y: 0.5, z: 0 };
    radius = 1;
  }
  class MockMesh {
    geometry: unknown;
    scale = { set: spyState.meshScaleSet, setScalar: vi.fn() };
    position = { set: spyState.meshPositionSet };
    constructor(geometry: unknown) {
      this.geometry = geometry;
    }
  }
  return {
    ...actual,
    WebGLRenderer: MockWebGLRenderer,
    Scene: MockScene,
    HemisphereLight: MockHemisphereLight,
    DirectionalLight: MockDirectionalLight,
    PerspectiveCamera: MockPerspectiveCamera,
    MeshStandardMaterial: MockMeshStandardMaterial,
    BoxGeometry: MockBoxGeometry,
    Sphere: MockSphere,
    Mesh: MockMesh,
  };
});

vi.mock('./structure-geometries', async () => {
  const actual =
    await vi.importActual<typeof import('./structure-geometries')>('./structure-geometries');
  const makeGeo = () => {
    const geo = {
      hasAttribute: () => false,
      getAttribute: () => ({ count: 0, getX: () => 0 }),
      setAttribute: vi.fn(),
      clone: () => makeGeo(),
      computeBoundingBox: vi.fn(),
      boundingBox: {
        min: { x: -0.5, y: 0, z: -0.5 },
        max: { x: 0.5, y: 1, z: 0.5 },
        getBoundingSphere: vi.fn(),
      },
      dispose: spyState.geoDispose,
    };
    return geo;
  };
  return {
    ...actual,
    createSilhouetteGeometries: () => {
      if (spyState.throwInGeometries) {
        throw new Error('geometry build failed');
      }
      return Object.fromEntries(STRUCTURE_SILHOUETTES.map((s) => [s, makeGeo()]));
    },
    disposeSilhouetteGeometries: (geos: Record<string, { dispose: () => void }>) => {
      for (const g of Object.values(geos)) {
        g.dispose();
      }
    },
  };
});

const { bakeThumbnailSlotColors, renderStructureThumbnails } = await import('./thumbnails');

describe('bakeThumbnailSlotColors', () => {
  it('clones geometry and derives vertex colors for all 4 material slots', () => {
    const src = new THREE.BufferGeometry();
    src.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), 3),
    );
    src.setAttribute('aSlot', new THREE.BufferAttribute(new Float32Array([0, 1, 2, 3]), 1));
    src.setAttribute(
      'color',
      new THREE.BufferAttribute(
        new Float32Array([0.8, 0.8, 0.8, 0.6, 0.6, 0.6, 1.0, 1.0, 1.0, 1.1, 1.1, 1.1]),
        3,
      ),
    );

    const baked = bakeThumbnailSlotColors(src);
    expect(baked).not.toBe(src);
    const col = baked.getAttribute('color');
    const body = new THREE.Color(VISUAL.materials.structureBody);
    const trim = new THREE.Color(VISUAL.materials.structureTrim);
    const accent = new THREE.Color('#46b8ff');
    const amber = new THREE.Color('#ffb347');

    expect(col.getX(0)).toBeCloseTo(body.r * 0.8, 5);
    expect(col.getY(0)).toBeCloseTo(body.g * 0.8, 5);
    expect(col.getZ(0)).toBeCloseTo(body.b * 0.8, 5);

    expect(col.getX(1)).toBeCloseTo(trim.r * 0.6, 5);
    expect(col.getY(1)).toBeCloseTo(trim.g * 0.6, 5);
    expect(col.getZ(1)).toBeCloseTo(trim.b * 0.6, 5);

    expect(col.getX(2)).toBeCloseTo(accent.r, 5);
    expect(col.getY(2)).toBeCloseTo(accent.g, 5);
    expect(col.getZ(2)).toBeCloseTo(accent.b, 5);

    expect(col.getX(3)).toBeCloseTo(amber.r, 5);
    expect(col.getY(3)).toBeCloseTo(amber.g, 5);
    expect(col.getZ(3)).toBeCloseTo(amber.b, 5);

    // Original source color buffer stays unmodified.
    expect(src.getAttribute('color').getX(2)).toBeCloseTo(1.0, 5);

    src.dispose();
    baked.dispose();
  });
});

describe('renderStructureThumbnails', () => {
  const db = loadContent();
  const buildableCount = db.structures.list.filter((s) => s.build !== undefined).length;

  beforeEach(() => {
    spyState.throwInRenderer = false;
    spyState.throwInRender = false;
    spyState.throwInGeometries = false;
    spyState.lastToneMapping = null;
    spyState.lastToneMappingExposure = null;
    spyState.lastOutputColorSpace = null;
    vi.clearAllMocks();
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0 }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders with AgX tone mapping, plinth slab, scaled lookAt, and disposes all GPU resources', () => {
    const thumbs = renderStructureThumbnails(db);
    expect(thumbs.size).toBe(buildableCount);
    expect(spyState.rendererRender).toHaveBeenCalledTimes(buildableCount);
    expect(spyState.lastToneMapping).toBe(THREE.AgXToneMapping);
    expect(spyState.lastToneMappingExposure).toBeCloseTo(1.08, 5);
    expect(spyState.lastOutputColorSpace).toBe(THREE.SRGBColorSpace);

    // Structure mesh + plinth mesh + HemisphereLight + DirectionalLight removed.
    expect(spyState.sceneRemove).toHaveBeenCalledTimes(4);
    expect(spyState.lightDispose).toHaveBeenCalledTimes(2);
    // Raw geometries + baked cloned geometries disposed.
    expect(spyState.geoDispose).toHaveBeenCalledTimes(STRUCTURE_SILHOUETTES.length * 2);
    expect(spyState.materialDispose).toHaveBeenCalledTimes(2);
    expect(spyState.boxGeoDispose).toHaveBeenCalledTimes(1);
    expect(spyState.rendererDispose).toHaveBeenCalledTimes(1);
    expect(spyState.rendererForceContextLoss).toHaveBeenCalledTimes(1);

    // Verify lookAt Y is multiplied by scaled height sy (not raw sphere.center.y * 0.4).
    const buildables = db.structures.list.filter((s) => s.build !== undefined);
    const largeIdx = buildables.findIndex(
      (s) => Math.max(s.footprint.w, s.footprint.h) > s.visual.height,
    );
    expect(largeIdx).toBeGreaterThanOrEqual(0);
    const large = buildables[largeIdx];
    if (large !== undefined) {
      const maxDim = Math.max(large.footprint.w, large.footprint.h, large.visual.height, 0.5);
      const expectedSy = large.visual.height / maxDim;
      const lookCall = spyState.cameraLookAt.mock.calls[largeIdx];
      expect(lookCall?.[1]).toBeCloseTo(0.5 * expectedSy * 0.4, 5);
    }
  });

  it('returns an empty map cleanly when WebGLRenderer creation throws', () => {
    spyState.throwInRenderer = true;
    const thumbs = renderStructureThumbnails(db);
    expect(thumbs.size).toBe(0);
    expect(spyState.lightDispose).not.toHaveBeenCalled();
    expect(spyState.rendererDispose).not.toHaveBeenCalled();
    expect(spyState.rendererForceContextLoss).not.toHaveBeenCalled();
  });

  it('returns an empty map and cleans up GPU resources safely when rendering throws', () => {
    spyState.throwInRender = true;
    const thumbs = renderStructureThumbnails(db);
    expect(thumbs.size).toBe(0);
    expect(spyState.sceneRemove).toHaveBeenCalledTimes(4);
    expect(spyState.lightDispose).toHaveBeenCalledTimes(2);
    expect(spyState.geoDispose).toHaveBeenCalledTimes(STRUCTURE_SILHOUETTES.length * 2);
    expect(spyState.materialDispose).toHaveBeenCalledTimes(2);
    expect(spyState.boxGeoDispose).toHaveBeenCalledTimes(1);
    expect(spyState.rendererDispose).toHaveBeenCalledTimes(1);
    expect(spyState.rendererForceContextLoss).toHaveBeenCalledTimes(1);
  });

  it('returns an empty map and disposes materials, lights, and renderer cleanly when geometry creation throws', () => {
    spyState.throwInGeometries = true;
    const thumbs = renderStructureThumbnails(db);
    expect(thumbs.size).toBe(0);
    expect(spyState.sceneRemove).toHaveBeenCalledTimes(2);
    expect(spyState.lightDispose).toHaveBeenCalledTimes(2);
    expect(spyState.geoDispose).not.toHaveBeenCalled();
    expect(spyState.materialDispose).toHaveBeenCalledTimes(2);
    expect(spyState.boxGeoDispose).toHaveBeenCalledTimes(1);
    expect(spyState.rendererDispose).toHaveBeenCalledTimes(1);
    expect(spyState.rendererForceContextLoss).toHaveBeenCalledTimes(1);
  });
});
