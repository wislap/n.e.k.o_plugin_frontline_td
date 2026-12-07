// VRM / VRMA.gz asset loader & GPU lifecycle helpers (ADR 0023 / ADR 0062):
// loads built-in or custom .vrm models, builds MToonNodeMaterial via
// @pixiv/three-vrm/nodes for WebGPURenderer (WebGPU + WebGL2 backends),
// normalizes VRM 0.x/1.0 orientation, fixes MToon outlines & SpringBone
// collider radii, decompresses .vrma.gz clips, and strips root/hips XZ motion.

import {
  MToonMaterial,
  MToonMaterialLoaderPlugin,
  MToonMaterialOutlineWidthMode,
  VRM,
  VRMLoaderPlugin,
  VRMSpringBoneColliderShapeCapsule,
  VRMSpringBoneColliderShapeSphere,
  VRMUtils,
} from '@pixiv/three-vrm';
import { MToonNodeMaterial } from '@pixiv/three-vrm/nodes';
import {
  createVRMAnimationClip,
  VRMAnimation,
  VRMAnimationLoaderPlugin,
  VRMLookAtQuaternionProxy,
} from '@pixiv/three-vrm-animation';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { fetchVrmAssetBytes, type BuiltinVrmId } from '../../host/vrm-storage';
import { disposeTextureWithBitmap } from '../dispose-texture';

export const BUILTIN_VRM_URLS: Readonly<Record<BuiltinVrmId, string>> = {
  sensei: './assets/vrm/sensei.vrm',
};

const VRMA_CLIP_URLS = {
  idle: './assets/vrm/animation/wait01.vrma.gz',
  walk: './assets/vrm/animation/world-walk.vrma.gz',
} as const;

const VRM_UPDATE_MAX_DELTA_SEC = 0.05;
const MTOON_OUTLINE_SCREEN_FACTOR = 0.004;
const SPRING_COLLIDER_RADIUS_SCALE = 0.5;
const V1_BRIDGE_RIM_COLOR = new THREE.Color('#ffbf75');

const compensatedColliders = new WeakSet();

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (isAborted(signal)) {
    throw new DOMException('VRM load aborted', 'AbortError');
  }
}

function normalizeMaterialOutline(material: unknown): void {
  if (material instanceof THREE.Material) {
    material.shadowSide = THREE.DoubleSide;
  }
  if (!(material instanceof MToonNodeMaterial) && !(material instanceof MToonMaterial)) {
    return;
  }
  material.parametricRimColorFactor.copy(V1_BRIDGE_RIM_COLOR);
  material.parametricRimFresnelPowerFactor = 4.4;
  material.parametricRimLiftFactor = 0.018;
  const hasOutline =
    material.outlineWidthFactor > 0 &&
    material.outlineWidthMode !== MToonMaterialOutlineWidthMode.None;
  if (hasOutline) {
    material.outlineWidthMode = MToonMaterialOutlineWidthMode.ScreenCoordinates;
    material.outlineWidthFactor = MTOON_OUTLINE_SCREEN_FACTOR;
  }
  material.needsUpdate = true;
}

function configureVrmMeshes(vrm: VRM): void {
  vrm.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) {
      return;
    }
    obj.castShadow = true;
    if (obj instanceof THREE.SkinnedMesh) {
      obj.frustumCulled = false;
    }
    const rawMat: unknown = obj.material;
    if (Array.isArray(rawMat)) {
      for (const item of rawMat) {
        normalizeMaterialOutline(item);
      }
    } else {
      normalizeMaterialOutline(rawMat);
    }
  });
}

function compensateSpringBoneColliders(vrm: VRM): void {
  const manager = vrm.springBoneManager;
  if (manager == null) {
    return;
  }
  for (const collider of manager.colliders) {
    if (compensatedColliders.has(collider)) {
      continue;
    }
    const shape = collider.shape;
    if (
      shape instanceof VRMSpringBoneColliderShapeSphere ||
      shape instanceof VRMSpringBoneColliderShapeCapsule
    ) {
      if (shape.radius > 0) {
        collider.userData['rawOriginalRadius'] = shape.radius;
        shape.radius *= SPRING_COLLIDER_RADIUS_SCALE;
      }
    }
    compensatedColliders.add(collider);
  }
}

function ensureLookAtProxy(vrm: VRM): void {
  const lookAt = vrm.lookAt;
  if (lookAt == null) {
    return;
  }
  const existing = vrm.scene.children.some((child) => child instanceof VRMLookAtQuaternionProxy);
  if (!existing) {
    const proxy = new VRMLookAtQuaternionProxy(lookAt);
    proxy.name = 'VRMLookAtQuaternionProxy';
    vrm.scene.add(proxy);
  }
}

