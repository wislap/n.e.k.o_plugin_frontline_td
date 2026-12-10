// Offscreen build-menu thumbnails (visual-languages HUD): renders each
// buildable structure's silhouette geometry once with a private
// WebGLRenderer + 4-slot studio lighting under AgX tone mapping, then
// disposes the renderer and all GPU objects.
import * as THREE from 'three';
import type { ContentDb } from '../../../content/index';
import { VISUAL } from '../../../render/theme/index';
import { STRUCTURE_SILHOUETTES } from '../content';
import {
  createSilhouetteGeometries,
  disposeSilhouetteGeometries,
  type SilhouetteGeometries,
} from './structure-geometries';

const THUMB_SIZE = 72;
const THUMB_TONE_EXPOSURE = 1.08;
const THUMB_ACCENT_HEX = '#46b8ff';
const THUMB_EMISSIVE_HEX = '#ffb347';

export function bakeThumbnailSlotColors(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const cloned = source.clone();
  if (!cloned.hasAttribute('position')) {
    return cloned;
  }
  const count = cloned.getAttribute('position').count;
  const hasSlot = cloned.hasAttribute('aSlot');
  const hasShade = cloned.hasAttribute('color');
  const slotAttr = hasSlot ? cloned.getAttribute('aSlot') : null;
  const shadeAttr = hasShade ? cloned.getAttribute('color') : null;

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

export function renderStructureThumbnails(
  db: ContentDb,
  bevel: number = VISUAL.geometry.bevel,
): ReadonlyMap<string, string> {
  const out = new Map<string, string>();
  let canvas: HTMLCanvasElement | null = null;
  let thumbRenderer: THREE.WebGLRenderer | null = null;
  let hemi: THREE.HemisphereLight | null = null;
  let sun: THREE.DirectionalLight | null = null;
  let geometries: SilhouetteGeometries | null = null;
  let material: THREE.MeshStandardMaterial | null = null;
  let plinthMat: THREE.MeshStandardMaterial | null = null;
  let plinthGeo: THREE.BoxGeometry | null = null;
  let mesh: THREE.Mesh | null = null;
  let plinthMesh: THREE.Mesh | null = null;
  const scene = new THREE.Scene();

  try {
    canvas = document.createElement('canvas');
    canvas.width = THUMB_SIZE;
    canvas.height = THUMB_SIZE;
    thumbRenderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    thumbRenderer.setSize(THUMB_SIZE, THUMB_SIZE, false);
    thumbRenderer.toneMapping = THREE.AgXToneMapping;
    thumbRenderer.toneMappingExposure = THUMB_TONE_EXPOSURE;
    thumbRenderer.outputColorSpace = THREE.SRGBColorSpace;

    hemi = new THREE.HemisphereLight('#cfe2f5', '#4a5240', 1.1);
    scene.add(hemi);
    sun = new THREE.DirectionalLight('#fff4dd', 2.4);
    sun.position.set(3, 5, 2.5);
    scene.add(sun);

    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
    material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.42,
      metalness: 0.14,
    });
    plinthMat = new THREE.MeshStandardMaterial({
      color: VISUAL.pad.color,
      roughness: VISUAL.pad.roughness,
      metalness: VISUAL.pad.metalness,
    });
    plinthGeo = new THREE.BoxGeometry(1, 1, 1);

    const rawGeometries = createSilhouetteGeometries(bevel);
    const baked: Partial<SilhouetteGeometries> = {};
    const boundsBySilhouette = new Map<
      string,
      {
        readonly halfX: number;
        readonly halfY: number;
        readonly halfZ: number;
        readonly hasBbox: boolean;
        readonly centerY: number;
        readonly radius: number;
      }
    >();
    const sphere = new THREE.Sphere();
    for (const silhouette of STRUCTURE_SILHOUETTES) {
      const geo = bakeThumbnailSlotColors(rawGeometries[silhouette]);
      baked[silhouette] = geo;
      geo.computeBoundingBox();
      const bbox = geo.boundingBox;
      bbox?.getBoundingSphere(sphere);
      boundsBySilhouette.set(silhouette, {
        halfX: bbox !== null ? (bbox.max.x - bbox.min.x) * 0.5 : 0,
        halfY: bbox !== null ? (bbox.max.y - bbox.min.y) * 0.5 : 0,
        halfZ: bbox !== null ? (bbox.max.z - bbox.min.z) * 0.5 : 0,
        hasBbox: bbox !== null,
        centerY: sphere.center.y,
        radius: sphere.radius,
      });
    }
    disposeSilhouetteGeometries(rawGeometries);
    geometries = baked as SilhouetteGeometries;

    mesh = new THREE.Mesh(geometries.block, material);
    scene.add(mesh);
    plinthMesh = new THREE.Mesh(plinthGeo, plinthMat);
    scene.add(plinthMesh);

    for (const kind of db.structures.list) {
      if (kind.build === undefined) {
        continue;
      }
      const geometry = geometries[kind.visual.silhouette];
      mesh.geometry = geometry;
      const bounds = boundsBySilhouette.get(kind.visual.silhouette);
      // Scale unit-box silhouette by true footprint & visual height, then
      // normalize so the largest axis fits cleanly inside the studio frustum.
      const maxDim = Math.max(kind.footprint.w, kind.footprint.h, kind.visual.height, 0.5);
      const scale = 1 / maxDim;
      const sx = kind.footprint.w * scale;
      const sy = kind.visual.height * scale;
      const sz = kind.footprint.h * scale;
      mesh.scale.set(sx, sy, sz);

      const plinthH = Math.max(0.03, VISUAL.pad.height * scale);
      const plinthW = Math.max(0.1, (kind.footprint.w + VISUAL.pad.margin * 2) * scale);
      const plinthD = Math.max(0.1, (kind.footprint.h + VISUAL.pad.margin * 2) * scale);
      plinthMesh.scale.set(plinthW, plinthH, plinthD);
      plinthMesh.position.set(0, -plinthH * 0.5, 0);

      const scaledRadius =
        bounds !== undefined && bounds.hasBbox
          ? Math.hypot(bounds.halfX * sx, bounds.halfY * sy, bounds.halfZ * sz)
          : (bounds?.radius ?? 1) * Math.max(sx, sy, sz);
      const radius = Math.max(scaledRadius, 0.001);
      const d = radius / Math.tan((camera.fov * Math.PI) / 360);
      const lookY = (bounds?.centerY ?? 0.5) * sy * 0.4;
      camera.position.set(d * 0.95, lookY + d * 0.8, d * 0.95);
      camera.lookAt(0, lookY, 0);
      thumbRenderer.render(scene, camera);
      out.set(kind.id, thumbRenderer.domElement.toDataURL('image/png'));
    }
  } catch {
    out.clear();
    return out;
  } finally {
    if (mesh !== null) {
      scene.remove(mesh);
    }
    if (plinthMesh !== null) {
      scene.remove(plinthMesh);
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
    plinthMat?.dispose();
    plinthGeo?.dispose();
    thumbRenderer?.dispose();
    thumbRenderer?.forceContextLoss();
    if (canvas !== null) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
  return out;
}
