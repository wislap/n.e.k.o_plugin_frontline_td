// Bright anime-industrial indoor command bridge (16m x 12m x 4.6m) with
// panoramic -Z glass overlooking the morning sea of clouds, plus the 5
// interactive hub stations (War Table, Foundry, Academy, Contracts, Wardrobe).
import { useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { isCaptureMode, renderNowMs } from '../../client/capture-mode';
import { isSoftwareRenderer } from '../theme/software-gl';
import { useGpuResource } from '../use-gpu-resource';
import { createMorningCloudSea } from './morning-cloud-sea';
import {
  HUB_STATION_IDS,
  HUB_STATIONS,
  ROOM_DEPTH,
  ROOM_HEIGHT,
  ROOM_WIDTH,
  WAR_TABLE_CENTER,
  type HubStationId,
} from './room-layout';

export interface HubTerrainData {
  readonly width: number;
  readonly height: number;
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
}

export interface FoundryShowcaseItem {
  readonly id: string;
  readonly unlocked: boolean;
  readonly geometry: THREE.BufferGeometry;
}

export interface EquippedCorpsCounts {
  readonly aero: number;
  readonly combat: number;
  readonly logistics: number;
}

export interface HubCommandRoomProps {
  readonly terrainData: HubTerrainData | null;
  readonly foundryShowcase: readonly FoundryShowcaseItem[];
  readonly equippedCorpsCounts?: EquippedCorpsCounts | undefined;
  readonly doctrinesEquippedCount?: number | undefined;
  readonly unreadMailCount?: number | undefined;
  readonly activeStation?: HubStationId | null | undefined;
  readonly nearbyStation?: HubStationId | null | undefined;
}

const HEMI_ARGS: [string, string, number] = ['#f5f9ff', '#d6cfc2', 1.18];
const SUN_COLOR = '#ffefd4';
const BOUNCE_COLOR = '#d8e9fb';
const TABLE_LIGHT_COLOR = '#8ef3ff';
const FOUNDRY_LIGHT_COLOR = '#fff0d4';
const ARCH_Z_POSITIONS = [-4.2, -1.8, 0.6, 3.0, 5.2] as const;
const MULLION_X_POSITIONS = [-7.8, -4.6, -1.6, 1.6, 4.6, 7.8] as const;
const PILLAR_Z_OFFSETS = [-0.84, 0, 0.84] as const;

const stdMat = (
  color: string,
  roughness: number,
  metalness: number,
  emissive?: string,
  emissiveIntensity?: number,
) =>
  new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness,
    ...(emissive !== undefined ? { emissive, emissiveIntensity: emissiveIntensity ?? 1 } : {}),
  });

const makePillarMat = (color: string, active: boolean) =>
  new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: active ? 1.25 : 0.28,
    transparent: true,
    opacity: active ? 0.9 : 0.45,
  });

const basicMat = (color: string, opacity: number, wireframe = false) =>
  new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, wireframe });