function extractVrmFromUserData(userData: Record<string, unknown>): VRM | null {
  const candidate = userData['vrm'];
  return candidate instanceof VRM ? candidate : null;
}

function extractVrmAnimationsFromUserData(
  userData: Record<string, unknown>,
): readonly VRMAnimation[] {
  const candidate = userData['vrmAnimations'];
  if (!Array.isArray(candidate)) {
    return [];
  }
  return candidate.filter((item): item is VRMAnimation => item instanceof VRMAnimation);
}

async function loadVrmModel(source: string | ArrayBuffer, signal?: AbortSignal): Promise<VRM> {
  throwIfAborted(signal);
  const bytes = typeof source === 'string' ? await fetchVrmAssetBytes(source, signal) : source;
  throwIfAborted(signal);

  const loader = new GLTFLoader();
  loader.register(
    (parser) =>
      new VRMLoaderPlugin(parser, {
        mtoonMaterialPlugin: new MToonMaterialLoaderPlugin(parser, {
          materialType: MToonNodeMaterial,
        }),
      }),
  );
  const resourcePath = typeof source === 'string' ? './assets/vrm/' : '';
  const gltf = await loader.parseAsync(bytes, resourcePath);

  const vrm = extractVrmFromUserData(gltf.userData);
  if (vrm === null) {
    disposeVrmScene(gltf.scene);
    throw new Error('Parsed glTF asset does not contain a valid VRM extension');
  }

  if (isAborted(signal)) {
    disposeVrmScene(vrm.scene);
    throw new DOMException('VRM load aborted', 'AbortError');
  }

  VRMUtils.rotateVRM0(vrm);
  configureVrmMeshes(vrm);
  compensateSpringBoneColliders(vrm);
  ensureLookAtProxy(vrm);
  return vrm;
}

async function readStreamToArrayBuffer(stream: ReadableStream<Uint8Array>): Promise<ArrayBuffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) {
      break;
    }
    chunks.push(step.value);
    totalLength += step.value.byteLength;
  }
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

async function gunzipIfCompressed(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(buffer);
  const isGzip = bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip) {
    return buffer;
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream is unavailable to decompress .vrma.gz animation');
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const decompressed = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
  return readStreamToArrayBuffer(decompressed);
}

function stripHorizontalHipsMotion(clip: THREE.AnimationClip, vrm: VRM): void {
  const hipsNodeName = vrm.humanoid.getNormalizedBoneNode('hips')?.name;
  const restPos = vrm.humanoid.normalizedRestPose.hips?.position;
  const restX = restPos !== undefined ? restPos[0] : 0;
  const restZ = restPos !== undefined ? restPos[2] : 0;

  for (const track of clip.tracks) {
    if (!track.name.endsWith('.position')) {
      continue;
    }
    const isHipsOrRoot =
      (hipsNodeName !== undefined && track.name === `${hipsNodeName}.position`) ||
      /(?:^|[./:])(?:hips|root)\.position$/i.test(track.name);
    if (!isHipsOrRoot) {
      continue;
    }
    for (let i = 0; i + 2 < track.values.length; i += 3) {
      track.values[i] = restX;
      track.values[i + 2] = restZ;
    }
  }
}

async function loadVrmaClip(
  url: string,
  vrm: VRM,
  signal?: AbortSignal,
): Promise<THREE.AnimationClip> {
  throwIfAborted(signal);
  const rawBuffer = await fetchVrmAssetBytes(url, signal);
  throwIfAborted(signal);
  const unpacked = await gunzipIfCompressed(rawBuffer);
  throwIfAborted(signal);

  const loader = new GLTFLoader();
  loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  const gltf = await loader.parseAsync(unpacked, './assets/vrm/animation/');
  throwIfAborted(signal);

  const anims = extractVrmAnimationsFromUserData(gltf.userData);
  const first = anims[0];
  if (first === undefined) {
    throw new Error(`No VRMAnimation found in '${url}'`);
  }

  ensureLookAtProxy(vrm);
  const clip = createVRMAnimationClip(first, vrm);
  stripHorizontalHipsMotion(clip, vrm);
  return clip;
}

export interface LoadedVrmBundle {
  readonly vrm: VRM;
  readonly mixer: THREE.AnimationMixer;
  readonly idleAction: THREE.AnimationAction | null;
  readonly walkAction: THREE.AnimationAction | null;
}

