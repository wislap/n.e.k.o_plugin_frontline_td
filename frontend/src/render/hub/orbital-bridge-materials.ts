// Shared procedural PBR & emissive materials for orbital bridge furniture and
// station accents (decoupled from Route-A HubBridgeShellHandle so a future
// Route-B .glb bridge shell swaps in without leaking Route-A materials).
import * as THREE from 'three';
import {
  createConsoleKeyboardTexture,
  createFuiScreenTexture,
  createHullTrimTextures,
  type FuiScreenKind,
} from './orbital-bridge-textures';

export interface BridgeFurnitureMaterials {
  readonly darkMetalMat: THREE.MeshStandardMaterial;
  readonly hullMat: THREE.MeshStandardMaterial;
  readonly coolAccentMat: THREE.MeshStandardMaterial;
  readonly warmAccentMat: THREE.MeshStandardMaterial;
  dispose(): void;
}

export interface BridgeConsoleMaterials {
  readonly keyboardMat: THREE.MeshStandardMaterial;
  getScreenMaterial(
    kind: FuiScreenKind,
    primaryHex: string,
    secondaryHex: string,
  ): THREE.MeshStandardMaterial;
  dispose(): void;
}

export interface StationAccentMaterials {
  readonly pedestalMetal: THREE.MeshStandardMaterial;
  readonly brushedBrass: THREE.MeshStandardMaterial;
  readonly foundryUnlocked: THREE.MeshStandardMaterial;
  readonly foundryLocked: THREE.MeshBasicMaterial;
  readonly beaconUnread: THREE.MeshStandardMaterial;
  readonly beaconIdle: THREE.MeshStandardMaterial;
  readonly ringActive: THREE.MeshBasicMaterial;
  readonly ringIdle: THREE.MeshBasicMaterial;
  readonly pillarActive: readonly THREE.MeshStandardMaterial[];
  readonly pillarDim: readonly THREE.MeshStandardMaterial[];
  dispose(): void;
}

export function createBridgeFurnitureMaterials(palette: {
  readonly hullHex: string;
  readonly accentHex: string;
  readonly hazardHex: string;
}): BridgeFurnitureMaterials {
  const hullTex = createHullTrimTextures(palette.hullHex, palette.accentHex);
  const hullMat = new THREE.MeshStandardMaterial({
    map: hullTex.map,
    roughnessMap: hullTex.roughnessMap,
    bumpMap: hullTex.bumpMap,
    bumpScale: 0.024,
    roughness: 0.72,
    metalness: 0.62,
  });
  const darkMetalMat = new THREE.MeshStandardMaterial({
    color: '#1a2332',
    roughness: 0.44,
    metalness: 0.72,
  });
  const warmAccentMat = new THREE.MeshStandardMaterial({
    color: palette.hazardHex,
    emissive: palette.hazardHex,
    emissiveIntensity: 1.25,
    roughness: 0.25,
  });
  const coolAccentMat = new THREE.MeshStandardMaterial({
    color: palette.accentHex,
    emissive: palette.accentHex,
    emissiveIntensity: 1.35,
    roughness: 0.2,
  });
  return {
    darkMetalMat,
    hullMat,
    coolAccentMat,
    warmAccentMat,
    dispose: () => {
      hullTex.dispose();
      hullMat.dispose();
      darkMetalMat.dispose();
      warmAccentMat.dispose();
      coolAccentMat.dispose();
    },
  };
}

export function createBridgeConsoleMaterials(
  accentHex: string,
  hazardHex: string,
): BridgeConsoleMaterials {
  const kbTex = createConsoleKeyboardTexture(accentHex, hazardHex);
  const keyboardMat = new THREE.MeshStandardMaterial({
    map: kbTex.map,
    emissiveMap: kbTex.emissiveMap,
    emissive: '#ffffff',
    emissiveIntensity: 1.0,
    roughness: 0.35,
    metalness: 0.4,
  });
  const screenCache = new Map<
    string,
    { readonly tex: THREE.CanvasTexture; readonly mat: THREE.MeshStandardMaterial }
  >();

  return {
    keyboardMat,
    getScreenMaterial: (kind, primaryHex, secondaryHex) => {
      const key = `${kind}|${primaryHex}|${secondaryHex}`;
      const cached = screenCache.get(key);
      if (cached !== undefined) {
        return cached.mat;
      }
      const tex = createFuiScreenTexture(kind, primaryHex, secondaryHex);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        emissiveMap: tex,
        emissive: '#ffffff',
        emissiveIntensity: 1.05,
        roughness: 0.16,
      });
      screenCache.set(key, { tex, mat });
      return mat;
    },
    dispose: () => {
      kbTex.dispose();
      keyboardMat.dispose();
      for (const entry of screenCache.values()) {
        entry.tex.dispose();
        entry.mat.dispose();
      }
      screenCache.clear();
    },
  };
}

const makePillarMat = (color: string, active: boolean): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: active ? 1.35 : 0.26,
    transparent: true,
    opacity: active ? 0.92 : 0.42,
    roughness: 0.22,
  });

const makeStdMat = (
  color: string,
  roughness: number,
  metalness: number,
  emissive?: string,
  emissiveIntensity = 0,
): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial(
    emissive !== undefined
      ? { color, roughness, metalness, emissive, emissiveIntensity }
      : { color, roughness, metalness },
  );

const makeBasicMat = (color: string, opacity: number, wireframe = false): THREE.MeshBasicMaterial =>
  new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    wireframe,
    blending: wireframe ? THREE.NormalBlending : THREE.AdditiveBlending,
  });

export function createStationAccentMaterials(): StationAccentMaterials {
  const mats = {
    pedestalMetal: makeStdMat('#202a38', 0.42, 0.72),
    brushedBrass: makeStdMat('#c99b52', 0.36, 0.68),
    foundryUnlocked: makeStdMat('#d4dce6', 0.42, 0.35),
    foundryLocked: makeBasicMat('#5ce1ff', 0.65, true),
    beaconUnread: makeStdMat('#ffb347', 0.22, 0, '#ffb347', 1.65),
    beaconIdle: makeStdMat('#5ce1ff', 0.25, 0, '#38b6de', 0.75),
    ringActive: makeBasicMat('#ffb347', 0.88),
    ringIdle: makeBasicMat('#5ce1ff', 0.34),
    pillarActive: [
      makePillarMat('#5ce1ff', true),
      makePillarMat('#ffb347', true),
      makePillarMat('#5ef0b4', true),
    ] as const,
    pillarDim: [
      makePillarMat('#5ce1ff', false),
      makePillarMat('#ffb347', false),
      makePillarMat('#5ef0b4', false),
    ] as const,
  };
  return {
    ...mats,
    dispose(): void {
      for (const m of Object.values(mats)) {
        if (Array.isArray(m)) {
          for (const item of m as readonly THREE.Material[]) item.dispose();
        } else {
          (m as THREE.Material).dispose();
        }
      }
    },
  };
}