function createRoomMaterials() {
  const mats = {
    stoneWall: stdMat('#eceee8', 0.72, 0.04),
    stoneTrim: stdMat('#dce0d7', 0.62, 0.06),
    deckSlate: stdMat('#5b6673', 0.62, 0.08),
    darkMetal: stdMat('#4d5763', 0.5, 0.14),
    warmOak: stdMat('#c49560', 0.52, 0.06),
    brushedBrass: stdMat('#d4b16a', 0.38, 0.15),
    yellowStrip: stdMat('#f2d43a', 0.35, 0.08, '#f2d43a', 0.52),
    whiteStrip: stdMat('#f7f3e8', 0.35, 0.05, '#fff4dc', 0.55),
    mirrorSurface: stdMat('#d8e8f8', 0.12, 0.78, '#9dc6e8', 0.25),
    screenSurface: stdMat('#123140', 0.22, 0.2, '#38c8ea', 0.85),
    foundryUnlocked: stdMat('#e2e4dc', 0.44, 0.24),
    hqMarker: stdMat('#4ef5be', 0.3, 0.1, '#4ef5be', 1.4),
    enemyMarker: stdMat('#ff6e52', 0.3, 0.1, '#ff6e52', 1.4),
    beaconUnread: stdMat('#ffe600', 0.3, 0.2, '#ffe600', 1.6),
    beaconIdle: stdMat('#65d9f5', 0.3, 0.2, '#35a9c9', 0.5),
    glass: new THREE.MeshPhysicalMaterial({
      color: '#d4ecff',
      transparent: true,
      opacity: 0.11,
      roughness: 0.08,
      metalness: 0.12,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
    cyanGlass: new THREE.MeshStandardMaterial({
      color: '#5be4ff',
      emissive: '#2cb8d8',
      emissiveIntensity: 0.7,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      roughness: 0.15,
    }),
    foundryLocked: basicMat('#58e0ff', 0.68, true),
    ringActive: basicMat('#ffe600', 0.85),
    ringIdle: basicMat('#7ec6de', 0.36),
    pillarActive: [
      makePillarMat('#5ee4ff', true),
      makePillarMat('#ffe600', true),
      makePillarMat('#5ef0b4', true),
    ] as const,
    pillarDim: [
      makePillarMat('#5ee4ff', false),
      makePillarMat('#ffe600', false),
      makePillarMat('#5ef0b4', false),
    ] as const,
  };
  return {
    ...mats,
    dispose(): void {
      for (const m of Object.values(mats)) {
        if (Array.isArray(m)) {
          for (const item of m as readonly THREE.Material[]) {
            item.dispose();
          }
        } else {
          (m as THREE.Material).dispose();
        }
      }
    },
  };
}

type RoomMatKey =
  | 'stoneWall'
  | 'stoneTrim'
  | 'deckSlate'
  | 'darkMetal'
  | 'warmOak'
  | 'brushedBrass'
  | 'yellowStrip'
  | 'whiteStrip'
  | 'cyanGlass'
  | 'screenSurface'
  | 'mirrorSurface';

interface RoomBoxSpec {
  readonly pos: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly mat: RoomMatKey;
  readonly rot?: readonly [number, number, number];
  readonly cast?: boolean;
  readonly receive?: boolean;
}

const b = (
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  mat: RoomMatKey,
  options?: {
    readonly rot?: readonly [number, number, number];
    readonly cast?: boolean;
    readonly receive?: boolean;
  },
): RoomBoxSpec => ({ pos: [x, y, z], size: [sx, sy, sz], mat, ...options });

const hw = ROOM_WIDTH / 2;
const hd = ROOM_DEPTH / 2;
const ZERO_ROT: readonly [number, number, number] = [0, 0, 0];

const ROOM_BOXES: readonly RoomBoxSpec[] = [
  b(0, -0.05, 0, ROOM_WIDTH, 0.1, ROOM_DEPTH, 'deckSlate', { receive: true }),
  b(0, 0.005, 0, 3.9, 0.01, 3.0, 'stoneTrim', { receive: true }),
  b(0, 0.012, -2.5, 0.07, 0.008, 3.4, 'whiteStrip'),
  b(0, 0.012, 3.2, 0.07, 0.008, 4.2, 'whiteStrip'),
  b(-2.9, 0.012, 0, 2.1, 0.008, 0.08, 'yellowStrip'),
  b(2.9, 0.012, 0, 2.1, 0.008, 0.08, 'yellowStrip'),
  b(0, 0.34, -hd, ROOM_WIDTH, 0.68, 0.24, 'stoneWall', { receive: true }),
  b(0, 0.7, -hd + 0.06, ROOM_WIDTH - 0.3, 0.07, 0.28, 'warmOak'),
  b(0, 0.74, -hd + 0.17, ROOM_WIDTH - 0.3, 0.03, 0.04, 'brushedBrass'),
  b(-hw - 0.1, ROOM_HEIGHT / 2, 0, 0.2, ROOM_HEIGHT, ROOM_DEPTH, 'stoneWall', { receive: true }),
  b(hw + 0.1, ROOM_HEIGHT / 2, 0, 0.2, ROOM_HEIGHT, ROOM_DEPTH, 'stoneWall', { receive: true }),
  b(0, ROOM_HEIGHT / 2, hd + 0.1, ROOM_WIDTH, ROOM_HEIGHT, 0.2, 'stoneWall', { receive: true }),
  b(-hw + 0.08, 1.05, 0, 0.1, 0.08, ROOM_DEPTH - 0.6, 'warmOak'),
  b(hw - 0.08, 1.05, 0, 0.1, 0.08, ROOM_DEPTH - 0.6, 'warmOak'),
  b(0, 1.4, hd - 0.06, 2.8, 2.8, 0.18, 'darkMetal'),
  b(0, 1.35, hd - 0.11, 2.2, 2.5, 0.1, 'stoneTrim'),
  b(0, 2.68, hd - 0.14, 1.6, 0.06, 0.04, 'cyanGlass'),
  b(0, ROOM_HEIGHT + 0.1, 0, ROOM_WIDTH + 0.4, 0.2, ROOM_DEPTH + 0.4, 'stoneWall'),
  b(-2.2, ROOM_HEIGHT - 0.04, 0, 0.18, 0.04, ROOM_DEPTH - 1.2, 'whiteStrip'),
  b(2.2, ROOM_HEIGHT - 0.04, 0, 0.18, 0.04, ROOM_DEPTH - 1.2, 'whiteStrip'),
  b(0, 0.46, 0, 2.75, 0.92, 1.95, 'darkMetal', { cast: true, receive: true }),
  b(0, 0.96, 0, 3.05, 0.12, 2.22, 'stoneWall', { cast: true, receive: true }),
  b(0, 1.025, 0, 2.84, 0.025, 2.0, 'darkMetal'),
  b(0, 1.04, -0.99, 2.84, 0.012, 0.03, 'brushedBrass'),
  b(0, 1.04, 0.99, 2.84, 0.012, 0.03, 'brushedBrass'),
  b(0, 1.055, 0, 2.45, 0.06, 1.72, 'cyanGlass'),
  b(-5.9, 0.18, -0.5, 2.2, 0.36, 3.5, 'darkMetal', { cast: true, receive: true }),
  b(-5.9, 0.38, -0.5, 2.0, 0.08, 3.3, 'stoneWall', { receive: true }),
  b(-6.85, 1.55, -0.5, 0.18, 2.4, 3.4, 'stoneTrim'),
  b(-6.1, 2.75, -0.5, 1.6, 0.12, 3.4, 'darkMetal'),
  b(-5.8, 2.68, -0.5, 0.16, 0.04, 3.0, 'whiteStrip'),
  b(5.9, 0.48, -0.5, 2.1, 0.96, 3.2, 'darkMetal', { cast: true, receive: true }),
  b(5.55, 0.98, -0.5, 1.15, 0.08, 3.0, 'stoneWall', { rot: [0, 0, 0.18] }),
  b(5.45, 1.05, -0.5, 0.72, 0.03, 2.5, 'screenSurface', { rot: [0, 0, 0.18] }),
  b(3.2, 0.42, -4.35, 2.35, 0.84, 1.15, 'darkMetal', { cast: true, receive: true }),
  b(3.2, 0.86, -4.35, 2.45, 0.07, 1.25, 'warmOak'),
  b(2.75, 1.2, -4.55, 0.92, 0.52, 0.05, 'screenSurface', { rot: [0.28, 0.15, 0] }),
  b(3.75, 1.18, -4.55, 0.78, 0.48, 0.05, 'screenSurface', { rot: [0.28, -0.15, 0] }),
  b(-5.65, 1.38, 4.65, 1.25, 2.35, 0.1, 'darkMetal', { rot: [0, 0.48, 0] }),
  b(-5.62, 1.38, 4.6, 1.05, 2.1, 0.04, 'mirrorSurface', { rot: [0, 0.48, 0] }),
  ...ARCH_Z_POSITIONS.flatMap((az) => [
    b(0, ROOM_HEIGHT - 0.14, az, ROOM_WIDTH, 0.28, 0.3, 'stoneTrim'),
    b(-hw + 0.18, ROOM_HEIGHT / 2, az, 0.32, ROOM_HEIGHT, 0.3, 'stoneTrim'),
    b(hw - 0.18, ROOM_HEIGHT / 2, az, 0.32, ROOM_HEIGHT, 0.3, 'stoneTrim'),
  ]),
];

function createWarTableHoloMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    uniforms: {
      uTime: { value: 0 },
      uLow: { value: new THREE.Color('#134f5c') },
      uMid: { value: new THREE.Color('#27d4a2') },
      uHigh: { value: new THREE.Color('#8bf7ff') },
    },
    vertexShader: `
      varying float vHeight;
      varying vec3 vNormal;
      varying vec3 vView;
      varying vec3 vLocal;
      void main() {
        vHeight = position.y;
        vLocal = position;
        vNormal = normalize(normalMatrix * normal);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uLow;
      uniform vec3 uMid;
      uniform vec3 uHigh;
      varying float vHeight;
      varying vec3 vNormal;
      varying vec3 vView;
      varying vec3 vLocal;
      void main() {
        float h = clamp(vHeight * 0.45, 0.0, 1.0);
        vec3 base = mix(uLow, uMid, smoothstep(0.0, 0.45, h));
        base = mix(base, uHigh, smoothstep(0.45, 1.0, h));
        float gx = smoothstep(0.92, 0.99, abs(cos(vLocal.x * 3.14159)));
        float gz = smoothstep(0.92, 0.99, abs(cos(vLocal.z * 3.14159)));
        float cliff = 1.0 - abs(normalize(vNormal).y);
        float fres = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.1);
        float scan = 0.92 + 0.08 * sin(vLocal.z * 2.2 - uTime * 2.6);
        vec3 col = (base + vec3(0.32, 0.85, 0.92) * (max(gx, gz) * 0.28 + cliff * 0.48 + fres * 0.55)) * scan;
        gl_FragColor = vec4(col, 0.94);
      }
    `,
  });
}

