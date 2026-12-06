// Swappable Route-A Procedural Bridge Architectural Shell (22m x 16m x 5.6m):
// implements HubBridgeShellHandle so a future Route-B Cycles-baked .glb shell
// can replace this static architecture with zero changes to HubCommandRoom,
// orbital vista, War Table, VRM avatar rig, or FUI overlays.
import * as THREE from 'three';
import { mergeStaticGroupMeshes } from './orbital-bridge-furniture';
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

export interface BridgeShellResources {
  readonly shell: HubBridgeShellHandle;
  readonly darkMetalMat: THREE.MeshStandardMaterial;
  readonly hullMat: THREE.MeshStandardMaterial;
  readonly coolAccentMat: THREE.MeshStandardMaterial;
  readonly warmAccentMat: THREE.MeshStandardMaterial;
  renderReflection(
    gl: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
  ): void;
  dispose(): void;
}

const FLOOR_CLIP_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0.02);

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

function createReflectiveDeckMaterial(
  textures: ProceduralPbrTextures,
  reflectTexture: THREE.Texture | null,
  reflectTexMatrix: THREE.Matrix4,
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    map: textures.map,
    roughnessMap: textures.roughnessMap,
    bumpMap: textures.bumpMap,
    bumpScale: 0.018,
    roughness: 0.88,
    metalness: 0.46,
  });
  if (reflectTexture === null) {
    return mat;
  }

  mat.onBeforeCompile = (shader) => {
    shader.uniforms['uReflectMap'] = { value: reflectTexture };
    shader.uniforms['uReflectMatrix'] = { value: reflectTexMatrix };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform mat4 uReflectMatrix;
        varying vec4 vReflectUv;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 reflWorldPos = modelMatrix * vec4(transformed, 1.0);
        vReflectUv = uReflectMatrix * reflWorldPos;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uReflectMap;
        varying vec4 vReflectUv;`,
      )
      .replace(
        '#include <dithering_fragment>',
        `
        vec2 rUv = vReflectUv.xy / max(0.0001, vReflectUv.w);
        if (rUv.x > 0.0 && rUv.x < 1.0 && rUv.y > 0.0 && rUv.y < 1.0 && vReflectUv.w > 0.0) {
          float blurStep = mix(0.0018, 0.014, roughnessFactor);
          vec3 refl = vec3(0.0);
          refl += texture2D(uReflectMap, rUv).rgb * 0.24;
          refl += texture2D(uReflectMap, rUv + vec2( blurStep,  0.0)).rgb * 0.12;
          refl += texture2D(uReflectMap, rUv + vec2(-blurStep,  0.0)).rgb * 0.12;
          refl += texture2D(uReflectMap, rUv + vec2( 0.0,  blurStep)).rgb * 0.12;
          refl += texture2D(uReflectMap, rUv + vec2( 0.0, -blurStep)).rgb * 0.12;
          refl += texture2D(uReflectMap, rUv + vec2( blurStep * 0.7,  blurStep * 0.7)).rgb * 0.07;
          refl += texture2D(uReflectMap, rUv + vec2(-blurStep * 0.7,  blurStep * 0.7)).rgb * 0.07;
          refl += texture2D(uReflectMap, rUv + vec2( blurStep * 0.7, -blurStep * 0.7)).rgb * 0.07;
          refl += texture2D(uReflectMap, rUv + vec2(-blurStep * 0.7, -blurStep * 0.7)).rgb * 0.07;
          float ndotv = clamp(dot(normalize(vNormal), normalize(vViewPosition)), 0.0, 1.0);
          float fresnel = pow(1.0 - ndotv, 2.5);
          float smoothFactor = 1.0 - clamp(roughnessFactor, 0.0, 1.0);
          float weight = (0.06 + 0.28 * fresnel) * (0.2 + 0.8 * smoothFactor * smoothFactor);
          gl_FragColor.rgb += refl * weight;
        }
        #include <dithering_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => 'orbital-reflective-deck-v2';
  return mat;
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
): BridgeShellResources {
  const group = new THREE.Group();
  const disposables: { dispose(): void }[] = [];

  const reflectRt = software
    ? null
    : new THREE.WebGLRenderTarget(512, 512, {
        type: THREE.HalfFloatType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
  if (reflectRt !== null) {
    disposables.push(reflectRt);
  }
  const reflectCamera = new THREE.PerspectiveCamera();
  const reflectTexMatrix = new THREE.Matrix4();
  const forwardScratch = new THREE.Vector3();
  const targetScratch = new THREE.Vector3();

  const deckTex = createDeckTextures(palette.accentHex, palette.hazardHex);
  const hullTex = createHullTrimTextures(palette.hullHex, palette.accentHex);
  disposables.push(deckTex, hullTex);

  const deckMat = createReflectiveDeckMaterial(
    deckTex,
    reflectRt?.texture ?? null,
    reflectTexMatrix,
  );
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
  const ceilingStripMat = new THREE.MeshStandardMaterial({
    color: '#d8eeff',
    emissive: '#cce8ff',
    emissiveIntensity: 1.2,
    roughness: 0.2,
  });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: '#9ecbff',
    transparent: true,
    opacity: 0.06,
    roughness: 0.05,
    metalness: 0.15,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  disposables.push(
    deckMat,
    hullMat,
    darkMetalMat,
    warmAccentMat,
    coolAccentMat,
    ceilingStripMat,
    glassMat,
  );

  // 1. Main reflective brushed-titanium deck covering the 22m x 16m walkable floor
  const floorGeo = new THREE.PlaneGeometry(ROOM_WIDTH + 1.4, ROOM_DEPTH + 1.4);
  disposables.push(floorGeo);
  const reflectiveFloor = new THREE.Mesh(floorGeo, deckMat);
  reflectiveFloor.rotation.x = -Math.PI / 2;
  reflectiveFloor.position.set(0, 0, 0);
  reflectiveFloor.receiveShadow = true;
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

  const renderReflection = (
    gl: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
  ): void => {
    if (reflectRt === null) {
      return;
    }
    camera.getWorldDirection(forwardScratch);
    targetScratch.copy(camera.position).add(forwardScratch);

    reflectCamera.fov = camera.fov;
    reflectCamera.aspect = camera.aspect;
    reflectCamera.near = camera.near;
    reflectCamera.far = camera.far;
    reflectCamera.updateProjectionMatrix();
    reflectCamera.position.set(camera.position.x, -camera.position.y, camera.position.z);
    reflectCamera.up.set(0, 1, 0);
    reflectCamera.lookAt(targetScratch.x, -targetScratch.y, targetScratch.z);
    reflectCamera.updateMatrixWorld();
    reflectCamera.matrixWorldInverse.copy(reflectCamera.matrixWorld).invert();

    reflectTexMatrix.set(
      0.5,
      0.0,
      0.0,
      0.5,
      0.0,
      0.5,
      0.0,
      0.5,
      0.0,
      0.0,
      0.5,
      0.5,
      0.0,
      0.0,
      0.0,
      1.0,
    );
    reflectTexMatrix.multiply(reflectCamera.projectionMatrix);
    reflectTexMatrix.multiply(reflectCamera.matrixWorldInverse);

    const prevShadowAuto = gl.shadowMap.autoUpdate;
    const prevTarget = gl.getRenderTarget();
    const prevClip = gl.clippingPlanes;
    reflectiveFloor.visible = false;
    gl.shadowMap.autoUpdate = false;
    gl.clippingPlanes = [FLOOR_CLIP_PLANE];
    gl.setRenderTarget(reflectRt);
    gl.clear();
    gl.render(scene, reflectCamera);
    gl.clippingPlanes = prevClip;
    gl.setRenderTarget(prevTarget);
    gl.shadowMap.autoUpdate = prevShadowAuto;
    reflectiveFloor.visible = true;
  };

  return {
    shell: { group, reflectiveFloor, dispose },
    darkMetalMat,
    hullMat,
    coolAccentMat,
    warmAccentMat,
    renderReflection,
    dispose,
  };
}
