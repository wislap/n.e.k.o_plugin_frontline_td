// Blender-sculpted miniature hologram prop library loader (`holo-props.glb`):
// fetches via cached binary host fetcher, extracts normalized BufferGeometries
// for all 12 tactical hologram assets, disposes unused glTF default materials
// immediately, and guarantees clean lifecycle disposal.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { fetchCachedAssetBytes } from '../../host/hub-assets';
import holoPropsGlbUrl from './assets/holo-props.glb?url';

export interface HoloPropsLibrary {
  readonly hqCitadel: THREE.BufferGeometry;
  readonly hqRadarDish: THREE.BufferGeometry;
  readonly hqShieldDome: THREE.BufferGeometry;
  readonly enemyBreachSpire: THREE.BufferGeometry;
  readonly enemyBreachCore: THREE.BufferGeometry;
  readonly ruinRelic: THREE.BufferGeometry;
  readonly outpostTower: THREE.BufferGeometry;
  readonly outpostScanner: THREE.BufferGeometry;
  readonly oreCluster: THREE.BufferGeometry;
  readonly forestGrove: THREE.BufferGeometry;
  readonly dropPod: THREE.BufferGeometry;
  readonly assaultCraft: THREE.BufferGeometry;
  dispose(): void;
}

type PropName =
  | 'Holo_HQ_Citadel'
  | 'Holo_HQ_RadarDish'
  | 'Holo_HQ_ShieldDome'
  | 'Holo_Enemy_BreachSpire'
  | 'Holo_Enemy_BreachCore'
  | 'Holo_Ruin_Relic'
  | 'Holo_Outpost_Tower'
  | 'Holo_Outpost_Scanner'
  | 'Holo_Ore_Cluster'
  | 'Holo_Forest_Grove'
  | 'Holo_DropPod'
  | 'Holo_AssaultCraft';

function disposeMaterialTree(raw: unknown): void {
  if (Array.isArray(raw)) {
    for (const item of raw) {
      disposeMaterialTree(item);
    }
    return;
  }
  if (raw instanceof THREE.Material) {
    raw.dispose();
  }
}

function getRequiredGeo(
  map: ReadonlyMap<string, THREE.BufferGeometry>,
  name: PropName,
): THREE.BufferGeometry {
  const geo = map.get(name);
  if (geo === undefined) {
    throw new Error(`Missing required hologram prop '${name}' in holo-props.glb`);
  }
  return geo;
}

/**
 * Ensures Holo_AssaultCraft points nose-forward along +Z in Three.js space.
 *
 * The bundled holo-props.glb was originally exported with the craft facing +Y
 * in Blender (`export_yup=True` maps +Y -> -Z, placing the needle prow at
 * z = -1.02 and tail nacelles at z = +0.60). Inspecting the asymmetric Z bounds
 * makes this normalization idempotent: once holo-props.glb is re-exported from
 * the fixed build_holo_props.py (nose at +1.02, tail at -0.60), this becomes a
 * no-op so the craft never double-flips.
 */
export function normalizeAssaultCraftOrientation(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  geo.computeBoundingBox();
  const box = geo.boundingBox;
  if (box !== null && Math.abs(box.min.z) > Math.abs(box.max.z)) {
    geo.rotateY(Math.PI);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }
  return geo;
}

export async function loadHoloPropsGlb(): Promise<HoloPropsLibrary> {
  const bytes = await fetchCachedAssetBytes(holoPropsGlbUrl);
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(bytes, '');

  const extracted = new Map<string, THREE.BufferGeometry>();
  const allGeos: THREE.BufferGeometry[] = [];

  gltf.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) {
      return;
    }
    disposeMaterialTree(obj.material);
    const geo = obj.geometry as THREE.BufferGeometry;
    allGeos.push(geo);
    if (obj.name.length > 0 && !extracted.has(obj.name)) {
      extracted.set(obj.name, geo);
    }
  });

  try {
    return {
      hqCitadel: getRequiredGeo(extracted, 'Holo_HQ_Citadel'),
      hqRadarDish: getRequiredGeo(extracted, 'Holo_HQ_RadarDish'),
      hqShieldDome: getRequiredGeo(extracted, 'Holo_HQ_ShieldDome'),
      enemyBreachSpire: getRequiredGeo(extracted, 'Holo_Enemy_BreachSpire'),
      enemyBreachCore: getRequiredGeo(extracted, 'Holo_Enemy_BreachCore'),
      ruinRelic: getRequiredGeo(extracted, 'Holo_Ruin_Relic'),
      outpostTower: getRequiredGeo(extracted, 'Holo_Outpost_Tower'),
      outpostScanner: getRequiredGeo(extracted, 'Holo_Outpost_Scanner'),
      oreCluster: getRequiredGeo(extracted, 'Holo_Ore_Cluster'),
      forestGrove: getRequiredGeo(extracted, 'Holo_Forest_Grove'),
      dropPod: getRequiredGeo(extracted, 'Holo_DropPod'),
      assaultCraft: normalizeAssaultCraftOrientation(
        getRequiredGeo(extracted, 'Holo_AssaultCraft'),
      ),
      dispose: () => {
        for (const g of allGeos) {
          g.dispose();
        }
      },
    };
  } catch (err) {
    for (const g of allGeos) {
      g.dispose();
    }
    throw err;
  }
}
