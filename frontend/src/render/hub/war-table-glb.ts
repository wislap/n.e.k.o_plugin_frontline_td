// Cycles-baked Blender hero War Table (.glb) loader & PBR calibration:
// loads the 2K OptiX-baked aerospace War Table binary via src/host/hub-assets
// and Three.js GLTFLoader, tunes PBR/AO/normal/emissive response for the
// bridge's TSL RenderPipeline (AgX tone mapping + Bloom), and disposes cleanly.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { fetchCachedAssetBytes } from '../../host/hub-assets';
import warTableGlbUrl from './assets/war-table.glb?url';

export interface LoadedWarTableModel {
  readonly group: THREE.Group;
  dispose(): void;
}

const CONSOLE_SCREEN_MAT_NAME = 'WarTable_ConsoleScreenMat';

function calibrateStandardMaterial(mat: THREE.MeshStandardMaterial): void {
  if (mat.name === CONSOLE_SCREEN_MAT_NAME) {
    // Anti-reflective aerospace glass coating prevents grazing sun glare blowouts under AgX + Bloom
    mat.emissiveIntensity = 0.92;
    mat.roughness = 0.74;
    mat.metalness = 0.04;
    mat.envMapIntensity = 0.14;
    mat.needsUpdate = true;
    return;
  }
  // Calibrate single-pass AO + MikkTSpace Cycles-baked PBR for AgX tone mapping + Bloom (threshold 0.9)
  mat.envMapIntensity = 1.06;
  mat.aoMapIntensity = 0.9;
  mat.emissiveIntensity = 0.96;
  if (mat.normalMap !== null) {
    mat.normalScale.set(1.0, 1.0);
  }
  mat.needsUpdate = true;
}

function hasCloseMethod(value: unknown): value is { close(): void } {
  return (
    value !== null &&
    value !== undefined &&
    typeof value === 'object' &&
    'close' in value &&
    typeof value.close === 'function'
  );
}

function disposeTextureWithBitmap(
  tex: THREE.Texture | null | undefined,
  disposedTextures: Set<THREE.Texture>,
): void {
  if (tex === null || tex === undefined || disposedTextures.has(tex)) {
    return;
  }
  disposedTextures.add(tex);
  // GLTFLoader decodes embedded textures into ImageBitmaps (~25 MiB for 2K PBR atlases);
  // Three.js Texture.dispose() frees the GPU handle but does not call ImageBitmap.close().
  const rawSource: unknown = tex.source.data ?? tex.image;
  if (hasCloseMethod(rawSource)) {
    rawSource.close();
  }
  tex.dispose();
}

function disposeStandardMaterial(
  mat: THREE.MeshStandardMaterial,
  disposedTextures: Set<THREE.Texture>,
): void {
  disposeTextureWithBitmap(mat.map, disposedTextures);
  disposeTextureWithBitmap(mat.normalMap, disposedTextures);
  disposeTextureWithBitmap(mat.roughnessMap, disposedTextures);
  disposeTextureWithBitmap(mat.metalnessMap, disposedTextures);
  disposeTextureWithBitmap(mat.aoMap, disposedTextures);
  disposeTextureWithBitmap(mat.emissiveMap, disposedTextures);
  mat.dispose();
}

export async function loadWarTableGlb(software: boolean): Promise<LoadedWarTableModel> {
  const bytes = await fetchCachedAssetBytes(warTableGlbUrl);
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(bytes, '');

  const root = new THREE.Group();
  root.name = 'HeroWarTableGlb';
  root.add(gltf.scene);

  const geometries = new Set<THREE.BufferGeometry>();
  const stdMaterials = new Set<THREE.MeshStandardMaterial>();
  const otherMaterials = new Set<{ dispose(): void }>();

  const registerMat = (m: unknown): void => {
    if (m instanceof THREE.MeshStandardMaterial) {
      calibrateStandardMaterial(m);
      stdMaterials.add(m);
    } else if (m instanceof THREE.Material) {
      otherMaterials.add(m);
    }
  };

  gltf.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) {
      return;
    }
    obj.castShadow = !software;
    obj.receiveShadow = true;
    geometries.add(obj.geometry as THREE.BufferGeometry);
    const rawMat: unknown = obj.material;
    if (Array.isArray(rawMat)) {
      for (const m of rawMat) {
        registerMat(m);
      }
    } else {
      registerMat(rawMat);
    }
  });

  return {
    group: root,
    dispose: () => {
      for (const g of geometries) {
        g.dispose();
      }
      const disposedTextures = new Set<THREE.Texture>();
      for (const m of stdMaterials) {
        disposeStandardMaterial(m, disposedTextures);
      }
      for (const m of otherMaterials) {
        m.dispose();
      }
    },
  };
}
