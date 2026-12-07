// Shared GPU + native ImageBitmap texture disposal primitive:
// GLTFLoader / VRM loaders decode embedded textures into ImageBitmaps whose
// native pixel backing store is NOT freed by Three.js Texture.dispose().
import type * as THREE from 'three';

interface CloseableBitmap {
  close(): void;
}

const closedBitmaps = new WeakSet();

function isCloseableBitmap(value: unknown): value is CloseableBitmap {
  if (typeof ImageBitmap !== 'undefined' && value instanceof ImageBitmap) {
    return true;
  }
  return (
    typeof value === 'object' &&
    value !== null &&
    'close' in value &&
    typeof (value as { readonly close?: unknown }).close === 'function'
  );
}

function closeBitmapOnce(candidate: unknown): void {
  if (isCloseableBitmap(candidate) && !closedBitmaps.has(candidate)) {
    closedBitmaps.add(candidate);
    candidate.close();
  }
}

export function disposeTextureWithBitmap(
  tex: THREE.Texture | null | undefined,
  disposedTextures?: Set<THREE.Texture>,
): void {
  if (tex === null || tex === undefined) {
    return;
  }
  if (disposedTextures !== undefined) {
    if (disposedTextures.has(tex)) {
      return;
    }
    disposedTextures.add(tex);
  }
  tex.dispose();
  const source = (tex as { readonly source?: { readonly data?: unknown } | undefined }).source;
  const sourceData: unknown = source?.data;
  const image: unknown = (tex as { readonly image?: unknown }).image;
  closeBitmapOnce(sourceData);
  if (image !== sourceData) {
    closeBitmapOnce(image);
  }
}