async function tryLoadClip(
  url: string,
  vrm: VRM,
  mixer: THREE.AnimationMixer,
  signal: AbortSignal,
): Promise<THREE.AnimationAction | null> {
  try {
    const clip = await loadVrmaClip(url, vrm, signal);
    return mixer.clipAction(clip);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return null;
  }
}

export async function loadVrmBundle(
  source: string | ArrayBuffer,
  signal: AbortSignal,
): Promise<LoadedVrmBundle> {
  const vrm = await loadVrmModel(source, signal);
  if (isAborted(signal)) {
    disposeVrmScene(vrm.scene);
    throw new DOMException('VRM load aborted', 'AbortError');
  }
  const mixer = new THREE.AnimationMixer(vrm.scene);
  try {
    const [idleAction, walkAction] = await Promise.all([
      tryLoadClip(VRMA_CLIP_URLS.idle, vrm, mixer, signal),
      tryLoadClip(VRMA_CLIP_URLS.walk, vrm, mixer, signal),
    ]);
    if (isAborted(signal)) {
      disposeVrmAssets(vrm, mixer);
      throw new DOMException('VRM load aborted', 'AbortError');
    }
    if (idleAction !== null) {
      idleAction.reset().play();
    }
    return { vrm, mixer, idleAction, walkAction };
  } catch (err) {
    disposeVrmAssets(vrm, mixer);
    throw err;
  }
}

export interface ProceduralCommanderRig {
  readonly group: THREE.Group;
  readonly torso: THREE.Group;
  readonly leftArm: THREE.Mesh;
  readonly rightArm: THREE.Mesh;
  readonly leftLeg: THREE.Mesh;
  readonly rightLeg: THREE.Mesh;
  readonly resources: readonly { dispose(): void }[];
}

function makePartMesh(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  pos: readonly [number, number, number],
  castShadow = true,
): THREE.Mesh {
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(pos[0], pos[1], pos[2]);
  mesh.castShadow = castShadow;
  return mesh;
}

export function createProceduralCommanderRig(): ProceduralCommanderRig {
  const coatMat = new THREE.MeshStandardMaterial({
    color: '#2c343f',
    roughness: 0.48,
    metalness: 0.25,
  });
  const armorMat = new THREE.MeshStandardMaterial({
    color: '#dfe5ea',
    roughness: 0.36,
    metalness: 0.42,
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: '#f5dccb',
    roughness: 0.65,
    metalness: 0.02,
  });
  const hairMat = new THREE.MeshStandardMaterial({
    color: '#34495e',
    roughness: 0.55,
    metalness: 0.12,
  });
  const visorMat = new THREE.MeshStandardMaterial({
    color: '#ffe600',
    emissive: '#ffe600',
    emissiveIntensity: 1.25,
    roughness: 0.25,
  });
  const bootMat = new THREE.MeshStandardMaterial({
    color: '#1b2026',
    roughness: 0.55,
    metalness: 0.3,
  });

  const headGeo = new THREE.SphereGeometry(0.145, 18, 14);
  const hairGeo = new THREE.SphereGeometry(0.156, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.62);
  const visorGeo = new THREE.BoxGeometry(0.2, 0.045, 0.06);
  const torsoGeo = new THREE.CylinderGeometry(0.15, 0.17, 0.46, 12);
  const chestCoreGeo = new THREE.BoxGeometry(0.08, 0.08, 0.04);
  const pauldronGeo = new THREE.BoxGeometry(0.12, 0.09, 0.14);
  const limbGeo = new THREE.CapsuleGeometry(0.048, 0.32, 6, 10);
  const legGeo = new THREE.CapsuleGeometry(0.056, 0.46, 6, 10);

  const group = new THREE.Group();
  const torso = new THREE.Group();
  const hair = makePartMesh(hairGeo, hairMat, [0, 1.39, -0.02]);
  hair.rotation.x = -0.18;
  const leftArm = makePartMesh(limbGeo, armorMat, [-0.22, 0.88, 0]);
  const rightArm = makePartMesh(limbGeo, armorMat, [0.22, 0.88, 0]);
  const leftLeg = makePartMesh(legGeo, bootMat, [-0.09, 0.38, 0]);
  const rightLeg = makePartMesh(legGeo, bootMat, [0.09, 0.38, 0]);

  torso.add(
    makePartMesh(torsoGeo, coatMat, [0, 0.96, 0]),
    makePartMesh(chestCoreGeo, visorMat, [0, 1.03, 0.14], false),
    makePartMesh(pauldronGeo, armorMat, [-0.21, 1.14, 0]),
    makePartMesh(pauldronGeo, armorMat, [0.21, 1.14, 0]),
    makePartMesh(headGeo, skinMat, [0, 1.36, 0]),
    hair,
    makePartMesh(visorGeo, visorMat, [0, 1.37, 0.125], false),
    leftArm,
    rightArm,
  );
  group.add(torso, leftLeg, rightLeg);

  return {
    group,
    torso,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    resources: [
      coatMat,
      armorMat,
      skinMat,
      hairMat,
      visorMat,
      bootMat,
      headGeo,
      hairGeo,
      visorGeo,
      torsoGeo,
      chestCoreGeo,
      pauldronGeo,
      limbGeo,
      legGeo,
    ],
  };
}

