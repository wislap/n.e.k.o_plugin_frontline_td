// Swappable Route-A Procedural Bridge Architectural Shell (22m x 16m x 5.6m):
// implements HubBridgeShellHandle so a future Route-B Cycles-baked .glb shell
// can replace this static architecture with zero changes to HubCommandRoom,
// orbital vista, War Table, VRM avatar rig, or FUI overlays.
import * as THREE from 'three';
import {
  clamp,
  dot,
  float,
  normalView,
  normalize,
  positionViewDirection,
  pow,
  reflector,
  roughness,
  uniform,
} from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { detectGraphicsPreset, type GraphicsPreferences } from '../../client/preferences';
import { freezeLightsShadowAutoUpdate } from '../stage-renderer';
import { isRendererInPrecompilation } from '../three-r187-internals';
import { mergeStaticGroupMeshes } from './merge-static-group';
import type { BridgeFurnitureMaterials } from './orbital-bridge-materials';
import {
  createDeckTextures,
  createHullTrimTextures,
  type ProceduralPbrTextures,
} from './orbital-bridge-textures';
import { ROOM_DEPTH, ROOM_HEIGHT, ROOM_WIDTH, type HubBridgeShellHandle } from './room-layout';

export interface BridgeShellPalette {
  readonly hullHex: string;
  readonly accentHex: string;
  readonly hazardHex: string;
}

function createArchRibGeometry(
  spanWidth: number,
  height: number,
  depth: number,
): THREE.ExtrudeGeometry {
  const hw = spanWidth / 2;
  const colW = 0.62;
  const legIn = 0.34;
  const beamH = 0.52;

  const shape = new THREE.Shape();
  shape.moveTo(-hw, 0);
  shape.lineTo(-hw + colW, 0);
  shape.lineTo(-hw + colW + legIn, height - beamH - 0.6);
  shape.lineTo(-hw + colW + 0.96, height - beamH);
  shape.lineTo(hw - colW - 0.96, height - beamH);
  shape.lineTo(hw - colW - legIn, height - beamH - 0.6);
  shape.lineTo(hw - colW, 0);
  shape.lineTo(hw, 0);
  shape.lineTo(hw - 0.16, height - 0.48);
  shape.lineTo(hw - 0.68, height);
  shape.lineTo(-hw + 0.68, height);
  shape.lineTo(-hw + 0.16, height - 0.48);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: 0.05,
    bevelSize: 0.045,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -depth / 2);
  geo.computeVertexNormals();
  return geo;
}

export function allowsBridgeReflection(graphics: GraphicsPreferences): boolean {
  const { shadows, bloom } = graphics.renderCost;
  return shadows && bloom && detectGraphicsPreset(graphics) !== 'medium';
}

export interface GuardedReflectorNode {
  hasOutput: boolean;
  updateBefore(frame: {
    readonly renderer?: unknown;
    readonly scene?: THREE.Object3D | null;
  }): unknown;
}

export function guardBridgeReflectorNode(
  baseReflector: GuardedReflectorNode,
  uReflectionMix: { value: number },
): (enabled: boolean) => void {
  const reflectionGate = { active: true };
  const origUpdateBefore = baseReflector.updateBefore.bind(baseReflector);
  baseReflector.updateBefore = (frame) => {
    // Never run a synchronous full-bridge reflection render inside renderer.compileAsync().
    if (isRendererInPrecompilation(frame.renderer)) {
      return undefined;
    }
    if (!reflectionGate.active) {
      uReflectionMix.value = 0;
      return undefined;
    }
    // Freeze light shadow auto-updates during the virtual-camera reflector pass so
    // the scene reuses the main camera's 2048px shadow map instead of rendering shadows twice.
    const restoreShadows =
      frame.scene != null ? freezeLightsShadowAutoUpdate(frame.scene) : () => undefined;
    let result: ReturnType<typeof origUpdateBefore>;
    try {
      result = origUpdateBefore(frame);
    } finally {
      restoreShadows();
    }
    // Gate deck emissive reflection on ReflectorBaseNode.hasOutput rather than return !== false
    // (back-facing early exits return undefined with hasOutput === false).
    uReflectionMix.value = baseReflector.hasOutput ? 1 : 0;
    return result;
  };
  return (enabled: boolean) => {
    reflectionGate.active = enabled;
    if (!enabled) {
      uReflectionMix.value = 0;
    } else if (baseReflector.hasOutput) {
      uReflectionMix.value = 1;
    }
  };
}

