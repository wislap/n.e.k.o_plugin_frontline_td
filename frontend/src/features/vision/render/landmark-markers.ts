// Screen-sized badges for seeded landmarks whose footprint is still in the fog.
import * as THREE from 'three';
import type { ResolvedStructure } from '../../../content/index';
import {
  createStructureGlyphTexture,
  type ActiveGlyph as Glyph,
} from '../../../render/structure-glyph-texture';

// Vision records the whole structure when any occupied cell comes into view.
export function unseenLandmarkGlyph(
  kind: ResolvedStructure,
  vision: ArrayLike<number> | null,
  width: number,
  x: number,
  y: number,
): Glyph | null {
  const glyph = kind.visual.glyph;
  if (!kind.visionLandmark || glyph === 'none' || vision === null) return null;
  for (let dy = 0; dy < kind.footprint.h; dy++) {
    for (let dx = 0; dx < kind.footprint.w; dx++) {
      if (vision[(y + dy) * width + x + dx] !== 0) return null;
    }
  }
  return glyph;
}

export function createLandmarkMarkers() {
  const group = new THREE.Group();
  const materials = new Map<Glyph, THREE.SpriteMaterial>();
  type Marker = {
    sprite: THREE.Sprite;
    anchor: THREE.Vector3;
    screen: THREE.Vector2;
    anchorY: number;
  };
  const markers: Marker[] = [];
  const visible: Marker[] = [];
  const clip = new THREE.Vector4();
  let count = 0;
  return {
    group,
    clear() {
      for (const marker of markers) marker.sprite.visible = false;
      count = 0;
    },
    add(glyph: Glyph, x: number, y: number, z: number) {
      let material = materials.get(glyph);
      if (material === undefined) {
        material = new THREE.SpriteMaterial({
          map: createStructureGlyphTexture(glyph),
          color: glyph === 'bio_hazard' ? '#ffaf82' : '#9deaff',
          transparent: true,
          depthWrite: false,
          depthTest: false,
          fog: false,
        });
        materials.set(glyph, material);
      }
      let marker = markers[count];
      if (marker === undefined) {
        const sprite = new THREE.Sprite(material);
        sprite.renderOrder = 13;
        sprite.frustumCulled = false;
        group.add(sprite);
        marker = { sprite, anchor: new THREE.Vector3(), screen: new THREE.Vector2(), anchorY: 0 };
        markers.push(marker);
      }
      marker.sprite.material = material;
      marker.anchor.set(x, y, z);
      count++;
    },
    layout(camera: THREE.Camera, width: number, height: number) {
      const size = THREE.MathUtils.clamp(height * 0.032, 26, 40);
      const scale = (2 * size) / (height * camera.projectionMatrix.elements[5]);
      if (count === 0) return;
      visible.length = 0;
      for (const [i, marker] of markers.entries()) {
        if (i === count) break;
        const { sprite, anchor, screen } = marker;
        clip
          .set(anchor.x, anchor.y, anchor.z, 1)
          .applyMatrix4(camera.matrixWorldInverse)
          .applyMatrix4(camera.projectionMatrix);
        sprite.visible = clip.w > 0 && Math.abs(clip.x) < clip.w && Math.abs(clip.y) < clip.w;
        if (!sprite.visible) continue;
        screen.set(((clip.x / clip.w) * width) / 2, ((clip.y / clip.w) * height) / 2);
        marker.anchorY = screen.y;
        sprite.position.copy(anchor);
        sprite.scale.setScalar(scale * clip.w);
        visible.push(marker);
      }
      // Pack upward from the bottom edge. If a stack crosses the top, push
      // only the affected neighbours back down in the reverse order.
      const edge = (height - size) / 2;
      visible.sort((a, b) => a.screen.y - b.screen.y);
      function pack(direction: 1 | -1) {
        for (const marker of visible) {
          const { screen } = marker;
          let y = Math.max(-edge, direction * screen.y);
          for (const other of visible) {
            if (other === marker) break;
            const dx = screen.x - other.screen.x;
            if (Math.abs(dx) < size) {
              y = Math.max(y, direction * other.screen.y + Math.sqrt(size * size - dx * dx));
            }
          }
          screen.y = direction * y;
        }
      }
      pack(1);
      if (visible.some((marker) => marker.screen.y > edge)) {
        visible.reverse();
        pack(-1);
      }
      for (const { sprite, screen, anchorY } of visible) {
        sprite.center.set(0.5, 0.5 - (screen.y - anchorY) / size);
      }
    },
    dispose() {
      for (const mat of materials.values()) {
        mat.map?.dispose();
        mat.dispose();
      }
      group.clear();
    },
  };
}