export function animateProceduralCommanderRig(
  rig: ProceduralCommanderRig,
  speedRatio: number,
  walkPhase: number,
  timeSec: number,
): void {
  const active = speedRatio < 0 ? 0 : speedRatio > 1 ? 1 : speedRatio;
  const swing = Math.sin(walkPhase) * 0.45 * active;
  rig.torso.position.y =
    Math.abs(Math.sin(walkPhase)) * 0.04 * active + Math.sin(timeSec * 2.1) * 0.012;
  rig.leftLeg.rotation.x = swing;
  rig.rightLeg.rotation.x = -swing;
  rig.leftArm.rotation.x = -swing * 0.7;
  rig.rightArm.rotation.x = swing * 0.7;
}

export function updateVrmClamped(vrm: VRM, deltaSec: number): void {
  const clamped = Math.min(Math.max(0, deltaSec), VRM_UPDATE_MAX_DELTA_SEC);
  if (clamped > 0) {
    vrm.update(clamped);
  }
}

function isTextureLike(value: unknown): value is THREE.Texture {
  return (
    value instanceof THREE.Texture ||
    (typeof value === 'object' &&
      value !== null &&
      (value as { readonly isTexture?: unknown }).isTexture === true)
  );
}

function disposeMaterialTexturesWithBitmaps(
  material: unknown,
  disposedTextures: Set<THREE.Texture>,
): void {
  if (typeof material !== 'object' || material === null) {
    return;
  }
  for (const value of Object.values(material)) {
    if (isTextureLike(value)) {
      disposeTextureWithBitmap(value, disposedTextures);
      continue;
    }
    if (
      typeof value === 'object' &&
      value !== null &&
      (value as { readonly isTextureNode?: unknown }).isTextureNode === true
    ) {
      const inner = (value as { readonly value?: unknown }).value;
      if (isTextureLike(inner)) {
        disposeTextureWithBitmap(inner, disposedTextures);
      }
    }
  }
  const uniforms = (material as { readonly uniforms?: unknown }).uniforms;
  if (typeof uniforms === 'object' && uniforms !== null) {
    for (const uniformEntry of Object.values(uniforms)) {
      if (typeof uniformEntry === 'object' && uniformEntry !== null) {
        const inner = (uniformEntry as { readonly value?: unknown }).value;
        if (isTextureLike(inner)) {
          disposeTextureWithBitmap(inner, disposedTextures);
        }
      }
    }
  }
}

function disposeVrmScene(root: THREE.Object3D): void {
  const disposedTextures = new Set<THREE.Texture>();
  root.traverse((obj) => {
    const rawMat: unknown = (obj as { readonly material?: unknown }).material;
    if (Array.isArray(rawMat)) {
      for (const item of rawMat) {
        disposeMaterialTexturesWithBitmaps(item, disposedTextures);
      }
    } else if (rawMat !== undefined && rawMat !== null) {
      disposeMaterialTexturesWithBitmaps(rawMat, disposedTextures);
    }
  });
  VRMUtils.deepDispose(root);
}

export function resetVrmSpringBones(root: THREE.Object3D, vrm: VRM): void {
  // Animation clips drive humanoid's normalized rig; flush normalized -> raw bones
  // first, then refresh ancestor + subtree world matrices so VRMSpringBoneManager
  // captures pose-accurate _currentTail/_prevTail instead of the bind T-pose.
  const humanoid = (vrm as { readonly humanoid?: { update(): void } }).humanoid;
  humanoid?.update();
  vrm.nodeConstraintManager?.update();
  root.updateWorldMatrix(true, false);
  root.updateMatrixWorld(true);
  vrm.springBoneManager?.reset();
}

export function disposeVrmAssets(vrm: VRM, mixer?: THREE.AnimationMixer | null): void {
  if (mixer !== undefined && mixer !== null) {
    mixer.stopAllAction();
    mixer.uncacheRoot(vrm.scene);
  }
  disposeVrmScene(vrm.scene);
}