function createReflectiveDeckMaterial(
  textures: ProceduralPbrTextures,
  software: boolean,
): {
  readonly mat: MeshStandardNodeMaterial;
  readonly reflection: ReturnType<typeof reflector> | null;
  readonly setReflectionActive: (enabled: boolean) => void;
} {
  const mat = new MeshStandardNodeMaterial({
    map: textures.map,
    roughnessMap: textures.roughnessMap,
    bumpMap: textures.bumpMap,
    bumpScale: 0.02,
    roughness: 0.84,
    metalness: 0.42,
  });
  if (software) {
    return { mat, reflection: null, setReflectionActive: () => undefined };
  }

  const reflection = reflector({
    resolutionScale: 0.24,
    generateMipmaps: true,
    bounces: false,
  });
  const uReflectionMix = uniform(0);
  const setReflectionActive = guardBridgeReflectorNode(reflection.reflector, uReflectionMix);
  const clampedRoughness = clamp(roughness, 0.0, 1.0);
  // Roughness-scaled mip bias replaces the legacy 9-tap blur on brushed titanium & rougher seams.
  const blurredReflection = reflection.blur(clampedRoughness.mul(0.45));
  const ndotv = clamp(dot(normalize(normalView), normalize(positionViewDirection)), 0.0, 1.0);
  const fresnel = pow(float(1.0).sub(ndotv).max(0.0001), 2.5);
  const smoothFactor = float(1.0).sub(clampedRoughness);
  const weight = float(0.09)
    .add(fresnel.mul(0.34))
    .mul(float(0.24).add(smoothFactor.mul(smoothFactor).mul(0.76)));

  mat.emissiveNode = blurredReflection.rgb.mul(weight).mul(uReflectionMix);
  return {
    mat,
    reflection,
    setReflectionActive,
  };
}

function addTrackedMesh(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  pos: readonly [number, number, number],
  disposables: { dispose(): void }[],
  opts?: {
    readonly rot?: readonly [number, number, number];
    readonly cast?: boolean;
    readonly receive?: boolean;
  },
): THREE.Mesh {
  disposables.push(geo);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(pos[0], pos[1], pos[2]);
  if (opts?.rot !== undefined) {
    mesh.rotation.set(opts.rot[0], opts.rot[1], opts.rot[2]);
  }
  mesh.castShadow = opts?.cast ?? false;
  mesh.receiveShadow = opts?.receive ?? false;
  parent.add(mesh);
  return mesh;
}

