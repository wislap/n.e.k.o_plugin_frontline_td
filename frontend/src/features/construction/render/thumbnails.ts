// Offscreen build-menu thumbnails (visual-languages HUD): renders each
// buildable structure's silhouette geometry once with a private
// WebGLRenderer + simple studio lighting, then disposes the renderer and
// all GPU objects. Returns data URLs the build cards show as images.
import * as THREE from 'three';
import type { ContentDb } from '../../../content/index';
import { VISUAL } from '../../../render/theme/index';
import {
  createSilhouetteGeometries,
  disposeSilhouetteGeometries,
  type SilhouetteGeometries,
} from './structure-geometries';

const THUMB_SIZE = 72;

export function renderStructureThumbnails(
  db: ContentDb,
  bevel: number = VISUAL.geometry.bevel,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  let canvas: HTMLCanvasElement | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  let hemi: THREE.HemisphereLight | null = null;
  let sun: THREE.DirectionalLight | null = null;
  let geometries: SilhouetteGeometries | null = null;
  let material: THREE.MeshStandardMaterial | null = null;
  let mesh: THREE.Mesh | null = null;
  const scene = new THREE.Scene();

  try {
    canvas = document.createElement('canvas');
    canvas.width = THUMB_SIZE;
    canvas.height = THUMB_SIZE;
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    renderer.setSize(THUMB_SIZE, THUMB_SIZE, false);
    hemi = new THREE.HemisphereLight('#cfe2f5', '#4a5240', 1.1);
    scene.add(hemi);
    sun = new THREE.DirectionalLight('#fff4dd', 2.2);
    sun.position.set(3, 5, 2.5);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
    material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.55,
      metalness: 0.15,
    });
    geometries = createSilhouetteGeometries(bevel);
    const sphere = new THREE.Sphere();
    mesh = new THREE.Mesh(geometries.block, material);
    scene.add(mesh);

    for (const kind of db.structures.list) {
      if (kind.build === undefined) {
        continue;
      }
      const geometry = geometries[kind.visual.silhouette];
      mesh.geometry = geometry;
      geometry.computeBoundingBox();
      const bbox = geometry.boundingBox;
      bbox?.getBoundingSphere(sphere);
      // Scale unit-box silhouette by true footprint & visual height, then
      // normalize so the largest axis fits cleanly inside the studio frustum.
      const maxDim = Math.max(kind.footprint.w, kind.footprint.h, kind.visual.height, 0.5);
      const scale = 1 / maxDim;
      const sx = kind.footprint.w * scale;
      const sy = kind.visual.height * scale;
      const sz = kind.footprint.h * scale;
      mesh.scale.set(sx, sy, sz);
      const scaledRadius =
        bbox !== null
          ? Math.hypot(
              (bbox.max.x - bbox.min.x) * sx * 0.5,
              (bbox.max.y - bbox.min.y) * sy * 0.5,
              (bbox.max.z - bbox.min.z) * sz * 0.5,
            )
          : sphere.radius * Math.max(sx, sy, sz);
      const radius = Math.max(scaledRadius, 0.001);
      const d = radius / Math.tan((camera.fov * Math.PI) / 360);
      const lookY = sphere.center.y * sy * 0.4;
      camera.position.set(d * 0.95, lookY + d * 0.8, d * 0.95);
      camera.lookAt(0, lookY, 0);
      renderer.render(scene, camera);
      out.set(kind.id, renderer.domElement.toDataURL('image/png'));
    }
  } catch {
    out.clear();
    return out;
  } finally {
    if (mesh !== null) {
      scene.remove(mesh);
    }
    if (hemi !== null) {
      scene.remove(hemi);
      hemi.dispose();
    }
    if (sun !== null) {
      scene.remove(sun);
      sun.dispose();
    }
    if (geometries !== null) {
      disposeSilhouetteGeometries(geometries);
    }
    material?.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
    if (canvas !== null) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
  return out;
}
