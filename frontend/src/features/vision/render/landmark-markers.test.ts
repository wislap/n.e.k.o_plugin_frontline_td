import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { loadContent } from '../../../content/index';
import { createLandmarkMarkers, unseenLandmarkGlyph } from './landmark-markers';

const db = loadContent();
describe('landmark memory', () => {
  it('separates aligned badges and retires unused sprites when a landmark is explored', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    const markers = createLandmarkMarkers();
    try {
      const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
      markers.add('fort_shield', 0, 0, -10);
      markers.add('fort_shield', 0, 0, -20);
      markers.layout(camera, 900, 900);
      const [near, far] = markers.group.children;
      if (!(near instanceof THREE.Sprite && far instanceof THREE.Sprite))
        throw new Error('missing badges');
      expect(Math.abs(near.center.y - far.center.y)).toBeGreaterThanOrEqual(1);
      expect(far.scale.x).toBeCloseTo(near.scale.x * 2);
      expect(near.material).toBe(far.material);
      markers.clear();
      markers.add('fort_shield', 0, 0, -10);
      markers.layout(camera, 900, 900);
      expect(near.center.y).toBe(0.5);
      expect(far.visible).toBe(false);
    } finally {
      markers.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('keeps a stack inside the top edge without shifting a separate column', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    const markers = createLandmarkMarkers();
    try {
      const camera = new THREE.OrthographicCamera(0, 800, 600, 0, 0.1, 100);
      for (const y of [599, 595, 588]) markers.add('fort_shield', 200, y, -10);
      markers.add('bio_hazard', 400, 580, -10);
      markers.layout(camera, 800, 600);
      const centers = markers.group.children.map((sprite) => {
        if (!(sprite instanceof THREE.Sprite)) throw new Error('missing badge');
        return sprite.position.y + (0.5 - sprite.center.y) * sprite.scale.y;
      });
      expect(centers).toEqual([587, 561, 535, 580]);
    } finally {
      markers.dispose();
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ['outpost', 'fort_shield'],
    ['hive', 'bio_hazard'],
    ['spire_hive', 'bio_hazard'],
    ['turret', null],
  ] as const)('uses the content glyph only for unseen landmarks: %s', (name, glyph) => {
    const kind = db.structures.byId(`frontline_td:${name}`);
    if (!kind) throw new Error(name);
    const vision = new Uint8Array(100);
    expect(unseenLandmarkGlyph(kind, null, 10, 2, 3)).toBeNull();
    vision[31] = 1;
    expect(unseenLandmarkGlyph(kind, vision, 10, 2, 3)).toBe(glyph);
    vision[(3 + kind.footprint.h - 1) * 10 + 2 + kind.footprint.w - 1] = 1;
    expect(unseenLandmarkGlyph(kind, vision, 10, 2, 3)).toBeNull();
  });
});