export function createProceduralBridgeShell(
  palette: BridgeShellPalette,
  software: boolean,
  sharedMaterials?: BridgeFurnitureMaterials,
): HubBridgeShellHandle {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];

  const deckTex = createDeckTextures(palette.accentHex, palette.hazardHex);
  disposables.push(deckTex);

  const {
    mat: deckMat,
    reflection,
    setReflectionActive,
  } = createReflectiveDeckMaterial(deckTex, software);
  if (reflection !== null) {
    disposables.push(reflection);
  }
  let hullMat: THREE.MeshStandardMaterial;
  let darkMetalMat: THREE.MeshStandardMaterial;
  let warmAccentMat: THREE.MeshStandardMaterial;
  let coolAccentMat: THREE.MeshStandardMaterial;
  if (sharedMaterials !== undefined) {
    // Reuse caller-owned hull textures & shared bridge PBR materials so Route-A
    // shell + furniture never bake duplicate 1024^2 hull trim canvases (~12 MB).
    hullMat = sharedMaterials.hullMat;
    darkMetalMat = sharedMaterials.darkMetalMat;
    warmAccentMat = sharedMaterials.warmAccentMat;
    coolAccentMat = sharedMaterials.coolAccentMat;
  } else {
    const hullTex = createHullTrimTextures(palette.hullHex, palette.accentHex);
    hullMat = new THREE.MeshStandardMaterial({
      map: hullTex.map,
      roughnessMap: hullTex.roughnessMap,
      bumpMap: hullTex.bumpMap,
      bumpScale: 0.024,
      roughness: 0.72,
      metalness: 0.62,
    });
    darkMetalMat = new THREE.MeshStandardMaterial({
      color: '#1a2332',
      roughness: 0.44,
      metalness: 0.72,
    });
    warmAccentMat = new THREE.MeshStandardMaterial({
      color: palette.hazardHex,
      emissive: palette.hazardHex,
      emissiveIntensity: 1.25,
      roughness: 0.25,
    });
    coolAccentMat = new THREE.MeshStandardMaterial({
      color: palette.accentHex,
      emissive: palette.accentHex,
      emissiveIntensity: 1.35,
      roughness: 0.2,
    });
    disposables.push(hullTex, hullMat, darkMetalMat, warmAccentMat, coolAccentMat);
  }
  const ceilingStripMat = new THREE.MeshStandardMaterial({
    color: '#d8eeff',
    emissive: '#cce8ff',
    emissiveIntensity: 1.2,
    roughness: 0.2,
  });
  const glassMat = new THREE.MeshBasicMaterial({
    color: '#9ecbff',
    transparent: true,
    opacity: 0.055,
    depthWrite: false,
    side: THREE.FrontSide,
  });
  disposables.push(deckMat, ceilingStripMat, glassMat);

  // 1. Main reflective brushed-titanium deck covering the 22m x 16m walkable floor
  const floorGeo = new THREE.PlaneGeometry(ROOM_WIDTH + 1.4, ROOM_DEPTH + 1.4);
  disposables.push(floorGeo);
  const reflectiveFloor = new THREE.Mesh(floorGeo, deckMat);
  reflectiveFloor.rotation.x = -Math.PI / 2;
  reflectiveFloor.position.set(0, 0, 0);
  reflectiveFloor.receiveShadow = true;
  if (reflection !== null) {
    reflectiveFloor.add(reflection.target);
  }
  group.add(reflectiveFloor);

  // Subtle recessed runway guide lines along the central tactical corridor
  const corridorRailGeo = new THREE.BoxGeometry(0.035, 0.008, 4.6);
  disposables.push(corridorRailGeo);
  for (const sx of [-2.4, 2.4]) {
    for (const sz of [-5.1, 3.8]) {
      const strip = new THREE.Mesh(corridorRailGeo, coolAccentMat);
      strip.position.set(sx, 0.004, sz);
      group.add(strip);
    }
  }

  // 2. Sculpted beveled structural arch ribs (cathedral taper toward the bow)
  const archSpecs = [
    { z: 7.5, width: 22.4, height: 5.85 },
    { z: 4.5, width: 21.8, height: 5.75 },
    { z: 1.5, width: 21.0, height: 5.65 },
    { z: -1.5, width: 20.1, height: 5.5 },
    { z: -4.5, width: 19.2, height: 5.35 },
    { z: -7.5, width: 18.2, height: 5.2 },
  ] as const;
  const slitGeo = new THREE.BoxGeometry(0.024, 1.65, 0.032);
  disposables.push(slitGeo);
  for (const arch of archSpecs) {
    addTrackedMesh(
      group,
      createArchRibGeometry(arch.width, arch.height, 0.42),
      darkMetalMat,
      [0, 0, arch.z],
      disposables,
      { cast: !software, receive: true },
    );
    for (const side of [-1, 1] as const) {
      const slit = new THREE.Mesh(slitGeo, coolAccentMat);
      slit.position.set(side * (arch.width / 2 - 0.68), 1.65, arch.z);
      group.add(slit);
    }
  }

  // 3. Port & starboard armored slanted bulkheads + amber floor guide rails
  const hw = ROOM_WIDTH / 2;
  const hd = ROOM_DEPTH / 2;
  for (const side of [-1, 1] as const) {
    addTrackedMesh(
      group,
      new THREE.BoxGeometry(0.7, ROOM_HEIGHT + 0.9, ROOM_DEPTH + 1.6),
      hullMat,
      [side * (hw + 0.32), ROOM_HEIGHT / 2 + 0.15, 0],
      disposables,
      { receive: true },
    );
    addTrackedMesh(
      group,
      new THREE.BoxGeometry(0.055, 0.045, ROOM_DEPTH - 2.4),
      warmAccentMat,
      [side * (hw - 0.15), 0.06, -0.3],
      disposables,
    );
  }

  // 4. Coffered ceiling + restrained twin cool light strips
  addTrackedMesh(
    group,
    new THREE.BoxGeometry(ROOM_WIDTH + 1.6, 0.48, ROOM_DEPTH + 2.0),
    hullMat,
    [0, ROOM_HEIGHT + 0.25, 0],
    disposables,
  );
  const cStripGeo = new THREE.BoxGeometry(0.12, 0.03, 1.9);
  disposables.push(cStripGeo);
  for (const bayZ of [6.0, 3.0, 0.0, -3.0, -6.0]) {
    for (const side of [-1, 1] as const) {
      const cStrip = new THREE.Mesh(cStripGeo, ceilingStripMat);
      cStrip.position.set(side * 2.55, ROOM_HEIGHT - 0.44 - (bayZ < 0 ? 0.12 : 0), bayZ);
      cStrip.rotation.y = side * 0.05;
      group.add(cStrip);
    }
  }

  // 5. Aft armored bulkhead + recessed blast door + decorative gallery steps behind z = +8
  addTrackedMesh(
    group,
    new THREE.BoxGeometry(ROOM_WIDTH + 1.4, ROOM_HEIGHT + 0.8, 0.55),
    hullMat,
    [0, ROOM_HEIGHT / 2 + 0.1, hd + 0.42],
    disposables,
    { receive: true },
  );
  addTrackedMesh(
    group,
    new THREE.BoxGeometry(4.4, 3.4, 0.28),
    darkMetalMat,
    [0, 1.7, hd + 0.08],
    disposables,
    { receive: true },
  );
  addTrackedMesh(
    group,
    new THREE.BoxGeometry(3.4, 2.9, 0.14),
    hullMat,
    [0, 1.48, hd + 0.04],
    disposables,
  );
  addTrackedMesh(
    group,
    new THREE.BoxGeometry(2.6, 0.06, 0.05),
    coolAccentMat,
    [0, 3.22, hd - 0.04],
    disposables,
  );
  // Subtle recessed aft floor step lip right along the blast door threshold
  addTrackedMesh(
    group,
    new THREE.BoxGeometry(4.8, 0.04, 0.22),
    darkMetalMat,
    [0, 0.02, hd - 0.12],
    disposables,
    { receive: true },
  );
  addTrackedMesh(
    group,
    new THREE.BoxGeometry(4.4, 0.016, 0.028),
    warmAccentMat,
    [0, 0.044, hd - 0.22],
    disposables,
  );
  // Aft gallery ambient lighting fixtures (overhead soffit cove, recessed vertical coves, framed dado rails)
  addTrackedMesh(
    group,
    new THREE.BoxGeometry(14.6, 0.05, 0.14),
    ceilingStripMat,
    [0, ROOM_HEIGHT - 0.55, hd - 0.15],
    disposables,
  );
  for (const side of [-1, 1] as const) {
    // Inner cool cove flanking the blast door (grounded to floor plinth, zero overlap)
    addTrackedMesh(
      group,
      new THREE.BoxGeometry(0.14, 3.35, 0.06),
      darkMetalMat,
      [side * 4.8, 1.675, hd + 0.115],
      disposables,
    );
    addTrackedMesh(
      group,
      new THREE.BoxGeometry(0.055, 3.1, 0.035),
      coolAccentMat,
      [side * 4.8, 1.72, hd + 0.095],
      disposables,
    );
    // Outer warm cove aligned to starboard/port bay
    addTrackedMesh(
      group,
      new THREE.BoxGeometry(0.14, 3.35, 0.06),
      darkMetalMat,
      [side * 8.4, 1.675, hd + 0.115],
      disposables,
    );
    addTrackedMesh(
      group,
      new THREE.BoxGeometry(0.055, 3.1, 0.035),
      warmAccentMat,
      [side * 8.4, 1.72, hd + 0.095],
      disposables,
    );
    // Horizontal dado light rail framed cleanly BETWEEN the two vertical coves (x in [5.05, 8.15])
    addTrackedMesh(
      group,
      new THREE.BoxGeometry(3.15, 0.09, 0.05),
      darkMetalMat,
      [side * 6.6, 1.12, hd + 0.115],
      disposables,
    );
    addTrackedMesh(
      group,
      new THREE.BoxGeometry(2.96, 0.032, 0.035),
      warmAccentMat,
      [side * 6.6, 1.12, hd + 0.095],
      disposables,
    );
  }

  // 6. Monumental angled panoramic bow viewport (-Z) + safety rail + twin exterior prow arms
  const windowGroup = new THREE.Group();
  windowGroup.position.set(0, 2.75, -hd - 0.35);
  windowGroup.rotation.x = -0.2;
  group.add(windowGroup);

  addTrackedMesh(windowGroup, new THREE.PlaneGeometry(17.6, 4.9), glassMat, [0, 0, 0], disposables);
  const mullionGeo = new THREE.BoxGeometry(0.18, 5.1, 0.28);
  disposables.push(mullionGeo);
  for (const mx of [-8.4, -4.2, 4.2, 8.4]) {
    const mullion = new THREE.Mesh(mullionGeo, darkMetalMat);
    mullion.position.set(mx, 0, 0);
    mullion.castShadow = !software;
    windowGroup.add(mullion);
  }
  addTrackedMesh(
    windowGroup,
    new THREE.BoxGeometry(18.2, 0.38, 0.4),
    darkMetalMat,
    [0, 2.38, 0],
    disposables,
  );

  // Low bow bulkhead sill + sealed bow corner armor cheeks + tactical guardrail
  for (const side of [-1, 1] as const) {
    addTrackedMesh(
      group,
      new THREE.BoxGeometry(3.2, ROOM_HEIGHT + 0.9, 1.1),
      hullMat,
      [side * (hw - 1.1), ROOM_HEIGHT / 2 + 0.15, -hd - 0.15],
      disposables,
      { receive: true },
    );
  }
  addTrackedMesh(
    group,
    new THREE.BoxGeometry(18.4, 0.62, 0.38),
    hullMat,
    [0, 0.31, -hd - 0.04],
    disposables,
    { receive: true },
  );
  addTrackedMesh(
    group,
    new THREE.BoxGeometry(16.8, 0.045, 0.055),
    darkMetalMat,
    [0, 1.0, -hd + 0.26],
    disposables,
  );
  const postGeo = new THREE.BoxGeometry(0.05, 0.46, 0.05);
  disposables.push(postGeo);
  for (let rx = -7.6; rx <= 7.61; rx += 2.53) {
    const post = new THREE.Mesh(postGeo, darkMetalMat);
    post.position.set(rx, 0.78, -hd + 0.26);
    group.add(post);
  }

  // Twin exterior prow sensor arms extending beyond the glass into low orbit
  for (const side of [-1, 1] as const) {
    addTrackedMesh(
      group,
      new THREE.BoxGeometry(0.88, 0.52, 6.8),
      darkMetalMat,
      [side * 7.4, 0.45, -hd - 3.6],
      disposables,
      { rot: [0, side * -0.14, 0] },
    );
    addTrackedMesh(
      group,
      new THREE.SphereGeometry(0.08, 8, 8),
      side === -1 ? warmAccentMat : coolAccentMat,
      [side * 7.9, 0.78, -hd - 6.7],
      disposables,
    );
  }

  mergeStaticGroupMeshes(group, disposables, new Set([reflectiveFloor]));

  const dispose = (): void => {
    for (const d of disposables) {
      d.dispose();
    }
  };

  return {
    group,
    reflectiveFloor,
    setReflectionActive,
    dispose,
  };
}