function animateRoomFrame(
  timeSec: number,
  cloudSea: ReturnType<typeof createMorningCloudSea>,
  holoMat: THREE.ShaderMaterial,
  lockedMeshes: readonly (THREE.Mesh | null)[],
  beaconMesh: THREE.Mesh | null,
  hqMarker: THREE.Mesh | null,
  enemyMarker: THREE.Mesh | null,
): void {
  cloudSea.update(timeSec);
  const uTime = holoMat.uniforms['uTime'] as { value: number } | undefined;
  if (uTime !== undefined) {
    uTime.value = timeSec;
  }
  for (let i = 0; i < lockedMeshes.length; i++) {
    const mesh = lockedMeshes[i];
    if (mesh !== null && mesh !== undefined) {
      mesh.rotation.y = timeSec * 0.65 + i * 0.9;
    }
  }
  if (beaconMesh !== null) {
    beaconMesh.rotation.y = timeSec * 1.4;
    beaconMesh.scale.setScalar(1 + 0.14 * Math.sin(timeSec * 3.4));
  }
  if (hqMarker !== null) {
    hqMarker.scale.set(1, 0.85 + 0.22 * Math.sin(timeSec * 2.8), 1);
  }
  if (enemyMarker !== null) {
    enemyMarker.scale.set(1, 0.85 + 0.22 * Math.cos(timeSec * 3.1), 1);
  }
}

