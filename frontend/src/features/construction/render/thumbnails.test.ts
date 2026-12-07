import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadContent } from '../../../content/index';
import { STRUCTURE_SILHOUETTES } from '../content';

const spyState = {
  throwInRenderer: false,
  throwInRender: false,
  throwInGeometries: false,
  rendererDispose: vi.fn(),
  rendererForceContextLoss: vi.fn(),
  rendererSetSize: vi.fn(),
  rendererRender: vi.fn(),
  materialDispose: vi.fn(),
  geoDispose: vi.fn(),
  lightDispose: vi.fn(),
  sceneRemove: vi.fn(),
  meshScaleSet: vi.fn(),
  cameraLookAt: vi.fn(),
};

vi.mock('three', async (importOriginal) => {
  const actual = await importOriginal<typeof import('three')>();
  class MockWebGLRenderer {
    constructor() {
      if (spyState.throwInRenderer) {
        throw new Error('webgl context unavailable');
      }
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
  class MockSphere {
    center = { x: 0, y: 0.5, z: 0 };
    radius = 1;
  }
  class MockMesh {
    geometry: unknown;
    scale = { set: spyState.meshScaleSet, setScalar: vi.fn() };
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
    Sphere: MockSphere,
    Mesh: MockMesh,
  };
});

vi.mock('./structure-geometries', async () => {
  const actual =
    await vi.importActual<typeof import('./structure-geometries')>('./structure-geometries');
  const makeGeo = () => ({
    computeBoundingBox: vi.fn(),
    boundingBox: {
      min: { x: -0.5, y: 0, z: -0.5 },
      max: { x: 0.5, y: 1, z: 0.5 },
      getBoundingSphere: vi.fn(),
    },
    dispose: spyState.geoDispose,
  });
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

const { renderStructureThumbnails } = await import('./thumbnails');

describe('renderStructureThumbnails', () => {
  const db = loadContent();
  const buildableCount = db.structures.list.filter((s) => s.build !== undefined).length;

  beforeEach(() => {
    spyState.throwInRenderer = false;
    spyState.throwInRender = false;
    spyState.throwInGeometries = false;
    vi.clearAllMocks();
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0 }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders one thumbnail per buildable structure, scales lookAt by height scale, and disposes all GPU resources', () => {
    const thumbs = renderStructureThumbnails(db);
    expect(thumbs.size).toBe(buildableCount);
    expect(spyState.rendererRender).toHaveBeenCalledTimes(buildableCount);
    // Mesh + HemisphereLight + DirectionalLight removed and lights disposed.
    expect(spyState.sceneRemove).toHaveBeenCalledTimes(3);
    expect(spyState.lightDispose).toHaveBeenCalledTimes(2);
    expect(spyState.geoDispose).toHaveBeenCalledTimes(STRUCTURE_SILHOUETTES.length);
    expect(spyState.materialDispose).toHaveBeenCalledTimes(1);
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
    expect(spyState.sceneRemove).toHaveBeenCalledTimes(3);
    expect(spyState.lightDispose).toHaveBeenCalledTimes(2);
    expect(spyState.geoDispose).toHaveBeenCalledTimes(STRUCTURE_SILHOUETTES.length);
    expect(spyState.materialDispose).toHaveBeenCalledTimes(1);
    expect(spyState.rendererDispose).toHaveBeenCalledTimes(1);
    expect(spyState.rendererForceContextLoss).toHaveBeenCalledTimes(1);
  });

  it('returns an empty map and disposes material, lights, and renderer cleanly when geometry creation throws', () => {
    spyState.throwInGeometries = true;
    const thumbs = renderStructureThumbnails(db);
    expect(thumbs.size).toBe(0);
    expect(spyState.sceneRemove).toHaveBeenCalledTimes(2);
    expect(spyState.lightDispose).toHaveBeenCalledTimes(2);
    expect(spyState.geoDispose).not.toHaveBeenCalled();
    expect(spyState.materialDispose).toHaveBeenCalledTimes(1);
    expect(spyState.rendererDispose).toHaveBeenCalledTimes(1);
    expect(spyState.rendererForceContextLoss).toHaveBeenCalledTimes(1);
  });
});
