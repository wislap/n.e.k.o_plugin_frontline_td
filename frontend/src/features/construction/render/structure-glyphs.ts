// Procedural roof tactical glyph badges for structures (ADR 0050 / ADR 0051):
// draws 128x128 high-contrast CanvasTexture badges at startup (100% offline,
// zero external assets) and disposes textures + materials on unmount.
import * as THREE from 'three';
import {
  createStructureGlyphTexture,
  type ActiveGlyph,
} from '../../../render/structure-glyph-texture';
import { STRUCTURE_GLYPHS } from '../content';

export const ACTIVE_STRUCTURE_GLYPHS: readonly ActiveGlyph[] = STRUCTURE_GLYPHS.filter(
  (g): g is ActiveGlyph => g !== 'none',
);

export interface GlyphMaterialEntry {
  texture: THREE.CanvasTexture;
  material: THREE.MeshBasicMaterial;
}

export function createGlyphMaterials(): Record<ActiveGlyph, GlyphMaterialEntry> {
  const record: Partial<Record<ActiveGlyph, GlyphMaterialEntry>> = {};
  for (const glyph of ACTIVE_STRUCTURE_GLYPHS) {
    const texture = createStructureGlyphTexture(glyph);
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    record[glyph] = { texture, material };
  }
  return record as Record<ActiveGlyph, GlyphMaterialEntry>;
}

export function disposeGlyphMaterials(glyphs: Record<ActiveGlyph, GlyphMaterialEntry>): void {
  for (const glyph of ACTIVE_STRUCTURE_GLYPHS) {
    glyphs[glyph].material.dispose();
    glyphs[glyph].texture.dispose();
  }
}