export function HubCommandRoom({
  terrainData,
  foundryShowcase,
  equippedCorpsCounts,
  doctrinesEquippedCount = 0,
  unreadMailCount = 0,
  activeStation = null,
  nearbyStation = null,
}: HubCommandRoomProps) {
  const gl = useThree((s) => s.gl);
  const software = useMemo(() => !isCaptureMode() && isSoftwareRenderer(gl.getContext()), [gl]);

  const materials = useMemo(() => createRoomMaterials(), []);
  const cloudSea = useMemo(() => createMorningCloudSea(), []);
  const holoMat = useMemo(() => createWarTableHoloMaterial(), []);

  useGpuResource(materials);
  useGpuResource(cloudSea);
  useGpuResource(holoMat);

  const warTableGeo = useMemo(() => {
    if (terrainData === null || terrainData.positions.length === 0) {
      return null;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(terrainData.positions, 3));
    geo.setIndex(new THREE.BufferAttribute(terrainData.indices, 1));
    geo.computeVertexNormals();
    return geo;
  }, [terrainData]);
  useGpuResource(warTableGeo);

  const lockedRefs = useRef<(THREE.Mesh | null)[]>([]);
  const beaconRef = useRef<THREE.Mesh>(null);
  const hqMarkerRef = useRef<THREE.Mesh>(null);
  const enemyMarkerRef = useRef<THREE.Mesh>(null);

  useFrame(() => {
    animateRoomFrame(
      renderNowMs() / 1000,
      cloudSea,
      holoMat,
      lockedRefs.current,
      beaconRef.current,
      hqMarkerRef.current,
      enemyMarkerRef.current,
    );
  });

  const terrainW = terrainData?.width ?? 24;
  const terrainH = terrainData?.height ?? 18;
  const mapFitScale = Math.min(2.1 / Math.max(1, terrainW), 1.48 / Math.max(1, terrainH));

  const doctrineCounts = [
    equippedCorpsCounts?.aero ?? (doctrinesEquippedCount > 0 ? 1 : 0),
    equippedCorpsCounts?.combat ?? (doctrinesEquippedCount > 1 ? 1 : 0),
    equippedCorpsCounts?.logistics ?? (doctrinesEquippedCount > 2 ? 1 : 0),
  ] as const;

  const visibleShowcase = foundryShowcase.slice(0, 6);
  const hasUnread = unreadMailCount > 0;

  return (
    <group>
      <primitive object={cloudSea.group} />
      <hemisphereLight args={HEMI_ARGS} />
      <directionalLight
        position={[11, 10, -14]}
        intensity={1.38}
        color={SUN_COLOR}
        castShadow={!software}
        shadow-mapSize={[1024, 1024]}
        shadow-bias={-0.0005}
        shadow-normalBias={0.02}
        shadow-camera-left={-11}
        shadow-camera-right={11}
        shadow-camera-top={11}
        shadow-camera-bottom={-11}
        shadow-camera-near={1}
        shadow-camera-far={36}
      />
      <directionalLight position={[-9, 6, 10]} intensity={0.62} color={BOUNCE_COLOR} />
      <directionalLight position={[0, 7, 7]} intensity={0.42} color={BOUNCE_COLOR} />
      <pointLight position={[0, 2.5, 0]} intensity={0.7} distance={6.5} color={TABLE_LIGHT_COLOR} />
      <pointLight
        position={[-5.6, 2.8, -0.5]}
        intensity={0.55}
        distance={6}
        color={FOUNDRY_LIGHT_COLOR}
      />

      {ROOM_BOXES.map((box, idx) => (
        <mesh
          key={idx}
          position={box.pos}
          rotation={box.rot ?? ZERO_ROT}
          castShadow={box.cast ?? false}
          receiveShadow={box.receive ?? false}
          material={materials[box.mat]}
        >
          <boxGeometry args={box.size} />
        </mesh>
      ))}

      {/* Angled panoramic -Z glass wall & mullions */}
      <group position={[0, 2.52, -hd - 0.18]} rotation={[-0.1, 0, 0]}>
        <mesh material={materials.glass}>
          <planeGeometry args={[ROOM_WIDTH - 0.2, 3.55]} />
        </mesh>
        {MULLION_X_POSITIONS.map((mx) => (
          <mesh key={mx} position={[mx, 0, 0]} material={materials.darkMetal}>
            <boxGeometry args={[0.14, 3.65, 0.22]} />
          </mesh>
        ))}
        <mesh position={[0, 1.75, 0]} material={materials.stoneWall}>
          <boxGeometry args={[ROOM_WIDTH, 0.35, 0.35]} />
        </mesh>
      </group>

      {/* War Table 3D holographic miniature */}
      <group position={WAR_TABLE_CENTER} scale={[mapFitScale, mapFitScale * 2.1, mapFitScale]}>
        {warTableGeo !== null ? (
          <mesh
            geometry={warTableGeo}
            material={holoMat}
            position={[-terrainW / 2, 0.05, -terrainH / 2]}
          />
        ) : (
          <mesh position={[0, 0.12, 0]} material={holoMat}>
            <boxGeometry args={[terrainW * 0.85, 0.25, terrainH * 0.85]} />
          </mesh>
        )}
        <mesh
          ref={hqMarkerRef}
          position={[-terrainW * 0.34, 1.35, terrainH * 0.3]}
          material={materials.hqMarker}
        >
          <octahedronGeometry args={[1.05, 0]} />
        </mesh>
        <mesh
          ref={enemyMarkerRef}
          position={[terrainW * 0.34, 1.35, -terrainH * 0.3]}
          material={materials.enemyMarker}
        >
          <octahedronGeometry args={[1.05, 0]} />
        </mesh>
      </group>

      {/* Foundry showcase pedestals */}
      <group position={[-5.9, 0, -0.5]}>
        {visibleShowcase.map((item, idx) => (
          <group
            key={item.id}
            position={[idx % 2 === 0 ? -0.46 : 0.44, 0.44, (Math.floor(idx / 2) - 1) * 1.08]}
          >
            <mesh position={[0, 0.14, 0]} material={materials.brushedBrass}>
              <cylinderGeometry args={[0.32, 0.36, 0.28, 12]} />
            </mesh>
            <mesh
              ref={(el) => {
                lockedRefs.current[idx] = item.unlocked ? null : el;
              }}
              geometry={item.geometry}
              material={item.unlocked ? materials.foundryUnlocked : materials.foundryLocked}
              position={[0, item.unlocked ? 0.3 : 0.36, 0]}
              scale={0.22}
              castShadow={item.unlocked}
            />
          </group>
        ))}
      </group>

      {/* Academy 3 doctrine pillars */}
      <group position={[5.9, 0, -0.5]}>
        {PILLAR_Z_OFFSETS.map((pz, idx) => {
          const count = doctrineCounts[idx] ?? 0;
          const active = count > 0;
          const pillarH = active ? 0.85 + Math.min(3, count) * 0.22 : 0.52;
          const pillarMat =
            (active ? materials.pillarActive[idx] : materials.pillarDim[idx]) ??
            materials.darkMetal;
          return (
            <group key={pz} position={[0.42, 0.96, pz]}>
              <mesh position={[0, 0.06, 0]} material={materials.brushedBrass}>
                <cylinderGeometry args={[0.24, 0.28, 0.12, 16]} />
              </mesh>
              <mesh position={[0, 0.12 + pillarH / 2, 0]} material={pillarMat}>
                <cylinderGeometry args={[0.16, 0.18, pillarH, 16]} />
              </mesh>
            </group>
          );
        })}
      </group>

      {/* Contracts unread beacon & Wardrobe platform */}
      <mesh
        ref={beaconRef}
        position={[3.2, 1.72, -4.35]}
        material={hasUnread ? materials.beaconUnread : materials.beaconIdle}
      >
        <octahedronGeometry args={[0.16, 0]} />
      </mesh>
      <group position={[-5.3, 0, 4.0]}>
        <mesh position={[0, 0.08, 0]} receiveShadow material={materials.stoneWall}>
          <cylinderGeometry args={[1.3, 1.4, 0.16, 24]} />
        </mesh>
        <mesh position={[0, 0.17, 0]} material={materials.cyanGlass}>
          <cylinderGeometry args={[1.18, 1.18, 0.02, 24]} />
        </mesh>
      </group>

      {/* Station interaction floor rings */}
      {HUB_STATION_IDS.map((id) => {
        const station = HUB_STATIONS[id];
        const highlighted = activeStation === id || nearbyStation === id;
        return (
          <mesh
            key={id}
            position={[station.position[0], 0.018, station.position[2]]}
            rotation={[-Math.PI / 2, 0, 0]}
            material={highlighted ? materials.ringActive : materials.ringIdle}
          >
            <ringGeometry args={[0.42, 0.52, 24]} />
          </mesh>
        );
      })}
    </group>
  );
}
